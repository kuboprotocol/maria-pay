// Dona Maria Pay · app do lojista. Sem dependências: fala com /app/api por cookie de sessão.
(() => {
  'use strict';
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const brl = c => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const TZ = { timeZone: 'America/Sao_Paulo' };
  const fmtDate = iso => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return d.toLocaleString('pt-BR', { ...TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).replace('.', '');
  };
  const fmtDay = d => d ? new Date(`${d}T12:00:00-03:00`).toLocaleDateString('pt-BR', TZ) : '';
  const digits = s => String(s || '').replace(/\D/g, '');
  const fmtTaxId = s => {
    const d = digits(s);
    if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
    return d.slice(0, 14).replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d{1,2})$/, '$1-$2');
  };
  const STATUS = { PENDING: 'Aguardando', PAID: 'Pago', EXPIRED: 'Expirada', CANCELLED: 'Cancelada', REFUNDED: 'Reembolsada' };
  const pill = st => `<span class="pill st-${esc(st)}">${esc(STATUS[st] || st)}</span>`;
  const ICON = {
    back: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/></svg>',
    share: '<svg viewBox="0 0 24 24"><path d="M12 15V4M8 8l4-4 4 4"/><path d="M5 12v6.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V12"/></svg>',
  };

  let me = null;
  let csrf = '';
  let pollTimer = null;

  // ---------- API ----------
  async function api(method, path, body) {
    const res = await fetch(`/app/api${path}`, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => null);
    if (!res) throw new Error('Sem conexão. Confira a internet e tente de novo.');
    const j = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.startsWith('/login') && !path.startsWith('/signup')) { showAuth('login'); throw new Error(j.error || 'Sessão encerrada.'); }
    if (!res.ok || j.error) throw new Error(j.error || 'Algo deu errado. Tente de novo.');
    return j.data;
  }

  // ---------- UI básica ----------
  let toastT;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2200);
  }
  async function copy(text, label = 'Copiado') {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    }
    toast(label);
  }
  async function share(url, title) {
    if (navigator.share) { try { await navigator.share({ title, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    copy(url, 'Link copiado');
  }
  function openSheet(title, html, onMount) {
    $('#sheet-title').textContent = title;
    $('#sheet-body').innerHTML = html;
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    onMount && onMount($('#sheet-body'));
    const first = $('#sheet-body input:not([type=hidden]):not([type=checkbox])');
    if (first && matchMedia('(min-width:640px)').matches) setTimeout(() => first.focus(), 50);
  }
  function closeSheet() { $('#sheet').hidden = true; $('#sheet-body').innerHTML = ''; document.body.style.overflow = ''; }
  $('#sheet').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeSheet(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

  /** envia um formulário com o botão em espera e o erro dentro do próprio formulário */
  function bindForm(form, handler) {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = $('button[type=submit]', form), err = $('.form-error', form);
      if (err) err.textContent = '';
      const label = btn.textContent; btn.disabled = true; btn.textContent = 'Aguarde…';
      try { await handler(Object.fromEntries(new FormData(form)), form); }
      catch (x) { if (err && err.isConnected) err.textContent = x.message; else toast(x.message); }
      finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = label; } }
    });
  }

  // máscaras: valor em reais e CPF/CNPJ
  document.addEventListener('input', e => {
    const el = e.target;
    if (el.dataset.mask === 'money') {
      const d = digits(el.value).replace(/^0+/, '').slice(0, 10);
      el.value = d ? brl(Number(d)) : '';
    } else if (el.dataset.mask === 'taxid') {
      el.value = fmtTaxId(el.value);
    }
  });
  const cents = v => Number(digits(v) || 0);

  // ---------- Entrar / cadastro ----------
  function showAuth(which) {
    stopPoll(); stopNews(); closeSheet();
    me = null; csrf = '';
    $('#boot').hidden = true; $('#shell').hidden = true; $('#auth').hidden = false;
    const signup = which === 'signup';
    $('#login-form').hidden = signup; $('#signup-form').hidden = !signup;
    $('#auth-title').textContent = signup ? 'Criar sua conta' : 'Entrar na Dona Maria Pay';
    $('#auth-sub').textContent = signup ? 'Leva um minuto. Você começa no modo de teste.' : 'Acompanhe suas vendas e crie cobranças de onde estiver.';
    $$('.form-error', $('#auth')).forEach(x => (x.textContent = ''));
    $$('.oauth-fine').forEach(x => (x.hidden = !signup || $('#oauth-box').hidden));
    loadProviders();
  }
  $$('[data-auth]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); showAuth(a.dataset.auth); }));

  // ---------- Entrar com Google / GitMoon ----------
  const OAUTH_MSG = {
    indisponivel: 'Esta forma de entrada ainda não está disponível.',
    cancelado: 'Entrada cancelada.',
    expirado: 'A tentativa de entrada expirou. Tente de novo.',
    email_nao_verificado: 'Esse e-mail ainda não foi confirmado no provedor. Confirme o e-mail lá ou entre com e-mail e senha.',
    email_em_uso: 'Já existe uma conta com este e-mail. Entre com e-mail e senha (ou Google) e conecte o GitMoon em Conta.',
    ja_ligado: 'Essa conta já está ligada a outra loja da Dona Maria Pay.',
    falhou: 'Não foi possível concluir a entrada. Tente de novo.',
    atualize: 'Atualize o app Dona Maria Pay para entrar com Google ou GitMoon.',
  };
  const oauthMsg = code => OAUTH_MSG[code] || OAUTH_MSG.falhou;
  // App Android (Capacitor): o Google não aceita login dentro de WebView, então o login abre no navegador do
  // sistema (Custom Tabs) e volta pelo esquema com.vertal.mariapay:// com um código de uso único.
  const Cap = window.Capacitor;
  const native = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  const plugin = name => { try { return (Cap.Plugins && Cap.Plugins[name]) || (Cap.registerPlugin && Cap.registerPlugin(name)) || null; } catch { return null; } };
  let providers = null;
  async function loadProviders() {
    if (!providers) {
      try { providers = await api('GET', '/oauth/providers'); } catch { providers = []; }
    }
    const ids = providers.map(p => p.id);
    $$('[data-oauth]').forEach(b => (b.hidden = !ids.includes(b.dataset.oauth)));
    $('#oauth-box').hidden = !ids.length;
    $$('.oauth-fine').forEach(x => (x.hidden = $('#signup-form').hidden || !ids.length));
  }
  const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  async function startOAuth(provider, link) {
    const q = link ? '?link=1' : '';
    if (!native) { location.href = `/app/auth/${encodeURIComponent(provider)}/start${q}`; return; }
    const Browser = plugin('Browser');
    if (!Browser || !crypto.subtle) throw new Error(oauthMsg('atualize'));
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    localStorage.setItem('mp_oauth_verifier', verifier);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const url = `${location.origin}/app/auth/${encodeURIComponent(provider)}/start?platform=android&cc=${challenge}`;
    try { await Browser.open({ url, presentationStyle: 'popover' }); }
    catch { throw new Error(oauthMsg('atualize')); }
  }
  $$('[data-oauth]').forEach(b => b.addEventListener('click', async () => {
    const e = $('#oauth-error'); e.textContent = '';
    b.disabled = true;
    try { await startOAuth(b.dataset.oauth); } catch (x) { e.textContent = x.message; }
    finally { setTimeout(() => (b.disabled = false), native ? 300 : 4000); }
  }));
  async function finishNative(rawUrl) {
    let u; try { u = new URL(rawUrl); } catch { return; }
    if (u.protocol !== 'com.vertal.mariapay:') return;
    const Browser = plugin('Browser');
    if (Browser) Browser.close().catch(() => {});
    const code = u.searchParams.get('code'), erro = u.searchParams.get('erro');
    const verifier = localStorage.getItem('mp_oauth_verifier');
    localStorage.removeItem('mp_oauth_verifier');
    if (erro || !code || !verifier) { showAuth('login'); $('#oauth-error').textContent = oauthMsg(erro || 'expirado'); return; }
    try {
      const r = await api('POST', '/oauth/handoff', { code, verifier });
      csrf = r.csrf; location.hash = '#/inicio'; await start();
    } catch (x) { showAuth('login'); $('#oauth-error').textContent = x.message; }
  }
  if (native) {
    const App = plugin('App');
    if (App) {
      App.addListener('appUrlOpen', ev => finishNative(ev && ev.url));
      App.getLaunchUrl().then(r => r && r.url && finishNative(r.url)).catch(() => {});
    }
  }
  // erro devolvido pelo callback na web (/app?erro=...)
  const erroParam = new URLSearchParams(location.search).get('erro');
  if (erroParam) history.replaceState(null, '', '/app' + location.hash);
  bindForm($('#login-form'), async v => {
    const r = await api('POST', '/login', { email: v.email, password: v.password });
    csrf = r.csrf; $('#login-form').reset(); await start();
  });
  bindForm($('#signup-form'), async v => {
    const r = await api('POST', '/signup', { name: v.name, email: v.email, password: v.password, taxId: v.taxId });
    csrf = r.csrf; $('#signup-form').reset(); location.hash = '#/inicio'; await start();
  });

  async function start() {
    try { me = await api('GET', '/me'); } catch { if ($('#auth').hidden) showAuth('login'); return; }
    csrf = me.csrf;
    paintHeader();
    $('#boot').hidden = true; $('#auth').hidden = true; $('#shell').hidden = false;
    startNews();
    route();
  }
  function paintHeader() {
    $('#store-name').textContent = me.merchant.name;
    const many = !!(me.account && me.account.caixinhas > 1);
    $('#cx-switch').classList.toggle('solo', !many);
    $('#cx-switch').title = many ? 'Trocar de caixinha' : 'Caixinhas';
  }
  $('#cx-switch').addEventListener('click', () => { if (me) pickCaixinha(); });

  // ---------- Rotas ----------
  const view = () => $('#view');
  function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
  function route() {
    if (!me) return;
    stopPoll();
    const [, tab = 'inicio', id] = (location.hash || '#/inicio').split('/');
    $$('.side a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
    const screens = { inicio: home, caixinhas: id ? caixinhaStatement : caixinhas, cobrancas: id ? chargeDetail : charges, links, integracao: integration, conta: account };
    (screens[tab] || home)(id && decodeURIComponent(id));
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  const loading = () => { view().innerHTML = '<div class="skeleton"></div>'; };
  const failed = msg => {
    view().innerHTML = `<div class="card empty"><b>Não deu para carregar</b>${esc(msg)}<div class="actions" style="justify-content:center"><button class="btn small" data-retry style="flex:none">Tentar de novo</button></div></div>`;
    $('[data-retry]').onclick = route;
  };

  // ---------- Início ----------
  async function home() {
    loading();
    let bal, list;
    try { [bal, list] = await Promise.all([api('GET', '/balance'), api('GET', '/charges')]); } catch (e) { return failed(e.message); }
    view().innerHTML = `
      <div class="page-head"><div><h2 class="page">Início</h2><p>${me.account && me.account.caixinhas > 1 ? `Caixinha <b>${esc(me.merchant.name)}</b>, no modo de teste. <a href="#/caixinhas">Ver todas</a>` : 'Resumo das suas vendas no modo de teste.'}</p></div></div>
      <div class="card balance">
        <div class="label">Saldo líquido</div>
        <div class="big">${brl(bal.net)}</div>
        <div class="muted" style="font-size:13px">${bal.paidCount} ${bal.paidCount === 1 ? 'venda paga' : 'vendas pagas'}${bal.refundedCount ? ` · ${bal.refundedCount} ${bal.refundedCount === 1 ? 'reembolso' : 'reembolsos'}` : ''}</div>
      </div>
      <div class="stats">
        <div class="stat"><span>Bruto</span><b>${brl(bal.gross)}</b></div>
        <div class="stat"><span>Taxas</span><b>${brl(bal.fees)}</b></div>
        <div class="stat"><span>Pendentes</span><b>${brl(bal.pendingAmount)}</b><small>${bal.pendingCount} ${bal.pendingCount === 1 ? 'cobrança' : 'cobranças'}</small></div>
      </div>
      ${bal.refunded ? `<p class="fine">Reembolsado: ${brl(bal.refunded)}, já descontado do saldo.</p>` : ''}
      <div class="actions">
        <button class="btn primary" data-new-charge>Nova cobrança</button>
        <button class="btn" data-new-link>Novo link</button>
      </div>
      <h3 class="sec">Últimas cobranças</h3>
      ${chargeList(list.slice(0, 6), 'Nenhuma cobrança ainda', 'Crie a primeira e envie para o seu cliente.')}
      ${list.length > 6 ? '<div class="actions"><a class="btn small" href="#/cobrancas" style="flex:none">Ver todas</a></div>' : ''}`;
    $('[data-new-charge]').onclick = newCharge;
    $('[data-new-link]').onclick = newLink;
    bindChargeRows();
  }

  // ---------- Caixinhas ----------
  // Uma conta pode ter até 10 caixinhas, uma por negócio. Cada uma tem saldo, cobranças, links, chaves e webhooks próprios.
  const initial = n => esc((String(n || '?').trim()[0] || '?').toUpperCase());
  const cxDot = c => `<span class="cx-dot">${c.logoUrl ? `<img src="${esc(c.logoUrl)}" alt="" referrerpolicy="no-referrer">` : initial(c.name)}</span>`;

  async function openCaixinha(id, name) {
    await api('POST', `/caixinhas/${encodeURIComponent(id)}/open`);
    me = await api('GET', '/me'); csrf = me.csrf; paintHeader();
    closeSheet(); toast(`Caixinha ${name || me.merchant.name} aberta`);
    if (location.hash === '#/inicio') route(); else location.hash = '#/inicio';
  }

  async function pickCaixinha() {
    let d;
    try { d = await api('GET', '/caixinhas'); } catch (e) { return toast(e.message); }
    openSheet('Suas caixinhas', `
      <p class="muted">Cada caixinha separa o dinheiro de um negócio. A caixinha aberta é onde você vê e cria cobranças.</p>
      <div class="list">${d.caixinhas.map(c => `
        <button class="item" data-pick="${esc(c.id)}" data-name="${esc(c.name)}">
          ${cxDot(c)}
          <span class="grow"><span class="t">${esc(c.name)}</span><span class="s">${c.open ? '<span class="cx-open">Aberta agora</span>' : 'Toque para abrir'}</span></span>
          <span class="amt">${brl(c.balance.net)}</span>
        </button>`).join('')}</div>
      <div class="actions"><a class="btn" href="#/caixinhas" data-close>Ver todas</a>${d.canCreate ? '<button class="btn primary" data-new-cx>Nova caixinha</button>' : ''}</div>`, b => {
      $$('[data-pick]', b).forEach(x => (x.onclick = () => {
        if (x.dataset.pick === me.merchant.id) return closeSheet();
        openCaixinha(x.dataset.pick, x.dataset.name).catch(e => toast(e.message));
      }));
      const n = $('[data-new-cx]', b); if (n) n.onclick = newCaixinha;
    });
  }

  async function caixinhas() {
    loading();
    let d;
    try { d = await api('GET', '/caixinhas'); } catch (e) { return failed(e.message); }
    const many = d.caixinhas.length > 1;
    view().innerHTML = `
      <div class="page-head"><div><h2 class="page">Caixinhas</h2><p>Separe o dinheiro de cada negócio. Cada caixinha tem o próprio saldo, cobranças e chaves.</p></div>
        ${d.canCreate ? '<button class="btn primary small" data-new-cx>Nova</button>' : ''}</div>
      <div class="card balance">
        <div class="label">${many ? `Total em ${d.caixinhas.length} caixinhas` : 'Saldo'}</div>
        <div class="big">${brl(d.total.net)}</div>
        <div class="muted" style="font-size:13px">${d.total.pendingAmount ? `${brl(d.total.pendingAmount)} aguardando pagamento` : 'Nada aguardando pagamento'}</div>
      </div>
      <div class="list">${d.caixinhas.map(c => `
        <div class="item">
          ${cxDot(c)}
          <span class="grow"><span class="t">${esc(c.name)}</span>
            <span class="s">${c.open ? '<span class="cx-open">Aberta agora</span> · ' : ''}${c.balance.paidCount} ${c.balance.paidCount === 1 ? 'venda paga' : 'vendas pagas'}${c.balance.pendingAmount ? ' · ' + brl(c.balance.pendingAmount) + ' aguardando' : ''}</span></span>
          <span class="amt">${brl(c.balance.net)}</span>
        </div>
        <div class="actions" style="margin:0 0 6px;padding:0 4px 10px">
          <a class="btn small" href="#/caixinhas/${encodeURIComponent(c.id)}">Extrato</a>
          ${c.open ? '' : `<button class="btn small" data-open="${esc(c.id)}" data-name="${esc(c.name)}">Abrir</button>`}
          <button class="btn small" data-rename="${esc(c.id)}" data-name="${esc(c.name)}">Renomear</button>
        </div>`).join('')}</div>
      ${many ? '<div class="actions"><button class="btn" data-move>Mover dinheiro entre caixinhas</button></div>' : ''}
      <p class="fine">${d.caixinhas.length} de ${d.limit} caixinhas.${d.canCreate ? '' : ' Você chegou ao limite.'} O dinheiro que entra numa cobrança vai para a caixinha em que ela foi criada (pelo app ou pela chave de API daquela caixinha).</p>`;
    $$('[data-new-cx]').forEach(x => (x.onclick = newCaixinha));
    $$('[data-open]').forEach(x => (x.onclick = () => openCaixinha(x.dataset.open, x.dataset.name).catch(e => toast(e.message))));
    $$('[data-rename]').forEach(x => (x.onclick = () => renameCaixinha(x.dataset.rename, x.dataset.name)));
    const mv = $('[data-move]'); if (mv) mv.onclick = () => moveMoney(d);
  }

  function newCaixinha() {
    openSheet('Nova caixinha', `
      <form id="cx-form" novalidate>
        <label>Nome da caixinha<input name="name" maxlength="60" required placeholder="Ex.: Splittpeças"></label>
        <p class="form-error" role="alert"></p>
        <button class="btn primary block" type="submit">Criar caixinha</button>
        <p class="fine">Ela começa com saldo zero e as próprias chaves e webhooks. Até ${me.account ? me.account.limit : 10} caixinhas por conta.</p>
      </form>`, b => bindForm($('#cx-form', b), async v => {
      const r = await api('POST', '/caixinhas', { name: v.name });
      me = await api('GET', '/me'); csrf = me.csrf; paintHeader();
      closeSheet(); toast(`Caixinha ${r.name} criada`);
      if (location.hash === '#/caixinhas') caixinhas(); else location.hash = '#/caixinhas';
    }));
  }

  function renameCaixinha(id, name) {
    openSheet('Renomear caixinha', `
      <form id="cx-rename" novalidate>
        <label>Nome<input name="name" maxlength="60" required value="${esc(name)}"></label>
        <p class="form-error" role="alert"></p>
        <button class="btn primary block" type="submit">Salvar</button>
      </form>`, b => bindForm($('#cx-rename', b), async v => {
      const r = await api('POST', `/caixinhas/${encodeURIComponent(id)}/rename`, { name: v.name });
      if (id === me.merchant.id) { me.merchant.name = r.name; paintHeader(); }
      closeSheet(); toast('Nome salvo');
      if (location.hash.startsWith('#/caixinhas')) route();
    }));
  }

  function moveMoney(d) {
    const opts = sel => d.caixinhas.map(c => `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)} · ${brl(c.balance.net)}</option>`).join('');
    const other = (d.caixinhas.find(c => c.id !== d.current) || d.caixinhas[1]).id;
    openSheet('Mover dinheiro', `
      <form id="mv-form" novalidate>
        <label>Sai da caixinha<select name="from">${opts(d.current)}</select></label>
        <label>Vai para a caixinha<select name="to">${opts(other)}</select></label>
        <label>Valor<input name="amount" inputmode="numeric" data-mask="money" placeholder="R$ 0,00" required autocomplete="off"></label>
        <label>Observação (opcional)<input name="note" maxlength="140" placeholder="Ex.: acerto de outubro"></label>
        <p class="form-error" role="alert"></p>
        <button class="btn primary block" type="submit">Mover</button>
        <p class="fine">Só muda o controle entre as suas caixinhas: o dinheiro continua na mesma conta. Fica registrado no extrato das duas.</p>
      </form>`, b => bindForm($('#mv-form', b), async v => {
      const amount = cents(v.amount);
      if (!amount) throw new Error('Informe o valor.');
      if (v.from === v.to) throw new Error('Escolha duas caixinhas diferentes.');
      const r = await api('POST', '/caixinhas/transfer', { from: v.from, to: v.to, amount, note: v.note || undefined });
      closeSheet(); toast(`${brl(r.amount)} movidos para ${r.to.name}`);
      if (location.hash.startsWith('#/caixinhas')) route();
    }));
  }

  async function caixinhaStatement(id) {
    loading();
    let d;
    try { d = await api('GET', `/caixinhas/${encodeURIComponent(id)}/statement`); } catch (e) { return failed(e.message); }
    const b = d.balance;
    view().innerHTML = `
      <a class="back" href="#/caixinhas">${ICON.back}Caixinhas</a>
      <div class="card balance">
        <div class="label">Saldo da caixinha ${esc(d.caixinha.name)}</div>
        <div class="big">${brl(b.net)}</div>
        <div class="muted" style="font-size:13px">Entrou ${brl(b.gross)} · taxas ${brl(b.fees)}${b.refunded ? ' · devolvido ' + brl(b.refunded) : ''}${b.transfersIn ? ' · veio de outras caixinhas ' + brl(b.transfersIn) : ''}${b.transfersOut ? ' · foi para outras caixinhas ' + brl(b.transfersOut) : ''}</div>
      </div>
      ${d.caixinha.open ? '' : `<div class="actions"><button class="btn" data-open>Abrir esta caixinha</button></div>`}
      <h3 class="sec">Extrato</h3>
      ${d.entries.length ? `<div class="list">${d.entries.map(e => `
        <${e.chargeId ? `button class="item" data-charge="${esc(e.chargeId)}"` : 'div class="item"'}>
          <span class="grow"><span class="t">${esc(e.title)}</span>
            <span class="s">${fmtDate(e.at)}${e.type === 'entrada' && e.fee ? ' · taxa ' + brl(e.fee) : ''}${e.note ? ' · ' + esc(e.note) : ''}</span></span>
          <span class="amt ${e.net < 0 ? 'neg' : 'pos'}">${e.net < 0 ? '−' : '+'} ${brl(Math.abs(e.net))}</span>
        </${e.chargeId ? 'button' : 'div'}>`).join('')}</div>`
        : '<div class="list"><div class="empty"><b>Nada por aqui ainda</b>Quando um pagamento entrar nesta caixinha, ele aparece aqui.</div></div>'}
      <p class="fine">Mostra o que já foi pago, reembolsado ou movido. Cobranças que aguardam pagamento ficam em Cobranças.</p>`;
    const o = $('[data-open]'); if (o) o.onclick = () => openCaixinha(d.caixinha.id, d.caixinha.name).catch(e => toast(e.message));
    $$('[data-charge]').forEach(x => (x.onclick = async () => {
      // a cobrança é da caixinha deste extrato: abre a caixinha antes, se precisar
      try {
        if (!d.caixinha.open) { await api('POST', `/caixinhas/${encodeURIComponent(d.caixinha.id)}/open`); me = await api('GET', '/me'); csrf = me.csrf; paintHeader(); }
        location.hash = `#/cobrancas/${encodeURIComponent(x.dataset.charge)}`;
      } catch (e) { toast(e.message); }
    }));
  }

  // Avisos: "Entrou R$ X na caixinha Y" (qualquer caixinha da conta), enquanto o app está aberto
  let newsTimer = null, newsSince = null;
  const shown = new Set();
  function stopNews() { if (newsTimer) { clearInterval(newsTimer); newsTimer = null; } newsSince = null; }
  async function checkNews() {
    if (!me) return;
    try {
      const r = await api('GET', `/caixinhas/news${newsSince ? '?since=' + encodeURIComponent(newsSince) : ''}`);
      newsSince = r.now;
      for (const it of r.items) {
        if (shown.has(it.chargeId)) continue;
        shown.add(it.chargeId);
        toast(it.text);
        if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          try { new Notification('Dona Maria Pay', { body: it.text, icon: '/app/icons/icon-192.png', tag: it.chargeId }); } catch { /* sem aviso do sistema */ }
        }
      }
    } catch { /* tenta de novo no próximo ciclo */ }
  }
  function startNews() { stopNews(); checkNews(); newsTimer = setInterval(checkNews, 20000); }

  // ---------- Cobranças ----------
  let chargeFilter = 'all';
  function chargeList(items, emptyT, emptyS) {
    if (!items.length) return `<div class="list"><div class="empty"><b>${esc(emptyT)}</b>${esc(emptyS)}</div></div>`;
    return `<div class="list">${items.map(c => `
      <button class="item" data-charge="${esc(c.id)}">
        <span class="kind">${c.kind === 'boleto' ? 'BOL' : 'PIX'}</span>
        <span class="grow"><span class="t">${esc(c.description || (c.kind === 'boleto' ? 'Boleto' : 'Cobrança Pix'))}</span>
          <span class="s">${esc(c.customer && c.customer.name ? c.customer.name + ' · ' : '')}${fmtDate(c.createdAt)}</span></span>
        <span class="amt">${brl(c.amount)}<small>${pill(c.status)}</small></span>
      </button>`).join('')}</div>`;
  }
  const bindChargeRows = () => $$('[data-charge]').forEach(b => (b.onclick = () => { location.hash = `#/cobrancas/${encodeURIComponent(b.dataset.charge)}`; }));

  async function charges() {
    loading();
    let list;
    try { list = await api('GET', '/charges'); } catch (e) { return failed(e.message); }
    const render = () => {
      const items = list.filter(c => chargeFilter === 'all' || c.kind === chargeFilter);
      view().innerHTML = `
        <div class="page-head"><div><h2 class="page">Cobranças</h2><p>Pix e boletos, da mais recente para a mais antiga.</p></div>
          <button class="btn primary small" data-new-charge>Nova</button></div>
        <div class="seg" role="tablist">
          ${[['all', 'Todas'], ['pix', 'Pix'], ['boleto', 'Boleto']].map(([k, l]) => `<button role="tab" class="${chargeFilter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}
        </div>
        ${chargeList(items, 'Nada por aqui', chargeFilter === 'boleto' ? 'Nenhum boleto criado ainda.' : 'Crie uma cobrança e envie o link de pagamento.')}`;
      $('[data-new-charge]').onclick = newCharge;
      $$('[data-f]').forEach(b => (b.onclick = () => { chargeFilter = b.dataset.f; render(); }));
      bindChargeRows();
    };
    render();
  }

  function newCharge() {
    const due = new Date(Date.now() + 3 * 864e5).toLocaleDateString('sv-SE', TZ);
    openSheet('Nova cobrança', `
      <form id="charge-form" novalidate>
        <div class="seg" role="tablist" style="display:flex">
          <button type="button" class="on" data-m="PIX" style="flex:1">Pix</button>
          <button type="button" data-m="BOLETO" style="flex:1">Boleto</button>
        </div>
        <input type="hidden" name="method" value="PIX">
        <label>Valor<input name="amount" inputmode="numeric" data-mask="money" placeholder="R$ 0,00" required autocomplete="off"></label>
        <label>Descrição<input name="description" maxlength="140" placeholder="Ex.: Pedido 1042"></label>
        <label data-only="BOLETO" hidden>Vencimento<input name="dueDate" type="date" value="${due}"></label>
        <fieldset>
          <legend data-payer-legend>Quem vai pagar (opcional)</legend>
          <label>Nome<input name="name" maxlength="200" autocomplete="off"></label>
          <div class="row2">
            <label>CPF ou CNPJ<input name="taxId" inputmode="numeric" data-mask="taxid" maxlength="18" autocomplete="off"></label>
            <label>E-mail<input name="email" type="email" inputmode="email" autocomplete="off"></label>
          </div>
        </fieldset>
        <p class="form-error" role="alert"></p>
        <button class="btn primary block" type="submit">Criar cobrança</button>
        <p class="fine">Taxa de ${brl(99)} por Pix pago e ${brl(349)} por boleto pago. Sem pagamento, sem taxa.</p>
      </form>`, body => {
      const form = $('#charge-form', body);
      $$('[data-m]', form).forEach(b => (b.onclick = () => {
        $$('[data-m]', form).forEach(x => x.classList.toggle('on', x === b));
        form.elements.method.value = b.dataset.m;
        const bol = b.dataset.m === 'BOLETO';
        $('[data-only=BOLETO]', form).hidden = !bol;
        $('[data-payer-legend]', form).textContent = bol ? 'Quem vai pagar' : 'Quem vai pagar (opcional)';
      }));
      bindForm(form, async v => {
        const amount = cents(v.amount);
        if (!amount) throw new Error('Informe o valor.');
        const payload = {
          method: v.method, amount, description: v.description || undefined,
          customer: (v.name || v.taxId || v.email) ? { name: v.name || undefined, taxId: digits(v.taxId) || undefined, email: v.email || undefined } : undefined,
          dueDate: v.method === 'BOLETO' ? v.dueDate || undefined : undefined,
        };
        const ch = await api('POST', '/charges', payload);
        closeSheet(); toast('Cobrança criada');
        location.hash = `#/cobrancas/${encodeURIComponent(ch.id)}`;
      });
    });
  }

  async function chargeDetail(id) {
    loading();
    let c;
    try { c = await api('GET', `/charges/${encodeURIComponent(id)}`); } catch (e) { return failed(e.message); }
    const render = () => {
      const pending = c.status === 'PENDING';
      const b = c.boleto;
      view().innerHTML = `
        <a class="back" href="#/cobrancas">${ICON.back}Cobranças</a>
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
            <span class="muted" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.kind === 'boleto' ? 'Boleto' : 'Pix'}${c.description ? ' · ' + esc(c.description) : ''}</span>${pill(c.status)}
          </div>
          <div class="detail-amt">${brl(c.amount)}</div>
          ${pending && c.brCodeBase64 ? `<div class="qr"><img src="${esc(c.brCodeBase64)}" alt="QR Code Pix"></div>` : ''}
          ${pending && c.brCode ? `<div class="muted" style="font-size:13px;margin-top:10px">Pix copia e cola</div>
            <div class="copybox"><span class="mono">${esc(c.brCode)}</span><button class="btn small" data-copy="${esc(c.brCode)}" data-label="Código Pix copiado">${ICON.copy}Copiar</button></div>` : ''}
          ${pending && b && b.digitableLine ? `<div class="muted" style="font-size:13px;margin-top:14px">Linha digitável</div>
            <div class="copybox"><span class="mono">${esc(b.digitableLine)}</span><button class="btn small" data-copy="${esc(digits(b.digitableLine))}" data-label="Linha digitável copiada">${ICON.copy}Copiar</button></div>` : ''}
          ${pending ? `<div class="actions">
            <button class="btn primary" data-share>${ICON.share}Enviar link de pagamento</button>
            <button class="btn" data-copy="${esc(c.paymentUrl)}" data-label="Link copiado">${ICON.copy}Copiar link</button></div>` : ''}
        </div>
        <h3 class="sec">Detalhes</h3>
        <div class="card"><dl class="kv">
          <dt>Valor</dt><dd>${brl(c.amount)}</dd>
          <dt>Taxa</dt><dd>${c.status === 'PAID' || c.status === 'REFUNDED' ? brl(c.fee) : `${brl(c.fee)} se for paga`}</dd>
          <dt>Você recebe</dt><dd>${brl(c.netAmount)}</dd>
          ${c.customer && c.customer.name ? `<dt>Pagador</dt><dd>${esc(c.customer.name)}${c.customer.taxId ? '<br><span class="muted">' + esc(fmtTaxId(c.customer.taxId)) + '</span>' : ''}</dd>` : ''}
          ${b && b.dueDate ? `<dt>Vencimento</dt><dd>${fmtDay(b.dueDate)}</dd>` : ''}
          <dt>Criada em</dt><dd>${fmtDate(c.createdAt)}</dd>
          ${c.paidAt ? `<dt>Paga em</dt><dd>${fmtDate(c.paidAt)}</dd>` : pending && c.kind === 'pix' ? `<dt>Vale até</dt><dd>${fmtDate(c.expiresAt)}</dd>` : ''}
          <dt>ID</dt><dd class="mono">${esc(c.id)}</dd>
        </dl></div>
        <div class="actions">
          ${pending && c.devMode ? '<button class="btn" data-act="simulate-payment">Simular pagamento</button>' : ''}
          ${pending ? '<button class="btn danger" data-act="cancel">Cancelar cobrança</button>' : ''}
          ${c.status === 'PAID' ? '<button class="btn danger" data-act="refund">Reembolsar</button>' : ''}
        </div>
        ${pending && c.devMode ? '<p class="fine">No modo de teste ninguém paga de verdade. Use "Simular pagamento" para ver o fluxo completo, inclusive o webhook.</p>' : ''}`;
      $$('[data-copy]').forEach(x => (x.onclick = () => copy(x.dataset.copy, x.dataset.label || 'Copiado')));
      const sh = $('[data-share]'); if (sh) sh.onclick = () => share(c.paymentUrl, c.description || 'Pagamento');
      $$('[data-act]').forEach(x => (x.onclick = async () => {
        const act = x.dataset.act;
        const ask = { cancel: 'Cancelar esta cobrança? O link de pagamento deixa de funcionar.', refund: `Devolver ${brl(c.amount)} ao cliente? A taxa da venda não volta.` }[act];
        if (ask && !confirm(ask)) return;
        x.disabled = true;
        try {
          if (act === 'refund') { await api('POST', `/charges/${encodeURIComponent(c.id)}/refund`); c = await api('GET', `/charges/${encodeURIComponent(c.id)}`); }
          else c = await api('POST', `/charges/${encodeURIComponent(c.id)}/${act}`);
          stopPoll();
          toast({ cancel: 'Cobrança cancelada', 'simulate-payment': 'Pagamento simulado', refund: 'Reembolso feito' }[act]);
          render();
        } catch (e) { toast(e.message); x.disabled = false; }
      }));
    };
    render();
    if (c.status === 'PENDING') {
      pollTimer = setInterval(async () => {
        if (document.hidden || !location.hash.includes(c.id)) return;
        try {
          const n = await api('GET', `/charges/${encodeURIComponent(c.id)}`);
          if (n.status !== c.status) { c = n; render(); if (n.status === 'PAID') toast('Pagamento recebido'); if (n.status !== 'PENDING') stopPoll(); }
        } catch { /* tenta de novo no próximo ciclo */ }
      }, 5000);
    }
  }

  // ---------- Links de pagamento ----------
  async function links() {
    loading();
    let list;
    try { list = await api('GET', '/links'); } catch (e) { return failed(e.message); }
    view().innerHTML = `
      <div class="page-head"><div><h2 class="page">Links de pagamento</h2><p>Um endereço fixo que aceita vários pagamentos. Bom para redes sociais e WhatsApp.</p></div>
        <button class="btn primary small" data-new-link>Novo</button></div>
      ${list.length ? `<div class="list">${list.map(l => `
        <div class="item">
          <span class="grow"><span class="t">${esc(l.name)}</span>
            <span class="s">${brl(l.amount)} · ${l.methods.includes('BOLETO') ? 'Pix ou boleto' : 'Pix'} · ${fmtDate(l.createdAt)}</span></span>
          <button class="icon-btn" title="Copiar link" aria-label="Copiar link" data-copy="${esc(l.url)}">${ICON.copy}</button>
          <button class="icon-btn" title="Enviar" aria-label="Enviar" data-share="${esc(l.url)}" data-name="${esc(l.name)}">${ICON.share}</button>
        </div>`).join('')}</div>`
        : '<div class="list"><div class="empty"><b>Nenhum link ainda</b>Crie um link com nome e valor e compartilhe onde quiser.</div></div>'}`;
    $('[data-new-link]').onclick = newLink;
    $$('[data-copy]').forEach(x => (x.onclick = () => copy(x.dataset.copy, 'Link copiado')));
    $$('[data-share]').forEach(x => (x.onclick = () => share(x.dataset.share, x.dataset.name)));
  }

  function newLink() {
    openSheet('Novo link de pagamento', `
      <form id="link-form" novalidate>
        <label>Nome do produto ou serviço<input name="name" maxlength="200" required placeholder="Ex.: Bolo de cenoura inteiro"></label>
        <label>Valor<input name="amount" inputmode="numeric" data-mask="money" placeholder="R$ 0,00" required autocomplete="off"></label>
        <label class="check"><input type="checkbox" name="boleto"><span>Aceitar boleto também<small>O cliente escolhe entre Pix e boleto. Boleto a partir de R$ 3,00.</small></span></label>
        <p class="form-error" role="alert"></p>
        <button class="btn primary block" type="submit">Criar link</button>
      </form>`, body => bindForm($('#link-form', body), async v => {
      const amount = cents(v.amount);
      if (!amount) throw new Error('Informe o valor.');
      const l = await api('POST', '/links', { name: v.name, amount, boleto: !!v.boleto });
      openSheet('Link criado', `
        <p class="muted">Envie este endereço para seus clientes. Cada pagamento aparece em Cobranças.</p>
        <div class="copybox"><span class="mono">${esc(l.url)}</span></div>
        <div class="actions"><button class="btn primary" data-share>${ICON.share}Enviar</button><button class="btn" data-copy>${ICON.copy}Copiar</button></div>`, b2 => {
        $('[data-share]', b2).onclick = () => share(l.url, l.name);
        $('[data-copy]', b2).onclick = () => copy(l.url, 'Link copiado');
      });
      if (location.hash.startsWith('#/links')) links();
    }));
  }

  // ---------- Integração: chaves e webhooks ----------
  let integTab = 'chaves';
  async function integration() {
    view().innerHTML = `
      <div class="page-head"><div><h2 class="page">Integração</h2><p>Para conectar seu site ou sistema. <a href="/docs" target="_blank" rel="noopener">Ver documentação</a></p></div></div>
      <div class="seg" role="tablist">
        <button role="tab" data-t="chaves" class="${integTab === 'chaves' ? 'on' : ''}">Chaves de API</button>
        <button role="tab" data-t="webhooks" class="${integTab === 'webhooks' ? 'on' : ''}">Webhooks</button>
      </div>
      <div id="integ"><div class="skeleton"></div></div>`;
    $$('[data-t]').forEach(b => (b.onclick = () => { integTab = b.dataset.t; integration(); }));
    try { integTab === 'chaves' ? await keys() : await webhooks(); }
    catch (e) { const el = $('#integ'); if (el) el.innerHTML = `<div class="card empty"><b>Não deu para carregar</b>${esc(e.message)}</div>`; }
  }

  async function keys() {
    const list = await api('GET', '/keys');
    const active = list.filter(k => !k.revokedAt), revoked = list.filter(k => k.revokedAt);
    const row = k => `
      <div class="item">
        <span class="grow"><span class="t">${esc(k.label || (k.mode === 'live' ? 'Chave de produção' : 'Chave de teste'))}</span>
          <span class="s mono">${esc(k.prefix)}…</span>
          <span class="s">Criada em ${fmtDate(k.createdAt)}${k.lastUsedAt ? ' · usada em ' + fmtDate(k.lastUsedAt) : ' · ainda não usada'}</span></span>
        ${k.revokedAt ? '<span class="pill">Revogada</span>' : `<button class="btn small danger" data-revoke="${esc(k.id)}">Revogar</button>`}
      </div>`;
    $('#integ').innerHTML = `
      <div class="actions" style="margin-top:0;margin-bottom:14px"><button class="btn primary" data-new-key style="flex:none">Criar chave de teste</button></div>
      ${active.length ? `<div class="list">${active.map(row).join('')}</div>` : '<div class="list"><div class="empty"><b>Nenhuma chave ativa</b>Crie uma chave de teste para começar a integrar.</div></div>'}
      <h3 class="sec">Produção</h3>
      <div class="note warn">Chaves de produção (<span class="mono">sp_live_</span>) são liberadas após a aprovação da conta. Enquanto isso, tudo funciona no modo de teste, com pagamentos simulados.</div>
      ${revoked.length ? `<h3 class="sec">Revogadas</h3><div class="list">${revoked.map(row).join('')}</div>` : ''}`;
    $('[data-new-key]').onclick = () => openSheet('Nova chave de teste', `
      <form id="key-form" novalidate>
        <label>Nome (opcional)<input name="label" maxlength="60" placeholder="Ex.: Site da loja"></label>
        <p class="form-error" role="alert"></p>
        <button class="btn primary block" type="submit">Criar chave</button>
      </form>`, b => bindForm($('#key-form', b), async v => {
      const k = await api('POST', '/keys', { label: v.label || undefined });
      openSheet('Guarde sua chave', `
        <p class="muted">Esta é a única vez que a chave aparece. Copie e guarde no servidor do seu sistema, nunca no aplicativo ou no site.</p>
        <div class="keyshow mono" id="the-key">${esc(k.key)}</div>
        <div class="actions"><button class="btn primary" data-copy>${ICON.copy}Copiar chave</button><button class="btn" data-close>Já guardei</button></div>`, b2 => {
        $('[data-copy]', b2).onclick = () => copy(k.key, 'Chave copiada');
      });
      if ($('#integ')) keys();
    }));
    $$('[data-revoke]').forEach(x => (x.onclick = async () => {
      if (!confirm('Revogar esta chave? Os sistemas que usam ela param de funcionar na hora.')) return;
      x.disabled = true;
      try { await api('POST', `/keys/${encodeURIComponent(x.dataset.revoke)}/revoke`); toast('Chave revogada'); keys(); }
      catch (e) { toast(e.message); x.disabled = false; }
    }));
  }

  const EVENT_LABEL = {
    'transparent.completed': ['Cobrança paga', 'Um Pix ou boleto criado aqui ou pela API foi pago.'],
    'transparent.refunded': ['Cobrança reembolsada', 'O valor voltou para o cliente.'],
    'checkout.completed': ['Venda por link ou checkout', 'Um pagamento entrou por link de pagamento ou checkout.'],
    'checkout.refunded': ['Reembolso de link ou checkout', 'Uma venda por link ou checkout foi devolvida.'],
  };
  async function webhooks() {
    const list = await api('GET', '/webhooks');
    $('#integ').innerHTML = `
      <div class="actions" style="margin-top:0;margin-bottom:14px"><button class="btn primary" data-new-hook style="flex:none">Adicionar webhook</button></div>
      ${list.length ? `<div class="list">${list.map(h => `
        <div class="item">
          <span class="grow"><span class="t">${esc(h.name)}</span><span class="s mono">${esc(h.endpoint)}</span>
            <span class="s">${h.events.map(e => esc((EVENT_LABEL[e] || [e])[0])).join(', ')}</span></span>
          <button class="btn small danger" data-del="${esc(h.id)}">Remover</button>
        </div>`).join('')}</div>`
        : '<div class="list"><div class="empty"><b>Nenhum webhook</b>Receba um aviso no seu servidor sempre que um pagamento entrar.</div></div>'}
      <p class="fine">Cada aviso vai assinado. Veja como conferir a assinatura na <a href="/docs#webhooks" target="_blank" rel="noopener">documentação</a>.</p>`;
    $('[data-new-hook]').onclick = () => openSheet('Adicionar webhook', `
      <form id="hook-form" novalidate>
        <label>Nome<input name="name" maxlength="200" required placeholder="Ex.: Servidor da loja"></label>
        <label>URL (HTTPS)<input name="endpoint" type="url" inputmode="url" required placeholder="https://sualoja.com.br/webhooks/mariapay"></label>
        <fieldset><legend>Eventos</legend><div class="events">
          ${Object.entries(EVENT_LABEL).map(([k, [t, s]]) => `<label class="check"><input type="checkbox" name="ev" value="${k}" ${k.endsWith('.completed') ? 'checked' : ''}><span>${esc(t)}<small>${esc(s)}</small></span></label>`).join('')}
        </div></fieldset>
        <p class="form-error" role="alert"></p>
        <button class="btn primary block" type="submit">Salvar webhook</button>
      </form>`, b => bindForm($('#hook-form', b), async (v, form) => {
      const events = $$('input[name=ev]:checked', form).map(x => x.value);
      if (!events.length) throw new Error('Escolha pelo menos um evento.');
      const h = await api('POST', '/webhooks', { name: v.name, endpoint: v.endpoint, events });
      if (h.secret) {
        openSheet('Webhook salvo', `
          <p class="muted">Guarde o segredo deste webhook. Ele aparece só agora e vem em cada aviso, para você conferir a origem.</p>
          <div class="keyshow mono">${esc(h.secret)}</div>
          <div class="actions"><button class="btn primary" data-copy>${ICON.copy}Copiar segredo</button><button class="btn" data-close>Pronto</button></div>`, b2 => {
          $('[data-copy]', b2).onclick = () => copy(h.secret, 'Segredo copiado');
        });
      } else { closeSheet(); toast('Webhook salvo'); }
      if ($('#integ')) webhooks();
    }));
    $$('[data-del]').forEach(x => (x.onclick = async () => {
      if (!confirm('Remover este webhook? Os avisos param na hora.')) return;
      x.disabled = true;
      try { await api('POST', `/webhooks/${encodeURIComponent(x.dataset.del)}/delete`); toast('Webhook removido'); webhooks(); }
      catch (e) { toast(e.message); x.disabled = false; }
    }));
  }

  // ---------- Conta ----------
  function account() {
    const m = me.merchant, u = me.user;
    view().innerHTML = `
      <div class="page-head"><div><h2 class="page">Conta</h2></div></div>
      <div class="card">
        <form id="acc-form" novalidate>
          <label>${me.account && me.account.caixinhas > 1 ? 'Nome da caixinha aberta' : 'Nome da loja'}<input name="name" maxlength="120" value="${esc(m.name)}" required></label>
          <p class="form-error" role="alert"></p>
          <button class="btn small" type="submit">Salvar nome</button>
        </form>
      </div>
      ${m.taxId ? '' : `<h3 class="sec">CPF ou CNPJ</h3>
      <div class="card">
        <form id="tax-form" novalidate>
          <label>CPF ou CNPJ da loja<input name="taxId" inputmode="numeric" data-mask="taxid" maxlength="18" autocomplete="off" required>
            <small class="hint">Obrigatório antes de liberar as chaves de produção. Dá para usar o modo de teste sem ele.</small></label>
          <p class="form-error" role="alert"></p>
          <button class="btn small" type="submit">Salvar CPF ou CNPJ</button>
        </form>
      </div>`}
      <h3 class="sec">Formas de entrar</h3>
      <div class="card"><div class="logins">
        ${u.hasPassword ? '<div class="login-row"><span>E-mail e senha</span><span class="pill">Ativo</span></div>' : ''}
        ${(me.oauth || []).map(p => {
          const l = (u.logins || []).find(x => x.provider === p);
          const name = p === 'gitmoon' ? 'GitMoon' : 'Google';
          return `<div class="login-row"><span>${name}${l && l.email ? ` <span class="muted">· ${esc(l.email)}</span>` : ''}</span>${
            l ? '<span class="pill">Conectado</span>' : native ? '<span class="muted">Conecte pelo site</span>' : `<button class="btn small" data-link="${esc(p)}">Conectar</button>`}</div>`;
        }).join('')}
      </div></div>
      <h3 class="sec">Dados</h3>
      <div class="card"><dl class="kv">
        <dt>E-mail</dt><dd>${esc(u.email)}</dd>
        <dt>CPF ou CNPJ</dt><dd>${m.taxId ? esc(fmtTaxId(m.taxId)) : '<span class="muted">Não informado</span>'}</dd>
        <dt>Modo</dt><dd>Teste</dd>
        <dt>Conta criada em</dt><dd>${new Date(u.createdAt).toLocaleDateString('pt-BR', TZ)}</dd>
        <dt>ID da loja</dt><dd class="mono">${esc(m.id)}</dd>
      </dl></div>
      <h3 class="sec">Taxas</h3>
      <div class="card"><dl class="kv"><dt>Pix</dt><dd>${brl(99)} por pagamento</dd><dt>Boleto</dt><dd>${brl(349)} por boleto pago</dd></dl>
        <p class="fine" style="margin-top:12px">Sem mensalidade. A taxa só é cobrada quando o pagamento entra.</p></div>
      <div class="actions"><a class="btn" href="/docs" target="_blank" rel="noopener">Documentação</a><button class="btn danger" data-logout>Sair</button></div>
      <p class="fine" style="text-align:center;margin-top:28px">Dona Maria Pay · VERTAL COMPANY</p>`;
    if ($('#tax-form')) bindForm($('#tax-form'), async v => {
      const r = await api('POST', '/account', { taxId: v.taxId });
      me.merchant.taxId = r.taxId; toast('CPF ou CNPJ salvo'); account();
    });
    $$('[data-link]').forEach(b => (b.onclick = () => startOAuth(b.dataset.link, true).catch(x => toast(x.message))));
    bindForm($('#acc-form'), async v => {
      const r = await api('POST', '/account', { name: v.name });
      me.merchant.name = r.name; paintHeader(); toast('Nome atualizado');
    });
    $('[data-logout]').onclick = async () => {
      try { await api('POST', '/logout'); } catch { /* sai mesmo assim */ }
      history.replaceState(null, '', '/app');
      showAuth('login');
    };
  }

  if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/app/sw.js', { scope: '/app' }).catch(() => {}));
  start().then(() => {
    if (!erroParam) return;
    if (me) toast(oauthMsg(erroParam));
    else { showAuth('login'); $('#oauth-error').textContent = oauthMsg(erroParam); }
  });
})();
