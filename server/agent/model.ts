import { createOpenAI } from '@ai-sdk/openai';
import { deepseek } from '@ai-sdk/deepseek';
import type { LanguageModel } from 'ai';
import { config } from '@/config';

/**
 * Resolve the language model instance based on config.
 * - deepseek: OpenAI-compatible API at https://api.deepseek.com (default)
 * - openai:   OpenAI API, or any OpenAI-compatible gateway via AGENT_BASE_URL.
 *             `.chat()` targets /chat/completions, which third-party gateways
 *             implement; the default `.responses()` is OpenAI-only.
 */
export function getModel(): LanguageModel {
  switch (config.provider) {
    case 'openai': {
      const client = createOpenAI({ baseURL: config.baseUrl });
      return client.chat(config.model);
    }
    case 'deepseek':
    default:
      return deepseek(config.model);
  }
}
