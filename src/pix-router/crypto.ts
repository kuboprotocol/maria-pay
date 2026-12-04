import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Credenciais dos provedores de cada lojista (InfiniteTag + API key da InfinitePay, AppID da Woovi) ficam
 * cifradas no banco com AES-256-GCM. A chave vem de PIX_ROUTER_CREDENTIALS_KEY (32 bytes em base64 ou hex) e
 * nunca vai para o banco. O AAD amarra o texto cifrado ao lojista + provedor: trocar a linha de dono não decifra.
 *
 * Formato guardado: v1.<iv base64url>.<tag base64url>.<texto cifrado base64url>
 */

export function parseKey(raw: string): Buffer {
  const v = raw.trim();
  if (!v) throw new Error('PIX_ROUTER_CREDENTIALS_KEY vazia');
  const key = /^[0-9a-f]{64}$/i.test(v) ? Buffer.from(v, 'hex') : Buffer.from(v, 'base64');
  if (key.length !== 32) throw new Error('PIX_ROUTER_CREDENTIALS_KEY precisa ter 32 bytes (openssl rand -base64 32)');
  return key;
}

const aad = (merchantId: string, provider: string) => Buffer.from(`sp-pix-router:${merchantId}:${provider}`, 'utf8');

export function seal(value: unknown, key: Buffer, merchantId: string, provider: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad(merchantId, provider));
  const ct = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function open<T = unknown>(sealed: string, key: Buffer, merchantId: string, provider: string): T {
  const [v, iv, tag, ct] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('credencial cifrada em formato desconhecido');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAAD(aad(merchantId, provider));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  const pt = Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
  return JSON.parse(pt.toString('utf8')) as T;
}
