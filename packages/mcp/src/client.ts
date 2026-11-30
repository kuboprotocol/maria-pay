// Chamador HTTP da API REST da Dona Maria Pay (usado pelo servidor stdio e por quem executa function calling).
import { buildPath, MCP_SERVER_VERSION, type ApiCaller } from './server.js';
import { DEFAULT_BASE_URL } from './guide.js';

export interface HttpCallerOptions { apiKey: string; baseUrl?: string; fetch?: typeof fetch; timeoutMs?: number }

export function httpCaller(o: HttpCallerOptions): ApiCaller {
  const base = (o.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
  const f = o.fetch ?? fetch;
  return async req => {
    const hasBody = req.method !== 'GET';
    const res = await f(base + buildPath(req), {
      method: req.method,
      headers: {
        Authorization: `Bearer ${o.apiKey}`,
        Accept: 'application/json',
        'User-Agent': `mariapay-mcp/${MCP_SERVER_VERSION}`,
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      },
      body: hasBody ? JSON.stringify(req.body ?? {}) : undefined,
      signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
    });
    const text = await res.text();
    let body: unknown;
    try { body = text ? JSON.parse(text) : null; } catch { body = { error: text.slice(0, 500) || res.statusText }; }
    return { status: res.status, body };
  };
}

export const modeOfKey = (key: string): 'test' | 'live' | 'unknown' =>
  key.startsWith('sp_test_') ? 'test' : key.startsWith('sp_live_') ? 'live' : 'unknown';
