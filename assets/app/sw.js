// Dona Maria Pay · service worker do app. Guarda só a casca (página, estilo, script e ícones) para abrir rápido
// e sem rede. Nada de /app/api passa por aqui: dados e sessão sempre vêm da rede.
const CACHE = 'mariapay-app-{{V}}';
const SHELL = ['/app', '/app/app.css?v={{V}}', '/app/app.js?v={{V}}', '/app/manifest.webmanifest', '/app/icons/icon-192.png', '/app/icons/favicon.png', '/app/icons/badge-256.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('mariapay-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/app/api')) return;
  // /app/auth/* (Entrar com Google/GitMoon) sempre direto na rede, sem guardar nada
  if (url.pathname.startsWith('/app/auth/')) return;
  if (req.mode === 'navigate') {
    if (url.pathname !== '/app') return;
    // rede primeiro (versão nova do app); a casca guardada só entra sem internet
    e.respondWith(fetch(req).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put('/app', copy)); return r; }).catch(() => caches.match('/app')));
    return;
  }
  if (SHELL.includes(url.pathname + url.search)) e.respondWith(caches.match(req).then(r => r || fetch(req)));
});
