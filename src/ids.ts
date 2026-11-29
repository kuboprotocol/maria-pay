import { createHash, randomBytes } from 'node:crypto';

const ALPHA = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export function rand(n: number): string {
  // rejeição para evitar viés de módulo
  let out = '';
  while (out.length < n) {
    for (const b of randomBytes(n * 2)) {
      if (b < 248 && out.length < n) out += ALPHA[b % 62];
    }
  }
  return out;
}

export const newId = (prefix: string) => `${prefix}_${rand(24)}`;

export type Mode = 'live' | 'test';

export const generateApiKey = (mode: Mode) => `sp_${mode}_${rand(40)}`;
export const generateWebhookSecret = () => `whsec_${rand(40)}`;
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export function modeOfKey(key: string): Mode | null {
  if (key.startsWith('sp_live_')) return 'live';
  if (key.startsWith('sp_test_')) return 'test';
  return null;
}
