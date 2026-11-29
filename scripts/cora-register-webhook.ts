// Registra na Cora: {PUBLIC_URL}/psp/cora/{TOKEN} para o evento invoice.paid (Pix e boleto pagos).
// Rodar de novo com a mesma URL não cria outro endpoint (Idempotency-Key fixo por URL).
import { config } from '../src/config.js';
import { listCoraWebhooks, registerCoraWebhook } from '../src/providers/cora.js';

if (!config.publicUrl || !config.pspWebhookToken) {
  console.error('Defina PUBLIC_URL e PSP_WEBHOOK_TOKEN'); process.exit(1);
}
const url = `${config.publicUrl.replace(/\/$/, '')}/psp/cora/${config.pspWebhookToken}`;
console.log(`Cora ${config.cora.env}:`, await registerCoraWebhook(url));
console.log('Endpoints cadastrados:', await listCoraWebhooks());
