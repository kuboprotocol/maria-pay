// As mesmas ferramentas no formato de function calling da OpenAI
// (serve para DeepSeek, Groq, OpenRouter, Mistral, Ollama e qualquer API compatível).
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { selectTools, type ToolFilter } from './tools.js';

export interface OpenAITool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export function openAITools(filter: ToolFilter = {}): OpenAITool[] {
  return selectTools(filter).map(t => {
    const schema = zodToJsonSchema(z.object(t.input).strict(), { target: 'openApi3', $refStrategy: 'none' }) as Record<string, unknown>;
    delete schema.$schema;
    const hints = [
      t.annotations.destructiveHint ? 'Ação irreversível: confirme com o usuário antes.' : '',
      t.testOnly ? 'Só funciona com chave sp_test_.' : '',
    ].filter(Boolean).join(' ');
    return { type: 'function', function: { name: t.name, description: hints ? `${t.description} ${hints}` : t.description, parameters: schema } };
  });
}
