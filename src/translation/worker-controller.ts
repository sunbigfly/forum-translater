import type { AiProfile } from '../settings';
import { AiBatcher } from './ai-batcher';
import { validateTranslation } from './provider';
import { TranslationTaskManager } from './translation-task-manager';
import { ScrollIdleQueue } from '../scroll-idle-queue';

// Split without cutting protected tokens or Unicode characters.
export function splitText(text: string, limit = 900, firstLimit = limit): string[] {
  const chunks: string[] = []; let chunk = '';
  const makeRoom = (length: number): void => {
    const capacity = chunks.length ? limit : firstLimit;
    if (!chunk || chunk.length + length <= capacity) return;
    const boundary = (pattern: RegExp): number => {
      const last = [...chunk.matchAll(pattern)].at(-1);
      return last ? (last.index ?? 0) + last[0].length : 0;
    };
    const minimum = Math.ceil(chunk.length * 0.7);
    const sentence = boundary(/[。！？]|[.!?]["'”’)]*(?=\s|$)/gu);
    const space = boundary(/\s+/gu);
    let end = sentence >= minimum ? sentence : space >= minimum ? space : chunk.length;
    if (chunk.length - end + length > limit) end = chunk.length;
    chunks.push(chunk.slice(0, end)); chunk = chunk.slice(end);
  };
  for (const token of text.match(/⟦\d+⟧|[^⟦]+|⟦/gu) ?? []) {
    if (/^⟦\d+⟧$/.test(token)) {
      makeRoom(token.length);
      chunk += token; continue;
    }
    for (const char of token) {
      makeRoom(char.length);
      chunk += char;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

/** Page-scoped async workers; userscript transport and DOM rendering stay on the main thread. */
export class TranslationWorkerController extends ScrollIdleQueue {
  readonly tasks = new TranslationTaskManager({ maxConcurrent: 6, maxPrefetchConcurrent: 2, maxVocabularyConcurrent: 2 });
  readonly batcher: AiBatcher;
  constructor(ai: AiProfile) {
    super();
    this.batcher = new AiBatcher(ai, this.tasks);
  }
  preprocess(text: string, ai: boolean, first = false): string[] {
    if (!ai) return splitText(text);
    return splitText(text, 2400, first && text.length > 2400 ? 800 : 2400);
  }
  format(source: string, value: unknown): string { return validateTranslation(source, value); }
  override destroy(): void {
    super.destroy(); this.batcher.destroy(); this.tasks.destroy();
  }
}
