import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { config } from './config.js';
import { generateApiKey, generateWebhookSecret, hashKey, newId } from './ids.js';
import { MemoryStore, PgStore, type Store } from './store.js';

async function main() {
  let store: Store;
  if (config.databaseUrl) {
    store = new PgStore(config.databaseUrl);
  } else {
    const mem = new MemoryStore();
    store = mem;
    const merchantId = newId('mer');
    await mem.createMerchant({ id: merchantId, name: 'Dev', webhookUrl: null, webhookSecret: generateWebhookSecret() });
    const key = generateApiKey('test');
    await mem.createApiKey({ id: newId('key'), merchantId, mode: 'test', hash: hashKey(key), prefix: key.slice(0, 12) });
    console.log(`\n⚡ SniperPay em modo memória (sem DATABASE_URL)\n   Chave de teste: ${key}\n`);
  }

  serve({ fetch: createApp(store).fetch, port: config.port }, info =>
    console.log(`🎯 SniperPay rodando em http://localhost:${info.port} — provedor live: ${config.pixProvider}`),
  );
}

main();
