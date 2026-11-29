// Registra na Efí: {PUBLIC_URL}/psp/efi/{TOKEN}  (a Efí chama .../psp/efi/{TOKEN}/pix)
import { config } from '../src/config.js';
import { registerEfiWebhook } from '../src/providers/efi.js';

if (!config.publicUrl || !config.pspWebhookToken) {
  console.error('Defina PUBLIC_URL e PSP_WEBHOOK_TOKEN'); process.exit(1);
}
const url = `${config.publicUrl.replace(/\/$/, '')}/psp/efi/${config.pspWebhookToken}`;
console.log(await registerEfiWebhook(url));
