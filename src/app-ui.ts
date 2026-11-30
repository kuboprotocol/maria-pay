// Arquivos do app do lojista (assets/app). Lidos uma vez; a versão (hash do conteúdo) entra na URL do CSS/JS
// e no nome do cache do service worker, então cada deploy troca a casca guardada no aparelho.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND } from './brand.js';

let files: { html: string; css: string; js: string; sw: string } | null = null;
function load() {
  if (files) return files;
  const read = (f: string) => readFileSync(join(process.cwd(), 'assets', 'app', f), 'utf8');
  const raw = { html: read('index.html'), css: read('app.css'), js: read('app.js'), sw: read('sw.js') };
  const v = createHash('sha256').update(raw.html + raw.css + raw.js + raw.sw).digest('hex').slice(0, 10);
  files = { html: raw.html.replaceAll('{{V}}', v), css: raw.css, js: raw.js, sw: raw.sw.replaceAll('{{V}}', v) };
  return files;
}

export const appHtml = () => load().html;
export const appCss = () => load().css;
export const appJs = () => load().js;
export const serviceWorker = () => load().sw;

// Ícones do app (assets/app/icons): o retrato da Dona Maria, copiado do app Dona Maria. Ficam separados dos
// ícones de /docs, /pay e da página inicial, que continuam com a marca Dona Maria Pay de antes.
const ICONS = ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png', 'favicon.png'];
const iconCache = new Map<string, Uint8Array<ArrayBuffer>>();
export const appIconNames = ICONS;
export function appIcon(name: string): Uint8Array<ArrayBuffer> | null {
  if (!ICONS.includes(name)) return null;
  let b = iconCache.get(name);
  if (!b) {
    const buf = readFileSync(join(process.cwd(), 'assets', 'app', 'icons', name));
    b = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    iconCache.set(name, b);
  }
  return b;
}

export const appManifest = () => ({
  id: '/app',
  name: BRAND.name, short_name: BRAND.name, lang: 'pt-BR',
  description: 'Vendas, cobranças Pix e boleto, links de pagamento e integração.',
  start_url: '/app', scope: '/app', display: 'standalone', orientation: 'portrait',
  background_color: '#F7F1E8', theme_color: '#F7F1E8',
  icons: [
    { src: '/app/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/app/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/app/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});
