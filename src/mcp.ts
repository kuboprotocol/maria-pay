// Servidor MCP remoto (Streamable HTTP, sem sessão) e rotas para agentes de IA:
//   POST /mcp                 MCP com Authorization: Bearer <chave>
//   POST /mcp/k/:key          o mesmo, com a chave na URL (para clientes que não mandam header, como o ChatGPT)
//   GET  /mcp/tools.json      ferramentas no formato de function calling da OpenAI (DeepSeek e afins)
//   POST /mcp/call            executa uma chamada de ferramenta { name, arguments }
//   GET  /llms.txt            a API descrita para agentes
// Cada ferramenta vira uma requisição interna à própria API REST com a mesma chave: valem as mesmas
// permissões, o mesmo modo (teste/produção) e o mesmo limite de requisições por lojista.
import type { Context, Hono } from 'hono';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMariaPayMcpServer, executeTool, buildPath, type ApiCaller } from '../packages/mcp/src/server.js';
import { openAITools } from '../packages/mcp/src/openai.js';
import { findTool, parseToolsets, selectTools, type ToolFilter } from '../packages/mcp/src/tools.js';
import { llmsTxt } from '../packages/mcp/src/guide.js';
import { hashKey, modeOfKey, type Mode } from './ids.js';
import type { Store } from './store.js';

interface McpDeps {
  store: Store;
  limiter: (merchantId: string) => { allowed: boolean; headers: Record<string, string> };
  baseUrl: (c: Context) => string;
  liveSimulation: () => boolean;
}

const rpcError = (c: Context, status: 400 | 401 | 405 | 429, message: string, headers: Record<string, string> = {}) =>
  c.json({ jsonrpc: '2.0', error: { code: status === 429 ? -32029 : -32001, message }, id: null }, status, headers);

export function mountMcp(app: Hono<any>, d: McpDeps) {
  /** chamada interna à API REST, passando pelos mesmos middlewares (auth, permissões, limite) */
  const internal = (key: string): ApiCaller => async req => {
    const res = await app.request(buildPath(req), {
      method: req.method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: req.method === 'GET' ? undefined : JSON.stringify(req.body ?? {}),
    });
    const text = await res.text();
    let body: unknown;
    try { body = text ? JSON.parse(text) : null; } catch { body = { error: text }; }
    return { status: res.status, body };
  };

  const authorize = async (key: string) => (modeOfKey(key) ? d.store.findApiKey(hashKey(key)) : null);

  const toolsetsOf = (c: Context) => {
    try { return { ok: true as const, toolsets: parseToolsets(c.req.query('toolsets')) }; } catch (e) { return { ok: false as const, error: (e as Error).message }; }
  };

  const handle = async (c: Context, key: string) => {
    const unauthorized = (msg: string) => rpcError(c, 401, msg, { 'WWW-Authenticate': 'Bearer realm="Dona Maria Pay"' });
    if (!key) return unauthorized('Envie a chave da Dona Maria Pay em Authorization: Bearer sp_test_... ou sp_live_...');
    const rec = await authorize(key);
    if (!rec) return unauthorized('Invalid or inactive API key');
    const rl = d.limiter(rec.merchantId);
    if (!rl.allowed) return rpcError(c, 429, 'Too many requests', rl.headers);
    const ts = toolsetsOf(c);
    if (!ts.ok) return rpcError(c, 400, ts.error);

    if (c.req.method !== 'POST') {
      // modo sem sessão: não há stream do servidor (GET) nem sessão para encerrar (DELETE)
      return c.json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed. Use POST.' }, id: null }, 405, { Allow: 'POST', ...rl.headers });
    }

    const server = createMariaPayMcpServer({
      call: internal(key), baseUrl: d.baseUrl(c), mode: rec.mode as Mode, permissions: rec.permissions ?? null,
      toolsets: ts.toolsets, allowSimulate: d.liveSimulation(),
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      const res = await transport.handleRequest(c.req.raw);
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(rl.headers)) headers.set(k, v);
      return new Response(await res.arrayBuffer(), { status: res.status, headers });
    } finally {
      // a resposta JSON já está completa; libera o servidor e o transporte desta requisição
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    }
  };

  const bearer = (c: Context) => (c.req.header('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();

  // rotas fixas antes da rota com a chave na URL
  app.get('/mcp/tools.json', c => {
    const ts = toolsetsOf(c);
    if (!ts.ok) return c.json({ error: ts.error }, 400);
    const mode = c.req.query('mode');
    const filter: ToolFilter = { toolsets: ts.toolsets, mode: mode === 'live' || mode === 'test' ? mode : undefined };
    return c.json(openAITools(filter), 200, { 'Cache-Control': 'public, max-age=300' });
  });

  app.post('/mcp/call', async c => {
    const key = bearer(c);
    const rec = key ? await authorize(key) : null;
    if (!rec) return c.json({ isError: true, content: [{ type: 'text', text: 'Invalid or inactive API key' }] }, 401);
    const b = (await c.req.json().catch(() => null)) as { name?: string; arguments?: unknown } | null;
    if (!b?.name || typeof b.name !== 'string') return c.json({ isError: true, content: [{ type: 'text', text: 'Envie { "name": "create_pix_charge", "arguments": { ... } }' }] }, 400);
    const allowed = selectTools({ mode: rec.mode as Mode, permissions: rec.permissions ?? null, allowSimulate: d.liveSimulation() }).some(t => t.name === b.name);
    if (findTool(b.name) && !allowed) return c.json({ isError: true, content: [{ type: 'text', text: `A ferramenta ${b.name} não está disponível para esta chave (permissão ou modo).` }] }, 403);
    let args = b.arguments;
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* a validação acusa */ } } // a OpenAI manda arguments como texto
    return c.json(await executeTool(b.name, args ?? {}, internal(key)), 200);
  });

  app.all('/mcp', c => handle(c, bearer(c)));
  app.all('/mcp/k/:key', c => handle(c, c.req.param('key')));

  app.get('/llms.txt', c => c.text(llmsTxt(d.baseUrl(c)), 200, { 'Content-Type': 'text/plain; charset=utf-8' }));
}
