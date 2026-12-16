import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const BRAND = { name: 'Dona Maria Pay', company: 'VERTAL COMPANY', color: '#040602' };

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Tags de marca para o <head>: ícones, cor do tema e prévia de link (WhatsApp, redes sociais). */
export function brandHead(o: { title: string; description: string; baseUrl: string; path?: string }) {
  const url = `${o.baseUrl}${o.path ?? ''}`;
  return `
<meta name="description" content="${esc(o.description)}">
<meta name="theme-color" content="${BRAND.color}">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${BRAND.name}">
<meta property="og:title" content="${esc(o.title)}">
<meta property="og:description" content="${esc(o.description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${o.baseUrl}/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${o.baseUrl}/og.png">`;
}

const ASSETS: Record<string, [string, string]> = {
  '/logo.png': ['logo-256.png', 'image/png'],
  '/logo-full.png': ['logo.png', 'image/png'],
  '/logo-mark.png': ['logo-mark.png', 'image/png'],
  '/og.png': ['og.png', 'image/png'],
  '/favicon.ico': ['favicon.ico', 'image/x-icon'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
};
const cache = new Map<string, Buffer>();

export const assetPaths = Object.keys(ASSETS);

export function readAsset(path: string): { body: Uint8Array<ArrayBuffer>; type: string } | null {
  const a = ASSETS[path];
  if (!a) return null;
  let buf = cache.get(a[0]);
  if (!buf) { buf = readFileSync(join(process.cwd(), 'assets', a[0])); cache.set(a[0], buf); }
  return { body: new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer), type: a[1] };
}

export const manifest = () => ({
  name: BRAND.name, short_name: BRAND.name, start_url: '/', display: 'standalone',
  background_color: BRAND.color, theme_color: BRAND.color,
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
  ],
});

export function homePage(baseUrl: string, fees: { pix: string; boleto: string }) {
  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dona Maria Pay · Pix e boleto por API</title>
${brandHead({ title: 'Dona Maria Pay · Pix e boleto por API', description: 'Receba por Pix, boleto e carnê com uma API simples. Integração em 3 linhas.', baseUrl })}
<style>
  *{box-sizing:border-box;margin:0}
  body{background:${BRAND.color};color:#ecece8;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:32px 20px;text-align:center}
  img{width:min(420px,88vw);height:auto;margin-bottom:12px}
  h1{font-size:clamp(24px,5vw,36px);letter-spacing:-.5px;margin-top:8px}
  p{color:#a3a39c;max-width:520px;margin:10px auto 0}
  .fees{display:flex;gap:12px;justify-content:center;margin:26px 0;flex-wrap:wrap}
  .fee{border:1px solid #1f231d;background:#0a0d09;border-radius:14px;padding:14px 22px;min-width:150px}
  .fee small{display:block;color:#9a9a92;text-transform:uppercase;letter-spacing:.6px;font-size:11px}
  .fee b{font-size:24px}
  .cta{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}
  a{display:inline-block;padding:14px 24px;border-radius:12px;font-weight:800;text-decoration:none;letter-spacing:.3px}
  .p{background:#f5f5f4;color:#0a0a0a} .s{border:1px solid #1f231d;color:#ecece8}
  footer{margin-top:40px;font-size:12px;color:#5c5c56}
  a.back{position:absolute;top:16px;left:16px;display:grid;place-items:center;width:44px;height:44px;padding:0;border:1px solid #1f231d;border-radius:12px;color:#ecece8}
  a.back:hover,a.back:focus-visible{background:#11150f}
  a.back svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
</style></head><body>
  <a class="back" href="/app" aria-label="Ir para a tela principal do Pay" title="Ir para a tela principal do Pay"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></a>
  <img src="/logo-mark.png" alt="Dona Maria Pay">
  <h1>Pix, boleto e carnê por API</h1>
  <p>Crie a cobrança, envie o link e receba o aviso quando o pagamento entrar. Taxa só quando o pagamento é confirmado.</p>
  <div class="fees"><div class="fee"><small>Pix</small><b>${fees.pix}</b></div><div class="fee"><small>Boleto</small><b>${fees.boleto}</b></div></div>
  <div class="cta"><a class="p" href="/docs">Ver documentação</a><a class="s" href="/docs#inicio">Começar em 3 linhas</a></div>
  <footer>Dona Maria Pay · ${BRAND.company} · <a href="/app/privacidade" style="color:inherit">Privacidade</a></footer>
</body></html>`;
}
