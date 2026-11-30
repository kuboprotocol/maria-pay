// Cadastra no Inter os dois webhooks da Dona Maria Pay:
//   Pix (por chave):  {PUBLIC_URL}/psp/inter/{TOKEN}
//   Cobrança (boleto): {PUBLIC_URL}/psp/inter/{TOKEN}/cobranca
// O Inter usa PUT nos dois, então rodar de novo só substitui a URL.
import { config } from '../src/config.js';
import { registerInterWebhooks } from '../src/providers/inter.js';

if (!config.publicUrl || !config.pspWebhookToken) {
  console.error('Defina PUBLIC_URL e PSP_WEBHOOK_TOKEN'); process.exit(1);
}
const base = `${config.publicUrl.replace(/\/$/, '')}/psp/inter/${config.pspWebhookToken}`;
console.log(`Inter ${config.inter.env}:`, await registerInterWebhooks({ pix: base, cobranca: `${base}/cobranca` }));
