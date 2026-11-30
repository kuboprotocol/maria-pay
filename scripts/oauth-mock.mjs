// Provedor OpenID Connect falso para o CI (fluxo authorization code + PKCE), no formato do Supabase Auth do GitMoon.
// Aprova na hora quem chega em /auth/v1/oauth/authorize e assina o id_token com ES256 (JWKS publicado).
// Uso: node scripts/oauth-mock.mjs 4200 <client_id> <client_secret>
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const [port = '4200', clientId = 'ci-gitmoon', clientSecret = 'ci-gitmoon-secret'] = process.argv.slice(2);
const issuer = `http://127.0.0.1:${port}/auth/v1`;
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'ci', use: 'sig', alg: 'ES256' };
const codes = new Map();
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');

createServer(async (req, res) => {
  const url = new URL(req.url, issuer);
  const json = (b, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  if (url.pathname === '/auth/v1/.well-known/jwks.json') return json({ keys: [jwk] });
  if (url.pathname === '/auth/v1/oauth/authorize') {
    const q = url.searchParams;
    if (q.get('client_id') !== clientId || q.get('code_challenge_method') !== 'S256' || !q.get('state') || !q.get('nonce')) return json({ error: 'invalid_request' }, 400);
    const code = randomBytes(16).toString('hex');
    codes.set(code, { challenge: q.get('code_challenge'), redirect: q.get('redirect_uri'), nonce: q.get('nonce') });
    res.writeHead(302, { Location: `${q.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(q.get('state'))}` });
    return res.end();
  }
  if (url.pathname === '/auth/v1/oauth/token' && req.method === 'POST') {
    let body = ''; for await (const ch of req) body += ch;
    const f = new URLSearchParams(body);
    const it = codes.get(f.get('code')); codes.delete(f.get('code'));
    const basic = 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    if (req.headers.authorization !== basic) return json({ error: 'invalid_client' }, 401);
    if (!it || it.redirect !== f.get('redirect_uri') || createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== it.challenge) return json({ error: 'invalid_grant' }, 400);
    const now = Math.floor(Date.now() / 1000);
    const head = b64({ alg: 'ES256', kid: 'ci', typ: 'JWT' }) + '.' + b64({
      iss: issuer, aud: clientId, sub: 'ci-user-1', email: 'usuaria@gitmoon.dev', email_verified: true, name: 'Usuária GitMoon',
      iat: now, exp: now + 3600, nonce: it.nonce,
    });
    const sig = sign('sha256', Buffer.from(head), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    console.log('[oauth-mock] token emitido para ci-user-1');
    return json({ access_token: 'ci', token_type: 'bearer', expires_in: 3600, id_token: `${head}.${sig}` });
  }
  json({ error: 'not_found' }, 404);
}).listen(Number(port), '127.0.0.1', () => console.log(`[oauth-mock] ${issuer}`));
