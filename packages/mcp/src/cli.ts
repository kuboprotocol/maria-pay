#!/usr/bin/env node
// Servidor MCP local (stdio) da SniperPay: npx -y sniperpay-mcp
// Variáveis: SNIPERPAY_API_KEY (obrigatória), SNIPERPAY_BASE_URL, SNIPERPAY_TOOLSETS (ex.: pix,account)
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { httpCaller, modeOfKey } from './client.js';
import { DEFAULT_BASE_URL } from './guide.js';
import { createSniperPayMcpServer, MCP_SERVER_VERSION } from './server.js';
import { parseToolsets, selectTools, TOOLSETS, type Toolset } from './tools.js';

const arg = (name: string) => {
  const i = process.argv.findIndex(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  const a = process.argv[i];
  return a.includes('=') ? a.slice(a.indexOf('=') + 1) : process.argv[i + 1];
};

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.error(`sniperpay-mcp ${MCP_SERVER_VERSION}: servidor MCP (stdio) da SniperPay

Uso: SNIPERPAY_API_KEY=sp_test_... npx -y sniperpay-mcp [--toolsets pix,account] [--base-url URL]

  SNIPERPAY_API_KEY    chave da API (sp_test_ ou sp_live_), obrigatória
  SNIPERPAY_BASE_URL   padrão ${DEFAULT_BASE_URL}
  SNIPERPAY_TOOLSETS   grupos de ferramentas: ${TOOLSETS.join(', ')} (padrão: todos)`);
  process.exit(0);
}
if (process.argv.includes('--version')) { console.log(MCP_SERVER_VERSION); process.exit(0); }

const apiKey = (process.env.SNIPERPAY_API_KEY ?? '').trim();
if (!apiKey) {
  console.error('sniperpay-mcp: defina SNIPERPAY_API_KEY com a sua chave (sp_test_... ou sp_live_...).');
  process.exit(1);
}
const baseUrl = arg('base-url') ?? process.env.SNIPERPAY_BASE_URL ?? DEFAULT_BASE_URL;
let toolsets: Toolset[] | null = null;
try { toolsets = parseToolsets(arg('toolsets') ?? process.env.SNIPERPAY_TOOLSETS); } catch (e) { console.error(`sniperpay-mcp: ${(e as Error).message}`); process.exit(1); }
const mode = modeOfKey(apiKey);
const filter = { mode, toolsets, allowSimulate: process.env.SNIPERPAY_ALLOW_SIMULATE === 'true' };

const server = createSniperPayMcpServer({ ...filter, call: httpCaller({ apiKey, baseUrl }), baseUrl });
await server.connect(new StdioServerTransport());
console.error(`sniperpay-mcp ${MCP_SERVER_VERSION} pronto: ${selectTools(filter).length} ferramentas, modo ${mode}, ${baseUrl}`);
