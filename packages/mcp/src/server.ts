// Monta o servidor MCP da Dona Maria Pay sobre qualquer forma de chamar a API REST
// (fetch para a URL pública no pacote npm, ou chamada interna dentro da própria API).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { INTEGRATION_GUIDE, llmsTxt } from './guide.js';
import { findTool, selectTools, type ApiRequest, type ToolDef, type ToolFilter } from './tools.js';

export const MCP_SERVER_NAME = 'maria-pay';
export const MCP_SERVER_VERSION = '0.1.0';

export interface ApiResponse { status: number; body: unknown }
export type ApiCaller = (req: ApiRequest) => Promise<ApiResponse>;

export interface ToolResult {
  [k: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

/** Tira o QR em base64 (dezenas de KB) do texto devolvido ao modelo; o brCode e a url continuam. */
function slim(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(slim);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = k === 'brCodeBase64' && typeof x === 'string' ? '(QR Code PNG omitido; use brCode ou url)' : slim(x);
    }
    return out;
  }
  return v;
}

export function buildPath(req: ApiRequest): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return s ? `${req.path}?${s}` : req.path;
}

/** Valida os argumentos, chama a API e devolve o resultado no formato de ferramenta MCP. */
export async function runTool(tool: ToolDef, args: unknown, call: ApiCaller): Promise<ToolResult> {
  const parsed = z.object(tool.input).safeParse(args ?? {});
  if (!parsed.success) {
    return { isError: true, content: [{ type: 'text', text: `Argumentos inválidos: ${parsed.error.issues.map(i => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ')}` }] };
  }
  let res: ApiResponse;
  try {
    res = await call(tool.request(parsed.data));
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: `Falha ao chamar a API da Dona Maria Pay: ${(e as Error).message}` }] };
  }
  const b = res.body as { error?: unknown; success?: boolean } | null;
  const failed = res.status >= 400 || b?.success === false || (b != null && typeof b === 'object' && 'error' in b && b.error != null);
  if (failed) {
    const msg = typeof b?.error === 'string' ? b.error : JSON.stringify(res.body);
    return { isError: true, content: [{ type: 'text', text: `Erro ${res.status}: ${msg}` }] };
  }
  return { content: [{ type: 'text', text: JSON.stringify(slim(res.body), null, 2) }] };
}

export async function executeTool(name: string, args: unknown, call: ApiCaller): Promise<ToolResult> {
  const tool = findTool(name);
  if (!tool) return { isError: true, content: [{ type: 'text', text: `Ferramenta desconhecida: ${name}` }] };
  return runTool(tool, args, call);
}

export interface ServerOptions extends ToolFilter {
  call: ApiCaller;
  baseUrl: string;
}

