export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL,
  pixProvider: (process.env.PIX_PROVIDER ?? 'static') as 'static' | 'efi',
  boletoProvider: (process.env.BOLETO_PROVIDER ?? 'none') as 'none' | 'efi',
  /** dias após o vencimento em que o boleto ainda é acompanhado antes de virar EXPIRED */
  boletoGraceDays: Number(process.env.BOLETO_GRACE_DAYS ?? 30),
  pixKey: process.env.PIX_KEY ?? '',
  merchantName: process.env.PIX_MERCHANT_NAME ?? 'SNIPERPAY',
  merchantCity: process.env.PIX_MERCHANT_CITY ?? 'SAO PAULO',
  efi: {
    clientId: process.env.EFI_CLIENT_ID ?? '',
    clientSecret: process.env.EFI_CLIENT_SECRET ?? '',
    certPath: process.env.EFI_CERT_PATH ?? '',
    /** certificado .p12 em base64 (alternativa ao arquivo; ideal no Railway) */
    certBase64: process.env.EFI_CERT_BASE64 ?? '',
    certPassphrase: process.env.EFI_CERT_PASSPHRASE ?? '',
    sandbox: process.env.EFI_SANDBOX === 'true',
  },
  pspWebhookToken: process.env.PSP_WEBHOOK_TOKEN ?? '',
  publicUrl: process.env.PUBLIC_URL ?? '',
  adminToken: process.env.ADMIN_TOKEN ?? '',
  /** requisições por segundo por lojista (todas as chaves somadas) */
  rateLimitPerSecond: Number(process.env.RATE_LIMIT_PER_SECOND ?? 100),
  /** aceita URL de webhook http:// e localhost (só para desenvolvimento; o modo memória já liga sozinho) */
  allowInsecureWebhooks: process.env.WEBHOOK_ALLOW_INSECURE === 'true',
};

/** Reembolso devolve a taxa da venda ao lojista? Padrão false (como a AbacatePay). Lido a cada reembolso. */
export const refundReturnsFee = () => process.env.REFUND_RETURNS_FEE === 'true';
