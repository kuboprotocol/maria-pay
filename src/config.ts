const env = process.env;

/** Cora configurada: client_id, certificado e chave privada (base64 ou caminho do arquivo). */
const coraReady = !!(env.CORA_CLIENT_ID && (env.CORA_CERT_BASE64 || env.CORA_CERT_PATH) && (env.CORA_KEY_BASE64 || env.CORA_KEY_PATH));

/** Inter configurado: client_id, client_secret, certificado e chave (base64 ou caminho do arquivo). */
const interReady = !!(env.INTER_CLIENT_ID && env.INTER_CLIENT_SECRET && (env.INTER_CERT_BASE64 || env.INTER_CERT_PATH) && (env.INTER_KEY_BASE64 || env.INTER_KEY_PATH));
/** Woovi configurada: só o AppID. */
const wooviReady = !!env.WOOVI_APP_ID?.trim();
const autoPsp = interReady ? 'inter' : wooviReady ? 'woovi' : coraReady ? 'cora' : undefined;

/**
 * Provedor de cada meio de pagamento em produção. Ordem: PIX_PROVIDER / BOLETO_PROVIDER, depois PSP_PROVIDER
 * (vale para os dois), depois Inter, Woovi ou Cora se as credenciais estiverem no ambiente (nessa ordem), e por fim static / none.
 * Com PSP_PROVIDER vazio, preencher as INTER_* faz o Inter passar na frente da Woovi sem mudar código.
 */
const psp = env.PSP_PROVIDER?.trim().toLowerCase() || undefined;

export const config = {
  port: Number(env.PORT ?? 3000),
  databaseUrl: env.DATABASE_URL,
  pspProvider: psp,
  pixProvider: (env.PIX_PROVIDER?.trim().toLowerCase() || psp || autoPsp || 'static') as 'static' | 'efi' | 'cora' | 'inter' | 'woovi',
  boletoProvider: (env.BOLETO_PROVIDER?.trim().toLowerCase() || psp || autoPsp || 'none') as 'none' | 'efi' | 'cora' | 'inter' | 'woovi',
  /** dias após o vencimento em que o boleto ainda é acompanhado antes de virar EXPIRED */
  boletoGraceDays: Number(process.env.BOLETO_GRACE_DAYS ?? 30),
  pixKey: process.env.PIX_KEY ?? '',
  merchantName: process.env.PIX_MERCHANT_NAME ?? 'MARIA PAY',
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
  inter: {
    clientId: env.INTER_CLIENT_ID ?? '',
    clientSecret: env.INTER_CLIENT_SECRET ?? '',
    /** .crt e .key da integração em base64 (base64 -w0 arquivo). Também aceita o PEM direto. */
    certBase64: env.INTER_CERT_BASE64 ?? '',
    keyBase64: env.INTER_KEY_BASE64 ?? '',
    certPath: env.INTER_CERT_PATH ?? '',
    keyPath: env.INTER_KEY_PATH ?? '',
    /** sandbox (padrão) ou production */
    env: (env.INTER_ENV === 'production' ? 'production' : 'sandbox') as 'sandbox' | 'production',
    /** chave Pix da conta Inter usada nas cobranças e no webhook Pix */
    pixKey: env.INTER_PIX_KEY?.trim() ?? '',
    /** conta corrente (header x-conta-corrente), só números com dígito; necessário se a integração tiver mais de uma conta */
    account: (env.INTER_ACCOUNT ?? '').replace(/\D/g, '').replace(/^0+/, ''),
  },
  woovi: {
    /** AppID da API criada em API/Plugins na Woovi (vai no header Authorization) */
    appId: env.WOOVI_APP_ID?.trim() ?? '',
    /** sandbox (padrão) ou production. Cada ambiente tem seu próprio AppID. */
    env: (env.WOOVI_ENV === 'production' ? 'production' : 'sandbox') as 'sandbox' | 'production',
    /** chave pública extra para conferir x-webhook-signature (PEM ou base64). Opcional: as chaves da Woovi já estão no código. */
    webhookPublicKey: env.WOOVI_WEBHOOK_PUBLIC_KEY?.trim() ?? '',
  },
  /**
   * Roteador Pix (InfinitePay + Woovi por lojista). Desligado por padrão: sem PIX_ROUTER_ENABLED=true nada muda.
   * Ver docs/PIX-ROUTER.md.
   */
  pixRouter: {
    enabled: env.PIX_ROUTER_ENABLED === 'true',
    /** lojistas liberados, separados por vírgula; "*" = todos; vazio = nenhum (só confirma o que já criou) */
    merchantIds: (env.PIX_ROUTER_MERCHANT_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean),
    /** 32 bytes (openssl rand -base64 32). Cifra as credenciais dos lojistas no banco. Obrigatória com o roteador ligado. */
    credentialsKey: env.PIX_ROUTER_CREDENTIALS_KEY?.trim() ?? '',
    /** tempo máximo por tentativa antes de ir para o outro provedor */
    timeoutMs: Number(env.PIX_ROUTER_TIMEOUT_MS ?? 8000),
    failover: env.PIX_ROUTER_FAILOVER !== 'false',
    defaultProvider: (env.PIX_ROUTER_DEFAULT_PROVIDER === 'woovi' ? 'woovi' : 'infinitepay') as 'infinitepay' | 'woovi',
    /** ambiente da Woovi do roteador (padrão: o mesmo de WOOVI_ENV, que é sandbox se vazio) */
    wooviEnv: (env.PIX_ROUTER_WOOVI_ENV ? (env.PIX_ROUTER_WOOVI_ENV === 'production' ? 'production' : 'sandbox') : env.WOOVI_ENV === 'production' ? 'production' : 'sandbox') as 'sandbox' | 'production',
    /** AppID da conta Woovi da PLATAFORMA, só para o modo subconta (padrão: WOOVI_APP_ID) */
    wooviPlatformAppId: env.PIX_ROUTER_WOOVI_APP_ID?.trim() || env.WOOVI_APP_ID?.trim() || '',
  },
  pspWebhookToken: process.env.PSP_WEBHOOK_TOKEN ?? '',
  publicUrl: process.env.PUBLIC_URL ?? '',
  adminToken: process.env.ADMIN_TOKEN ?? '',
  /** requisições por segundo por lojista (todas as chaves somadas) */
  rateLimitPerSecond: Number(process.env.RATE_LIMIT_PER_SECOND ?? 100),
  /** aceita URL de webhook http:// e localhost (só para desenvolvimento; o modo memória já liga sozinho) */
  allowInsecureWebhooks: process.env.WEBHOOK_ALLOW_INSECURE === 'true',
};

/** Reembolso devolve a taxa da venda ao lojista? Padrão false. Lido a cada reembolso. */
export const refundReturnsFee = () => process.env.REFUND_RETURNS_FEE === 'true';
