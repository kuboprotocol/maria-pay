// Página de pagamento hospedada para checkouts e links de pagamento (/pay/bill_...)
import { brandHead } from './brand.js';
import { whiteLabelFoot, whiteLabelHead, whiteLabelLogo, type PayBrand } from './white-label.js';

export interface HostedState {
  id: string;
  merchantName: string;
  items: { id: string; name: string; quantity: number; price: number }[];
  amount: number;
  methods: ('PIX' | 'BOLETO')[];
  /** Valor mínimo do boleto, em centavos (R$ 10,00). Abaixo disso o boleto some da página. */
  boletoMin?: number;
  acceptsCoupons: boolean;
  devMode: boolean;
  /** PAID | REFUNDED | REDEEMED | CANCELLED quando não aceita mais pagamento */
  final: string | null;
  completionUrl: string | null;
  returnUrl: string | null;
  customer: { name: string; email: string; taxId: string; cellphone: string } | null;
  skipCustomer: boolean;
}

const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const FINAL: Record<string, [string, string]> = {
  PAID: ['Pagamento confirmado', 'Obrigado. Você já pode fechar esta página.'],
  REDEEMED: ['Pedido confirmado', 'O cupom cobriu o valor total. Nada foi cobrado.'],
  REFUNDED: ['Pagamento reembolsado', 'O valor foi devolvido para quem pagou.'],
  CANCELLED: ['Link indisponível', 'Este link de pagamento não aceita mais pagamentos.'],
};

