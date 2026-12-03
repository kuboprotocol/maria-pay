// Caixinhas: uma conta (ex.: Vertal Company) com até 10 caixinhas, uma por negócio (ex.: "Splittpeças" e
// "Dona Maria Pix"). Cada caixinha é um lojista (sp_merchants) com as próprias chaves de API, webhooks, cobranças,
// saldo e extrato. Então toda cobrança, pagamento, reembolso e taxa já fica marcado com a caixinha (merchant_id), e o
// dinheiro que entra cai no saldo daquela caixinha. O app do lojista (/app) mostra o total da conta, abre uma caixinha
// por vez (a sessão passa a apontar para ela) e avisa "Entrou R$ X na caixinha Y".
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { generateWebhookSecret, newId, type Mode } from './ids.js';
import { parseBrand } from './white-label.js';
import {
  CaixinhaError, MAX_CAIXINHAS, type AppSession, type Charge, type Merchant, type Store, type Summary,
} from './store.js';

export const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Texto do aviso de dinheiro novo (app e webhooks): "Entrou R$ 10,00 na caixinha Splittpeças" */
export const entrouTexto = (amount: number, caixinha: string) => `Entrou ${brl(amount)} na caixinha ${caixinha}`;

/** Rótulo da caixinha para webhooks e respostas da API (ajuda a separar o dinheiro de cada negócio). */
export const caixinhaTag = (m: Pick<Merchant, 'id' | 'name' | 'accountId'> | null | undefined, merchantId: string) =>
  ({ id: merchantId, name: m?.name ?? null, accountId: m?.accountId ?? null });

/** Conta do usuário da sessão (pela loja em que o usuário foi criado) e a caixinha aberta, conferida. */
export async function sessionAccount(store: Store, s: AppSession) {
  const u = await store.getUser(s.userId);
  if (!u) return null;
  const accountId = await store.ensureAccount(u.merchantId);
  return { accountId, homeMerchantId: u.merchantId };
}

/** A caixinha `id` é da mesma conta? Devolve o lojista ou null. */
async function caixinhaOf(store: Store, accountId: string, id: string) {
  const m = await store.getMerchant(id);
  if (!m) return null;
  const acc = m.accountId ?? (await store.ensureAccount(m.id));
  return acc === accountId ? m : null;
}

const balanceView = (s: Summary) => ({
  net: s.net, gross: s.gross, fees: s.fees, refunded: s.refunded, pendingAmount: s.pendingAmount, pendingCount: s.pendingCount,
  paidCount: s.paidCount, transfersIn: s.transfersIn ?? 0, transfersOut: s.transfersOut ?? 0,
});

/** Extrato de uma caixinha: o que entrou (com a taxa), reembolsos e movimentos entre caixinhas. Mais novo primeiro. */
export async function statement(store: Store, m: Merchant, mode: Mode, limit = 100) {
  const [charges, transfers] = await Promise.all([store.listCharges(m.id, mode, { limit }), store.listTransfers(m.id, mode, limit)]);
  const names = new Map<string, string>();
  const nameOf = async (id: string) => {
    if (!names.has(id)) names.set(id, (await store.getMerchant(id))?.name ?? 'outra caixinha');
    return names.get(id)!;
  };
  type Entry = { type: 'entrada' | 'reembolso' | 'movido_para_ca' | 'movido_daqui'; at: string; title: string; amount: number; fee: number; net: number; chargeId?: string; transferId?: string; otherCaixinha?: { id: string; name: string }; note?: string | null };
  const out: Entry[] = [];
  const paidOf = (c: Charge) => c.status === 'PAID' || c.status === 'REFUNDED';
  for (const c of charges.filter(paidOf)) {
    const feeKept = c.status === 'PAID' || !c.refund?.feeReturned;
    const at = (c.paidAt ?? c.createdAt).toISOString();
    out.push({
      type: 'entrada', at, chargeId: c.id, amount: c.amount, fee: feeKept ? c.fee : 0, net: c.amount - (feeKept ? c.fee : 0),
      title: c.description || (c.kind === 'boleto' ? 'Boleto pago' : 'Pix recebido'),
    });
    if (c.status === 'REFUNDED') {
      const amt = c.refund?.amount ?? c.amount;
      out.push({ type: 'reembolso', at: c.refund?.createdAt ?? c.updatedAt?.toISOString() ?? at, chargeId: c.id, amount: -amt, fee: 0, net: -amt, title: `Devolvido ao cliente${c.description ? ': ' + c.description : ''}` });
    }
  }
  for (const t of transfers) {
    const inbound = t.toMerchantId === m.id;
    const other = inbound ? t.fromMerchantId : t.toMerchantId;
    const name = await nameOf(other);
    out.push({
      type: inbound ? 'movido_para_ca' : 'movido_daqui', at: t.createdAt.toISOString(), transferId: t.id,
      amount: inbound ? t.amount : -t.amount, fee: 0, net: inbound ? t.amount : -t.amount, note: t.note,
      otherCaixinha: { id: other, name }, title: inbound ? `Veio da caixinha ${name}` : `Foi para a caixinha ${name}`,
    });
  }
  out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return out.slice(0, limit);
}

