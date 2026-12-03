// Marca branca nas páginas que o pagador vê (/pay/*). Com whiteLabel ligado, nada da marca da plataforma
// aparece: nem logo, nem nome, nem favicon/og. Aparecem o nome e o logo (HTTPS) que o próprio lojista cadastrou.
import type { Merchant, MerchantBrand } from './store.js';

const esc = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

export interface PayBrand { name: string; logoUrl: string | null }

/** Marca do lojista para as páginas /pay/*, ou null quando a página segue com a marca da plataforma. */
export function payBrandOf(m: Merchant | null | undefined): PayBrand | null {
  if (!m?.brand?.whiteLabel) return null;
  return { name: (m.brand.name || m.name).slice(0, 80), logoUrl: m.brand.logoUrl };
}

/** Valida o que o lojista envia em PUT /v1/merchant/brand. */
export function parseBrand(b: { whiteLabel?: unknown; name?: unknown; logoUrl?: unknown }): MerchantBrand {
  const name = typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 80) : null;
  let logoUrl: string | null = null;
  if (typeof b.logoUrl === 'string' && b.logoUrl.trim()) {
    const u = new URL(b.logoUrl.trim()); // lança se inválida
    if (u.protocol !== 'https:') throw new Error('logoUrl precisa ser HTTPS');
    logoUrl = u.toString();
  }
  return { whiteLabel: b.whiteLabel === true, name, logoUrl };
}

/** <head> mínimo sem ícones, og ou nome da plataforma. */
export function whiteLabelHead(title: string) {
  return `<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><meta property="og:title" content="${esc(title)}">`;
}

/** Topo da página: logo do lojista (se houver) ou o nome dele. */
export function whiteLabelLogo(b: PayBrand, cls = 'logo') {
  return b.logoUrl ? `<img class="${cls}" src="${esc(b.logoUrl)}" alt="${esc(b.name)}" referrerpolicy="no-referrer">` : `<div class="${cls}-text" style="font-weight:800;font-size:20px">${esc(b.name)}</div>`;
}

export const whiteLabelFoot = (b: PayBrand) => `Pagamento seguro · ${esc(b.name)}`;
