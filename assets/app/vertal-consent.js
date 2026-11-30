/* Vertal cookie consent — plain-JS build of vertal-consent.ts (keep in sync). */
(function(){
"use strict";
/**
 * Vertal cookie consent (shared across Vertal products). No dependencies, no framework.
 *
 * - "Aceitar" is asked once: vertal_consent=granted is a first-party cookie for 12 months, renewed on
 *   every visit (sliding), so a returning visitor is never asked again.
 * - "Recusar" lasts only for this browser session (session cookie, no expiry): the banner hides for the
 *   rest of the visit and shows again on the next visit, until the visitor accepts.
 * - The measurement pixel (vertal.js) may load ONLY after "Aceitar". "Recusar" or no answer = nothing loads.
 * - Global Privacy Control (navigator.globalPrivacyControl / Sec-GPC: 1) counts as "denied" and the
 *   banner is not shown.
 * - Server events read the same cookie from the request (readConsentCookie) and are skipped unless granted.
 */
                                           

const CONSENT_COOKIE = "vertal_consent";
const MAX_AGE = 60 * 60 * 24 * 365; // 12 months
const EVENT = "vertal:consent";

/** Parses the consent cookie out of a Cookie header (server or document.cookie). */
function readConsentCookie(cookieHeader                )                 {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== CONSENT_COOKIE) continue;
    const v = part.slice(i + 1).trim();
    return v === "granted" || v === "denied" ? v : null;
  }
  return null;
}

/** Server helper: true only when the request carries vertal_consent=granted and no Sec-GPC: 1. */
function consentGrantedFromHeaders(get                                             )          {
  if ((get("sec-gpc") || "").trim() === "1") return false;
  return readConsentCookie(get("cookie")) === "granted";
}

function gpc()          {
  try {
    return (navigator                                                  ).globalPrivacyControl === true;
  } catch {
    return false;
  }
}

/** Current choice in the browser. GPC wins over a stored "granted". */
function getConsent()                 {
  if (typeof document === "undefined") return null;
  if (gpc()) return "denied";
  const c = readConsentCookie(document.cookie);
  if (c === "granted") renew();
  return c;
}

function writeCookie(c         )       {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  // granted: 12 months (renewed on each visit). denied: session cookie (gone when the browser closes).
  const age = c === "granted" ? `; Max-Age=${MAX_AGE}` : "";
  document.cookie = `${CONSENT_COOKIE}=${c}${age}; Path=/; SameSite=Lax${secure}`;
}

let renewed = false;
/** Slides the 12-month "granted" cookie forward once per page load. */
function renew()       {
  if (renewed || typeof document === "undefined") return;
  renewed = true;
  if (readConsentCookie(document.cookie) === "granted") writeCookie("granted");
}

function setConsent(c         )       {
  if (typeof document === "undefined") return;
  writeCookie(c);
  try {
    window.dispatchEvent(new CustomEvent(EVENT, { detail: c }));
  } catch {
    /* old browsers */
  }
}

/** Runs cb once, as soon as consent is granted (now, or later when the visitor taps "Aceitar"). */
function onConsentGranted(cb            )             {
  if (typeof window === "undefined") return () => {};
  if (getConsent() === "granted") {
    cb();
    return () => {};
  }
  const h = (e       ) => {
    if ((e               ).detail === "granted" && !gpc()) {
      window.removeEventListener(EVENT, h);
      cb();
    }
  };
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
}

const CSS = `
.vtc{position:fixed;z-index:2147483000;left:16px;right:16px;bottom:16px;max-width:380px;box-sizing:border-box;
padding:16px 16px 14px;border-radius:14px;background:rgba(255,255,255,.96);color:#1d1d1f;
border:1px solid rgba(0,0,0,.08);box-shadow:0 8px 30px rgba(0,0,0,.12);
-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);
font:13px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Helvetica,Arial,sans-serif;
-webkit-font-smoothing:antialiased;animation:vtc-in .25s ease-out}
.vtc p{margin:0 0 12px;padding:0;color:inherit;font:inherit}
.vtc a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.vtc-b{display:flex;gap:8px}
.vtc button{flex:1;appearance:none;border:0;margin:0;cursor:pointer;border-radius:980px;padding:8px 14px;
font-family:inherit;font-size:13px;font-weight:500;line-height:1.2;transition:opacity .15s}
.vtc button:hover{opacity:.85}
.vtc button:focus-visible{outline:2px solid #0071e3;outline-offset:2px}
.vtc .vtc-n{background:rgba(0,0,0,.06);color:#1d1d1f}
.vtc .vtc-y{background:#1d1d1f;color:#fff}
@media (prefers-color-scheme:dark){.vtc{background:rgba(28,28,30,.94);color:#f5f5f7;border-color:rgba(255,255,255,.1)}
.vtc .vtc-n{background:rgba(255,255,255,.12);color:#f5f5f7}.vtc .vtc-y{background:#f5f5f7;color:#1d1d1f}}
@media (min-width:640px){.vtc{left:24px;right:auto;bottom:24px}}
@keyframes vtc-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.vtc{animation:none}}
`;

                                
                                    
                      
                                                                                
                  
 

/** Shows the banner when there is no choice yet (and no GPC). Safe to call more than once. */
function mountConsentBanner(o               )       {
  if (typeof document === "undefined") return;
  if (document.getElementById("vertal-consent")) return;
  if (gpc()) return;
  if (!o.force && getConsent()) return;
  if (!document.getElementById("vertal-consent-css")) {
    const st = document.createElement("style");
    st.id = "vertal-consent-css";
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const el = document.createElement("div");
  el.id = "vertal-consent";
  el.className = "vtc";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-live", "polite");
  el.setAttribute("aria-label", "Cookies");
  const p = document.createElement("p");
  p.append("Usamos um cookie de medição para entender como o site é usado. Ele só é ativado se você aceitar. ");
  const a = document.createElement("a");
  a.href = o.privacyHref;
  a.textContent = "Política de privacidade";
  p.append(a);
  const b = document.createElement("div");
  b.className = "vtc-b";
  const no = document.createElement("button");
  no.type = "button";
  no.className = "vtc-n";
  no.textContent = "Recusar";
  const yes = document.createElement("button");
  yes.type = "button";
  yes.className = "vtc-y";
  yes.textContent = "Aceitar";
  const close = (c         ) => {
    setConsent(c);
    el.remove();
  };
  no.addEventListener("click", () => close("denied"));
  yes.addEventListener("click", () => close("granted"));
  b.append(no, yes);
  el.append(p, b);
  (document.body || document.documentElement).appendChild(el);
  // Lets privacy pages offer "Preferências de cookies": window.VertalConsent.open()
}

/** Exposes window.VertalConsent = { get, open } for plain links/buttons. */
function exposeConsentGlobal(privacyHref        )       {
  if (typeof window === "undefined") return;
  (window                                         ).VertalConsent = {
    get: getConsent,
    open: () => mountConsentBanner({ privacyHref, force: true }),
  };
}

window.VertalConsentLib={readConsentCookie:readConsentCookie,getConsent:getConsent,setConsent:setConsent,onConsentGranted:onConsentGranted,mountConsentBanner:mountConsentBanner,exposeConsentGlobal:exposeConsentGlobal};
})();
