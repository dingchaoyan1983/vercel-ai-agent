import { openai } from '@ai-sdk/openai';
import { deepseek } from '@ai-sdk/deepseek';
import type { LanguageModel } from 'ai';
import { config } from '@/config';

/**
 * Resolve the language model instance based on config.
 * - deepseek: OpenAI-compatible API at https://api.deepseek.com (default)
 * - openai:   OpenAI API
 */
export function getModel(): LanguageModel {
  switch (config.provider) {
    case 'openai':
      return openai(config.model);
    case 'deepseek':
    default:
      return deepseek(config.model);
  }
}
