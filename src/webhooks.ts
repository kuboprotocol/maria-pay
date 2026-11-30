// Entrega de webhooks aos lojistas.
//
// Cada entrega traz duas provas:
//  1. O secret do webhook (escolhido pelo lojista, 32+ caracteres), na URL (?webhookSecret=) e no header X-Webhook-Secret.
//     Prova a origem: só a Dona Maria Pay e o lojista conhecem o valor.
//  2. X-Webhook-Signature = base64(HMAC-SHA256(corpo cru, CHAVE PÚBLICA DA MARIA PAY)).
//     A chave é a mesma para todos os lojistas e está publicada em /docs. Prova que o corpo chegou intacto.
//
// Webhooks configurados pela v1 (PUT /v1/merchant/webhook) recebem também X-MariaPay-Timestamp e X-MariaPay-Signature
// (HMAC-SHA256 hex de `timestamp.corpo` com o secret) nos eventos charge.*. Os mesmos valores seguem nos nomes antigos
// X-SniperPay-* (de antes da troca de marca), para quem já valida por eles.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { HttpError } from './errors.js';
import type { Merchant } from './store.js';

/** Chave pública de assinatura dos webhooks da Dona Maria Pay (256 caracteres). Igual para todas as contas. */
export const MARIAPAY_WEBHOOK_PUBLIC_KEY =
  '5I3sRLuE2aSbSx3PtKzAiWgfK39zN2hp8B7Jhi2xn3QUmpT14ZIaWGNXsm6upvRFoiszscwi9CntL1k3reX0DM6PPam89xz0may1j6cccdmAsd59lsec334CMusPBNcQMGajPLSnMbJO8vm7ERYauGYRB1aJjZkQLwUsYoXl72uRhApzI1l10lYR2QbH33ldJEJfCZfBsYa9KacCigrqIKMh1pUk5oU7362svTjneZskovToAXpx4RuShiBlrEfn';
/** Nome antigo da mesma chave (antes da troca de marca). */
export const SNIPERPAY_WEBHOOK_PUBLIC_KEY = MARIAPAY_WEBHOOK_PUBLIC_KEY;

/** Chave usada para assinar: WEBHOOK_SIGNATURE_KEY, se definida, ou a chave pública padrão. */
export const webhookSignatureKey = () => process.env.WEBHOOK_SIGNATURE_KEY || MARIAPAY_WEBHOOK_PUBLIC_KEY;

export const WEBHOOK_SECRET_MIN = 32;

/** Eventos aceitos no cadastro Os que a Dona Maria Pay emite hoje estão em EMITTED_EVENTS. */
export const WEBHOOK_EVENTS = [
  'checkout.completed', 'checkout.refunded', 'checkout.disputed', 'checkout.lost',
  'transparent.completed', 'transparent.refunded', 'transparent.disputed', 'transparent.lost',
  'subscription.completed', 'subscription.trial_started', 'subscription.cancelled', 'subscription.renewed',
  'payout.completed', 'payout.failed', 'transfer.completed', 'transfer.failed', 'pix_key.received', 'pix_key.refunded',
] as const;
export const EMITTED_EVENTS = ['checkout.completed', 'checkout.refunded', 'transparent.completed', 'transparent.refunded'] as const;

// ---------- Assinatura ----------
/** base64(HMAC-SHA256(corpo, chave pública)) — valor do header X-Webhook-Signature */
export function signBody(rawBody: string | Buffer, key = webhookSignatureKey()) {
  return createHmac('sha256', key).update(rawBody).digest('base64');
}

const safeEqual = (a: string, b: string) => {
  const A = Buffer.from(a, 'utf8'), B = Buffer.from(b, 'utf8');
  return A.length === B.length && timingSafeEqual(A, B);
};

/** Confere secret (tempo constante) e assinatura do corpo cru. */
export function verifyWebhook(rawBody: string | Buffer, received: { secret?: string | null; signature?: string | null }, expectedSecret: string, key = webhookSignatureKey()) {
  if (!received.secret || !received.signature || !expectedSecret) return false;
  return safeEqual(received.secret, expectedSecret) && safeEqual(signBody(rawBody, key), received.signature);
}

// ---------- Esquema antigo (v1) ----------
export function sign(secret: string, timestamp: string, body: string) {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function verifySignature(secret: string, timestamp: string, body: string, signature: string, toleranceSec = 300) {
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSec) return false;
  return safeEqual(sign(secret, timestamp, body), signature);
}

// ---------- Validação da URL ----------
const PRIVATE_V4: [number, number][] = [ // [rede, bits do prefixo]
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12],
  [0xc0000000, 24], [0xc0000200, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24], [0xe0000000, 3],
];
export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const n = ip.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
    return PRIVATE_V4.some(([net, bits]) => (n >>> (32 - bits)) === (net >>> (32 - bits)));
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s) || s.startsWith('64:ff9b:') || s.startsWith('2001:db8');
  }
  return false;
}

