// Ferramentas da Dona Maria Pay para agentes de IA (MCP e function calling).
// Cada ferramenta vira uma chamada à API REST, com a mesma chave, permissões e modo (teste/produção).
import { z, type ZodRawShape } from 'zod';

export type HttpMethod = 'GET' | 'POST' | 'PUT';
export interface ApiRequest { method: HttpMethod; path: string; query?: Record<string, unknown>; body?: unknown }

/** Grupos de ferramentas. Dá para carregar só alguns (MARIAPAY_TOOLSETS ou ?toolsets=). */
export const TOOLSETS = ['pix', 'boleto', 'billing', 'catalog', 'webhooks', 'account', 'v1'] as const;
export type Toolset = (typeof TOOLSETS)[number];

export interface ToolAnnotations { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  toolset: Toolset;
  /** permissão da chave exigida pela rota (null = rota pública) */
  permission: string | null;
  /** só faz sentido com chave sp_test_ (simulação de pagamento) */
  testOnly?: boolean;
  annotations: ToolAnnotations;
  input: ZodRawShape;
  request: (args: any) => ApiRequest;
}

// ---------- Pedaços de schema ----------
const cents = (min: number, what: string) => z.number().int().min(min).max(100_000_000)
  .describe(`${what} em centavos (R$ 19,90 = 1990). Mínimo ${min}. / ${what} in cents (BRL).`);
