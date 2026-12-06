// Pixel da Vertal (vertal.js) na Dona Maria Pay (padrão Meta Pixel / TikTok Pixel + envio do servidor no
// estilo Conversions API). DESLIGADO por padrão. Só liga com as três coisas:
//   VERTAL_PIXEL_ENABLED=true
//   VERTAL_JS_SRC=https://<gateway>/sdk/v1/vertal.js
//   VERTAL_PIXEL_LEGAL_BASIS=<decisão LGPD do dono, ex.: "termos-2026-12-01">
// Hoje a Dona Maria Pay não tem política de privacidade nem termos publicados: sem a base legal nada carrega
// e nada é enviado.
//
// O que sai: nome do evento, id do evento, horário, id do lojista em sha256 ("maria-pay:<merchant id>"),
// valor, tipo (pix/boleto) e modo (test/live). Nunca: CPF/CNPJ, nome/e-mail de pagador, cartão, chaves de API,
// segredos de webhook, conteúdo de cobrança.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Banner de cookies (assets/app/vertal-consent.js): "Aceitar" = vertal_consent=granted por 12 meses, renovado a
// cada visita; "Recusar" vale só para a sessão do navegador. O vertal.js só é baixado depois de "Aceitar"; GPC = nada.
export const PRIVACY_PATH = '/app/privacidade';
let consentJs: string | null = null;
function consentLib(): string {
  if (consentJs === null) {
    try { consentJs = readFileSync(join(process.cwd(), 'assets', 'app', 'vertal-consent.js'), 'utf8'); }
    catch { consentJs = ''; }
  }
  return consentJs;
}

/** Cookie vertal_consent=granted na requisição (e sem Sec-GPC: 1). */
export function consentFromHeaders(cookie: string | null | undefined, secGpc?: string | null): boolean {
  if ((secGpc || '').trim() === '1') return false;
  const m = /(?:^|;\s*)vertal_consent=(granted|denied)(?:;|$)/.exec(cookie || '');
  return m?.[1] === 'granted';
}

export type PixelEvent = 'CompleteRegistration' | 'Login' | 'InitiateCheckout' | 'Purchase';

export interface PixelInput {
  merchantId: string;
  eventId: string;
  valueCents?: number;
  paymentMethod?: string | null;
  status?: string | null;
  contentType?: string;
  now?: number;
  /** Escolha do lojista no banner. Obrigatória quando VERTAL_PIXEL_LEGAL_BASIS=consent (sem ela, não envia). */
  consent?: boolean;
}

export interface Pixel {
  on: boolean;
  appId: string;
  src: string;
  /** VERTAL_PIXEL_LEGAL_BASIS=consent */
  consentRequired: boolean;
  externalId(merchantId: string): string;
  /** Fire-and-forget: nunca lança e nunca atrasa a resposta. */
  track(name: PixelEvent, i: PixelInput): void;
  /** Mesmo, mas devolve a promessa (testes). */
  send(name: PixelEvent, i: PixelInput): Promise<boolean>;
  /** <script> do vertal.js para o /app (vazio quando desligado). */
  /** identify=false: páginas públicas sem sessão (landing, docs) não chamam /app/api/me. */
  snippet(opts?: { identify?: boolean }): string;
}

const APP_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;

export function payload(appId: string, name: PixelEvent, i: PixelInput) {
  const custom: Record<string, unknown> = {};
  if (typeof i.valueCents === 'number' && Number.isFinite(i.valueCents)) {
    custom.value = Math.round(i.valueCents) / 100;
    custom.currency = 'BRL';
  }
  if (i.paymentMethod && /^[a-z_]{2,16}$/.test(i.paymentMethod)) custom.payment_method = i.paymentMethod;
  if (i.status && /^[a-z_]{2,32}$/.test(i.status)) custom.status = i.status;
  if (i.contentType) custom.content_type = i.contentType;
  return {
    event_name: name,
    event_id: i.eventId.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64),
    event_time: Math.floor((i.now ?? Date.now()) / 1000),
    action_source: 'system_generated',
    user_data: { external_id: sha(`${appId}:${i.merchantId}`) },
    custom_data: custom,
  };
}

