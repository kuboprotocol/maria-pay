import { brandHead } from './brand.js';
import type { Charge } from './store.js';
import { whiteLabelFoot, whiteLabelHead, whiteLabelLogo, type PayBrand } from './white-label.js';

const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dateBR = (iso: string) => iso.split('-').reverse().join('/');

export function checkoutPage(ch: Charge, qrDataUrl: string | null, baseUrl = '', opts: { completionUrl?: string | null; brand?: PayBrand | null; partnerUrl?: string | null } = {}): string {
  const wl = opts.brand ?? null;
  const title = `Pagar ${brl(ch.amount)} · ${wl ? wl.name : 'Dona Maria Pay'}`;
  const pending = ch.status === 'PENDING';
  const isBoleto = ch.kind === 'boleto' && ch.boleto;
  const label = { PENDING: 'Aguardando pagamento', PAID: 'Pagamento confirmado', EXPIRED: 'Cobrança expirada', CANCELLED: 'Cobrança cancelada', REFUNDED: 'Pagamento reembolsado' }[ch.status];
  const parcel = isBoleto && ch.boleto!.installments ? `Parcela ${ch.boleto!.installment} de ${ch.boleto!.installments}` : '';

  const pixBlock = qrDataUrl ? `
  ${isBoleto ? '<div class="or"><span>ou pague na hora com Pix</span></div>' : ''}
  <div class="qr"><img src="${qrDataUrl}" alt="QR Code Pix"></div>
  <div class="code">${esc(ch.brCode)}</div>
  <button data-copy="${esc(ch.brCode)}" data-label="COPIAR CÓDIGO PIX">COPIAR CÓDIGO PIX</button>` : '';

  // Pix pela InfinitePay: a tela dela não pode ser embutida (frame-ancestors), então mostramos a nossa página e um botão que abre a dela.
  const partnerBlock = opts.partnerUrl ? `
  <div class="partner">Dona Maria Pay <span>·</span> parceiro InfinitePay</div>
  <ol class="steps"><li>Toque em <b>Pagar com Pix</b>.</li><li>Preencha seus dados na tela segura da InfinitePay.</li><li>Copie o código Pix que aparecer lá e pague no app do seu banco.</li></ol>
  <a class="btn" href="${esc(opts.partnerUrl)}" rel="noopener">PAGAR COM PIX</a>
  <div class="hint">Não cole este link no app do banco: ele abre a página de pagamento, não é um código Pix.</div>` : '';

  const boletoBlock = isBoleto ? `
  <div class="due">Vencimento <b>${dateBR(ch.boleto!.dueDate)}</b></div>
  <div class="lbl">Linha digitável</div>
  <div class="code line">${esc(ch.boleto!.digitableLine)}</div>
  <button data-copy="${esc(ch.boleto!.digitableLine.replace(/\D/g, ''))}" data-label="COPIAR LINHA DO BOLETO">COPIAR LINHA DO BOLETO</button>
  ${ch.boleto!.pdfUrl && !ch.boleto!.pdfUrl.includes('/pay/') ? `<a class="ghost" href="${esc(ch.boleto!.pdfUrl)}" target="_blank" rel="noopener">BAIXAR PDF DO BOLETO</a>` : ''}` : '';

  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
${wl ? whiteLabelHead(title) : brandHead({ title, description: ch.description ? `${ch.description}: pague com Pix ou boleto.` : 'Pague com Pix ou boleto de forma segura.', baseUrl, path: `/pay/${ch.id}` })}
<style>
  :root{--bg:#111110;--card:#030602;--line:#232320;--txt:#f5f5f4;--mut:#a3a39c;--ok:#4ade80;--warn:#e5c07b}
  *{box-sizing:border-box;margin:0}
  body{background:var(--bg);color:var(--txt);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;min-height:100vh;display:grid;place-items:center;padding:20px}
  .card{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:24px 24px 28px;text-align:center}
  .logo{width:150px;margin:-10px auto 0;display:block}
  .amount{font-size:34px;font-weight:800;letter-spacing:-.5px}
  .desc{color:var(--mut);margin-top:2px}
  .tag{display:inline-block;margin-top:10px;font-size:12px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:var(--txt);border:1px solid var(--line);border-radius:99px;padding:4px 12px}
  .status{display:inline-flex;gap:8px;align-items:center;font-size:13px;font-weight:600;color:var(--warn);text-transform:uppercase;letter-spacing:.6px;margin-top:16px}
  .status.PAID{color:var(--ok)} .status.EXPIRED,.status.CANCELLED,.status.REFUNDED{color:var(--mut)}
  .dot{width:8px;height:8px;border-radius:50%;background:currentColor}
  .PENDING .dot{animation:p 1.4s infinite} @keyframes p{50%{opacity:.25}}
  .exp,.due{margin-top:6px;font-size:13px;color:var(--mut)} .due b{color:var(--txt)}
  .lbl{margin-top:18px;font-size:12px;color:var(--mut);text-transform:uppercase;letter-spacing:.6px;text-align:left}
  .qr{background:#fff;border-radius:14px;padding:12px;margin:18px auto 4px;width:232px;height:232px}
  .qr img{width:100%;height:100%;display:block}
  .code{margin-top:14px;background:#0a0d09;border:1px solid var(--line);border-radius:12px;padding:12px;font:12px/1.4 ui-monospace,monospace;color:var(--mut);word-break:break-all;max-height:64px;overflow:hidden;text-align:left}
  .code.line{margin-top:6px;font-size:13px;color:var(--txt);max-height:none}
  .partner{margin-top:18px;font-size:12px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:var(--mut)} .partner span{opacity:.5}
  .steps{margin:14px 0 0;padding-left:20px;text-align:left;color:var(--mut);font-size:14px} .steps li{margin-top:6px} .steps b{color:var(--txt)}
  .hint{margin-top:12px;font-size:12px;color:#7a7a72}
  button,.ghost,.btn{display:block;margin-top:12px;width:100%;padding:15px;border:0;border-radius:12px;background:var(--txt);color:#0a0a0a;font-weight:800;font-size:14px;letter-spacing:.5px;cursor:pointer;text-decoration:none}
  .ghost{background:transparent;color:var(--txt);border:1px solid var(--line)}
  button:active,.btn:active{transform:scale(.98)}
  .or{display:flex;align-items:center;gap:10px;margin:22px 0 0;color:var(--mut);font-size:12px;text-transform:uppercase;letter-spacing:.6px}
  .or:before,.or:after{content:"";flex:1;height:1px;background:var(--line)}
  .done{font-size:64px;margin:22px 0 0}
  .foot{margin-top:22px;font-size:12px;color:#5c5c56}
  .card{position:relative}
  .arrow{position:absolute;top:14px;left:14px;display:inline-grid;place-items:center;width:38px;height:38px;border-radius:10px;border:1px solid var(--line);color:var(--txt);text-decoration:none;background:transparent}
  .arrow[hidden]{display:none}
  .arrow:hover,.arrow:focus-visible{background:#0a0d09}
  .arrow svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
</style></head><body>
<main class="card">
  <a class="arrow" id="mp-back" href="#" hidden aria-label="Voltar" title="Voltar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></a>
  ${wl ? whiteLabelLogo(wl) : '<img class="logo" src="/logo.png" alt="Dona Maria Pay">'}
  <div class="amount">${brl(ch.amount)}</div>
  <div class="desc">${esc(ch.description ?? '')}</div>
  ${parcel ? `<div class="tag">${parcel}</div>` : ''}
  ${pending ? `
  <div><div class="status PENDING"><span class="dot"></span>${label}</div></div>
  ${isBoleto ? '' : '<div class="exp" id="exp"></div>'}
  ${boletoBlock}
  ${pixBlock}
  ${partnerBlock}` : `
  <div class="done">${ch.status === 'PAID' ? '🎯' : '⌛'}</div>
  <div class="status ${ch.status}"><span class="dot"></span>${label}</div>
  ${ch.status === 'PAID' && opts.completionUrl ? `<a class="ghost" href="${esc(opts.completionUrl)}">VOLTAR PARA A LOJA</a>` : ''}`}
  <div class="foot">${wl ? whiteLabelFoot(wl) : 'Pagamento seguro · Dona Maria Pay'}</div>
</main>
${pending ? `<script>
  document.querySelectorAll('button[data-copy]').forEach(b=>b.onclick=async()=>{const v=b.dataset.copy;try{await navigator.clipboard.writeText(v)}catch{const t=document.createElement('textarea');t.value=v;document.body.append(t);t.select();document.execCommand('copy');t.remove()}b.textContent='COPIADO ✓';setTimeout(()=>b.textContent=b.dataset.label,2500)});
  ${isBoleto ? '' : `const exp=new Date(${JSON.stringify(ch.expiresAt.toISOString())});const tick=()=>{const s=Math.max(0,(exp-Date.now())/1000|0);document.getElementById('exp').textContent='Expira em '+String(s/60|0).padStart(2,'0')+':'+String(s%60).padStart(2,'0')};tick();setInterval(tick,1000);`}
  setInterval(async()=>{try{const r=await fetch(location.pathname+'/status').then(r=>r.json());if(r.data&&r.data.status!=='PENDING')location.reload()}catch{}},5000);
</script>` : ''}
<script>(function(){var a=document.getElementById('mp-back');if(!a||history.length<2)return;a.hidden=false;a.onclick=function(e){e.preventDefault();history.back()}})()</script>
</body></html>`;
}
