import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Merchant } from './store.js';

export function sign(secret: string, timestamp: string, body: string) {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function verifySignature(secret: string, timestamp: string, body: string, signature: string, toleranceSec = 300) {
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSec) return false;
  const expected = Buffer.from(sign(secret, timestamp, body));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

const RETRIES_MS = [0, 5_000, 30_000, 120_000];

/** Envia evento ao lojista com assinatura HMAC e retentativas. Não bloqueia a requisição. */
export function dispatchWebhook(merchant: Merchant, event: string, data: unknown) {
  dispatchWebhookPayload(merchant, event, { event, data, sentAt: new Date().toISOString() });
}

/** Envia um corpo pronto (usado pelos eventos da v2, que têm envelope próprio). Mesma assinatura e retentativas. */
export function dispatchWebhookPayload(merchant: Merchant, event: string, payload: unknown) {
  if (!merchant.webhookUrl || !merchant.webhookSecret) return;
  const body = JSON.stringify(payload);
  const attempt = async (n: number): Promise<void> => {
    const ts = String(Math.floor(Date.now() / 1000));
    try {
      const res = await fetch(merchant.webhookUrl!, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-SniperPay-Event': event,
          'X-SniperPay-Timestamp': ts,
          'X-SniperPay-Signature': sign(merchant.webhookSecret!, ts, body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return;
      throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (n + 1 < RETRIES_MS.length) setTimeout(() => void attempt(n + 1), RETRIES_MS[n + 1]);
      else console.error(`[webhook] falhou ${merchant.id} ${event}:`, (e as Error).message);
    }
  };
  void attempt(0);
}
