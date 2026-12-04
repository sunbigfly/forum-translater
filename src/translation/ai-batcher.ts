import { withTranslationRetry } from './retry';
import { normalizeAiBaseUrl, type AiProfile } from '../settings';
import { aiEntries, translateAiBatch, type AiSection } from './ai';
import { TranslationTaskManager, type TranslationTaskPriority } from './translation-task-manager';
interface Job extends AiSection {
  key: string; priority: TranslationTaskPriority;
  partial: (text: string) => void; resolve: (text: string) => void; reject: (error: unknown) => void;
  cleanup: () => void; cancelled: boolean; delivered: boolean; batch?: Batch;
}
interface Batch {
  key: string;
  controller: AbortController;
  jobs: Job[];
  attempt: number;
  running: boolean;
}
const rank = { interactive: 0, 'visible-batch': 1, visible: 1, prefetch: 2 };

function estimateTokens(sections: readonly AiSection[], ai: AiProfile): number {
  const input = aiEntries(sections);
  const output = sections.reduce((size, section) => size + section.text.length, 0);
  return Math.ceil((input.length + ai.prompt.length + 900 + output) / 2);
}

export class AiBatcher {
  private pending: Job[] = [];
  private active = new Set<Job>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;
  private destroyed = false;
  private viewport = new Map<string, number>();
  private firstViewportOwner: string | undefined;
  private firstViewportBatchSent = false;
  private waitedForFirstViewportOwner = false;
  private resumePrefetch: (() => void) | undefined;
  setViewport(owners: readonly string[], nearby: readonly string[] = []): void {
    if (owners[0] !== this.firstViewportOwner) {
      this.firstViewportBatchSent = false;
      this.waitedForFirstViewportOwner = false;
    }
    this.firstViewportOwner = owners[0];
    this.viewport = new Map([...owners, ...nearby].map((owner, index) => [owner, index]));
    this.orderQueuedBatches();
  }
  private viewportIndex(job: Job): number {
    return this.viewport.get(job.group ?? '') ?? Number.MAX_SAFE_INTEGER;
  }
  private orderQueuedBatches(): void {
    const visible = [...this.active].filter(job => job.batch && !job.cancelled && !job.delivered && this.viewport.has(job.group ?? ''));
    visible.sort((a, b) => this.viewportIndex(a) - this.viewportIndex(b) || (a.context?.index ?? 0) - (b.context?.index ?? 0));
    this.tasks.setForeground(new Set(visible.flatMap(job => job.batch ? [job.batch.key] : [])));
  }
  hasRunningForeground(key: string): boolean {
    return [...this.active].some(job => job.key === key && job.batch?.running && job.priority !== 'prefetch');
  }
  constructor(private readonly ai: AiProfile, private readonly tasks: TranslationTaskManager) {}
  hasPendingVocabulary(key: string): boolean {
    return [...this.active].some(job => job.key === key && !job.cancelled && !!job.onVocabulary);
  }
  deprioritize(key: string): void {
    for (const job of this.active) if (job.key === key) {
      job.priority = 'prefetch';
      if (job.batch && job.batch.jobs.every(item => item.priority === 'prefetch' || item.cancelled || item.delivered)) this.tasks.deprioritize(job.batch.key);
    }
  }
  status(key: string): string | undefined {
    const job = [...this.active].find(item => item.key === key && !item.cancelled && !item.delivered);
    if (!job) return;
    if (!job.batch) return '等待合并请求';
    const state = this.tasks.status(job.batch.key) ?? '等待自动重试';
    return `${state} · 第 ${job.batch.attempt} 次请求`;
  }
  promote(key: string, priority: 'visible' | 'interactive'): void {
    const next = priority === 'visible' ? 'visible-batch' : priority;
    for (const job of this.active) if (job.key === key && rank[next] < rank[job.priority]) {
      job.priority = next;
      if (job.batch) this.tasks.promote(job.batch.key, next);
      else if (next === 'interactive') this.scheduleFlush(next);
    }
  }
  request(key: string, section: AiSection, priority: TranslationTaskPriority, signal: AbortSignal, partial: (text: string) => void): Promise<string> {
    if (priority === 'visible') priority = 'visible-batch';
    return new Promise((resolve, reject) => {
      signal.throwIfAborted(); normalizeAiBaseUrl(this.ai.baseUrl); if (this.destroyed) { reject(new DOMException('已取消', 'AbortError')); return; }
      const job: Job = { ...section, key, priority, partial, resolve, reject, cleanup: () => signal.removeEventListener('abort', abort), cancelled: false, delivered: false };
      const abort = (): void => {
        job.cancelled = true; job.cleanup(); this.active.delete(job); reject(new DOMException('已取消', 'AbortError'));
        if (job.batch?.jobs.every(item => item.cancelled || item.delivered && !item.onVocabulary)) job.batch.controller.abort();
      };
      signal.addEventListener('abort', abort, { once: true });
      this.active.add(job); this.pending.push(job);
      if (priority !== 'prefetch') this.resumePrefetch ??= this.tasks.holdPrefetch();
      this.scheduleFlush(priority);
    });
  }
  private scheduleFlush(priority: TranslationTaskPriority): void {
    if (priority === 'interactive') {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 0);
    } else this.timer ??= setTimeout(() => this.flush(), 25);
  }
  private flush(): void {
    this.timer = undefined;
    this.pending = this.pending.filter(job => !job.cancelled);
    // Hashing the upper section can finish after hashing the sections below it.
    if (this.firstViewportOwner && !this.firstViewportBatchSent && !this.waitedForFirstViewportOwner
      && this.pending.some(job => job.priority === 'visible-batch')
      && !this.pending.some(job => job.priority === 'interactive' || job.group === this.firstViewportOwner)) {
      this.waitedForFirstViewportOwner = true;
      this.timer = setTimeout(() => this.flush(), 10);
      return;
    }
    // Task dispatch is microtask-based, so enqueue text before releasing background work.
    this.resumePrefetch?.(); this.resumePrefetch = undefined;
    const discoveryOrder = new Map<string | undefined, number>();
    for (const job of this.pending) {
      if (!discoveryOrder.has(job.group)) discoveryOrder.set(job.group, discoveryOrder.size);
    }
    this.pending.sort((a, b) => rank[a.priority] - rank[b.priority] || this.viewportIndex(a) - this.viewportIndex(b)
      || (discoveryOrder.get(a.group) ?? 0) - (discoveryOrder.get(b.group) ?? 0)
      || (a.context?.index ?? 0) - (b.context?.index ?? 0));
    const first = this.pending[0];
    const lead = this.firstViewportOwner ?? first?.group;
    let fast = first?.group !== undefined && first.priority !== 'prefetch'
      && (first.priority === 'interactive' || !this.firstViewportBatchSent && first.group === lead);
    let offset = 0;
    while (offset < this.pending.length) {
      const head = this.pending[offset]!;
      const jobs = [head];
      const sections = [head];
      const keys = new Set([head.key]);
      const background = head.priority === 'prefetch';
      // Short adjacent sections share a request. A long section can use its
      // own slot while the remaining visible batches are dispatched in parallel.
      const tokenBudget = Math.min(this.ai.tokensPerMinute || Infinity, background ? 12000 : 6000);
      const maxSections = fast ? 1 : background ? 16 : 4;
      offset++;
      while (offset < this.pending.length) {
        const next = this.pending[offset]!;
        if (next.priority !== head.priority) break;
        if (!keys.has(next.key)) {
          if (sections.length >= maxSections || estimateTokens([...sections, next], this.ai) > tokenBudget) break;
          sections.push(next); keys.add(next.key);
        }
        jobs.push(next); offset++;
      }
      if (!background && jobs.some(job => job.group === lead)) this.firstViewportBatchSent = true;
      fast = false;
      const batch: Batch = { key: `ai-batch:${++this.sequence}`, controller: new AbortController(), jobs, attempt: 0, running: false };
      for (const job of jobs) job.batch = batch;
      void withTranslationRetry(async () => {
        batch.attempt++;
        const unresolved = () => jobs.filter(job => !job.cancelled && !job.delivered);
        const unique = (items: Job[]) => [...new Map(items.map(job => [job.key, job])).values()];
        const waiting = unresolved();
        if (!waiting.length) return;
        const priority = waiting.reduce((best, job) => rank[job.priority] < rank[best] ? job.priority : best, waiting[0]!.priority);
        const request = this.tasks.request({ key: batch.key, serviceKey: `ai:${normalizeAiBaseUrl(this.ai.baseUrl)}:${this.ai.model}`, priority, signal: batch.controller.signal, quota: this.ai, estimatedTokens: estimateTokens(unique(waiting), this.ai) }, async signal => {
          const remaining = unique(unresolved()).sort((a, b) => rank[a.priority] - rank[b.priority] || this.viewportIndex(a) - this.viewportIndex(b));
          if (!remaining.length) return;
          const deliver = (index: number, text: string, complete: boolean): void => {
            const key = remaining[index]?.key;
            for (const job of jobs) if (job.key === key && !job.cancelled && !job.delivered) {
              job.partial(text);
              if (complete) { job.delivered = true; job.resolve(text); }
            }
          };
          batch.running = true;
          try {
            const values = await translateAiBatch(remaining, this.ai, signal, deliver);
            values.forEach((value, index) => deliver(index, value, true));
          } finally { batch.running = false; }
        });
        if (batch.attempt > 1) this.orderQueuedBatches();
        try {
          await request;
        } catch (error) {
          // Completed text remains usable even when the vocabulary tail fails.
          if (jobs.some(job => !job.cancelled && !job.delivered)) throw error;
        }
      }, batch.controller.signal).catch((error: unknown) => {
        for (const job of jobs) if (!job.cancelled && !job.delivered) job.reject(error);
      }).finally(() => { for (const job of jobs) { job.cleanup(); this.active.delete(job); } });
    }
    this.pending = [];
    this.orderQueuedBatches();
  }
  destroy(): void {
    this.destroyed = true; clearTimeout(this.timer);
    this.resumePrefetch?.(); this.resumePrefetch = undefined;
    for (const job of this.active) { job.cancelled = true; job.cleanup(); job.reject(new DOMException('已取消', 'AbortError')); job.batch?.controller.abort(); }
    this.active.clear(); this.pending = [];
  }
}
