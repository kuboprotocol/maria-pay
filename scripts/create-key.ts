// Uso: npm run create-key -- --name "Minha Loja" [--mode live|test] [--merchant mer_xxx] [--permissions CHECKOUT:CREATE,CUSTOMER:READ]
// Sem --permissions a chave tem acesso total. Lojista novo: --fee-tier platform (padrão) | developer.
import { generateApiKey, generateWebhookSecret, hashKey, newId, type Mode } from '../src/ids.js';
import { parsePermissions } from '../src/permissions.js';
import { PgStore } from '../src/store.js';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };

const url = process.env.DATABASE_URL;
if (!url) { console.error('Defina DATABASE_URL'); process.exit(1); }
const store = new PgStore(url);
const mode = (arg('mode') ?? 'test') as Mode;
let permissions: string[] | null = null;
try { permissions = parsePermissions(arg('permissions')); } catch (e) { console.error((e as Error).message); process.exit(1); }

let merchantId = arg('merchant');
if (!merchantId) {
  merchantId = newId('mer');
  const feeTier = arg('fee-tier') === 'developer' ? 'developer' : 'platform';
  await store.createMerchant({ id: merchantId, name: arg('name') ?? 'Lojista', webhookUrl: null, webhookSecret: generateWebhookSecret(), feeTier });
}
const key = generateApiKey(mode);
await store.createApiKey({ id: newId('key'), merchantId, mode, hash: hashKey(key), prefix: key.slice(0, 12), permissions });

console.log(`\nLojista: ${merchantId}\nModo:    ${mode}\nAcesso:  ${permissions ? permissions.join(', ') : 'total'}\nAPI key: ${key}\n\n⚠️  Guarde agora — ela não será exibida de novo.\n`);
await store.sql.end();
