// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../src/settings';
import { TranslationCache, TranslationService } from '../src/translation/service';
import { normalizeVocabulary } from '../src/vocabulary';
import { mountVocabulary } from '../src/vocabulary-ui';
import { CombinedVocabulary } from '../src/translation/combined-vocabulary';
import { TRANSLATION_PROMPT_VERSION } from '../src/translation/translation-prompt';
import { readTranslationMetrics } from '../src/translation/metrics';

const source = 'A substantial epistemological challenge.';
const selected = ['substantial', 'epistemological'].map((word, index) => ({ section: 'section_0', word, ipa: '/test/', meaning: '挑战', level: index ? 'CET6+' : '固定CET6' }));
const settings = { ...DEFAULTS, provider: 'ai' as const, ai: { ...DEFAULTS.ai, baseUrl: 'https://example.com/v1', apiKey: 'test-only', model: 'test' } };
const event = (delta: string): string => `data: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`;
let store: Map<string, unknown>;
let service: TranslationService;
beforeEach(() => {
  store = new Map(); vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('GM_getValue', (key: string, fallback: unknown) => store.get(key) ?? fallback);
  vi.stubGlobal('GM_setValue', (key: string, value: unknown) => store.set(key, value));
  service = new TranslationService(settings, new TranslationCache());
});
afterEach(() => { service.destroy(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

it('accepts six-level and advanced words, repairs the observed legacy level, and rejects basic or absent words', () => {
  expect(normalizeVocabulary(source, [...selected, { ...selected[0], word: 'challenge', level: 'CET4' }, { ...selected[1], word: 'absent' }]).map(word => [word.word, word.level])).toEqual([['substantial', 'CET6'], ['epistemological', 'CET6+']]);
});

it('keeps streamed word order stable across sections and isolates different posts', () => {
  const vocabulary = new CombinedVocabulary('test');
  const received = vi.fn(); vocabulary.watch(source, received);
  vocabulary.publish(source, 'second', [selected[1]], false);
  vocabulary.publish(source, 'first', [selected[0]], false);
  expect(received).toHaveBeenLastCalledWith([expect.objectContaining({ word: 'epistemological' }), expect.objectContaining({ word: 'substantial' })]);
  const other = vi.fn(); vocabulary.watch('Different post', other);
  expect(other).toHaveBeenCalledWith([]);
});

it('expires empty vocabulary after a minute and discards long-lived empty entries from previous versions', () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    store.set('ft:combined-vocabulary:v1', [[JSON.stringify(['test', source]), now + 30 * 86400000, [['post', []]]]]);
    const vocabulary = new CombinedVocabulary('test');
    expect(vocabulary.hasPost(source)).toBe(false);
    vocabulary.publish(source, 'post', [], true);
    expect(new CombinedVocabulary('test').hasPost(source)).toBe(true);
    clock.mockReturnValue(now + 60_001);
    expect(vocabulary.hasPost(source)).toBe(false);
    expect(new CombinedVocabulary('test').hasPost(source)).toBe(false);
    vocabulary.publish(source, 'post', selected, true);
    clock.mockReturnValue(now + 120_000);
    expect(new CombinedVocabulary('test').hasPost(source)).toBe(true);
  } finally { clock.mockRestore(); }
});

it('paints cached vocabulary and highlights in the first DOM batch during the scroll wait', async () => {
  const namespace = JSON.stringify([TRANSLATION_PROMPT_VERSION, settings.ai.baseUrl, settings.ai.model, settings.ai.prompt]);
  new CombinedVocabulary(namespace).publish(source, 'post', [{ ...selected[0], translatedTerm: '重大' }], true);
  service.destroy();
  service = new TranslationService(settings, new TranslationCache());
  document.body.innerHTML = `<div id="original">${source}</div><div id="translation">一个重大挑战。</div>`;
  const original = document.querySelector<HTMLElement>('#original');
  const translation = document.querySelector<HTMLElement>('#translation');
  if (!original || !translation) throw new Error('Missing cached post');
  const request = vi.fn();
  vi.stubGlobal('GM_xmlhttpRequest', request);
  window.dispatchEvent(new Event('scroll'));
  const cleanup = mountVocabulary(translation, source, 'https://x.com/home', service, { original, translations: [translation] });
  await Promise.resolve();
  const host = document.querySelector<HTMLElement>('[data-ft-owned="learning"]');
  expect(host?.hidden).toBe(false);
  expect(host?.shadowRoot?.querySelector('.word')?.textContent).toBe('substantial');
  expect(original.querySelector('[data-ft-word]')?.textContent).toBe('substantial');
  expect(translation.querySelector('[data-ft-word]')?.textContent).toBe('重大');
  expect(request).not.toHaveBeenCalled();
  cleanup();
});

it('requests vocabulary after translation using the same prefix and restores both after reload', async () => {
  const transports: GmRequestOptions[] = [];
  const request = vi.fn((options: GmRequestOptions) => { transports.push(options); return { abort: vi.fn() }; });
  vi.stubGlobal('GM_xmlhttpRequest', request);
  const anchor = document.createElement('div'); document.body.append(anchor);
  const cleanup = mountVocabulary(anchor, source, 'https://x.com/home', service);
  const partial = vi.fn();
  const promise = service.section(source, 'post', 'visible', new AbortController().signal, partial, { post: source, before: '', after: '' });
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  transports[0]?.onprogress?.({ status: 200, responseText: event('{"section_0":"一个重大认识论挑战。"}') });
  expect(await promise).toBe('一个重大认识论挑战。');
  expect(partial).toHaveBeenCalledWith('一个重大认识论挑战。');
  const host = document.querySelector<HTMLElement>('[data-ft-owned="learning"]');
  expect(host?.hidden).toBe(true);
  service.scheduleVocabulary(source, '一个重大认识论挑战。');
  service.scheduleVocabulary(source, '一个重大认识论挑战。');
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const translationBody = JSON.parse(typeof transports[0]?.data === 'string' ? transports[0].data : '{}') as { prompt_cache_key?: string; input: { content: string }[] };
  const vocabularyBody = JSON.parse(typeof transports[1]?.data === 'string' ? transports[1].data : '{}') as { prompt_cache_key?: string; input: { content: string }[] };
  expect(vocabularyBody.prompt_cache_key).toBe(translationBody.prompt_cache_key);
  expect(vocabularyBody.input.slice(0, 2)).toEqual(translationBody.input.slice(0, 2));
  expect(vocabularyBody.input[2]?.content).not.toBe(translationBody.input[2]?.content);
  let responseText = event(`[${JSON.stringify(selected[0])}`);
  transports[1]?.onprogress?.({ status: 200, responseText });
  await vi.waitFor(() => expect(host?.shadowRoot?.querySelectorAll('.word-row')).toHaveLength(1));
  expect(host?.hidden).toBe(false);
  responseText += event(`,${JSON.stringify(selected[1])}]`);
  transports[1]?.onprogress?.({ status: 200, responseText });
  responseText += `data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 1024 } } } })}\n\n`;
  transports[1]?.onprogress?.({ status: 200, responseText });
  await vi.waitFor(() => expect(host?.shadowRoot?.querySelectorAll('.word-row')).toHaveLength(2));
  expect(readTranslationMetrics().samples.filter(sample => sample.kind === 'vocabulary').at(-1)?.cachedTokens).toBe(1024);
  expect(request).toHaveBeenCalledTimes(2);
  cleanup(); service.destroy();
  service = new TranslationService(settings, new TranslationCache());
  const restored = vi.fn(); const stop = service.watchVocabulary(source, restored);
  expect(restored.mock.calls[0]?.[0]).toHaveLength(2);
  expect(await service.section(source, 'post', 'visible', new AbortController().signal, undefined, { post: source, before: '', after: '' })).toBe('一个重大认识论挑战。');
  service.scheduleVocabulary(source, '一个重大认识论挑战。');
  expect(request).toHaveBeenCalledTimes(2); stop();
});

it('hides empty vocabulary and does not launch a fallback request', async () => {
  const request = vi.fn((options: GmRequestOptions) => {
    queueMicrotask(() => options.onprogress?.({ status: 200, responseText: event('{"section_0":"你好","vocabulary":[]}') }));
    return { abort: vi.fn() };
  }); vi.stubGlobal('GM_xmlhttpRequest', request);
  const anchor = document.createElement('div'); document.body.append(anchor);
  const cleanup = mountVocabulary(anchor, 'Hello world', 'https://x.com/home', service);
  expect(await service.section('Hello world', 'post', 'visible', new AbortController().signal)).toBe('你好');
  expect(document.querySelector<HTMLElement>('[data-ft-owned="learning"]')?.hidden).toBe(true);
  expect(request).toHaveBeenCalledOnce(); cleanup();
});
