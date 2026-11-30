// Cadastra na Woovi o webhook da Dona Maria Pay: {PUBLIC_URL}/psp/woovi/{TOKEN}, evento OPENPIX:CHARGE_COMPLETED (Pix e boleto pagos).
// Rodar de novo não duplica: só cria o evento que ainda não existe para essa URL.
import { config } from '../src/config.js';
import { registerWooviWebhook } from '../src/providers/woovi.js';

if (!config.publicUrl || !config.pspWebhookToken) {
  console.error('Defina PUBLIC_URL e PSP_WEBHOOK_TOKEN'); process.exit(1);
}
if (!config.woovi.appId) { console.error('Defina WOOVI_APP_ID'); process.exit(1); }
const url = `${config.publicUrl.replace(/\/$/, '')}/psp/woovi/${config.pspWebhookToken}`;
console.log(`Woovi ${config.woovi.env}:`, await registerWooviWebhook(url));