export function hostedCheckoutPage(s: HostedState, baseUrl = '', brand: PayBrand | null = null): string {
  const title = `Pagar ${brl(s.amount)} · ${brand ? brand.name : s.merchantName}`;
  const needForm = !s.customer || !s.customer.name || !s.customer.email || !s.customer.taxId;
  const showForm = needForm && !s.skipCustomer;
  const items = s.items.map(i => `
      <li><span class="n">${esc(i.name)}${i.quantity > 1 ? ` <em>× ${i.quantity}</em>` : ''}</span><span class="p">${brl(i.price * i.quantity)}</span></li>`).join('');

  const head = `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
${brand ? whiteLabelHead(title) : brandHead({ title, description: `Pagamento para ${s.merchantName}`, baseUrl, path: `/pay/${s.id}` })}
<style>
  :root{--bg:#111110;--card:#030602;--line:#232320;--field:#0a0d09;--txt:#f5f5f4;--mut:#a3a39c;--dim:#6b6b64;--ok:#4ade80;--err:#f87171}
  *{box-sizing:border-box;margin:0}
  [hidden]{display:none!important}
  body{background:var(--bg);color:var(--txt);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:grid;place-items:center;padding:20px;-webkit-font-smoothing:antialiased}
  .card{width:100%;max-width:420px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:22px 24px 26px}
  .top{display:flex;align-items:center;justify-content:space-between;margin:-6px 0 10px}
  .logo{width:120px;display:block}
  .pill{font-size:11px;font-weight:600;letter-spacing:.4px;color:var(--mut);border:1px solid var(--line);border-radius:99px;padding:3px 10px}
  .to{color:var(--mut);font-size:13px}
  h1{font-size:20px;font-weight:650;letter-spacing:-.2px;margin-top:1px}
  .items{list-style:none;padding:0;margin:18px 0 0;border-top:1px solid var(--line)}
  .items li,.row{display:flex;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid var(--line)}
  .items .n{color:var(--txt)} .items em{font-style:normal;color:var(--mut)} .items .p{color:var(--mut);white-space:nowrap;font-variant-numeric:tabular-nums}
  .row{color:var(--mut)} .row.disc span:last-child{color:var(--ok)}
  .row.total{border-bottom:0;padding-top:14px;color:var(--txt);align-items:baseline}
  .row.total b{font-size:28px;font-weight:750;letter-spacing:-.4px;font-variant-numeric:tabular-nums}
  .coupon{display:flex;gap:8px;margin-top:14px}
  .coupon input{flex:1;margin-top:0;text-transform:uppercase}
  .coupon input::placeholder{text-transform:none}
  .coupon button{flex:none;width:auto;margin:0;padding:0 16px;background:transparent;color:var(--txt);border:1px solid var(--line)}
  .msg{font-size:13px;margin-top:6px;min-height:0} .msg.bad{color:var(--err)} .msg.good{color:var(--ok)}
  fieldset{border:0;padding:0;margin:20px 0 0}
  legend{padding:0;font-size:12px;color:var(--mut);text-transform:uppercase;letter-spacing:.6px;margin-bottom:8px}
  label{display:block;font-size:13px;color:var(--mut);margin-top:10px}
  label small{color:var(--dim)}
  input{display:block;width:100%;margin-top:5px;background:var(--field);border:1px solid var(--line);border-radius:12px;padding:12px 14px;color:var(--txt);font:inherit;outline:0;transition:border-color .15s}
  input:focus{border-color:#55554f}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;background:var(--field);border:1px solid var(--line);border-radius:12px;padding:4px;margin-top:20px}
  .seg button{margin:0;padding:10px;border-radius:9px;background:transparent;color:var(--mut);font-weight:600;letter-spacing:0}
  .seg button[aria-pressed=true]{background:#1c1c1a;color:var(--txt)}
  .hint{font-size:13px;color:var(--mut);margin-top:10px}
  button{display:block;width:100%;margin-top:16px;padding:15px;border:0;border-radius:12px;background:var(--txt);color:#0a0a0a;font:inherit;font-weight:700;font-size:15px;cursor:pointer}
  button:disabled{opacity:.55;cursor:default}
  button:active:not(:disabled){transform:scale(.99)}
  .back{display:block;text-align:center;margin-top:14px;font-size:13px;color:var(--mut);text-decoration:none}
  .done{text-align:center;padding:18px 0 4px}
  .done .ic{width:52px;height:52px;border-radius:50%;border:1.5px solid currentColor;display:grid;place-items:center;margin:0 auto 14px;color:var(--ok)}
  .done.off .ic{color:var(--mut)}
  .done h2{font-size:20px;font-weight:650} .done p{color:var(--mut);margin-top:4px}
  .done a{display:block;margin-top:18px;padding:14px;border-radius:12px;border:1px solid var(--line);color:var(--txt);text-decoration:none;font-weight:600}
  .foot{margin-top:20px;font-size:12px;color:#5c5c56;text-align:center}
  .tl{display:flex;align-items:center;gap:10px;min-width:0}
  .arrow{flex:none;display:inline-grid;place-items:center;width:38px;height:38px;border-radius:10px;border:1px solid var(--line);color:var(--txt);text-decoration:none;background:transparent}
  .arrow:hover,.arrow:focus-visible{background:var(--field)}
  .arrow svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
</style></head><body>
<main class="card">
  <div class="top"><div class="tl">${s.returnUrl ? `<a class="arrow" href="${esc(s.returnUrl)}" aria-label="Voltar" title="Voltar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></a>` : `<a class="arrow" id="mp-back" href="#" hidden aria-label="Voltar" title="Voltar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></a>`}${brand ? whiteLabelLogo(brand) : '<img class="logo" src="/logo.png" alt="Dona Maria Pay">'}</div>${s.devMode ? '<span class="pill">Ambiente de teste</span>' : ''}</div>
  <p class="to">Pagamento para</p>
  <h1>${esc(s.merchantName)}</h1>`;

  if (s.final) {
    const [t, sub] = FINAL[s.final] ?? FINAL.CANCELLED;
    const good = s.final === 'PAID' || s.final === 'REDEEMED';
    const icon = good
      ? '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
      : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 12h12"/></svg>';
    return `${head}
  <div class="done${good ? '' : ' off'}"><div class="ic">${icon}</div><h2>${t}</h2><p>${sub}</p>
  ${good && s.completionUrl ? `<a href="${esc(s.completionUrl)}">Voltar para a loja</a>` : ''}</div>
  <div class="foot">${brand ? whiteLabelFoot(brand) : 'Pagamento seguro · Dona Maria Pay'}</div>
</main><script>(function(){var a=document.getElementById('mp-back');if(!a||history.length<2)return;a.hidden=false;a.onclick=function(e){e.preventDefault();history.back()}})()</script></body></html>`;
  }

  const c = s.customer;
  const methodLabel = { PIX: 'Pix', BOLETO: 'Boleto' };
  return `${head}
  <ul class="items">${items}</ul>
  ${s.acceptsCoupons ? `
  <div class="coupon"><input id="cp" placeholder="Cupom de desconto" autocomplete="off" aria-label="Cupom de desconto"><button type="button" id="cpb">Aplicar</button></div>
  <p class="msg" id="cpm"></p>` : ''}
  <div class="row disc" id="disc" hidden><span id="dl">Desconto</span><span id="dv"></span></div>
  <div class="row total"><span>Total</span><b id="total">${brl(s.amount)}</b></div>
  <form id="f" novalidate>
    ${showForm ? `
    <fieldset><legend>Seus dados</legend>
      <label>Nome completo<input name="name" autocomplete="name" value="${esc(c?.name ?? '')}" required></label>
      <label>E-mail<input name="email" type="email" autocomplete="email" inputmode="email" value="${esc(c?.email ?? '')}" required></label>
      <div class="two">
        <label>CPF ou CNPJ<input name="taxId" inputmode="numeric" value="${esc(c?.taxId ?? '')}" required></label>
        <label>Celular <small>opcional</small><input name="cellphone" type="tel" autocomplete="tel" inputmode="tel" value="${esc(c?.cellphone ?? '')}"></label>
      </div>
    </fieldset>` : ''}
    ${s.methods.length > 1 ? `<div class="seg" role="group" aria-label="Forma de pagamento">${s.methods.map((m, i) => `<button type="button" data-m="${m}" aria-pressed="${i === 0}">${methodLabel[m]}</button>`).join('')}</div>` : ''}
    <p class="hint" id="bmin" hidden>Boleto a partir de R$ 10,00.${s.methods.includes('PIX') ? ' Pague com Pix.' : ''}</p>
    <p class="hint" id="hint"></p>
    <p class="msg bad" id="err" role="alert"></p>
    <button type="submit" id="go">Continuar</button>
  </form>
  ${s.returnUrl ? `<a class="back" href="${esc(s.returnUrl)}">Voltar</a>` : ''}
  <div class="foot">${brand ? whiteLabelFoot(brand) : 'Pagamento seguro · Dona Maria Pay'}</div>
</main>
<script>
(()=>{
  const $=id=>document.getElementById(id), base=location.pathname.replace(/\\/$/,'');
  const brl=v=>(v/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
  const hints={PIX:'Você recebe o QR Code e o código copia e cola. A confirmação é na hora.',BOLETO:'Você recebe a linha digitável e o boleto. A compensação leva até 2 dias úteis.'};
  let method=${JSON.stringify(s.methods[0] ?? 'PIX')}, coupon=null;
  const boletoMin=${Number(s.boletoMin ?? 1000)}, hasPix=${s.methods.includes('PIX')}, hasBoleto=${s.methods.includes('BOLETO')};
  const setMethod=m=>{method=m;document.querySelectorAll('.seg button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.m===m));$('hint').textContent=hints[m];$('go').textContent=m==='PIX'?'Pagar com Pix':'Gerar boleto'};
  document.querySelectorAll('.seg button').forEach(b=>b.onclick=()=>setMethod(b.dataset.m));
  setMethod(method);
  // Boleto a partir de R$ 10,00: com cupom abaixo disso, o boleto some e fica só o Pix
  const boletoFor=total=>{if(!hasBoleto)return;const ok=total===0||total>=boletoMin;const b=document.querySelector('.seg button[data-m=BOLETO]');if(b){b.hidden=!ok;b.style.display=ok?'':'none'}if(!ok&&method==='BOLETO'&&hasPix)setMethod('PIX');const n=$('bmin');if(n)n.hidden=ok};
  boletoFor(${s.amount});
  const tax=document.querySelector('input[name=taxId]');
  if(tax)tax.addEventListener('input',()=>{const d=tax.value.replace(/\\D/g,'').slice(0,14);tax.value=d.length<=11?d.replace(/(\\d{3})(\\d)/,'$1.$2').replace(/(\\d{3})(\\d)/,'$1.$2').replace(/(\\d{3})(\\d{1,2})$/,'$1-$2'):d.replace(/^(\\d{2})(\\d)/,'$1.$2').replace(/^(\\d{2})\\.(\\d{3})(\\d)/,'$1.$2.$3').replace(/\\.(\\d{3})(\\d)/,'.$1/$2').replace(/(\\d{4})(\\d)/,'$1-$2')});
  const cpb=$('cpb');
  if(cpb)cpb.onclick=async()=>{
    const code=$('cp').value.trim(), m=$('cpm');
    m.className='msg';m.textContent='';
    if(!code){coupon=null;$('disc').hidden=true;$('total').textContent=${JSON.stringify(brl(s.amount))};boletoFor(${s.amount});return}
    cpb.disabled=true;
    try{
      const r=await fetch(base+'/quote?coupon='+encodeURIComponent(code)).then(r=>r.json());
      if(r.error){coupon=null;$('disc').hidden=true;$('total').textContent=${JSON.stringify(brl(s.amount))};boletoFor(${s.amount});m.className='msg bad';m.textContent=r.error}
      else{coupon=r.data.coupon;boletoFor(r.data.total);$('dl').textContent='Desconto ('+coupon+')';$('dv').textContent='− '+brl(r.data.discount);$('disc').hidden=false;$('total').textContent=brl(r.data.total);m.className='msg good';m.textContent='Cupom aplicado.'}
    }catch{m.className='msg bad';m.textContent='Não foi possível validar o cupom.'}
    cpb.disabled=false;
  };
  const utm={};new URLSearchParams(location.search).forEach((v,k)=>{if(/^utm_(source|medium|campaign|term|content)$/.test(k))utm[k.slice(4)]=v.slice(0,200);if(k==='src'||k==='sck')utm[k]=v.slice(0,200)});
  $('f').onsubmit=async e=>{
    e.preventDefault();
    const go=$('go'), err=$('err'), f=new FormData($('f'));
    err.textContent='';go.disabled=true;
    const customer={};['name','email','taxId','cellphone'].forEach(k=>{const v=f.get(k);if(v)customer[k]=String(v).trim()});
    try{
      const r=await fetch(base+'/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method,coupon:coupon||undefined,customer,skipCustomer:${s.skipCustomer},utm})}).then(r=>r.json());
      if(r.error){err.textContent=r.error;go.disabled=false;return}
      location.href=r.data.url;
    }catch{err.textContent='Sem conexão. Tente de novo.';go.disabled=false}
  };
})();
</script>
<script>(function(){var a=document.getElementById('mp-back');if(!a||history.length<2)return;a.hidden=false;a.onclick=function(e){e.preventDefault();history.back()}})()</script>
</body></html>`;
}
