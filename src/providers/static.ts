import { randomUUID } from 'node:crypto';
import { buildStaticBrCode } from '../brcode.js';
import { config } from '../config.js';
import type { PixProvider } from './types.js';

/**
 * Gera o BR Code localmente com a chave Pix do recebedor. Sem PSP = sem confirmação automática.
 * Chave do próprio lojista (POST /v1/pix/keys): o dinheiro vai direto para ela e o nome no QR é o do lojista.
 */
export function staticProvider(defaultKey = config.pixKey, fakeKeys = false): PixProvider {
  return {
    name: 'static',
    txidLength: 25,
    async createCharge({ txid, amountCents, description, pixKey: key, merchantName }) {
      const pixKey = key ?? defaultKey;
      if (!pixKey) throw new Error('PIX_KEY não configurada');
      return {
        brCode: buildStaticBrCode({
          pixKey, merchantName: (key && merchantName) || config.merchantName, merchantCity: config.merchantCity,
          amountCents, txid, description,
        }),
      };
    },
    async getStatus() { return null; },
    ...(fakeKeys ? { createRandomKey: async () => randomUUID() } : {}),
  };
}
