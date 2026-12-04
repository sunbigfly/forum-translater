import { withTranslationRetry } from './retry';
import { TRANSLATION_PROMPT_VERSION } from './translation-prompt';
import { normalizeAiBaseUrl, type Settings } from '../settings';
import type { TranslationTaskPriority } from './translation-task-manager';
import { TranslationWorkerController } from './worker-controller';
import { CombinedVocabulary } from './combined-vocabulary';
import { collectVocabulary, type VocabularyWord } from '../vocabulary';
export { splitText } from './worker-controller';
import { cacheHit, measureRequest } from './metrics';
import type { TranslationContext, TranslationRequestPrefix } from './ai';
import { translate } from './provider';
import { translationBlockNeedsTranslation, translationTextFingerprint } from './translation-text';
interface CacheEntry { text: string; expires: number }
const CACHE_KEY = 'ft:translations:v1';
const TTL = 30 * 86400000;
// Bound by characters as well as entries, including unusually long translations.
export class TranslationCache {
  private values = new Map<string, CacheEntry>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor() {
    const stored: unknown = GM_getValue(CACHE_KEY, []);
    if (Array.isArray(stored)) for (const item of stored) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
      const entry = item[1] as Partial<CacheEntry> | null;
      if (entry && typeof entry.text === 'string' && typeof entry.expires === 'number' && entry.expires > Date.now()) this.values.set(item[0], { text: entry.text, expires: entry.expires });
    }
    this.trim();
  }
  get(key: string): string | undefined {
    const item = this.values.get(key);
    if (!item) return;
    if (item.expires <= Date.now()) { this.values.delete(key); return; }
    this.values.delete(key); this.values.set(key, item);
    cacheHit('translation');
    return item.text;
  }
  matching(prefix: string): [string, string][] {
    return [...this.values].filter(([key, entry]) => key.startsWith(prefix) && entry.expires > Date.now())
      .map(([key, entry]) => [key, entry.text]);
  }
  set(key: string, text: string): void {
    this.values.delete(key); this.values.set(key, { text, expires: Date.now() + TTL }); this.trim();
    this.timer ??= setTimeout(() => this.flush(), 600);
  }
  private trim(): void {
    let size = [...this.values.values()].reduce((sum, entry) => sum + entry.text.length, 0);
    for (const [key, entry] of this.values) {
      if (this.values.size <= 500 && size <= 500000) break;
      this.values.delete(key); size -= entry.text.length;
    }
  }
  clear(): void { this.values.clear(); this.flush(); }
  flush(): void {
    clearTimeout(this.timer); this.timer = undefined;
    try { GM_setValue(CACHE_KEY, [...this.values]); } catch { /* cache quota must not break reading */ }
  }
}
export class TranslationService {
  private vocabulary: CombinedVocabulary;
  hasVocabulary(source: string): boolean { return this.vocabulary.hasPost(source); }
  watchVocabulary(source: string, callback: (words: VocabularyWord[]) => void): () => void { return this.vocabulary.watch(source, callback); }
  private aiInflight = new Map<string, { controller: AbortController; promise: Promise<string>; subscribers: number; partial?: string }>();
  private vocabularyInflight = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  private vocabularyPrefixes = new Map<string, TranslationRequestPrefix>();
  private viewportOwners: readonly string[] = [];
  private ownerSubmission = new Map<string, Promise<void>>();
  setViewport(owners: readonly string[], nearby: readonly string[] = []): void {
    this.viewportOwners = owners;
    if (this.settings.provider === 'ai') this.worker.batcher.setViewport(owners, nearby);
    else this.tasks.setForeground(new Set(owners.flatMap(owner => [...(this.pendingKeys.get(owner) ?? [])])));
  }
  private partialListeners = new Map<string, Set<(text: string) => void>>();
  worker: TranslationWorkerController;
  get tasks(): TranslationWorkerController['tasks'] { return this.worker.tasks; }
  private priorities = new Map<string, TranslationTaskPriority>();
  private pendingKeys = new Map<string, Set<string>>();
  constructor(readonly settings: Settings, readonly cache: TranslationCache) {
    this.worker = new TranslationWorkerController(settings.ai);
    this.vocabulary = new CombinedVocabulary(JSON.stringify([TRANSLATION_PROMPT_VERSION, settings.ai.baseUrl, settings.ai.model, settings.ai.prompt]));
  }
  promote(owner: string, priority: 'visible' | 'interactive'): void {
    if (this.priorities.get(owner) !== 'interactive' || priority === 'interactive') this.priorities.set(owner, priority);
    for (const key of this.pendingKeys.get(owner) ?? []) { this.tasks.promote(key, priority); this.worker.batcher.promote(key, priority); }
  }
  deprioritize(owner: string): void {
    // A newly expanded post may be outside the viewport until layout settles.
    // Keep the explicit interaction until its first request is submitted.
    if (this.priorities.get(owner) === 'interactive' && this.ownerSubmission.has(owner)) return;
    this.priorities.set(owner, 'prefetch');
    for (const key of this.pendingKeys.get(owner) ?? []) {
      if ([...this.pendingKeys].some(([other, keys]) => other !== owner && keys.has(key) && this.priorities.get(other) !== 'prefetch')) continue;
      this.tasks.deprioritize(key); this.worker.batcher.deprioritize(key);
    }
  }
  release(owner: string): void { this.deprioritize(owner); this.worker.release(owner); this.priorities.delete(owner); this.pendingKeys.delete(owner); }
  status(owner: string): string {
    const states = [...(this.pendingKeys.get(owner) ?? [])].map(key => this.settings.provider === 'ai' ? this.worker.batcher.status(key) : this.tasks.status(key)).filter(Boolean);
    return [...new Set(states)].join('；') || '准备翻译';
  }
  async section(text: string, owner: string, priority: TranslationTaskPriority, signal: AbortSignal, onPartial?: (text: string) => void, context?: TranslationContext): Promise<string> {
    const metric = measureRequest('section', { provider: this.settings.provider, priority });
    let success = false;
    const previous = this.ownerSubmission.get(owner);
    let release: (() => void) | undefined;
    if (!previous) {
      let resolve!: () => void;
      const submitted = new Promise<void>(done => { resolve = done; });
      this.ownerSubmission.set(owner, submitted);
      release = () => { resolve(); if (this.ownerSubmission.get(owner) === submitted) this.ownerSubmission.delete(owner); };
    }
    try {
      if (previous) await previous;
      signal.throwIfAborted();
      const value = await this.translateSection(text, owner, priority, signal, partial => {
        if (partial.trim()) metric.content();
        onPartial?.(partial);
      }, context, release);
      if (value.trim()) metric.content();
      success = true; return value;
    } finally { release?.(); metric.finish(success); }
  }
  private async translateSection(text: string, owner: string, priority: TranslationTaskPriority, signal: AbortSignal, onPartial?: (text: string) => void, context?: TranslationContext, submitted?: () => void): Promise<string> {
    const chunks = this.worker.preprocess(text, this.settings.provider === 'ai', (context?.index ?? 0) === 0);
    if (chunks.length > 1) {
      const values = Array<string | undefined>(chunks.length);
      const partials = Array<string | undefined>(chunks.length);
      const publish = (): void => {
        let output = '';
        for (let index = 0; index < chunks.length; index++) {
          const value = values[index];
          if (value !== undefined) { output += value; continue; }
          output += partials[index] ?? '';
          break;
        }
        if (output) onPartial?.(output);
      };
      let release!: () => void;
      const firstSubmitted = new Promise<void>(resolve => { release = resolve; });
      const markSubmitted = (): void => { submitted?.(); release(); };
      let firstError: Error | undefined;
      const run = async (source: string, index: number): Promise<string> => {
        if (index) { await firstSubmitted; if (firstError) throw firstError; }
        const value = await this.translateSection(source, owner, priority, signal, partial => { partials[index] = partial; publish(); }, context, index === 0 ? markSubmitted : undefined);
        values[index] = value; publish(); return value;
      };
      const first = run(chunks[0] ?? '', 0).catch((error: unknown) => {
        firstError = error instanceof Error ? error : new Error(String(error));
        throw firstError;
      }).finally(markSubmitted);
      const valuesInOrder = await Promise.all([first, ...chunks.slice(1).map((source, index) => run(source, index + 1))]);
      return this.worker.format(text, valuesInOrder.join(''));
    }
    const values: string[] = [];
    for (const source of chunks) {
      signal.throwIfAborted();
      if (!translationBlockNeedsTranslation(source.replace(/⟦\d+⟧/g, ''), true)) { values.push(source); submitted?.(); continue; }
      const ai = this.settings.provider === 'ai' ? this.settings.ai : undefined;
      const serviceKey = ai ? `ai:${normalizeAiBaseUrl(ai.baseUrl)}:${ai.model}` : this.settings.provider;
      const combinedSource = ai && this.settings.vocabulary ? context?.post ?? text : undefined;
      const identity = JSON.stringify([serviceKey, ai ? TRANSLATION_PROMPT_VERSION : '', ai?.prompt ?? '', ai ? context ?? null : null, !!combinedSource, 'zh-CN', source]);
      const resumePrefetch = ai && priority !== 'prefetch' ? this.tasks.holdPrefetch(signal) : undefined;
      let key: string;
      try { key = await translationTextFingerprint([identity], crypto.subtle); }
      finally { resumePrefetch?.(); }
      signal.throwIfAborted();
      const cached = this.cache.get(key);
      if (cached !== undefined) {
        const formatted = this.worker.format(source, cached);
        onPartial?.(values.join('') + formatted);
        values.push(formatted); submitted?.(); continue;
      }
      let keys = this.pendingKeys.get(owner);
      if (!keys) { keys = new Set(); this.pendingKeys.set(owner, keys); }
      keys.add(key);
      if (!ai && this.viewportOwners.includes(owner)) this.setViewport(this.viewportOwners);
      const listener = (partial: string): void => { if (!signal.aborted) onPartial?.(values.join('') + partial); };
      let listeners = this.partialListeners.get(key);
      if (!listeners) { listeners = new Set(); this.partialListeners.set(key, listeners); }
      listeners.add(listener);
      try {
        if (ai) {
          let inflight = this.aiInflight.get(key);
          if (!inflight) {
            const controller = new AbortController();
            const promise = this.worker.batcher.request(key, { text: source, group: owner, ...(context ? { context } : {}), ...(combinedSource ? { onRequestPrefix: (prefix: TranslationRequestPrefix) => {
              if (!controller.signal.aborted) {
                this.vocabularyPrefixes.delete(combinedSource); this.vocabularyPrefixes.set(combinedSource, prefix);
                while (this.vocabularyPrefixes.size > 100) { const oldest = this.vocabularyPrefixes.keys().next().value; if (oldest === undefined) break; this.vocabularyPrefixes.delete(oldest); }
              }
            } } : {}) }, this.priorities.get(owner) ?? priority, controller.signal,
              partial => {
                const active = this.aiInflight.get(key);
                if (active?.controller === controller) active.partial = partial;
                for (const callback of this.partialListeners.get(key) ?? []) callback(partial);
              })
              .then(value => { controller.signal.throwIfAborted(); const translated = this.worker.format(source, value); this.cache.set(key, translated); return translated; })
              .finally(() => { if (this.aiInflight.get(key)?.controller === controller) this.aiInflight.delete(key); });
            inflight = { controller, promise, subscribers: 0 }; this.aiInflight.set(key, inflight);
          } else {
            if (priority === 'visible' || priority === 'interactive') this.worker.batcher.promote(key, priority);
            // A remounted view should not wait for the next token or vocabulary tail.
            if (inflight.partial !== undefined) listener(inflight.partial);
          }
          submitted?.();
          const request = inflight;
          const translated = await new Promise<string>((resolve, reject) => {
            request.subscribers++;
            let attached = true;
            const detach = (): boolean => {
              if (!attached) return false;
              attached = false; request.subscribers--;
              signal.removeEventListener('abort', abort);
              return true;
            };
            const abort = (): void => {
              if (!detach()) return;
              reject(new DOMException('已取消', 'AbortError'));
              if (!request.subscribers && !this.worker.batcher.hasRunningForeground(key)) {
                if (this.aiInflight.get(key) === request) this.aiInflight.delete(key);
                request.controller.abort();
              }
            };
            signal.addEventListener('abort', abort, { once: true });
            void request.promise.then(value => { if (detach()) resolve(value); }, error => { if (detach()) reject(error); });
            if (signal.aborted) abort();
          });
          signal.throwIfAborted(); values.push(translated); continue;
        }
        submitted?.();
        values.push(await withTranslationRetry(async () => {
          // Another subscriber may have completed while this retry was backing off.
          const reused = this.cache.get(key);
          if (reused !== undefined) return this.worker.format(source, reused);
          return this.tasks.request({ key, serviceKey,
          priority: this.priorities.get(owner) ?? priority, signal,
          quota: { requestsPerMinute: 60, tokensPerMinute: 0 },
          estimatedTokens: Math.ceil((source.length + (context?.before.length ?? 0) + (context?.after.length ?? 0) + 400) * 1.5),
        }, async requestSignal => {
          const reused = this.cache.get(key);
          if (reused !== undefined) return this.worker.format(source, reused);
          const metric = measureRequest(this.settings.provider); let success = false;
          try {
            const translated = await translate(source, this.settings, requestSignal, partial => { metric.content(); for (const callback of this.partialListeners.get(key) ?? []) callback(partial); }, context);
            requestSignal.throwIfAborted(); this.cache.set(key, translated); success = true; return translated;
          } finally { metric.finish(success); }
        }); }, signal));
      } finally { keys.delete(key); listeners.delete(listener); if (!listeners.size && this.partialListeners.get(key) === listeners) this.partialListeners.delete(key); }
    }
    return this.worker.format(text, values.join(''));
  }
  scheduleVocabulary(post: string, translation: string): void {
    if (this.settings.provider !== 'ai' || !this.settings.vocabulary || !post.trim() || !translation.trim() || this.vocabulary.hasPost(post) || this.vocabularyInflight.has(post)) return;
    const controller = new AbortController();
    const publish = (words: VocabularyWord[], complete: boolean): void => {
      if (!controller.signal.aborted) this.vocabulary.publish(post, 'post', words, complete);
    };
    const prefix = this.vocabularyPrefixes.get(post);
    this.vocabularyPrefixes.delete(post);
    const promise = collectVocabulary(post, this.settings, this.tasks, controller.signal, translation, words => publish(words, false), undefined, prefix)
      .then(words => publish(words, true))
      .catch(() => { /* Optional vocabulary failure must preserve the cached translation. */ })
      .finally(() => { if (this.vocabularyInflight.get(post)?.controller === controller) this.vocabularyInflight.delete(post); });
    this.vocabularyInflight.set(post, { controller, promise });
  }
  destroy(): void { for (const entry of this.aiInflight.values()) entry.controller.abort(); this.aiInflight.clear(); for (const entry of this.vocabularyInflight.values()) entry.controller.abort(); this.vocabularyInflight.clear(); this.vocabularyPrefixes.clear(); this.ownerSubmission.clear(); this.worker.destroy(); this.partialListeners.clear(); this.vocabulary.clearListeners(); this.priorities.clear(); this.pendingKeys.clear(); this.viewportOwners = []; this.cache.flush(); }
  resetPending(): void { this.destroy(); this.worker = new TranslationWorkerController(this.settings.ai); }
}