const sha = (v: string) => createHash('sha256').update(v).digest('hex');

export function createPixel(env: NodeJS.ProcessEnv = process.env, f: typeof fetch = fetch): Pixel {
  const appId = (env.VERTAL_APP_ID || 'maria-pay').trim();
  const src = (env.VERTAL_JS_SRC || '').trim();
  let gateway = '';
  try {
    const u = new URL(src);
    if (u.protocol === 'https:') gateway = u.origin;
  } catch { gateway = ''; }
  const on = env.VERTAL_PIXEL_ENABLED === 'true' && !!(env.VERTAL_PIXEL_LEGAL_BASIS || '').trim() && !!gateway && APP_ID.test(appId);
  const token = (env.VERTAL_PIXEL_SERVER_TOKEN || '').trim();
  const consentRequired = (env.VERTAL_PIXEL_LEGAL_BASIS || '').trim() === 'consent';

  const send = async (name: PixelEvent, i: PixelInput): Promise<boolean> => {
    if (!on || !token || !i.merchantId || !i.eventId) return false;
    if (consentRequired && i.consent !== true) return false;
    try {
      const r = await f(`${gateway}/v1/pixel/server`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ data: [payload(appId, name, i)] }),
        signal: AbortSignal.timeout(3000),
      });
      return r.ok;
    } catch (e) {
      console.warn('[vertal-pixel]', (e as Error).message);
      return false;
    }
  };

  return {
    on,
    appId,
    src: on ? src : '',
    consentRequired,
    externalId: (merchantId) => sha(`${appId}:${merchantId}`),
    send,
    track: (name, i) => { if (on) void send(name, i).catch(() => {}); },
    snippet: (opts = {}) => {
      if (!on) return '';
      const identify = opts.identify !== false;
      const s = JSON.stringify(src).replace(/</g, '\\u003c');
      const a = JSON.stringify(appId);
      // Mesmo snippet do docs/VERTAL-JS.md do gateway do pixel. PageView a cada troca de tela (hash);
      // o id do lojista vem do /app/api/me já em sha256 (campo vertal.external_id).
      // pv/identify usam w.Vertal (o vertal.js troca o stub e esvazia a fila uma vez só; chamada tardia no stub se perdia).
      const lib = consentLib();
      if (!lib) return '';
      const priv = JSON.stringify(PRIVACY_PATH);
      return `<script>${lib.replace(/<\/script/gi, '<\\/script')}</script><script>(function(C,priv){C.exposeConsentGlobal(priv);C.mountConsentBanner({privacyHref:priv});C.onConsentGranted(function(){
(function(w,d,src){if(w.Vertal)return;var V=w.Vertal={q:[]},l=false;function s(p){return function(){var a=arguments;return new Promise(function(r,j){V.q.push([p,a,r,j])})}}
V.init=s("init");V.track=s("track");V.trackCustom=s("trackCustom");V.identify=s("identify");V.consent={revoke:s("consent.revoke"),grant:function(){var p=s("consent.grant")();if(!l){l=true;var e=d.createElement("script");e.async=true;e.src=src;d.head.appendChild(e)}return p}};
V.init({appId:${a},version:"v1",pixel:true});V.consent.grant();
var first=true;function pv(){(w.Vertal||V).track("PageView")}
${identify ? 'fetch("/app/api/me",{credentials:"same-origin"}).then(function(r){return r.ok?r.json():null}).then(function(j){var x=j&&j.data&&j.data.vertal&&j.data.vertal.external_id;if(x)(w.Vertal||V).identify(x)}).catch(function(){}).then(function(){first=false;pv()});' : 'first=false;pv();'}
w.addEventListener("hashchange",function(){if(!first)pv()});
})(window,document,${s});
})})(window.VertalConsentLib,${priv});</script>`;
    },
  };
}
