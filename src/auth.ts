// Senhas, sessões e limite de tentativas do app do lojista (/app).
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { rand } from './ids.js';

const scrypt = (pw: string, salt: Buffer, len: number, o: ScryptOptions) =>
  new Promise<Buffer>((res, rej) => scryptCb(pw, salt, len, o, (e, k) => (e ? rej(e) : res(k))));

const N = 16384, R = 8, P = 1, LEN = 64;

/** scrypt$N$r$p$salt$hash (base64url). Parâmetros no próprio hash, para poder subir o custo depois. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, LEN, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = await scrypt(password.normalize('NFKC'), Buffer.from(salt, 'base64url'), want.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return got.length === want.length && timingSafeEqual(got, want);
}

/** hash fixo para comparar quando o e-mail não existe (tempo de resposta parecido) */
let dummy: string | null = null;
export async function dummyVerify(password: string) {
  dummy ??= await hashPassword(rand(24));
  await verifyPassword(password, dummy);
}

export const SESSION_COOKIE = '__Host-mp_session';
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 dias

export const newSessionToken = () => rand(48);
export const sessionId = (token: string) => createHash('sha256').update(`mp-app:${token}`).digest('hex');

export function sameToken(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Chave interna no env do Hono para chamadas do app à própria API (não pode vir de fora). */
export const APP_SESSION = Symbol('mariapay.appSession');
export interface AppCaller { merchantId: string; mode: 'live' | 'test' }

/**
 * Janela deslizante simples em memória: no máximo `max` eventos por `windowMs` para cada chave.
 * Com mais de uma réplica, vale por réplica.
 */
export function attemptLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  let lastSweep = Date.now();
  const recent = (k: string, now: number) => (hits.get(k) ?? []).filter(t => now - t < windowMs);
  return {
    /** segundos até liberar (0 = liberado) */
    blocked(k: string) {
      const now = Date.now();
      if (now - lastSweep > 60_000) {
        for (const [key, ts] of hits) { const r = ts.filter(t => now - t < windowMs); if (r.length) hits.set(key, r); else hits.delete(key); }
        lastSweep = now;
      }
      const r = recent(k, now);
      return r.length >= max ? Math.max(1, Math.ceil((r[0] + windowMs - now) / 1000)) : 0;
    },
    hit(k: string) { const now = Date.now(); const r = recent(k, now); r.push(now); hits.set(k, r); },
    reset(k: string) { hits.delete(k); },
  };
}
