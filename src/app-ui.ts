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

export const appManifest = () => ({
  id: '/app',
  name: BRAND.name, short_name: BRAND.name, lang: 'pt-BR',
  description: 'Vendas, cobranças Pix e boleto, links de pagamento e integração.',
  start_url: '/app', scope: '/app', display: 'standalone', orientation: 'portrait',
  background_color: '#030602', theme_color: '#030602',
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});
