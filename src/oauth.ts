// Entrar com Google e Entrar com GitMoon no app do lojista (/app).
// OpenID Connect, fluxo authorization code com PKCE (S256), state e nonce, tudo no servidor.
// O id_token é conferido (assinatura pelo JWKS do provedor, iss, aud, exp e nonce) antes de qualquer acesso.
import { createHash, createPublicKey, randomBytes, verify as verifySig, type KeyObject } from 'node:crypto';

export type ProviderId = 'google' | 'gitmoon';
export const PROVIDER_IDS: ProviderId[] = ['google', 'gitmoon'];

export interface OAuthProvider {
  id: ProviderId;
  label: string;
  clientId: string;
  clientSecret: string;
  issuer: string[];
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  scope: string;
  /** como o cliente se autentica no endpoint de token */
  tokenAuth: 'client_secret_post' | 'client_secret_basic';
  /**
   * O provedor confirma a posse do e-mail? Só então um e-mail igual ao de uma conta existente entra nela.
   * Google: sim (email_verified). GitMoon: não por padrão, porque o GitMoon aceita cadastro sem confirmar e-mail.
   */
  trustEmail: boolean;
  extraAuthParams?: Record<string, string>;
}

export interface OAuthIdentity { provider: ProviderId; subject: string; email: string | null; emailVerified: boolean; name: string | null }

const env = process.env;
const trimmed = (...names: string[]) => { for (const n of names) { const v = env[n]?.trim(); if (v) return v; } return ''; };

/** Provedores configurados pelo ambiente. Sem client id e secret, o botão some do app. */
export function providersFromEnv(): Partial<Record<ProviderId, OAuthProvider>> {
  const out: Partial<Record<ProviderId, OAuthProvider>> = {};
  const gId = trimmed('MARIAPAY_GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_ID'), gSecret = trimmed('MARIAPAY_GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_SECRET');
  if (gId && gSecret) {
    out.google = {
      id: 'google', label: 'Google', clientId: gId, clientSecret: gSecret,
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenEndpoint: 'https://oauth2.googleapis.com/token',
      jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
      scope: 'openid email profile', tokenAuth: 'client_secret_post', trustEmail: true,
      extraAuthParams: { prompt: 'select_account' },
    };
  }
  const mId = trimmed('GITMOON_CLIENT_ID'), mSecret = trimmed('GITMOON_CLIENT_SECRET');
  if (mId && mSecret) {
    // Supabase Auth do GitMoon como servidor OAuth 2.1 / OIDC
    const issuer = (trimmed('GITMOON_ISSUER') || 'https://kotfoozekafcjbrbmxvq.supabase.co/auth/v1').replace(/\/+$/, '');
    out.gitmoon = {
      id: 'gitmoon', label: 'GitMoon', clientId: mId, clientSecret: mSecret, issuer: [issuer],
      authorizationEndpoint: `${issuer}/oauth/authorize`,
      tokenEndpoint: `${issuer}/oauth/token`,
      jwksUri: `${issuer}/.well-known/jwks.json`,
      scope: 'openid email profile', tokenAuth: 'client_secret_basic',
      trustEmail: env.GITMOON_TRUST_EMAIL === 'true',
    };
  }
  return out;
}

export const b64url = (b: Buffer) => b.toString('base64url');
export const randomToken = (bytes = 32) => b64url(randomBytes(bytes));
export const s256 = (v: string) => b64url(createHash('sha256').update(v).digest());