interface Helpers {
  store: Store;
  sess: (c: Context) => AppSession;
  okj: (c: Context, data: unknown, status?: number) => Response;
  err: (c: Context, status: number, error: string) => Response;
}

const nameSchema = z.string({ required_error: 'Dê um nome à caixinha.' }).trim()
  .min(2, 'O nome da caixinha precisa de pelo menos 2 letras.').max(60, 'Nome da caixinha muito longo (até 60 letras).');

/** Rotas /app/api/caixinhas* (montadas dentro da área com sessão do app do lojista). */
export function mountCaixinhaRoutes(app: Hono<any>, h: Helpers) {
  const { store, sess, okj, err } = h;
  const body = async (c: Context) => c.req.json().catch(() => ({}));
  const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? 'Dados inválidos.';

  async function ctx(c: Context) {
    const s = sess(c);
    const a = await sessionAccount(store, s);
    if (!a) return null;
    return { s, ...a };
  }

  app.get('/app/api/caixinhas', async c => {
    const x = await ctx(c);
    if (!x) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    const [acc, list] = await Promise.all([store.getAccount(x.accountId), store.listCaixinhas(x.accountId)]);
    const rows = await Promise.all(list.map(async m => ({
      id: m.id, name: m.name, logoUrl: m.brand?.logoUrl ?? null, open: m.id === x.s.merchantId, main: m.id === x.homeMerchantId,
      balance: balanceView(await store.summary(m.id, x.s.mode)),
    })));
    const sum = (k: 'net' | 'gross' | 'fees' | 'pendingAmount' | 'refunded') => rows.reduce((t, r) => t + r.balance[k], 0);
    return okj(c, {
      account: { id: x.accountId, name: acc?.name ?? '' }, limit: MAX_CAIXINHAS, mode: x.s.mode, current: x.s.merchantId,
      canCreate: rows.length < MAX_CAIXINHAS,
      total: { net: sum('net'), gross: sum('gross'), fees: sum('fees'), refunded: sum('refunded'), pendingAmount: sum('pendingAmount') },
      caixinhas: rows,
    });
  });

  app.post('/app/api/caixinhas', async c => {
    const x = await ctx(c);
    if (!x) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    const b = z.object({ name: nameSchema }).safeParse(await body(c));
    if (!b.success) return err(c, 400, firstIssue(b.error));
    const list = await store.listCaixinhas(x.accountId);
    if (list.length >= MAX_CAIXINHAS) return err(c, 409, `Você já tem ${MAX_CAIXINHAS} caixinhas, que é o limite. Renomeie uma que não usa mais.`);
    if (list.some(m => m.name.trim().toLowerCase() === b.data.name.toLowerCase())) return err(c, 409, 'Já existe uma caixinha com esse nome.');
    const id = newId('mer');
    try {
      await store.createMerchant({ id, name: b.data.name, webhookUrl: null, webhookSecret: generateWebhookSecret(), accountId: x.accountId });
    } catch (e) {
      if (e instanceof CaixinhaError && e.code === 'limite') return err(c, 409, `Você já tem ${MAX_CAIXINHAS} caixinhas, que é o limite. Renomeie uma que não usa mais.`);
      throw e;
    }
    return okj(c, { id, name: b.data.name }, 201);
  });

  app.post('/app/api/caixinhas/transfer', async c => {
    const x = await ctx(c);
    if (!x) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    const b = z.object({
      from: z.string().min(1, 'Escolha de qual caixinha sai.'), to: z.string().min(1, 'Escolha para qual caixinha vai.'),
      amount: z.number({ invalid_type_error: 'Informe o valor.' }).int().min(1, 'Informe o valor.').max(100_000_000, 'Valor acima do limite.'),
      note: z.string().trim().max(140).optional(),
    }).safeParse(await body(c));
    if (!b.success) return err(c, 400, firstIssue(b.error));
    if (b.data.from === b.data.to) return err(c, 400, 'Escolha duas caixinhas diferentes.');
    const [from, to] = await Promise.all([caixinhaOf(store, x.accountId, b.data.from), caixinhaOf(store, x.accountId, b.data.to)]);
    if (!from || !to) return err(c, 404, 'Caixinha não encontrada.');
    try {
      const t = await store.createTransfer({
        id: newId('mov'), accountId: x.accountId, mode: x.s.mode, fromMerchantId: from.id, toMerchantId: to.id,
        amount: b.data.amount, note: b.data.note || null, createdBy: x.s.userId, createdAt: new Date(),
      });
      return okj(c, { id: t.id, amount: t.amount, from: { id: from.id, name: from.name }, to: { id: to.id, name: to.name }, createdAt: t.createdAt.toISOString() }, 201);
    } catch (e) {
      if (e instanceof CaixinhaError && e.code === 'saldo') return err(c, 400, `A caixinha ${from.name} não tem saldo para mover esse valor.`);
      throw e;
    }
  });

  // Avisos: cobranças pagas em qualquer caixinha da conta depois de `since` ("Entrou R$ X na caixinha Y")
  app.get('/app/api/caixinhas/news', async c => {
    const x = await ctx(c);
    if (!x) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    const now = new Date();
    const raw = c.req.query('since');
    const since = raw ? new Date(raw) : null;
    if (!since || isNaN(+since)) return okj(c, { now: now.toISOString(), items: [] });
    const floor = new Date(now.getTime() - 24 * 3600_000); // no máximo um dia para trás
    const list = await store.listCaixinhas(x.accountId);
    const names = new Map(list.map(m => [m.id, m.name]));
    const items = await store.listPaidSince(list.map(m => m.id), x.s.mode, since < floor ? floor : since, 20);
    return okj(c, {
      now: (items.length ? items[items.length - 1].paidAt : now).toISOString(),
      items: items.map(i => ({
        chargeId: i.chargeId, caixinha: { id: i.merchantId, name: names.get(i.merchantId) ?? '' }, amount: i.amount, kind: i.kind,
        paidAt: i.paidAt.toISOString(), text: entrouTexto(i.amount, names.get(i.merchantId) ?? ''),
      })),
    });
  });

  app.get('/app/api/caixinhas/:id/statement', async c => {
    const x = await ctx(c);
    if (!x) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    const m = await caixinhaOf(store, x.accountId, c.req.param('id')!);
    if (!m) return err(c, 404, 'Caixinha não encontrada.');
    const [bal, entries] = await Promise.all([store.summary(m.id, x.s.mode), statement(store, m, x.s.mode)]);
    return okj(c, { caixinha: { id: m.id, name: m.name, open: m.id === x.s.merchantId }, balance: balanceView(bal), entries });
  });

  app.post('/app/api/caixinhas/:id/rename', async c => {
    const x = await ctx(c);
    if (!x) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    const b = z.object({ name: nameSchema, logoUrl: z.string().trim().max(500).nullable().optional() }).safeParse(await body(c));
    if (!b.success) return err(c, 400, firstIssue(b.error));
    const m = await caixinhaOf(store, x.accountId, c.req.param('id')!);
    if (!m) return err(c, 404, 'Caixinha não encontrada.');
    const others = (await store.listCaixinhas(x.accountId)).filter(o => o.id !== m.id);
    if (others.some(o => o.name.trim().toLowerCase() === b.data.name.toLowerCase())) return err(c, 409, 'Já existe uma caixinha com esse nome.');
    await store.updateMerchantName(m.id, b.data.name);
    if (b.data.logoUrl !== undefined) {
      // logo da caixinha = logo da marca branca (#13); liga/desliga a marca branca continua pela API
      let brand;
      try { brand = parseBrand({ whiteLabel: m.brand?.whiteLabel ?? false, name: m.brand?.name ?? null, logoUrl: b.data.logoUrl }); }
      catch { return err(c, 400, 'O endereço do logo precisa começar com https://'); }
      await store.updateMerchantBrand(m.id, brand);
    }
    return okj(c, { id: m.id, name: b.data.name });
  });

  // Abre a caixinha: daqui em diante o app (cobranças, links, chaves, webhooks, saldo) mostra e cria nela
  app.post('/app/api/caixinhas/:id/open', async c => {
    const x = await ctx(c);
    if (!x) return err(c, 401, 'Sessão encerrada. Entre de novo.');
    const m = await caixinhaOf(store, x.accountId, c.req.param('id')!);
    if (!m) return err(c, 404, 'Caixinha não encontrada.');
    await store.updateSessionMerchant(x.s.id, m.id);
    return okj(c, { id: m.id, name: m.name });
  });
}