/**
 * Valida a URL do webhook: HTTPS, endereço público (nada de localhost ou IP privado),
 * e domínio que resolve para IP público. allowInsecure (só testes/modo memória) aceita http e localhost.
 */
export async function validateWebhookUrl(raw: string, opts: { allowInsecure?: boolean } = {}) {
  const fail = (m: string) => new HttpError(400, `URL validation failed: ${m}`);
  let u: URL;
  try { u = new URL(raw); } catch { throw fail('Webhook URL is invalid'); }
  if (opts.allowInsecure) {
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw fail('Webhook URL must use HTTPS protocol');
    return u.toString();
  }
  if (u.protocol !== 'https:') throw fail('Webhook URL must use HTTPS protocol');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || isPrivateIp(host)) throw fail('Webhook URL cannot point to a private or reserved IP address');
  if (!isIP(host)) {
    let addrs: { address: string }[];
    try { addrs = await lookup(host, { all: true }); } catch { throw fail('Webhook URL hostname could not be resolved'); }
    if (!addrs.length) throw fail('Webhook URL hostname could not be resolved');
    if (addrs.some(a => isPrivateIp(a.address))) throw fail('Webhook URL resolves to a private or reserved IP address');
  }
  return u.toString();
}

// ---------- Entrega ----------
/** Intervalos entre tentativas (a 1ª é imediata). */
let RETRIES_MS = [0, 5_000, 30_000, 120_000];
/** Só para testes: troca os intervalos das retentativas. */
export function setWebhookRetrySchedule(ms: number[]) { RETRIES_MS = ms; }
const TIMEOUT_MS = 30_000;
const USER_AGENT = 'MariaPay/1.5 (+webhooks)';

export interface Delivery {
  url: string;
  secret: string;
  event: string;
  /** corpo pronto; o mesmo em todas as retentativas (o `id` do envelope não muda) */
  payload: unknown;
  /** também manda X-MariaPay-Timestamp/Signature e os nomes antigos X-SniperPay-* (webhook da v1) */
  legacy?: boolean;
  /** consultado antes de cada retentativa; false descarta o envio (webhook excluído) */
  isActive?: () => Promise<boolean>;
  /** chamado quando o endpoint responde 410 Gone (o webhook é desativado) */
  onGone?: () => Promise<void>;
}

/**
 * Envia com retentativas, sem bloquear a requisição.
 * 2xx: entregue. 401: secret recusado pelo lojista, não tenta de novo. 410: desativa o webhook.
 * Qualquer outra resposta, timeout ou erro de rede: tenta de novo nos intervalos de RETRIES_MS.
 */
export function deliver(d: Delivery) {
  const body = JSON.stringify(d.payload);
  const signature = signBody(body);
  const url = new URL(d.url);
  url.searchParams.set('webhookSecret', d.secret);
  const schedule = RETRIES_MS;
  const attempt = async (n: number): Promise<void> => {
    if (n > 0 && d.isActive && !(await d.isActive().catch(() => true))) return;
    let status = 0;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        'X-Webhook-Secret': d.secret,
        'X-Webhook-Signature': signature,
        'X-MariaPay-Event': d.event,
        'X-SniperPay-Event': d.event, // nome antigo, mantido por compatibilidade
      };
      if (d.legacy) {
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = sign(d.secret, ts, body);
        headers['X-MariaPay-Timestamp'] = ts;
        headers['X-MariaPay-Signature'] = sig;
        headers['X-SniperPay-Timestamp'] = ts;
        headers['X-SniperPay-Signature'] = sig;
      }
      const res = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      status = res.status;
      await res.body?.cancel().catch(() => {});
      if (res.ok) return;
      if (status === 401) { console.error(`[webhook] ${d.event} recusado com 401 por ${url.host}; sem nova tentativa`); return; }
      if (status === 410) { await d.onGone?.().catch(() => {}); console.error(`[webhook] ${url.host} respondeu 410; webhook desativado`); return; }
      throw new Error(`HTTP ${status}`);
    } catch (e) {
      if (n + 1 < schedule.length) setTimeout(() => void attempt(n + 1), schedule[n + 1]);
      else console.error(`[webhook] falhou ${d.event} → ${url.host}:`, (e as Error).message);
    }
  };
  void attempt(0);
}

/** Eventos da v1 (charge.*) para a URL configurada em PUT /v1/merchant/webhook: esquema novo + headers antigos. */
export function dispatchWebhook(merchant: Merchant, event: string, data: unknown) {
  if (!merchant.webhookUrl || !merchant.webhookSecret) return;
  deliver({ url: merchant.webhookUrl, secret: merchant.webhookSecret, event, legacy: true, payload: { event, data, sentAt: new Date().toISOString() } });
}
