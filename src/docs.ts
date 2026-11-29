import { brandHead } from './brand.js';
import { FEES } from './fees.js';

const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const code = (lang: string, s: string) => `<pre data-lang="${lang}"><button class="cp" aria-label="Copiar">Copiar</button><code>${esc(s.trim())}</code></pre>`;

export function docsPage(baseUrl: string): string {
  const B = baseUrl || 'https://sniperpay-api-production.up.railway.app';
  const sections: [string, string, string][] = [
    ['inicio', 'Início rápido', `
      <p class="lead">A SniperPay recebe por <b>Pix</b>, <b>boleto</b> e <b>carnê</b> com uma API simples. Você cria a cobrança, mostra o QR Code ou o link de pagamento, e recebe um webhook quando o pagamento entra.</p>
      ${code('bash', 'npm install sniperpay')}
      ${code('ts', `import SniperPay from 'sniperpay';

const sp = new SniperPay(process.env.SNIPERPAY_KEY!, { baseUrl: '${B}' });

const pix = await sp.pix.create({ amount: 1990, description: 'Plano Pro' }); // R$ 19,90
pix.brCode        // Pix copia e cola
pix.brCodeBase64  // QR Code PNG pronto para <img>
pix.paymentUrl    // página de pagamento pronta para enviar ao cliente`)}
      <div class="note">Valores são sempre em <b>centavos</b>: R$ 19,90 = <code>1990</code>.</div>`],
    ['taxas', 'Taxas', `
      <p>Taxa fixa por transação <b>paga</b>. Sem mensalidade, sem adesão e sem custo por cobrança criada, cancelada ou expirada.</p>
      <div class="fees">
        <div class="fee"><span>Pix</span><b>${brl(FEES.pix)}</b><small>por Pix recebido</small></div>
        <div class="fee"><span>Boleto</span><b>${brl(FEES.boleto)}</b><small>por boleto pago (cada parcela do carnê)</small></div>
      </div>
      <p>A taxa aparece em cada cobrança (<code>fee</code> e <code>netAmount</code>) e no saldo (<code>GET /v1/merchant/balance</code>). Exemplo: um Pix de R$ 100,00 rende <b>${brl(10000 - FEES.pix)}</b> líquidos.</p>`],
    ['auth', 'Autenticação e ambientes', `
      <p>Envie a chave no header <code>Authorization</code>. Toda resposta segue o formato <code>{ "data": ..., "error": null }</code>.</p>
      ${code('bash', `curl ${B}/v1/pix/charges -H "Authorization: Bearer sp_test_..."`)}
      <table><tr><th>Chave</th><th>Uso</th></tr>
      <tr><td><code>sp_test_</code></td><td>Testes. Gera QR e boletos válidos no formato, mas nenhum dinheiro real entra. Permite <code>simulate-payment</code>.</td></tr>
      <tr><td><code>sp_live_</code></td><td>Produção. Cobranças reais.</td></tr></table>
      <div class="note warn">Nunca use a chave no front-end ou no app. Ela fica só no seu servidor.</div>`],
    ['pix', 'Cobrança Pix', `
      <p><span class="m post">POST</span> <code>/v1/pix/charges</code>. QR Code de uso único com confirmação automática e webhook.</p>
      ${code('bash', `curl -X POST ${B}/v1/pix/charges \\
  -H "Authorization: Bearer sp_test_..." -H "Content-Type: application/json" \\
  -d '{"amount":1000,"expiresIn":3600,"description":"Pedido #42",
       "customer":{"name":"Maria","email":"maria@x.com"},"metadata":{"pedido":42}}'`)}
      <table><tr><th>Campo</th><th>Tipo</th><th></th></tr>
      <tr><td><code>amount</code></td><td>int</td><td>Centavos, mínimo 100 (R$ 1,00)</td></tr>
      <tr><td><code>expiresIn</code></td><td>int</td><td>Segundos (padrão 3600)</td></tr>
      <tr><td><code>description</code></td><td>string</td><td>Até 140 caracteres</td></tr>
      <tr><td><code>customer</code></td><td>objeto</td><td>name, email, taxId, cellphone</td></tr>
      <tr><td><code>metadata</code></td><td>objeto</td><td>Seus dados, devolvidos no webhook</td></tr></table>
      <p>Também disponíveis: <span class="m get">GET</span> <code>/v1/pix/charges/:id</code>, <span class="m get">GET</span> <code>/v1/pix/charges</code>, <span class="m post">POST</span> <code>/v1/pix/charges/:id/cancel</code> e, em teste, <span class="m post">POST</span> <code>/v1/pix/charges/:id/simulate-payment</code>.</p>`],
    ['valor-fixo', 'Pix com valor fixo', `
      <p><span class="m post">POST</span> <code>/v1/pix/static</code>. QR estático e reutilizável (placa de balcão, doação). Pode ter valor fixo ou livre, mas não tem confirmação automática.</p>
      ${code('ts', `const qr = await sp.pix.staticQr({ amount: 2500, description: 'Doacao' });`)}`],
    ['chaves', 'Chaves Pix', `
      <p><span class="m post">POST</span> <code>/v1/pix/keys</code>. Sem corpo, gera uma <b>chave aleatória</b>. Com <code>{"key": "..."}</code>, cadastra uma chave existente (CPF, CNPJ, e-mail, +55 telefone). A chave mais recente passa a receber as cobranças.</p>
      ${code('ts', `await sp.pix.keys.create();                  // gera chave aleatória
await sp.pix.keys.create('financeiro@loja.com'); // cadastra existente
await sp.pix.keys.list();`)}`],
    ['boleto', 'Boleto', `
      <p><span class="m post">POST</span> <code>/v1/boletos</code>. Boleto com linha digitável, PDF e <b>Pix embutido</b>: o cliente escolhe como pagar.</p>
      ${code('ts', `const boleto = await sp.boletos.create({
  amount: 15000,                 // mínimo R$ 5,00
  dueDate: '2026-12-20',
  description: 'Mensalidade dezembro',
  customer: { name: 'Maria Silva', taxId: '529.982.247-25', email: 'maria@x.com' },
  finePercent: 2,                // multa após o vencimento (máx. 2%)
  interestMonthly: 1,            // juros ao mês
});
boleto.boleto.digitableLine; boleto.brCode; boleto.paymentUrl;`)}
      <div class="note">CPF/CNPJ do pagador é obrigatório e validado.</div>`],
    ['carne', 'Boleto parcelado (carnê)', `
      <p><span class="m post">POST</span> <code>/v1/boletos/carne</code>. De 2 a 24 parcelas mensais. Cada parcela é uma cobrança própria, com página de pagamento e webhook.</p>
      ${code('ts', `const carne = await sp.boletos.createCarne({
  totalAmount: 120000, installments: 12, firstDueDate: '2026-12-20',
  description: 'Curso anual', customer: { name: 'Maria Silva', taxId: '52998224725' },
});
await sp.boletos.getCarne(carne.carnetId); // parcelas pagas e pendentes`)}`],
    ['webhooks', 'Webhooks', `
      <p>Configure a URL com <span class="m put">PUT</span> <code>/v1/merchant/webhook</code>. A resposta traz o <code>secret</code> para validar a assinatura.</p>
      <table><tr><th>Evento</th><th>Quando</th></tr>
      <tr><td><code>charge.paid</code></td><td>Pagamento confirmado (Pix ou boleto, veja <code>data.kind</code>)</td></tr>
      <tr><td><code>charge.expired</code></td><td>A cobrança venceu sem pagamento</td></tr>
      <tr><td><code>charge.cancelled</code></td><td>A cobrança foi cancelada</td></tr></table>
      <p>Headers: <code>X-SniperPay-Event</code>, <code>X-SniperPay-Timestamp</code> e <code>X-SniperPay-Signature</code> (HMAC-SHA256 de <code>timestamp.corpo</code>). Se falhar, reenviamos depois de 5 s, 30 s e 2 min.</p>
      ${code('ts', `app.post('/webhook', express.raw({ type: '*/*' }), (req, res) => {
  const ok = SniperPay.verifyWebhook(req.body.toString(), {
    timestamp: req.header('x-sniperpay-timestamp')!,
    signature: req.header('x-sniperpay-signature')!,
  }, process.env.SNIPERPAY_WEBHOOK_SECRET!);
  if (!ok) return res.sendStatus(401);
  const { event, data } = JSON.parse(req.body);
  if (event === 'charge.paid') liberarPedido(data.metadata.pedido);
  res.sendStatus(200);
});`)}`],
    ['checkout', 'Página de pagamento', `
      <p>Toda cobrança tem <code>paymentUrl</code>: uma página pronta com QR Code, copia e cola, linha digitável do boleto e atualização automática quando o pagamento entra. Basta enviar o link ao cliente por WhatsApp, e-mail ou SMS.</p>`],
    ['saldo', 'Saldo', `
      <p><span class="m get">GET</span> <code>/v1/merchant/balance</code>. Valor bruto recebido, taxas, líquido e cobranças pendentes.</p>
      ${code('json', `{ "data": { "paidCount": 2, "gross": 11000, "fees": ${FEES.pix + FEES.boleto}, "net": ${11000 - FEES.pix - FEES.boleto}, "pendingCount": 3, "pendingAmount": 25000 }, "error": null }`)}`],
    ['v2', 'API v2: visão geral', `
      <p class="lead">A v2 reúne catálogo, clientes, cupons, checkout pronto, links de pagamento e checkout transparente. Usa a mesma chave da v1 e responde sempre em <code>{ "data": ..., "success": true, "error": null }</code>.</p>
      ${code('bash', `curl ${B}/v2/products/list -H "Authorization: Bearer sp_test_..."`)}
      <table><tr><th>HTTP</th><th>Quando</th></tr>
      <tr><td>200</td><td>Deu certo</td></tr>
      <tr><td>400</td><td>Regra de negócio recusou ou o registro não existe (ex.: <code>Customer not found</code>)</td></tr>
      <tr><td>401</td><td><code>Unauthorized</code>, <code>Invalid or inactive API key</code> ou <code>Insufficient permissions</code></td></tr>
      <tr><td>422</td><td>Corpo fora do formato: campo faltando ou de tipo errado (a mensagem diz qual)</td></tr>
      <tr><td>429</td><td>Mais de 100 requisições por segundo na loja</td></tr></table>
      <p>Toda resposta traz <code>RateLimit-Limit</code>, <code>RateLimit-Remaining</code> e <code>RateLimit-Reset</code>.</p>
      <p><b>Listas</b> aceitam <code>limit</code> (1 a 100, padrão 100), <code>after</code> e <code>before</code> (cursor) e <code>startDate</code>/<code>endDate</code> (<code>YYYY-MM-DD</code>, horário de Brasília). A resposta traz <code>pagination: { hasMore, next, before }</code>; para a próxima página, envie <code>after=next</code>.</p>
      <div class="note">Valores em centavos. Cartão ainda não está disponível: pedidos com <code>CARD</code> recebem 400 <code>CARD not available yet</code>.</div>`],
    ['v2-produtos', 'Produtos', `
      <p>Cadastre o que você vende e use nos checkouts e links. O <code>externalId</code> é o código do produto no seu sistema e não se repete.</p>
      ${code('bash', `curl -X POST ${B}/v2/products/create -H "Authorization: Bearer sp_test_..." -H "Content-Type: application/json" \\
  -d '{"externalId":"camiseta-premium","name":"Camiseta Premium","price":8990,"currency":"BRL"}'`)}
      <table><tr><th>Rota</th><th></th></tr>
      <tr><td><span class="m post">POST</span> <code>/v2/products/create</code></td><td><code>externalId</code>, <code>name</code>, <code>price</code>, <code>currency</code> e, se quiser, <code>description</code>, <code>imageUrl</code>, <code>cycle</code> (<code>WEEKLY</code>, <code>MONTHLY</code>, <code>QUARTERLY</code>, <code>SEMIANNUALLY</code>, <code>ANNUALLY</code>) e <code>trialDays</code>. O ciclo fica guardado para as assinaturas, que chegam numa próxima fase.</td></tr>
      <tr><td><span class="m get">GET</span> <code>/v2/products/list</code></td><td>Filtros: <code>id</code>, <code>externalId</code>, <code>name</code>, <code>status</code> (<code>ACTIVE</code> ou <code>ARCHIVED</code>)</td></tr>
      <tr><td><span class="m get">GET</span> <code>/v2/products/get</code></td><td>Por <code>id</code>, <code>externalId</code> ou <code>name</code></td></tr>
      <tr><td><span class="m post">POST</span> <code>/v2/products/delete?id=</code></td><td>Arquiva o produto: ele sai da lista e não entra em checkouts novos</td></tr></table>`],
    ['v2-clientes', 'Clientes', `
      <p><span class="m post">POST</span> <code>/v2/customers/create</code>. Só <code>email</code> é obrigatório. Se o cliente já existe (procuramos pelo CPF/CNPJ, depois pelo e-mail, depois pelo celular), os dados são atualizados e o cadastro existente volta. O <code>metadata</code> não muda depois de criado e só aceita texto.</p>
      ${code('json', `{ "email": "joao@exemplo.com", "name": "João Silva", "taxId": "111.444.777-35", "cellphone": "(11) 99999-9999",
  "zipCode": "01310-100", "metadata": { "plano": "premium" } }`)}
      <p>Também: <span class="m get">GET</span> <code>/v2/customers/list</code>, <span class="m get">GET</span> <code>/v2/customers/get</code> (por <code>id</code>, <code>email</code> ou <code>taxId</code>) e <span class="m post">POST</span> <code>/v2/customers/delete?id=</code>, que tira o cliente da lista sem apagar as cobranças dele.</p>`],
    ['v2-cupons', 'Cupons', `
      <p><span class="m post">POST</span> <code>/v2/coupons/create</code>. O código vira o <code>id</code> do cupom e é guardado em maiúsculas. Criar de novo com o mesmo código devolve o cupom existente.</p>
      ${code('json', `{ "code": "BEMVINDO10", "discountKind": "PERCENTAGE", "discount": 1000, "maxRedeems": -1 }`)}
      <table><tr><th>Campo</th><th></th></tr>
      <tr><td><code>discountKind</code></td><td><code>PERCENTAGE</code>: <code>discount</code> em centésimos de ponto percentual (<code>1000</code> = 10%, máximo <code>10000</code>). <code>FIXED</code>: <code>discount</code> em centavos (mínimo <code>100</code>).</td></tr>
      <tr><td><code>maxRedeems</code></td><td><code>-1</code> = sem limite. Cada pagamento confirmado conta um uso.</td></tr>
      <tr><td><code>startsAt</code>, <code>expiresAt</code></td><td>Opcionais, ISO 8601 (ex.: <code>2026-12-31T23:59:59-03:00</code>), a partir do dia seguinte</td></tr></table>
      <p>Também: <span class="m get">GET</span> <code>/v2/coupons/list</code>, <span class="m get">GET</span> <code>/v2/coupons/get?id=</code>, <span class="m post">POST</span> <code>/v2/coupons/toggle</code> (<code>{"id":"BEMVINDO10"}</code>, alterna entre <code>ACTIVE</code> e <code>DISABLED</code>) e <span class="m post">POST</span> <code>/v2/coupons/delete?id=</code>.</p>
      <div class="note">No checkout e no link, o cliente só pode usar os códigos listados em <code>coupons</code>. Sem a lista, o campo de cupom não aparece. Um cupom de 100% fecha o checkout sem cobrança, com status <code>REDEEMED</code>.</div>`],
    ['v2-checkout', 'Checkout pronto', `
      <p><span class="m post">POST</span> <code>/v2/checkouts/create</code>. Você envia os produtos e recebe a <code>url</code> de uma página de pagamento com a lista de itens, o campo de cupom, os dados do cliente e a escolha entre Pix e boleto. Cada checkout aceita um pagamento.</p>
      ${code('ts', `const checkout = await sp.v2.checkouts.create({
  items: [{ id: 'prod_...', quantity: 1 }],     // id ou externalId do produto
  methods: ['PIX', 'BOLETO'],                   // padrão: ['PIX']
  coupons: ['BEMVINDO10'],
  externalId: 'pedido-123',                     // repetir devolve o mesmo checkout
  completionUrl: 'https://seusite.com/obrigado',
  metadata: { pedido: 123 },
});
checkout.url; // envie ao cliente`)}
      <table><tr><th>Campo</th><th></th></tr>
      <tr><td><code>customerId</code></td><td>Cliente cadastrado com nome, e-mail e CPF/CNPJ: a página não pede os dados de novo</td></tr>
      <tr><td><code>dueDate</code>, <code>interest</code>, <code>fine</code></td><td>Só com <code>BOLETO</code>. <code>interest.value</code> em centésimos de % ao mês (<code>100</code> = 1%); <code>fine</code> com <code>type</code> <code>PERCENTAGE</code> (centésimos de %, até 2%) ou <code>FIXED</code> (centavos). Sem <code>dueDate</code>, o boleto vence em 3 dias úteis.</td></tr>
      <tr><td><code>returnUrl</code>, <code>completionUrl</code></td><td>Link "Voltar" e link depois do pagamento</td></tr></table>
      <p>Status: <code>PENDING</code>, <code>PAID</code>, <code>REFUNDED</code> ou <code>REDEEMED</code>. Também: <span class="m get">GET</span> <code>/v2/checkouts/list</code> (filtros <code>status</code>, <code>externalId</code>, <code>customerId</code>), <span class="m get">GET</span> <code>/v2/checkouts/get</code> (por <code>id</code>, <code>externalId</code> ou <code>customerId</code>) e <span class="m post">POST</span> <code>/v2/checkouts/refund</code>.</p>
      <p><b>UTM:</b> acrescente <code>utm_source</code>, <code>utm_medium</code>, <code>utm_campaign</code>, <code>utm_term</code> e <code>utm_content</code> à <code>url</code>. Os valores ficam no pagamento e chegam no webhook. Com <code>?skip_customer=true</code>, o Pix sai sem pedir os dados do cliente.</p>`],
    ['v2-links', 'Links de pagamento', `
      <p><span class="m post">POST</span> <code>/v2/payment-links/create</code>. Mesmo corpo do checkout, sem <code>customerId</code>. O link fica <code>ACTIVE</code> e aceita pagamentos de quantos clientes quiser: cada pagamento gera um webhook <code>checkout.completed</code> com o id dele em <code>data.payment.id</code>.</p>
      <p>Também: <span class="m get">GET</span> <code>/v2/payment-links/list</code>, <span class="m get">GET</span> <code>/v2/payment-links/get</code> e <span class="m post">POST</span> <code>/v2/payment-links/refund</code>, que recebe o id do pagamento (<code>pix_char_...</code>), não o do link.</p>`],
    ['v2-transparente', 'Checkout transparente', `
      <p><span class="m post">POST</span> <code>/v2/transparents/create</code>. Gera o Pix ou o boleto na hora, para você mostrar dentro do seu site ou app.</p>
      ${code('json', `{ "method": "PIX",
  "data": { "amount": 10000, "description": "Pedido 123", "expiresIn": 3600, "externalId": "pedido-123",
            "customer": { "name": "Maria", "taxId": "529.982.247-25", "email": "maria@x.com" },
            "coupon": "BEMVINDO10", "metadata": { "pedido": 123 }, "utm": { "source": "newsletter" } } }`)}
      <p>Pix devolve <code>brCode</code> (copia e cola) e <code>brCodeBase64</code> (QR Code). Boleto (<code>"method": "BOLETO"</code>, mínimo R$ 3,00, <code>customer</code> com nome e CPF/CNPJ obrigatório) devolve também <code>barCode</code>, <code>identificationNumber</code> (linha digitável) e <code>url</code>. Repetir o <code>externalId</code> de um Pix ainda pendente devolve o mesmo Pix.</p>
      <p>Também: <span class="m get">GET</span> <code>/v2/transparents/list</code>, <span class="m get">GET</span> <code>/v2/transparents/get?id=</code>, <span class="m get">GET</span> <code>/v2/transparents/check?id=</code> (status do Pix), <span class="m post">POST</span> <code>/v2/transparents/simulate-payment?id=</code> (só com <code>sp_test_</code>) e <span class="m post">POST</span> <code>/v2/transparents/refund</code>.</p>`],
    ['v2-reembolso', 'Reembolso', `
      <p>Sempre do valor total, só para Pix pago. Boleto não tem reembolso.</p>
      ${code('http', `POST /v2/checkouts/refund      { "id": "bill_...", "reason": "Pedido cancelado" }
POST /v2/payment-links/refund  { "id": "pix_char_..." }
POST /v2/transparents/refund   { "id": "pix_char_..." }`)}
      <p>Com chave de teste o reembolso é imediato. Em produção, a devolução é pedida ao banco (exige <code>PIX_PROVIDER=efi</code>). A resposta traz <code>id</code> (<code>tran_...</code>), <code>status</code>, <code>amount</code>, <code>reason</code> e <code>originalId</code>.</p>`],
    ['v2-webhooks', 'Webhooks da v2', `
      <p>As cobranças da v2 usam a mesma URL e a mesma assinatura (<code>X-SniperPay-Signature</code>) da v1, com estes eventos:</p>
      <table><tr><th>Evento</th><th>Quando</th></tr>
      <tr><td><code>checkout.completed</code></td><td>Pagamento confirmado num checkout ou link (também no cupom de 100%)</td></tr>
      <tr><td><code>checkout.refunded</code></td><td>Pagamento de checkout ou link reembolsado</td></tr>
      <tr><td><code>transparent.completed</code></td><td>Cobrança do checkout transparente paga</td></tr>
      <tr><td><code>transparent.refunded</code></td><td>Cobrança do checkout transparente reembolsada</td></tr></table>
      ${code('json', `{ "id": "log_...", "event": "checkout.completed", "apiVersion": 2, "devMode": false,
  "data": {
    "checkout": { "id": "bill_...", "externalId": "pedido-123", "amount": 10000, "status": "PAID", "frequency": "ONE_TIME", ... },
    "customer": { "id": "cust_...", "name": "Maria", "email": "maria@x.com", "taxId": "529.***.247-**" },
    "payerInformation": { "method": "PIX", "utms": { "source": "instagram", "medium": null, ... } },
    "payment": { "id": "pix_char_...", "method": "PIX", "amount": 10000 } } }`)}
      <p>Nos eventos de reembolso vem também <code>data.reason</code>.</p>`],
    ['v2-permissoes', 'Permissões das chaves', `
      <p>Cada chave pode ter só as permissões que a integração usa. Chaves sem lista têm acesso total. Sem a permissão da rota, a API responde 401 <code>Insufficient permissions</code>. As permissões não mudam depois: para trocar o acesso, emita outra chave.</p>
      <table><tr><th>Permissão</th><th>Rotas</th></tr>
      <tr><td><code>PRODUCT:CREATE</code> · <code>READ</code> · <code>DELETE</code></td><td>produtos</td></tr>
      <tr><td><code>CUSTOMER:CREATE</code> · <code>READ</code> · <code>DELETE</code></td><td>clientes</td></tr>
      <tr><td><code>COUPON:CREATE</code> · <code>READ</code> · <code>UPDATE</code> · <code>DELETE</code></td><td>cupons (<code>UPDATE</code> = toggle)</td></tr>
      <tr><td><code>CHECKOUT:CREATE</code> · <code>READ</code></td><td>checkouts e links de pagamento</td></tr>
      <tr><td><code>TRANSPARENT:CREATE</code> · <code>READ</code></td><td>checkout transparente (inclui simulate-payment)</td></tr>
      <tr><td><code>REFUND:CREATE</code></td><td>os três reembolsos</td></tr>
      <tr><td><code>V1:ALL</code></td><td>todas as rotas <code>/v1</code></td></tr></table>
      ${code('bash', `npm run create-key -- --merchant mer_... --mode live --permissions CHECKOUT:CREATE,CHECKOUT:READ`)}`],
    ['erros', 'Erros', `
      <table><tr><th>HTTP</th><th>Significado</th></tr>
      <tr><td>400</td><td>Campo inválido (a mensagem diz qual)</td></tr>
      <tr><td>401</td><td>API key inválida</td></tr>
      <tr><td>403</td><td>Ação só permitida em teste</td></tr>
      <tr><td>404</td><td>Cobrança não encontrada</td></tr>
      <tr><td>409</td><td>A cobrança não está mais pendente</td></tr>
      <tr><td>501</td><td>Recurso ainda não habilitado na sua conta</td></tr></table>
      <p>Estes códigos valem para a v1. A v2 segue a tabela em <a href="#v2">API v2: visão geral</a>.</p>`],
  ];

  const nav = sections.map(([id, t]) => `<a href="#${id}">${t}</a>`).join('');
  const body = sections.map(([id, t, h]) => `<section id="${id}"><h2>${t}</h2>${h}</section>`).join('');

  return `<!DOCTYPE html>
<html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Documentação · SniperPay</title>
${brandHead({ title: 'Documentação · SniperPay', description: 'API de Pix, boleto, carnê, checkout e links de pagamento: guia completo com exemplos.', baseUrl: B, path: '/docs' })}
<style>
  :root{--bg:#030602;--panel:#0a0d09;--line:#1f231d;--txt:#ecece8;--mut:#9a9a92;--acc:#c9c9b4;--ok:#4ade80;--warn:#e5c07b}
  *{box-sizing:border-box;margin:0}
  body{background:var(--bg);color:var(--txt);font:15px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  header{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:12px;padding:10px 20px;background:rgba(3,6,2,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
  header img{height:44px} header .t{font-weight:700;letter-spacing:.3px} header .v{margin-left:auto;font-size:12px;color:var(--mut);border:1px solid var(--line);border-radius:99px;padding:2px 10px}
  .wrap{display:grid;grid-template-columns:230px 1fr;max-width:1180px;margin:0 auto}
  nav{position:sticky;top:65px;height:calc(100vh - 65px);overflow:auto;padding:24px 12px;border-right:1px solid var(--line)}
  nav a{display:block;padding:7px 12px;border-radius:8px;color:var(--mut);text-decoration:none;font-size:14px}
  nav a:hover,nav a.on{background:var(--panel);color:var(--txt)}
  main{padding:28px 40px 80px;min-width:0}
  section{padding:26px 0;border-bottom:1px solid var(--line);scroll-margin-top:66px} section:last-child{border:0}
  h2{font-size:22px;margin-bottom:12px;letter-spacing:-.2px}
  p{margin:10px 0;color:#d6d6d0} .lead{font-size:17px;color:var(--txt)}
  code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:1px 6px}
  pre{position:relative;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:16px;margin:14px 0;overflow:auto}
  pre code{background:none;border:0;padding:0;font-size:13px;line-height:1.6;color:#d8d8cc}
  pre:before{content:attr(data-lang);position:absolute;top:8px;left:14px;font-size:10px;text-transform:uppercase;letter-spacing:.8px;color:var(--mut)}
  pre code{display:block;margin-top:12px}
  .cp{position:absolute;top:8px;right:8px;background:transparent;color:var(--mut);border:1px solid var(--line);border-radius:6px;font-size:11px;padding:3px 8px;cursor:pointer}
  .cp:hover{color:var(--txt)}
  table{width:100%;border-collapse:collapse;margin:14px 0;font-size:14px}
  th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top} th{color:var(--mut);font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.6px}
  .note{background:var(--panel);border-left:3px solid var(--acc);padding:10px 14px;border-radius:8px;margin:14px 0;font-size:14px}
  .note.warn{border-color:var(--warn)}
  main a{color:var(--txt);text-underline-offset:3px}
  .m{font:700 11px ui-monospace,monospace;padding:2px 6px;border-radius:5px;margin-right:4px}
  .post{background:#1d2b14;color:#a3e07a} .get{background:#14232b;color:#7ac4e0} .put{background:#2b2414;color:#e0c47a}
  .fees{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:16px 0}
  .fee{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px}
  .fee span{color:var(--mut);font-size:13px;text-transform:uppercase;letter-spacing:.6px} .fee b{display:block;font-size:30px;margin:4px 0}
  .fee small{color:var(--mut)}
  @media(max-width:820px){.wrap{grid-template-columns:1fr} nav{position:static;height:auto;display:flex;gap:4px;overflow-x:auto;border-right:0;border-bottom:1px solid var(--line);padding:10px} nav a{white-space:nowrap} main{padding:16px 18px 60px}}
</style></head><body>
<header><img src="/logo.png" alt="SniperPay"><span class="t">Documentação da API</span><span class="v">v1 · v2</span></header>
<div class="wrap"><nav>${nav}</nav><main>${body}</main></div>
<script>
  document.querySelectorAll('.cp').forEach(b=>b.onclick=()=>{navigator.clipboard.writeText(b.nextElementSibling.innerText);b.textContent='Copiado';setTimeout(()=>b.textContent='Copiar',1500)});
  const links=[...document.querySelectorAll('nav a')];
  const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)links.forEach(a=>a.classList.toggle('on',a.hash==='#'+e.target.id))}),{rootMargin:"-70px 0px -70% 0px"});
  document.querySelectorAll('section').forEach(s=>io.observe(s));
</script>
</body></html>`;
}