export function createMariaPayMcpServer(o: ServerOptions): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, title: 'Dona Maria Pay', version: MCP_SERVER_VERSION, websiteUrl: `${o.baseUrl.replace(/\/$/, '')}/docs` },
    {
      instructions:
        'Dona Maria Pay: cobranças Pix, boleto e carnê no Brasil. Valores sempre em centavos (R$ 19,90 = 1990). ' +
        (o.mode === 'test' ? 'Esta chave é de TESTE (sp_test_): nada é cobrado de verdade e simulate_pix_payment está disponível. ' : '') +
        (o.mode === 'live' ? 'Esta chave é de PRODUÇÃO (sp_live_): cobranças e reembolsos são reais. ' : '') +
        'Confirme com o usuário antes de reembolsar, cancelar ou excluir. Para mostrar um Pix ao cliente, use brCode (copia e cola) ou url. ' +
        'O guia da API está no recurso mariapay://docs/guia.',
    },
  );

  for (const t of selectTools(o)) {
    server.registerTool(t.name, {
      title: t.title,
      description: t.description,
      inputSchema: t.input,
      annotations: { title: t.title, ...t.annotations },
    }, async (args: unknown) => runTool(t, args, o.call));
  }

  type Reader = (uri: URL) => Promise<{ contents: { uri: string; mimeType: string; text: string }[] }>;
  const readers: Record<string, Reader> = {
    'mariapay://docs/guia': async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: llmsTxt(o.baseUrl) }] }),
    'mariapay://fees': async uri => {
      const r = await o.call({ method: 'GET', path: '/fees' });
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify((r.body as any)?.data ?? r.body, null, 2) }] };
    },
    'mariapay://docs/integracao': async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/plain', text: INTEGRATION_GUIDE }] }),
  };

  server.registerResource('guia', 'mariapay://docs/guia', {
    title: 'Guia da API Dona Maria Pay',
    description: 'Rotas, formatos, webhooks e boas práticas (llms.txt). / API guide for agents.',
    mimeType: 'text/markdown',
  }, readers['mariapay://docs/guia']);

  server.registerResource('taxas', 'mariapay://fees', {
    title: 'Tabela de taxas',
    description: 'Taxas por forma de pagamento (Pix e boleto em centavos, cartão em %): fee = Donas/plataforma, developerFee = desenvolvedores com API key própria (50% off na parte Vertal). / Fee table: fee = platform tier, developerFee = developer (own API key) tier.',
    mimeType: 'application/json',
  }, readers['mariapay://fees']);

  server.registerResource('integracao', 'mariapay://docs/integracao', {
    title: 'Passo a passo de integração',
    description: 'Como ligar a Dona Maria Pay num app, do Pix ao webhook. / Integration checklist.',
    mimeType: 'text/plain',
  }, readers['mariapay://docs/integracao']);

  // Endereços antigos dos recursos (sniperpay://), de antes da troca de marca. Mesmo conteúdo.
  for (const [name, uri, target] of [
    ['guia-antigo', 'sniperpay://docs/guia', 'mariapay://docs/guia'],
    ['taxas-antigo', 'sniperpay://fees', 'mariapay://fees'],
    ['integracao-antigo', 'sniperpay://docs/integracao', 'mariapay://docs/integracao'],
  ] as const) {
    server.registerResource(name, uri, { title: `Endereço antigo de ${target}`, description: `Use ${target}.` }, async u => {
      const r = await readers[target](new URL(target));
      return { contents: r.contents.map(c => ({ ...c, uri: u.href })) };
    });
  }

  server.registerPrompt('criar_cobranca_pix', {
    title: 'Criar cobrança Pix',
    description: 'Cria um Pix e devolve o copia e cola e o link de pagamento.',
    argsSchema: {
      valor: z.string().describe('Valor em reais, ex.: 19,90'),
      descricao: z.string().optional().describe('O que está sendo cobrado'),
      cliente: z.string().optional().describe('Nome e CPF/CNPJ do pagador, se houver'),
    },
  }, ({ valor, descricao, cliente }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Crie uma cobrança Pix na Dona Maria Pay de R$ ${valor}${descricao ? ` para "${descricao}"` : ''}${cliente ? `, pagador: ${cliente}` : ''}. ` +
          'Converta o valor para centavos e use a ferramenta create_pix_charge. Depois me mostre o Pix copia e cola (brCode), o link de pagamento (url), o id e a validade. ' +
          'Se a chave for de teste, pergunte se quero simular o pagamento com simulate_pix_payment.',
      },
    }],
  }));

  server.registerPrompt('integrar_mariapay', {
    title: 'Integrar a Dona Maria Pay no meu app',
    description: 'Gera o código de integração (cobrança Pix e webhook) para a stack do seu projeto.',
    argsSchema: { stack: z.string().optional().describe('Ex.: Next.js, NestJS, Express, Laravel, Django') },
  }, ({ stack }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Quero receber pagamentos por Pix no meu app${stack ? ` (${stack})` : ''} usando a Dona Maria Pay.\n\n${INTEGRATION_GUIDE}\n\n` +
          'Leia o recurso mariapay://docs/guia, olhe o meu projeto e escreva a integração: rota no servidor que cria o Pix, tela que mostra o QR e o copia e cola, ' +
          'e a rota de webhook que confere o secret e a assinatura antes de marcar o pedido como pago. Use variáveis de ambiente para a chave. ' +
          'Se puder, teste com create_pix_charge e simulate_pix_payment usando a chave de teste.',
      },
    }],
  }));

  server.registerPrompt('resumo_recebimentos', {
    title: 'Resumo de recebimentos',
    description: 'Saldo e vendas recentes da loja.',
    argsSchema: { periodo: z.string().optional().describe('Ex.: hoje, últimos 7 dias, novembro') },
  }, ({ periodo }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: `Me dê um resumo dos recebimentos da Dona Maria Pay${periodo ? ` (${periodo})` : ''}: use get_balance e list_charges (status PAID e REFUNDED, com startDate/endDate se fizer sentido). ` +
          'Mostre total recebido, taxas, reembolsos e líquido em reais, e as maiores vendas.',
      },
    }],
  }));

  return server;
}

/** Nome antigo, mantido por compatibilidade. */
export const createSniperPayMcpServer = createMariaPayMcpServer;