export function authorizationUrl(p: OAuthProvider, a: { redirectUri: string; state: string; nonce: string; verifier: string }) {
  const u = new URL(p.authorizationEndpoint);
  const q: Record<string, string> = {
    response_type: 'code', client_id: p.clientId, redirect_uri: a.redirectUri, scope: p.scope,
    state: a.state, nonce: a.nonce, code_challenge: s256(a.verifier), code_challenge_method: 'S256',
    ...(p.extraAuthParams ?? {}),
  };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

export class OAuthError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

type Fetch = typeof fetch;

/** Troca o code pelo id_token e devolve a identidade conferida. */
export async function exchangeCode(p: OAuthProvider, a: { code: string; redirectUri: string; verifier: string; nonce: string }, f: Fetch, jwks: JwksCache): Promise<OAuthIdentity> {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: a.code, redirect_uri: a.redirectUri, code_verifier: a.verifier });
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (p.tokenAuth === 'client_secret_basic') {
    headers.Authorization = 'Basic ' + Buffer.from(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(p.clientSecret)}`).toString('base64');
  } else {
    body.set('client_id', p.clientId); body.set('client_secret', p.clientSecret);
  }
  let res: Response;
  try { res = await f(p.tokenEndpoint, { method: 'POST', headers, body: body.toString(), signal: AbortSignal.timeout(15_000) }); }
  catch { throw new OAuthError('token_network', `Não foi possível falar com o ${p.label}. Tente de novo.`); }
  const j: any = await res.json().catch(() => null);
  if (!res.ok || !j?.id_token) {
    console.warn(`[oauth] ${p.id}: troca do code falhou (${res.status}${j?.error ? ' ' + String(j.error).slice(0, 60) : ''})`);
    throw new OAuthError('token_failed', `O ${p.label} não confirmou a entrada. Tente de novo.`);
  }
  const claims = await verifyIdToken(j.id_token, p, jwks, f);
  if (claims.nonce !== a.nonce) throw new OAuthError('bad_nonce', 'Resposta de entrada inválida. Tente de novo.');
  const email = typeof claims.email === 'string' && claims.email.includes('@') ? claims.email.trim().toLowerCase() : null;
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  const name = [claims.name, claims.given_name, claims.preferred_username].find(v => typeof v === 'string' && v.trim()) as string | undefined;
  return { provider: p.id, subject: String(claims.sub), email, emailVerified: verified, name: name?.trim() ?? null };
}

// ---------- id_token ----------
export class JwksCache {
  private cache = new Map<string, { at: number; keys: any[] }>();
  constructor(private ttlMs = 60 * 60_000) {}
  async keys(uri: string, f: Fetch, force = false): Promise<any[]> {
    const c = this.cache.get(uri);
    if (c && !force && Date.now() - c.at < this.ttlMs) return c.keys;
    const res = await f(uri, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const j: any = res && res.ok ? await res.json().catch(() => null) : null;
    if (!Array.isArray(j?.keys)) { if (c) return c.keys; throw new OAuthError('jwks', 'Não foi possível conferir a entrada agora. Tente de novo.'); }
    this.cache.set(uri, { at: Date.now(), keys: j.keys });
    return j.keys;
  }
}

const ALGS: Record<string, { hash: string; kty: string; p1363?: boolean }> = {
  RS256: { hash: 'sha256', kty: 'RSA' }, ES256: { hash: 'sha256', kty: 'EC', p1363: true },
};

export async function verifyIdToken(token: string, p: OAuthProvider, jwks: JwksCache, f: Fetch, now = Date.now()): Promise<Record<string, any>> {
  const bad = (why: string) => { console.warn(`[oauth] ${p.id}: id_token recusado (${why})`); return new OAuthError('bad_id_token', 'Resposta de entrada inválida. Tente de novo.'); };
  const parts = token.split('.');
  if (parts.length !== 3) throw bad('formato');
  let header: any, claims: any;
  try { header = JSON.parse(Buffer.from(parts[0], 'base64url').toString()); claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString()); }
  catch { throw bad('json'); }
  const alg = ALGS[header?.alg];
  if (!alg) throw bad(`alg ${header?.alg}`);
  const pick = (keys: any[]) => keys.find(k => k.kty === alg.kty && (!header.kid || k.kid === header.kid) && (!k.use || k.use === 'sig'));
  let jwk = pick(await jwks.keys(p.jwksUri, f));
  if (!jwk) jwk = pick(await jwks.keys(p.jwksUri, f, true)); // chave nova (rotação)
  if (!jwk) throw bad('kid desconhecido');
  let key: KeyObject;
  try { key = createPublicKey({ key: jwk, format: 'jwk' }); } catch { throw bad('jwk'); }
  const ok = verifySig(alg.hash, Buffer.from(`${parts[0]}.${parts[1]}`), alg.p1363 ? { key, dsaEncoding: 'ieee-p1363' } : key, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw bad('assinatura');
  const sec = Math.floor(now / 1000), skew = 120;
  if (!p.issuer.includes(claims.iss)) throw bad('iss');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(p.clientId)) throw bad('aud');
  if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp && claims.azp !== p.clientId) throw bad('azp');
  if (typeof claims.exp !== 'number' || claims.exp + skew < sec) throw bad('exp');
  if (typeof claims.iat === 'number' && claims.iat - skew > sec) throw bad('iat');
  if (!claims.sub) throw bad('sub');
  return claims;
}
