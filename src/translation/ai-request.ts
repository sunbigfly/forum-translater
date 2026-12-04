import { DEFAULT_REASONING_EFFORT, normalizeAiBaseUrl, type AiProfile } from '../settings';

export type AiInput = readonly { readonly role: 'system' | 'user'; readonly content: string }[];

export function aiProtocol(ai: AiProfile, baseUrl: string): 'responses' | 'messages' {
  if (ai.protocol === 'responses' || ai.protocol === 'messages') return ai.protocol;
  if (!ai.fastMode && ai.reasoningEffort !== 'low' && baseUrl === 'https://api.commandcode.ai/provider/v1' && ai.model.trim() === 'deepseek/deepseek-v4.1-flash') return 'messages';
  return 'responses';
}

export type AiRequest = Pick<GmRequestOptions, 'url' | 'headers' | 'data'>;

export function createAiRequest(ai: AiProfile, input: AiInput, cacheKey: string, maxOutputTokens?: number): AiRequest {
  const baseUrl = normalizeAiBaseUrl(ai.baseUrl);
  const protocol = aiProtocol(ai, baseUrl);
  const effort = ai.reasoningEffort ?? DEFAULT_REASONING_EFFORT;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${ai.apiKey.trim()}`,
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };
  const common = { model: ai.model.trim(), stream: true };
  if (protocol === 'messages') {
    headers['anthropic-version'] = '2023-06-01';
    return { url: `${baseUrl}/messages`, headers, data: JSON.stringify({
      ...common,
      system: input.filter(item => item.role === 'system').map(item => item.content).join('\n\n'),
      messages: input.filter(item => item.role === 'user'),
      max_tokens: maxOutputTokens ?? 8192,
      thinking: effort === 'none' ? { type: 'disabled' } : { type: 'enabled', budget_tokens: 1024 },
    }) };
  }
  return { url: `${baseUrl}/responses`, headers, data: JSON.stringify({
    ...common, reasoning: { effort }, ...(ai.fastMode ? { service_tier: 'priority' } : {}), store: false,
    ...(maxOutputTokens ? { max_output_tokens: maxOutputTokens } : {}), prompt_cache_key: cacheKey, input,
  }) };
}
