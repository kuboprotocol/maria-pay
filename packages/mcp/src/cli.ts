#!/usr/bin/env node
// Servidor MCP local (stdio) da Dona Maria Pay: npx -y mariapay-mcp
// Variáveis: MARIAPAY_API_KEY (obrigatória), MARIAPAY_BASE_URL, MARIAPAY_TOOLSETS (ex.: pix,account).
// Os nomes antigos SNIPERPAY_* continuam valendo quando o MARIAPAY_* correspondente não está definido.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { httpCaller, modeOfKey } from './client.js';
import { DEFAULT_BASE_URL } from './guide.js';
import { createMariaPayMcpServer, MCP_SERVER_VERSION } from './server.js';
import { parseToolsets, selectTools, TOOLSETS, type Toolset } from './tools.js';

const env = (name: string) => process.env[`MARIAPAY_${name}`] ?? process.env[`SNIPERPAY_${name}`];

const arg = (name: string) => {
  const i = process.argv.findIndex(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = process.argv[i];
  return a.includes('=') ? a.slice(a.indexOf('=') + 1) : process.argv[i + 1];
};

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.error(`mariapay-mcp ${MCP_SERVER_VERSION}: servidor MCP (stdio) da Dona Maria Pay

Uso: MARIAPAY_API_KEY=sp_test_... npx -y mariapay-mcp [--toolsets pix,account] [--base-url URL]

  MARIAPAY_API_KEY    chave da API (sp_test_ ou sp_live_), obrigatória
  MARIAPAY_BASE_URL   padrão ${DEFAULT_BASE_URL}
  MARIAPAY_TOOLSETS   grupos de ferramentas: ${TOOLSETS.join(', ')} (padrão: todos)

  Os nomes antigos SNIPERPAY_* também são aceitos.`);
  process.exit(0);
}
if (process.argv.includes('--version')) { console.log(MCP_SERVER_VERSION); process.exit(0); }

const apiKey = (env('API_KEY') ?? '').trim();
if (!apiKey) {
  console.error('mariapay-mcp: defina MARIAPAY_API_KEY com a sua chave (sp_test_... ou sp_live_...).');
  process.exit(1);
}
const baseUrl = arg('base-url') ?? env('BASE_URL') ?? DEFAULT_BASE_URL;
let toolsets: Toolset[] | null = null;
try { toolsets = parseToolsets(arg('toolsets') ?? env('TOOLSETS')); } catch (e) { console.error(`mariapay-mcp: ${(e as Error).message}`); process.exit(1); }
const mode = modeOfKey(apiKey);
const filter = { mode, toolsets, allowSimulate: env('ALLOW_SIMULATE') === 'true' };

const server = createMariaPayMcpServer({ ...filter, call: httpCaller({ apiKey, baseUrl }), baseUrl });
await server.connect(new StdioServerTransport());
console.error(`mariapay-mcp ${MCP_SERVER_VERSION} pronto: ${selectTools(filter).length} ferramentas, modo ${mode}, ${baseUrl}`);
