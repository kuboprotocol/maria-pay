import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { config } from './config.js';
import { generateApiKey, generateWebhookSecret, hashKey, newId } from './ids.js';
import { migrate } from './migrate.js';
import { MemoryStore, PgStore, type Store } from './store.js';
import { MemoryRouterStore, PgRouterStore, type RouterStore } from './pix-router/store.js';

async function main() {
  let store: Store;
  let pixRouterStore: RouterStore = new MemoryRouterStore();
  if (config.databaseUrl) {
    const pg = new PgStore(config.databaseUrl);
    await migrate(pg.sql);
    store = pg;
    pixRouterStore = new PgRouterStore(pg.sql); // só é usado com PIX_ROUTER_ENABLED=true
  } else {
    const mem = new MemoryStore();
    store = mem;
    const merchantId = newId('mer');
    await mem.createMerchant({ id: merchantId, name: 'Dev', webhookUrl: null, webhookSecret: generateWebhookSecret() });
    const key = generateApiKey('test');
    await mem.createApiKey({ id: newId('key'), merchantId, mode: 'test', hash: hashKey(key), prefix: key.slice(0, 12) });
    console.log(`\n⚡ Dona Maria Pay em modo memória (sem DATABASE_URL)\n   Chave de teste: ${key}\n`);
  }

  serve({ fetch: createApp(store, { allowInsecureWebhooks: config.allowInsecureWebhooks || !config.databaseUrl, pixRouterStore }).fetch, port: config.port }, info =>
    console.log(`Dona Maria Pay rodando em http://localhost:${info.port} — produção: Pix ${config.pixProvider}, boleto ${config.boletoProvider}` +
      (config.pixProvider === 'cora' || config.boletoProvider === 'cora' ? ` (Cora ${config.cora.env})` : '') +
      (config.pixProvider === 'inter' || config.boletoProvider === 'inter' ? ` (Inter ${config.inter.env})` : '') +
      (config.pixProvider === 'woovi' || config.boletoProvider === 'woovi' ? ` (Woovi ${config.woovi.env})` : '') +
      (config.pixRouter.enabled ? ` — roteador Pix LIGADO (InfinitePay/Woovi ${config.pixRouter.wooviEnv}, lojas: ${config.pixRouter.merchantIds.join(',') || 'nenhuma'})` : '')),
  );
  if (config.pspProvider && (process.env.PIX_PROVIDER || process.env.BOLETO_PROVIDER) && (config.pixProvider !== config.pspProvider || config.boletoProvider !== config.pspProvider)) {
    console.warn(`⚠️  PSP_PROVIDER=${config.pspProvider}, mas PIX_PROVIDER/BOLETO_PROVIDER definidos têm prioridade (Pix ${config.pixProvider}, boleto ${config.boletoProvider}).`);
  }
}

main();
