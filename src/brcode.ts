// Gerador de BR Code Pix (padrão EMV QRCPS do Banco Central) — "Pix Copia e Cola"

const field = (id: string, value: string) => id + String(value.length).padStart(2, '0') + value;

export function crc16(payload: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(payload, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const clean = (s: string, max: number) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 .\-]/g, '').toUpperCase().slice(0, max).trim();

export interface StaticBrCodeInput {
  pixKey: string;
  merchantName: string;
  merchantCity: string;
  amountCents?: number;
  txid?: string; // até 25 alfanuméricos
  description?: string;
}

export function buildStaticBrCode(i: StaticBrCodeInput): string {
  const mai =
    field('00', 'br.gov.bcb.pix') +
    field('01', i.pixKey) +
    (i.description ? field('02', clean(i.description, 40)) : '');

  let payload =
    field('00', '01') +
    field('01', '12') + // uso único
    field('26', mai) +
    field('52', '0000') +
    field('53', '986') +
    (i.amountCents ? field('54', (i.amountCents / 100).toFixed(2)) : '') +
    field('58', 'BR') +
    field('59', clean(i.merchantName, 25) || 'RECEBEDOR') +
    field('60', clean(i.merchantCity, 15) || 'SAO PAULO') +
    field('62', field('05', (i.txid ?? '***').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***'));

  payload += '6304';
  return payload + crc16(payload);
}

export function isValidBrCode(code: string): boolean {
  if (code.length < 8) return false;
  return crc16(code.slice(0, -4)) === code.slice(-4);
}
