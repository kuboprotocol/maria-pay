// Permissões por chave de API e limite de requisições por lojista.

/** Todas as permissões que uma chave pode ter. Chaves sem lista (null) têm todas. */
export const PERMISSIONS = [
  'CHECKOUT:CREATE', 'CHECKOUT:READ',
  'REFUND:CREATE',
  'TRANSPARENT:CREATE', 'TRANSPARENT:READ',
  'CUSTOMER:CREATE', 'CUSTOMER:READ', 'CUSTOMER:DELETE',
  'PRODUCT:CREATE', 'PRODUCT:READ', 'PRODUCT:DELETE',
  'COUPON:CREATE', 'COUPON:READ', 'COUPON:UPDATE', 'COUPON:DELETE',
  'WEBHOOK:CREATE', 'WEBHOOK:READ', 'WEBHOOK:DELETE',
  /** rotas /v1 (Pix, boleto, carnê, chaves Pix, webhook e saldo) */
  'V1:ALL',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const isPermission = (p: string): p is Permission => (PERMISSIONS as readonly string[]).includes(p);

export function parsePermissions(input: unknown): Permission[] | null {
  if (input == null) return null;
  const list = Array.isArray(input) ? input : String(input).split(',');
  const clean = [...new Set(list.map(p => String(p).trim().toUpperCase()).filter(Boolean))];
  const bad = clean.filter(p => !isPermission(p));
  if (bad.length) throw new Error(`Permissões desconhecidas: ${bad.join(', ')}. Use: ${PERMISSIONS.join(', ')}`);
  return clean as Permission[];
}

export const hasPermission = (granted: string[] | null | undefined, needed: Permission) => granted == null || granted.includes(needed);

/**
 * Janela fixa de 1 segundo por lojista (soma todas as chaves, teste e produção).
 * Fica na memória do processo: com mais de uma réplica, o limite vale por réplica.
 */
export function rateLimiter(limit: number) {
  const windows = new Map<string, { start: number; count: number }>();
  let lastSweep = Date.now();
  return (merchantId: string) => {
    const now = Date.now();
    if (now - lastSweep > 10_000) {
      for (const [k, w] of windows) if (now - w.start >= 1000) windows.delete(k);
      lastSweep = now;
    }
    let w = windows.get(merchantId);
    if (!w || now - w.start >= 1000) { w = { start: now, count: 0 }; windows.set(merchantId, w); }
    w.count++;
    return {
      allowed: w.count <= limit,
      headers: {
        'RateLimit-Limit': String(limit),
        'RateLimit-Remaining': String(Math.max(0, limit - w.count)),
        'RateLimit-Reset': String(Math.max(1, Math.ceil((w.start + 1000 - now) / 1000))),
      },
    };
  };
}
