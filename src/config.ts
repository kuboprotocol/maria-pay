const env = process.env;

/** Cora configurada: client_id, certificado e chave privada (base64 ou caminho do arquivo). */
const coraReady = !!(env.CORA_CLIENT_ID && (env.CORA_CERT_BASE64 || env.CORA_CERT_PATH) && (env.CORA_KEY_BASE64 || env.CORA_KEY_PATH));

/**
 * Provedor de cada meio de pagamento em produção. Ordem: PIX_PROVIDER / BOLETO_PROVIDER, depois PSP_PROVIDER
 * (vale para os dois), depois Cora se as credenciais dela estiverem no ambiente, e por fim static / none.
 */
const psp = env.PSP_PROVIDER?.trim().toLowerCase() || undefined;

export const config = {
  port: Number(env.PORT ?? 3000),
  databaseUrl: env.DATABASE_URL,
  pspProvider: psp,
  pixProvider: (env.PIX_PROVIDER || psp || (coraReady ? 'cora' : 'static')) as 'static' | 'efi' | 'cora',
  boletoProvider: (env.BOLETO_PROVIDER || psp || (coraReady ? 'cora' : 'none')) as 'none' | 'efi' | 'cora',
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
  cora: {
    clientId: env.CORA_CLIENT_ID ?? '',
    /** certificate.pem e private-key.key em base64 (base64 -w0 arquivo). Também aceita o PEM direto. */
    certBase64: env.CORA_CERT_BASE64 ?? '',
    keyBase64: env.CORA_KEY_BASE64 ?? '',
    /** alternativa para rodar local: caminho dos arquivos */
    certPath: env.CORA_CERT_PATH ?? '',
    keyPath: env.CORA_KEY_PATH ?? '',
    /** stage (padrão) ou production. Cada ambiente tem suas próprias credenciais. */
    env: (env.CORA_ENV === 'production' ? 'production' : 'stage') as 'stage' | 'production',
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