const date = (d: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD').describe(d);
const meta = z.record(z.unknown()).describe('Seus dados livres, devolvidos nos webhooks. / Free-form metadata echoed in webhooks.');

const address = z.object({
  zipCode: z.string().describe('CEP, 8 dígitos'),
  street: z.string().min(1).max(200),
  number: z.string().min(1).max(20),
  neighborhood: z.string().min(1).max(120).describe('Bairro'),
  city: z.string().min(1).max(120),
  state: z.string().length(2).describe('UF, ex.: SP'),
  complement: z.string().max(120).optional(),
}).describe('Endereço do pagador (alguns provedores exigem no boleto). / Payer address.');

const payer = z.object({
  name: z.string().min(1).max(200).describe('Nome do pagador / payer name'),
  taxId: z.string().max(30).describe('CPF ou CNPJ / Brazilian tax id'),
  email: z.string().email().optional(),
  cellphone: z.string().max(30).optional(),
  address: address.optional(),
});

const page = {
  limit: z.number().int().min(1).max(100).optional().describe('Itens por página (1 a 100, padrão 100). / Page size.'),
  after: z.string().optional().describe('Cursor `pagination.next` da página anterior. / Next-page cursor.'),
  before: z.string().optional().describe('Cursor `pagination.before`. / Previous-page cursor.'),
  startDate: date('Criados a partir de (YYYY-MM-DD). / Created on or after.').optional(),
  endDate: date('Criados até (YYYY-MM-DD). / Created on or before.').optional(),
};
const pageQuery = (a: any) => ({ limit: a.limit, after: a.after, before: a.before, startDate: a.startDate, endDate: a.endDate });

const idArg = (what: string) => ({ id: z.string().min(1).describe(`Id ${what}. / ${what} id.`) });
const refundArgs = (what: string) => ({
  id: z.string().min(1).describe(`Id ${what}. / ${what} id.`),
  reason: z.string().max(500).optional().describe('Motivo do reembolso. / Refund reason.'),
});

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const CREATE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const DELETE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const checkoutCreate = {
  items: z.array(z.object({
    id: z.string().min(1).describe('Id do produto (prod_...) / product id'),
    quantity: z.number().int().min(1).max(100_000).default(1),
  })).min(1).max(100).describe('Produtos já cadastrados (create_product). / Products created with create_product.'),
  methods: z.array(z.enum(['PIX', 'BOLETO'])).optional().describe('Formas de pagamento aceitas (padrão: PIX). BOLETO só com total de R$ 10,00 ou mais. / Accepted methods; BOLETO needs a total of at least BRL 10.00.'),
  returnUrl: z.string().url().optional().describe('Link do botão "voltar". / Back button URL.'),
  completionUrl: z.string().url().optional().describe('Para onde o cliente vai depois de pagar. / Redirect after payment.'),
  coupons: z.array(z.string().min(1).max(100)).max(50).optional().describe('Códigos de cupom aceitos. / Allowed coupon codes.'),
  externalId: z.string().min(1).max(200).optional().describe('Seu id do pedido. / Your order id.'),
  metadata: meta.optional(),
};
const checkoutFilters = {
  status: z.enum(['PENDING', 'PAID', 'EXPIRED', 'CANCELLED', 'REFUNDED']).optional(),
  externalId: z.string().optional(),
  customerId: z.string().optional(),
};

function v2Billing(prefix: '/checkouts' | '/payment-links', name: 'checkout' | 'payment_link', pt: string, en: string): ToolDef[] {
  const link = name === 'payment_link';
  return [
    {
      name: `create_${name}`, title: `Criar ${pt}`, toolset: 'billing', permission: 'CHECKOUT:CREATE', annotations: CREATE,
      description: link
        ? 'Cria um link de pagamento reutilizável (vários clientes podem pagar). Devolve `url` para compartilhar. / Creates a reusable payment link; returns a shareable `url`.'
        : 'Cria um checkout hospedado de pagamento único com produtos do catálogo. Devolve `url` da página de pagamento. / Creates a one-time hosted checkout; returns the payment page `url`.',
      input: link ? checkoutCreate : { ...checkoutCreate, customerId: z.string().optional().describe('Cliente já cadastrado (cust_...). / Existing customer id.') },
      request: a => ({ method: 'POST', path: `/v2${prefix}/create`, body: a }),
    },
    {
      name: `get_${name}`, title: `Consultar ${pt}`, toolset: 'billing', permission: 'CHECKOUT:READ', annotations: READ,
      description: `Consulta um ${pt} por id (bill_...), externalId${link ? '' : ' ou customerId'}. Informe ao menos um. / Gets a ${en} by id, externalId${link ? '' : ' or customerId'}.`,
      input: { id: z.string().optional(), externalId: z.string().optional(), ...(link ? {} : { customerId: z.string().optional() }) },
      request: a => ({ method: 'GET', path: `/v2${prefix}/get`, query: a }),
    },
    {
      name: `list_${name}s`, title: `Listar ${pt}s`, toolset: 'billing', permission: 'CHECKOUT:READ', annotations: READ,
      description: `Lista ${pt}s do mais novo para o mais antigo, com filtros e paginação. / Lists ${en}s, newest first.`,
      input: { ...checkoutFilters, ...page },
      request: a => ({ method: 'GET', path: `/v2${prefix}/list`, query: { status: a.status, externalId: a.externalId, customerId: a.customerId, ...pageQuery(a) } }),
    },
    {
      name: `refund_${name}`, title: `Reembolsar ${pt}`, toolset: 'billing', permission: 'REFUND:CREATE', annotations: DESTRUCTIVE,
      description: link
        ? 'Reembolsa o valor total de um pagamento feito pelo link. Use o id da cobrança individual (pix_char_/char_), não o bill_ do link. Sai do saldo; a taxa não volta. Irreversível. / Refunds one payment made through a link (use the individual charge id). Irreversible.'
        : 'Reembolsa o valor total de um checkout pago (id bill_ ou da cobrança). Sai do saldo; a taxa não volta. Irreversível. / Fully refunds a paid checkout. Irreversible.',
      input: refundArgs(link ? 'da cobrança (pix_char_/char_)' : 'do checkout (bill_) ou da cobrança'),
      request: a => ({ method: 'POST', path: `/v2${prefix}/refund`, body: a }),
    },
  ];
}

// ---------- Ferramentas ----------
export const TOOLS: ToolDef[] = [
  // ===== Pix (v2, checkout transparente) =====
  {
    name: 'create_pix_charge', title: 'Criar cobrança Pix', toolset: 'pix', permission: 'TRANSPARENT:CREATE', annotations: CREATE,
    description: 'Cria uma cobrança Pix (QR Code de uso único, confirmação automática e webhook `transparent.completed`). Devolve `brCode` (copia e cola), `url` (página de pagamento) e `id` (pix_char_...). Taxa de R$ 0,49 só quando pago (R$ 0,25 para desenvolvedores com API key própria). / Creates a single-use Pix charge; returns `brCode`, payment `url` and `id`.',
    input: {
      amount: cents(100, 'Valor'),
      description: z.string().max(500).optional().describe('Descrição que o pagador vê. / Description shown to the payer.'),
      expiresIn: z.number().int().min(300).max(2_592_000).optional().describe('Validade em segundos (300 a 2592000, padrão 3600). / Expiry in seconds.'),
      customer: payer.optional().describe('Pagador (opcional no Pix). / Payer (optional for Pix).'),
      externalId: z.string().min(1).max(200).optional().describe('Seu id do pedido; repetir com uma cobrança pendente devolve a mesma. / Your order id (idempotent while pending).'),
      coupon: z.string().max(100).optional().describe('Código de cupom. / Coupon code.'),
      metadata: meta.optional(),
    },
    request: a => ({ method: 'POST', path: '/v2/transparents/create', body: { method: 'PIX', data: a } }),
  },
  {
    name: 'get_charge', title: 'Consultar cobrança', toolset: 'pix', permission: 'TRANSPARENT:READ', annotations: READ,
    description: 'Consulta uma cobrança Pix ou boleto criada por create_pix_charge/create_boleto (status, valor, taxa, datas, links). / Gets a Pix or boleto charge with its current status.',
    input: idArg('da cobrança (pix_char_... ou bole_...)'),
    request: a => ({ method: 'GET', path: '/v2/transparents/get', query: { id: a.id } }),
  },
  {
    name: 'check_pix_status', title: 'Ver status do Pix', toolset: 'pix', permission: 'TRANSPARENT:READ', annotations: READ,
    description: 'Status rápido de um Pix: PENDING, PAID, EXPIRED, CANCELLED ou REFUNDED. / Quick Pix status check.',
    input: idArg('do Pix (pix_char_...)'),
    request: a => ({ method: 'GET', path: '/v2/transparents/check', query: { id: a.id } }),
  },
  {
    name: 'list_charges', title: 'Listar cobranças', toolset: 'pix', permission: 'TRANSPARENT:READ', annotations: READ,
    description: 'Lista cobranças Pix e boleto (extrato de vendas), da mais nova para a mais antiga, com filtros e paginação. / Lists Pix and boleto charges (sales statement), newest first.',
    input: {
      method: z.enum(['PIX', 'BOLETO']).optional(),
      status: z.enum(['PENDING', 'PAID', 'EXPIRED', 'CANCELLED', 'REFUNDED']).optional(),
      externalId: z.string().optional(),
      ...page,
    },
    request: a => ({ method: 'GET', path: '/v2/transparents/list', query: { method: a.method, status: a.status, externalId: a.externalId, ...pageQuery(a) } }),
  },
  {
    name: 'simulate_pix_payment', title: 'Simular pagamento Pix (teste)', toolset: 'pix', permission: 'TRANSPARENT:CREATE', testOnly: true, annotations: WRITE,
    description: 'Só com chave sp_test_: marca um Pix pendente como pago e dispara os webhooks, como se o cliente tivesse pago. Nenhum dinheiro se move. / Test mode only: marks a pending Pix as paid and fires webhooks.',
    input: idArg('do Pix pendente (pix_char_...)'),
    request: a => ({ method: 'POST', path: '/v2/transparents/simulate-payment', body: { id: a.id } }),
  },
  {
    name: 'refund_charge', title: 'Reembolsar cobrança', toolset: 'pix', permission: 'REFUND:CREATE', annotations: DESTRUCTIVE,
    description: 'Reembolsa o valor total de uma cobrança paga (Pix devolvido ao pagador). Sai do saldo e a taxa não volta. Irreversível: confirme com o usuário antes. / Fully refunds a paid charge. Irreversible: confirm with the user first.',
    input: refundArgs('da cobrança paga (pix_char_...)'),
    request: a => ({ method: 'POST', path: '/v2/transparents/refund', body: a }),
  },
  {
    name: 'cancel_charge', title: 'Cancelar cobrança', toolset: 'pix', permission: 'V1:ALL', annotations: DESTRUCTIVE,
    description: 'Cancela uma cobrança Pix ou boleto ainda pendente (o QR/boleto deixa de valer). Não serve para cobrança paga: use refund_charge. / Cancels a pending Pix or boleto charge.',
    input: {
      ...idArg('da cobrança pendente'),
      method: z.enum(['PIX', 'BOLETO']).optional().describe('Padrão: pelo prefixo do id (pix_char_ = PIX). / Defaults from the id prefix.'),
    },
    request: a => {
      const pix = a.method ? a.method === 'PIX' : String(a.id).startsWith('pix_char_');
      return { method: 'POST', path: `/v1/${pix ? 'pix/charges' : 'boletos'}/${encodeURIComponent(a.id)}/cancel` };
    },
  },
  {
    name: 'create_static_pix_qr', title: 'QR Pix estático', toolset: 'pix', permission: 'V1:ALL', annotations: WRITE,
    description: 'Gera um QR Pix estático e reutilizável (balcão, doação), com valor fixo ou livre. Não tem confirmação automática; para rastrear o pagamento use create_pix_charge. / Builds a reusable static Pix QR (no automatic confirmation).',
    input: {
      amount: z.number().int().min(1).max(100_000_000).optional().describe('Centavos; sem valor = valor livre. / Cents; omit for open amount.'),
      description: z.string().max(40).optional(),
    },
    request: a => ({ method: 'POST', path: '/v1/pix/static', body: a }),
  },

  // ===== Boleto e carnê =====
  {
    name: 'create_boleto', title: 'Criar boleto', toolset: 'boleto', permission: 'TRANSPARENT:CREATE', annotations: CREATE,
    description: 'Cria um boleto (com QR Pix quando o provedor suporta). Exige pagador com nome e CPF/CNPJ. Valor a partir de R$ 10,00 (1000 centavos), já com cupom. Taxa de R$ 5,25 (R$ 3,15 para desenvolvedores com API key própria) só quando pago. Devolve linha digitável (`identificationNumber`), `barCode` e `url`. / Creates a boleto; requires payer name and tax id.',
    input: {
      amount: cents(1000, 'Valor'),
      customer: payer.describe('Pagador (obrigatório). / Payer (required).'),
      dueDate: date('Vencimento YYYY-MM-DD (padrão: 3 dias úteis). / Due date.').optional(),
      description: z.string().max(500).optional(),
      interest: z.object({ value: z.number().int().min(0) }).optional().describe('Juros ao mês, em centésimos de % (100 = 1%). / Monthly interest.'),
      fine: z.object({ value: z.number().int().min(0), type: z.enum(['PERCENTAGE', 'FIXED']) }).optional().describe('Multa por atraso. / Late fine.'),
      externalId: z.string().min(1).max(200).optional(),
      coupon: z.string().max(100).optional(),
      metadata: meta.optional(),
    },
    request: a => ({ method: 'POST', path: '/v2/transparents/create', body: { method: 'BOLETO', data: a } }),
  },
  {
    name: 'create_carne', title: 'Criar carnê', toolset: 'boleto', permission: 'V1:ALL', annotations: CREATE,
    description: 'Cria um carnê: o valor total dividido em 2 a 24 boletos mensais (cada parcela de no mínimo R$ 10,00). / Creates an installment plan of 2-24 monthly boletos (each at least BRL 10.00).',
    input: {
      description: z.string().min(1).max(255),
      customer: payer.describe('Pagador (obrigatório). / Payer (required).'),
      totalAmount: z.number().int().min(2000).max(1_000_000_000).describe('Valor total em centavos; cada parcela precisa ser de pelo menos 1000 (R$ 10,00). / Total in cents; each installment at least 1000.'),
      installments: z.number().int().min(2).max(24).describe('Número de parcelas. / Number of installments.'),
      firstDueDate: date('Vencimento da 1ª parcela (YYYY-MM-DD). / First due date.'),
      finePercent: z.number().min(0).max(2).optional().describe('Multa em % (máx. 2). / Fine %.'),
      interestMonthly: z.number().min(0).max(10).optional().describe('Juros em % ao mês. / Monthly interest %.'),
      metadata: meta.optional(),
    },
    request: a => ({ method: 'POST', path: '/v1/boletos/carne', body: a }),
  },
  {
    name: 'get_carne', title: 'Consultar carnê', toolset: 'boleto', permission: 'V1:ALL', annotations: READ,
    description: 'Consulta um carnê e o status de cada parcela. / Gets an installment plan and each installment status.',
    input: { carnetId: z.string().min(1).describe('Id do carnê (carnetId). / Plan id.') },
    request: a => ({ method: 'GET', path: `/v1/boletos/carne/${encodeURIComponent(a.carnetId)}` }),
  },

  // ===== Checkout hospedado e links =====
  ...v2Billing('/checkouts', 'checkout', 'checkout', 'checkout'),
  ...v2Billing('/payment-links', 'payment_link', 'link de pagamento', 'payment link'),

  // ===== Catálogo: produtos, clientes, cupons =====
  {
    name: 'create_product', title: 'Criar produto', toolset: 'catalog', permission: 'PRODUCT:CREATE', annotations: WRITE,
    description: 'Cadastra um produto para usar em checkouts e links. / Creates a product for checkouts and links.',
    input: {
      externalId: z.string().min(1).max(200).describe('Seu id do produto (único). / Your product id.'),
      name: z.string().min(1).max(200),
      price: cents(1, 'Preço'),
      description: z.string().max(2000).optional(),
      imageUrl: z.string().url().optional(),
    },
    request: a => ({ method: 'POST', path: '/v2/products/create', body: a }),
  },
  {
    name: 'get_product', title: 'Consultar produto', toolset: 'catalog', permission: 'PRODUCT:READ', annotations: READ,
    description: 'Consulta um produto por id (prod_...), externalId ou nome. / Gets a product.',
    input: { id: z.string().optional(), externalId: z.string().optional(), name: z.string().optional() },
    request: a => ({ method: 'GET', path: '/v2/products/get', query: a }),
  },
  {
    name: 'list_products', title: 'Listar produtos', toolset: 'catalog', permission: 'PRODUCT:READ', annotations: READ,
    description: 'Lista produtos ativos (ou arquivados). / Lists products.',
    input: { status: z.enum(['ACTIVE', 'ARCHIVED']).optional(), name: z.string().optional(), externalId: z.string().optional(), ...page },
    request: a => ({ method: 'GET', path: '/v2/products/list', query: { status: a.status, name: a.name, externalId: a.externalId, ...pageQuery(a) } }),
  },
  {
    name: 'delete_product', title: 'Arquivar produto', toolset: 'catalog', permission: 'PRODUCT:DELETE', annotations: DELETE,
    description: 'Arquiva um produto (some do catálogo; checkouts antigos continuam). / Archives a product.',
    input: idArg('do produto (prod_...)'),
    request: a => ({ method: 'POST', path: '/v2/products/delete', body: { id: a.id } }),
  },
  {
    name: 'create_customer', title: 'Cadastrar cliente', toolset: 'catalog', permission: 'CUSTOMER:CREATE', annotations: WRITE,
    description: 'Cadastra ou atualiza um cliente (o mesmo CPF/CNPJ, e-mail ou celular atualiza o existente). / Creates or updates (upsert) a customer.',
    input: {
      email: z.string().email(),
      name: z.string().min(1).max(200).optional(),
      cellphone: z.string().max(30).optional(),
      taxId: z.string().max(30).optional().describe('CPF ou CNPJ'),
      address: address.optional(),
      metadata: z.record(z.string()).optional(),
    },
    request: a => ({ method: 'POST', path: '/v2/customers/create', body: a }),
  },
  {
    name: 'get_customer', title: 'Consultar cliente', toolset: 'catalog', permission: 'CUSTOMER:READ', annotations: READ,
    description: 'Consulta um cliente por id (cust_...), e-mail ou CPF/CNPJ. / Gets a customer.',
    input: { id: z.string().optional(), email: z.string().optional(), taxId: z.string().optional() },
    request: a => ({ method: 'GET', path: '/v2/customers/get', query: a }),
  },
  {
    name: 'list_customers', title: 'Listar clientes', toolset: 'catalog', permission: 'CUSTOMER:READ', annotations: READ,
    description: 'Lista clientes, com filtros por nome, e-mail, CPF/CNPJ ou celular. / Lists customers.',
    input: { name: z.string().optional(), email: z.string().optional(), taxId: z.string().optional(), cellphone: z.string().optional(), ...page },
    request: a => ({ method: 'GET', path: '/v2/customers/list', query: { name: a.name, email: a.email, taxId: a.taxId, cellphone: a.cellphone, ...pageQuery(a) } }),
  },
  {
    name: 'delete_customer', title: 'Excluir cliente', toolset: 'catalog', permission: 'CUSTOMER:DELETE', annotations: DELETE,
    description: 'Exclui um cliente do cadastro (cobranças antigas continuam). / Deletes a customer.',
    input: idArg('do cliente (cust_...)'),
    request: a => ({ method: 'POST', path: '/v2/customers/delete', body: { id: a.id } }),
  },
  {
    name: 'create_coupon', title: 'Criar cupom', toolset: 'catalog', permission: 'COUPON:CREATE', annotations: WRITE,
    description: 'Cria um cupom de desconto em % ou valor fixo, com limite de usos e validade. / Creates a discount coupon.',
    input: {
      code: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/).describe('Código, ex.: BEMVINDO10'),
      discountKind: z.enum(['PERCENTAGE', 'FIXED']),
      discount: z.number().int().min(1).describe('PERCENTAGE: centésimos de % (1000 = 10%, máx. 10000). FIXED: centavos (mín. 100). / Basis points or cents.'),
      maxRedeems: z.number().int().describe('Limite de usos (-1 = sem limite). / Max uses (-1 = unlimited).'),
      notes: z.string().max(500).optional(),
      startsAt: z.string().optional().describe('Início (ISO 8601).'),
      expiresAt: z.string().optional().describe('Fim (ISO 8601).'),
    },
    request: a => ({ method: 'POST', path: '/v2/coupons/create', body: a }),
  },
  {
    name: 'get_coupon', title: 'Consultar cupom', toolset: 'catalog', permission: 'COUPON:READ', annotations: READ,
    description: 'Consulta um cupom pelo código. / Gets a coupon by code.',
    input: idArg('do cupom (é o próprio código, ex.: BEMVINDO10)'),
    request: a => ({ method: 'GET', path: '/v2/coupons/get', query: { id: a.id } }),
  },
  {
    name: 'list_coupons', title: 'Listar cupons', toolset: 'catalog', permission: 'COUPON:READ', annotations: READ,
    description: 'Lista cupons. / Lists coupons.',
    input: { status: z.enum(['ACTIVE', 'EXPIRED', 'DISABLED']).optional(), ...page },
    request: a => ({ method: 'GET', path: '/v2/coupons/list', query: { status: a.status, ...pageQuery(a) } }),
  },
  {
    name: 'toggle_coupon', title: 'Ativar/desativar cupom', toolset: 'catalog', permission: 'COUPON:UPDATE', annotations: WRITE,
    description: 'Liga ou desliga um cupom (alterna entre ACTIVE e DISABLED). / Toggles a coupon on or off.',
    input: idArg('do cupom (é o próprio código, ex.: BEMVINDO10)'),
    request: a => ({ method: 'POST', path: '/v2/coupons/toggle', body: { id: a.id } }),
  },
  {
    name: 'delete_coupon', title: 'Excluir cupom', toolset: 'catalog', permission: 'COUPON:DELETE', annotations: DELETE,
    description: 'Exclui um cupom. / Deletes a coupon.',
    input: idArg('do cupom (é o próprio código, ex.: BEMVINDO10)'),
    request: a => ({ method: 'POST', path: '/v2/coupons/delete', body: { id: a.id } }),
  },

  // ===== Webhooks =====
  {
    name: 'create_webhook', title: 'Cadastrar webhook', toolset: 'webhooks', permission: 'WEBHOOK:CREATE', annotations: WRITE,
    description: 'Cadastra uma URL HTTPS pública para receber eventos. Sem `secret`, a Dona Maria Pay gera um e mostra só nesta resposta: guarde-o. / Registers an HTTPS endpoint for events; a generated secret is shown only once.',
    input: {
      name: z.string().min(1).max(200),
      endpoint: z.string().url().describe('URL HTTPS pública. / Public HTTPS URL.'),
      events: z.array(z.enum([
        'checkout.completed', 'checkout.refunded', 'checkout.disputed', 'checkout.lost',
        'transparent.completed', 'transparent.refunded', 'transparent.disputed', 'transparent.lost',
      ])).min(1).describe('Eventos. Pix/boleto avulso: transparent.*; checkout e link: checkout.*'),
      secret: z.string().min(32).max(512).optional().describe('Seu secret (32+ caracteres). / Your secret.'),
    },
    request: a => ({ method: 'POST', path: '/v2/webhooks/create', body: a }),
  },
  {
    name: 'list_webhooks', title: 'Listar webhooks', toolset: 'webhooks', permission: 'WEBHOOK:READ', annotations: READ,
    description: 'Lista webhooks cadastrados (busca por nome, id ou URL). / Lists webhooks.',
    input: { search: z.string().optional(), ...page },
    request: a => ({ method: 'GET', path: '/v2/webhooks/list', query: { search: a.search, ...pageQuery(a) } }),
  },
  {
    name: 'get_webhook', title: 'Consultar webhook', toolset: 'webhooks', permission: 'WEBHOOK:READ', annotations: READ,
    description: 'Consulta um webhook. / Gets a webhook.',
    input: idArg('do webhook (webh_...)'),
    request: a => ({ method: 'GET', path: '/v2/webhooks/get', query: { id: a.id } }),
  },
  {
    name: 'delete_webhook', title: 'Excluir webhook', toolset: 'webhooks', permission: 'WEBHOOK:DELETE', annotations: DELETE,
    description: 'Exclui um webhook (para de receber eventos). / Deletes a webhook.',
    input: idArg('do webhook (webh_...)'),
    request: a => ({ method: 'POST', path: '/v2/webhooks/delete', body: { id: a.id } }),
  },

  // ===== Conta =====
  {
    name: 'get_balance', title: 'Saldo', toolset: 'account', permission: 'V1:ALL', annotations: READ,
    description: 'Saldo do modo da chave: recebido bruto, taxas, reembolsado e líquido, em centavos e formatado. / Balance: gross, fees, refunded and net.',
    input: {},
    request: () => ({ method: 'GET', path: '/v1/merchant/balance' }),
  },
  {
    name: 'get_fee_table', title: 'Tabela de taxas', toolset: 'account', permission: null, annotations: READ,
    description: 'Taxas da Dona Maria Pay por forma de pagamento (cobradas só quando pago): fee = Donas/plataforma, developerFee = desenvolvedores com API key própria. / Fee table (charged only when paid): fee = platform tier, developerFee = developer tier.',
    input: {},
    request: () => ({ method: 'GET', path: '/fees' }),
  },
  {
    name: 'list_pix_keys', title: 'Listar chaves Pix', toolset: 'account', permission: 'V1:ALL', annotations: READ,
    description: 'Lista as chaves Pix da loja; a mais recente recebe as cobranças. / Lists the store Pix keys.',
    input: {},
    request: () => ({ method: 'GET', path: '/v1/pix/keys' }),
  },
  {
    name: 'register_pix_key', title: 'Cadastrar chave Pix', toolset: 'account', permission: 'V1:ALL', annotations: WRITE,
    description: 'Cadastra uma chave Pix existente (CPF, CNPJ, e-mail, +55 telefone ou aleatória) ou, sem `key`, gera uma aleatória quando o provedor permite. / Registers or generates a Pix key.',
    input: { key: z.string().max(77).optional() },
    request: a => ({ method: 'POST', path: '/v1/pix/keys', body: a }),
  },
  {
    name: 'set_legacy_webhook_url', title: 'URL de webhook (v1)', toolset: 'account', permission: 'V1:ALL', annotations: WRITE,
    description: 'Define (ou remove, com null) a URL única de webhook da conta, usada pelas cobranças v1. Prefira create_webhook. / Sets the account-level v1 webhook URL.',
    input: { url: z.string().url().nullable() },
    request: a => ({ method: 'PUT', path: '/v1/merchant/webhook', body: { url: a.url } }),
  },

  // ===== API v1 (cobranças simples) =====
  {
    name: 'v1_create_pix_charge', title: 'Criar Pix (v1)', toolset: 'v1', permission: 'V1:ALL', annotations: CREATE,
    description: 'Cria uma cobrança Pix pela API v1 (webhook `charge.paid`). Para integrações novas prefira create_pix_charge. / Creates a Pix charge via API v1.',
    input: {
      amount: cents(100, 'Valor'),
      expiresIn: z.number().int().min(60).max(2_592_000).optional().describe('Segundos (padrão 3600).'),
      description: z.string().max(140).optional(),
      customer: z.object({ name: z.string().min(2).max(200).optional(), email: z.string().email().optional(), taxId: z.string().max(20).optional(), cellphone: z.string().max(20).optional() }).optional(),
      metadata: meta.optional(),
    },
    request: a => ({ method: 'POST', path: '/v1/pix/charges', body: a }),
  },
  {
    name: 'v1_create_boleto', title: 'Criar boleto (v1)', toolset: 'v1', permission: 'V1:ALL', annotations: CREATE,
    description: 'Cria um boleto pela API v1 (a partir de R$ 10,00, multa e juros em %). / Creates a boleto via API v1 (min BRL 10.00).',
    input: {
      amount: cents(1000, 'Valor'),
      dueDate: date('Vencimento YYYY-MM-DD.'),
      description: z.string().min(1).max(255),
      customer: payer.describe('Pagador (obrigatório). / Payer (required).'),
      finePercent: z.number().min(0).max(2).optional(),
      interestMonthly: z.number().min(0).max(10).optional(),
      metadata: meta.optional(),
    },
    request: a => ({ method: 'POST', path: '/v1/boletos', body: a }),
  },
  {
    name: 'v1_get_charge', title: 'Consultar cobrança (v1)', toolset: 'v1', permission: 'V1:ALL', annotations: READ,
    description: 'Consulta uma cobrança v1 (Pix ou boleto) já atualizada com o provedor. / Gets a v1 charge.',
    input: { kind: z.enum(['pix', 'boleto']), id: z.string().min(1) },
    request: a => ({ method: 'GET', path: `/v1/${a.kind === 'pix' ? 'pix/charges' : 'boletos'}/${encodeURIComponent(a.id)}` }),
  },
  {
    name: 'v1_list_charges', title: 'Listar cobranças (v1)', toolset: 'v1', permission: 'V1:ALL', annotations: READ,
    description: 'Lista as cobranças v1 mais recentes de um tipo. / Lists recent v1 charges.',
    input: { kind: z.enum(['pix', 'boleto']), limit: z.number().int().min(1).max(100).optional() },
    request: a => ({ method: 'GET', path: `/v1/${a.kind === 'pix' ? 'pix/charges' : 'boletos'}`, query: { limit: a.limit } }),
  },
  {
    name: 'v1_simulate_payment', title: 'Simular pagamento (v1, teste)', toolset: 'v1', permission: 'V1:ALL', testOnly: true, annotations: WRITE,
    description: 'Só com chave sp_test_: marca uma cobrança v1 pendente (Pix ou boleto) como paga. / Test mode only: marks a pending v1 charge as paid.',
    input: { kind: z.enum(['pix', 'boleto']), id: z.string().min(1) },
    request: a => ({ method: 'POST', path: `/v1/${a.kind === 'pix' ? 'pix/charges' : 'boletos'}/${encodeURIComponent(a.id)}/simulate-payment` }),
  },
];

export interface ToolFilter {
  /** modo da chave; em 'live' as ferramentas de simulação somem (a não ser que allowSimulate) */
  mode?: 'test' | 'live' | 'unknown';
  allowSimulate?: boolean;
  /** permissões da chave (null/undefined = todas) */
  permissions?: string[] | null;
  toolsets?: string[] | null;
}

export function parseToolsets(input: string | null | undefined): Toolset[] | null {
  if (!input) return null;
  const list = input.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!list.length || list.includes('all')) return null;
  const bad = list.filter(s => !(TOOLSETS as readonly string[]).includes(s));
  if (bad.length) throw new Error(`Toolsets desconhecidos: ${bad.join(', ')}. Use: ${TOOLSETS.join(', ')}`);
  return list as Toolset[];
}

export function selectTools(f: ToolFilter = {}): ToolDef[] {
  return TOOLS.filter(t =>
    (!f.toolsets || f.toolsets.includes(t.toolset)) &&
    (!t.testOnly || f.mode !== 'live' || f.allowSimulate) &&
    (t.permission == null || f.permissions == null || f.permissions.includes(t.permission)));
}

export const findTool = (name: string) => TOOLS.find(t => t.name === name);
