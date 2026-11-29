import { readFileSync } from 'node:fs';
import { Agent, fetch } from 'undici';
import { config } from '../config.js';
import type { PixProvider } from './types.js';

function efiClient() {
  const base = config.efi.sandbox ? 'https://pix-h.api.efipay.com.br' : 'https://pix.api.efipay.com.br';
  let agent: Agent | null = null;
  let token: { value: string; exp: number } | null = null;

  const getAgent = () =>
    (agent ??= new Agent({ connect: { pfx: config.efi.certBase64 ? Buffer.from(config.efi.certBase64, 'base64') : readFileSync(config.efi.certPath), passphrase: config.efi.certPassphrase } }));

  async function auth(): Promise<string> {
    if (token && token.exp > Date.now() + 30_000) return token.value;
    const basic = Buffer.from(`${config.efi.clientId}:${config.efi.clientSecret}`).toString('base64');
    const res = await fetch(`${base}/oauth/token`, {
      method: 'POST', dispatcher: getAgent(),
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials' }),
    });
    if (!res.ok) throw new Error(`Efí auth falhou: ${res.status} ${await res.text()}`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return token.value;
  }

  async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method, dispatcher: getAgent(),
      headers: { Authorization: `Bearer ${await auth()}`, 'Content-Type': 'application/json', ...extra },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Efí ${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  }

  return { call };
}

/** Efí Bank (ex-Gerencianet) — API Pix oficial com mTLS. Confirmação automática via webhook. */
export function efiProvider(): PixProvider {
  const { call } = efiClient();
  return {
    name: 'efi',
    txidLength: 32,
    async createCharge({ txid, amountCents, description, expiresIn, payer, pixKey }) {
      const body: any = {
        calendario: { expiracao: expiresIn },
        valor: { original: (amountCents / 100).toFixed(2) },
        chave: pixKey ?? config.pixKey,
        solicitacaoPagador: description?.slice(0, 140),
      };
      if (payer?.name && payer?.taxId) {
        const doc = payer.taxId.replace(/\D/g, '');
        body.devedor = { nome: payer.name, [doc.length === 14 ? 'cnpj' : 'cpf']: doc };
      }
      const cob = await call('PUT', `/v2/cob/${txid}`, body);
      if (cob.pixCopiaECola) return { brCode: cob.pixCopiaECola };
      const qr = await call('GET', `/v2/loc/${cob.loc.id}/qrcode`);
      return { brCode: qr.qrcode };
    },
    async getStatus(txid) {
      const cob = await call('GET', `/v2/cob/${txid}`);
      return { paid: cob.status === 'CONCLUIDA', endToEndId: cob.pix?.[0]?.endToEndId };
    },
    async createRandomKey() {
      const r = await call('POST', '/v2/gn/evp');
      return r.chave as string;
    },
    // Devolução Pix (padrão Bacen): PUT /v2/pix/:e2eId/devolucao/:id — id com até 35 caracteres [a-zA-Z0-9]
    async refund({ endToEndId, refundId, amountCents, reason }) {
      const id = refundId.replace(/[^A-Za-z0-9]/g, '').slice(0, 35);
      const r = await call('PUT', `/v2/pix/${encodeURIComponent(endToEndId)}/devolucao/${id}`, {
        valor: (amountCents / 100).toFixed(2),
        ...(reason ? { descricao: reason.slice(0, 140) } : {}),
      });
      if (r.status === 'NAO_REALIZADO') throw new Error(`Efí recusou a devolução: ${r.motivo ?? 'NAO_REALIZADO'}`);
      return { providerId: String(r.rtrId ?? r.id ?? id), status: r.status === 'DEVOLVIDO' ? 'COMPLETE' : 'PROCESSING' };
    },
  };
}

/** Registra a URL de webhook na Efí (a Efí acrescenta "/pix" ao final). */
export async function registerEfiWebhook(webhookUrl: string, pixKey = config.pixKey) {
  return efiClient().call('PUT', `/v2/webhook/${encodeURIComponent(pixKey)}`, { webhookUrl }, { 'x-skip-mtls-checking': 'true' });
}
