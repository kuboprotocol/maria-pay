import { brandHead } from './brand.js';
import { FEES, INFINITEPAY_CARD_RATES, CARD_MARKUP, PRO_PERCENT_BPS, cardMarkup, cardRate, cardFeeFor, feeFor, proFeeFor } from './fees.js';
import { PLAN_NAME, planConfig } from './plan.js';
import { webhookSignatureKey } from './webhooks.js';
import { mcpSections } from './docs-mcp.js';
const PLAN = planConfig();
const PRO_PCT = (PRO_PERCENT_BPS / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
const pctf = (r: number) => (r * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';

const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const code = (lang: string, s: string) => `<pre data-lang="${lang}"><button class="cp" aria-label="Copiar">Copiar</button><code>${esc(s.trim())}</code></pre>`;

export function docsPage(baseUrl: string): string {
  const B = baseUrl || 'https://donamariapay.app';
  const KEY = webhookSignatureKey();
  const sections: [string, string, string][] = [
    ['inicio', 'Início rápido', `
      <p class="lead">A Dona Maria Pay recebe por <b>Pix</b>, <b>boleto</b> e <b>carnê</b> com uma API simples. Você cria a cobrança, mostra o QR Code ou o link de pagamento, e recebe um webhook quando o pagamento entra.</p>
      ${code('bash', 'npm install mariapay')}
      ${code('ts', `import MariaPay from 'mariapay';

const sp = new MariaPay(process.env.MARIAPAY_KEY!, { baseUrl: '${B}' });

const pix = await sp.pix.create({ amount: 1990, description: 'Plano Pro' }); // R$ 19,90
pix.brCode        // Pix copia e cola
pix.brCodeBase64  // QR Code PNG pronto para <img>
pix.paymentUrl    // página de pagamento pronta para enviar ao cliente`)}
      <div class="note">Valores são sempre em <b>centavos</b>: R$ 19,90 = <code>1990</code>.</div>`],
    ['taxas', 'Taxas', `
      <p>Taxa só por transação <b>paga</b>. Cobrança criada, cancelada ou expirada não custa nada. Você escolhe como pagar:</p>
      <table><thead><tr><th></th><th>Padrão</th><th>${PLAN_NAME}</th></tr></thead><tbody>
        <tr><td>Mensalidade</td><td>Nenhuma</td><td><b>${brl(PLAN.priceCents)}</b> a cada ${PLAN.periodDays} dias</td></tr>
        <tr><td>Pix</td><td><b>${brl(feeFor('pix', 'platform'))}</b> por Pix pago</td><td><b>${PRO_PCT}</b> do valor da venda</td></tr>
        <tr><td>Boleto</td><td><b>${brl(feeFor('boleto', 'platform'))}</b> por boleto pago (a partir de R$ 10,00)</td><td><b>${PRO_PCT}</b> do valor da venda</td></tr>
        <tr><td>Cartão de crédito</td><td>Taxa da InfinitePay + ${Math.round(CARD_MARKUP * 100)}% (à vista <b>${pctf(cardRate(1, 'platform'))}</b>)</td><td><b>${PRO_PCT}</b> do valor da venda</td></tr>
      </tbody></table>
      <p>Os valores do Padrão acima são os da taxa cheia. Quem integra com a própria API key paga menos no Padrão (veja as faixas abaixo).</p>
      <h3>${PLAN_NAME}</h3>
      <p>No app, em <b>Conta → ${PLAN_NAME}</b>, toque em <b>Assinar ${PLAN_NAME}</b>. Sai um Pix de ${brl(PLAN.priceCents)}. Assim que ele é pago, o plano vale por ${PLAN.periodDays} dias e a taxa de cada venda passa a ser ${PRO_PCT} do valor, em Pix, boleto ou cartão.</p>
      <ul>
        <li>Pagou de novo antes de vencer: os ${PLAN.periodDays} dias novos começam no fim do período atual. Você não perde dias.</li>
        <li>Não renovou: a loja volta sozinha para o Padrão quando o período acaba. Não precisa cancelar.</li>
        <li>Cada cobrança guarda a taxa de quando foi criada. No cartão, vale a de quando o pagamento é confirmado.</li>
        <li>Arredondamento: ${PRO_PCT} do valor, em centavos, para cima. R$ 100,00 paga ${brl(proFeeFor(10000))}; R$ 12,34 paga ${brl(proFeeFor(1234))}.</li>
      </ul>
      <table><thead><tr><th>Uma venda de</th><th>Forma</th><th>Padrão</th><th>${PLAN_NAME}</th></tr></thead><tbody>
        ${[10000, 100000].map(v => `
        <tr><td>${brl(v)}</td><td>Pix</td><td>${brl(feeFor('pix', 'platform'))}</td><td>${brl(proFeeFor(v))}</td></tr>
        <tr><td>${brl(v)}</td><td>Boleto</td><td>${brl(feeFor('boleto', 'platform'))}</td><td>${brl(proFeeFor(v))}</td></tr>
        <tr><td>${brl(v)}</td><td>Cartão à vista</td><td>${brl(cardFeeFor(v, 1, 'platform'))}</td><td>${brl(proFeeFor(v))}</td></tr>`).join('')}
      </tbody></table>
      <h3>Padrão: faixas</h3>
      <p>No Padrão há duas faixas:</p>
      <ul>
        <li><b>Donas / plataforma</b>: lojas da própria Dona Maria Pay (Donas e Dona Maria Pix, Splittpeças e apps da Vertal). Taxa cheia.</li>
        <li><b>Desenvolvedores via API key</b>: quem se cadastra e integra com a própria chave. <b>50% de desconto na parte da Vertal.</b></li>
      </ul>
      <table><thead><tr><th>Forma</th><th>Provedor</th><th>Donas / plataforma</th><th>Desenvolvedores via API key</th></tr></thead><tbody>
        <tr><td>Pix</td><td>InfinitePay</td><td><b>${brl(feeFor('pix', 'platform'))}</b> por Pix pago</td><td><b>${brl(feeFor('pix', 'developer'))}</b> por Pix pago</td></tr>
        <tr><td>Boleto</td><td>Woovi</td><td><b>${brl(feeFor('boleto', 'platform'))}</b> por boleto pago (cada parcela do carnê)</td><td><b>${brl(feeFor('boleto', 'developer'))}</b> por boleto pago</td></tr>
        <tr><td>Cartão de crédito à vista</td><td>InfinitePay</td><td><b>${pctf(cardRate(1, 'platform'))}</b> (InfinitePay + ${Math.round(cardMarkup('platform') * 100)}%)</td><td><b>${pctf(cardRate(1, 'developer'))}</b> (InfinitePay + ${Math.round(cardMarkup('developer') * 100)}%)</td></tr>
      </tbody></table>
      <p>Arredondamento: o Pix com desconto é a metade de ${brl(FEES.pix)} arredondada para cima no meio centavo (R$ ${(FEES.pix / 200).toFixed(3).replace('.', ',')} → ${brl(feeFor('pix', 'developer'))}). No boleto, desenvolvedores pagam ${brl(feeFor('boleto', 'developer'))} fixos em vez de ${brl(FEES.boleto)}. No cartão, a taxa da InfinitePay não tem desconto; o desconto é na margem da Vertal (${Math.round(CARD_MARKUP * 100)}% → ${Math.round(cardMarkup('developer') * 100)}%).</p>
      <h3>Cartão de crédito</h3>
      <p>No cartão, a taxa é a da InfinitePay mais a margem da Vertal em cima dela, calculada sobre o valor da venda e cobrada só quando o pagamento confirma. Parcelado de 1x a 12x. Débito não é aceito no link de pagamento. Os juros do parcelamento podem ser repassados ao comprador.</p>
      <table><thead><tr><th>Parcelas</th><th>Taxa InfinitePay</th><th>Donas / plataforma</th><th>Em R$ 100,00</th><th>Desenvolvedores</th><th>Em R$ 100,00</th></tr></thead><tbody>
        ${Object.keys(INFINITEPAY_CARD_RATES).map(Number).map(n => `<tr><td>${n === 1 ? 'À vista' : n + 'x'}</td><td>${pctf(INFINITEPAY_CARD_RATES[n])}</td><td><b>${pctf(cardRate(n, 'platform'))}</b></td><td>${brl(cardFeeFor(10000, n, 'platform'))}</td><td><b>${pctf(cardRate(n, 'developer'))}</b></td><td>${brl(cardFeeFor(10000, n, 'developer'))}</td></tr>`).join('')}
      </tbody></table>
      <p>Tabela completa também em <code>GET /v1/fees</code> (<code>fee</code> = plataforma, <code>developerFee</code> = desenvolvedores). Taxas da InfinitePay conferidas em 03/12/2026 (plano em 1 dia útil, Visa, Mastercard, Elo e Amex).</p>
      <h3>Exemplos com R$ 100,00</h3>
      <table><thead><tr><th>Venda de R$ 100,00</th><th>Donas / plataforma: você recebe</th><th>Desenvolvedores: você recebe</th></tr></thead><tbody>
        <tr><td>Pix</td><td>${brl(10000 - feeFor('pix', 'platform'))}</td><td>${brl(10000 - feeFor('pix', 'developer'))}</td></tr>
        <tr><td>Boleto</td><td>${brl(10000 - feeFor('boleto', 'platform'))}</td><td>${brl(10000 - feeFor('boleto', 'developer'))}</td></tr>
        <tr><td>Cartão à vista</td><td>${brl(10000 - cardFeeFor(10000, 1, 'platform'))}</td><td>${brl(10000 - cardFeeFor(10000, 1, 'developer'))}</td></tr>
        <tr><td>Cartão 12x</td><td>${brl(10000 - cardFeeFor(10000, 12, 'platform'))}</td><td>${brl(10000 - cardFeeFor(10000, 12, 'developer'))}</td></tr>
      </tbody></table>
      <p>A taxa aparece em cada cobrança (<code>fee</code> e <code>netAmount</code>) e no saldo (<code>GET /v1/merchant/balance</code>), já na faixa da sua loja (com o plano em vigor, ${PRO_PCT}). Em <code>GET /v1/fees</code>, <code>proFee</code> é a taxa do plano, em %.</p>`],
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
  amount: 15000,                 // mínimo R$ 10,00
  dueDate: '2026-12-20',
  description: 'Mensalidade dezembro',
  customer: { name: 'Maria Silva', taxId: '529.982.247-25', email: 'maria@x.com' },
  finePercent: 2,                // multa após o vencimento (máx. 2%)
  interestMonthly: 1,            // juros ao mês
});
boleto.boleto.digitableLine; boleto.brCode; boleto.paymentUrl;`)}
      <div class="note">CPF/CNPJ do pagador é obrigatório e validado. Boleto a partir de R$ 10,00 (<code>1000</code> centavos); abaixo disso a API responde 400 com <code>Boleto a partir de R$ 10,00</code>.</div>`],
    ['carne', 'Boleto parcelado (carnê)', `
      <p><span class="m post">POST</span> <code>/v1/boletos/carne</code>. De 2 a 24 parcelas mensais, cada uma de no mínimo R$ 10,00. Cada parcela é uma cobrança própria, com página de pagamento e webhook.</p>
      ${code('ts', `const carne = await sp.boletos.createCarne({
  totalAmount: 120000, installments: 12, firstDueDate: '2026-12-20',
  description: 'Curso anual', customer: { name: 'Maria Silva', taxId: '52998224725' },
});
await sp.boletos.getCarne(carne.carnetId); // parcelas pagas e pendentes`)}`],
    ['webhooks', 'Webhooks', `
      <p>Cadastre quantos webhooks quiser com <span class="m post">POST</span> <code>/v2/webhooks/create</code> (veja <a href="#v2-webhooks">Webhooks da v2</a>) ou use a URL única da v1 com <span class="m put">PUT</span> <code>/v1/merchant/webhook</code>, que devolve o <code>secret</code>. A URL precisa ser <b>HTTPS</b> e pública.</p>
      <table><tr><th>Evento da v1</th><th>Quando</th></tr>
      <tr><td><code>charge.paid</code></td><td>Pagamento confirmado (Pix ou boleto, veja <code>data.kind</code>)</td></tr>
      <tr><td><code>charge.expired</code></td><td>A cobrança venceu sem pagamento</td></tr>
      <tr><td><code>charge.cancelled</code></td><td>A cobrança foi cancelada</td></tr></table>
      <p>Toda entrega é um <code>POST</code> JSON com <code>User-Agent</code> começando com <code>MariaPay/</code> e traz duas provas. Confira as duas antes de processar (detalhes e exemplos em <a href="#seguranca-webhooks">Segurança dos webhooks</a>):</p>
      <table><tr><th>Prova</th><th>Onde vem</th><th>O que garante</th></tr>
      <tr><td>Secret</td><td>Na URL (<code>?webhookSecret=</code>) e no header <code>X-Webhook-Secret</code></td><td>Que a requisição veio da Dona Maria Pay</td></tr>
      <tr><td>Assinatura</td><td>Header <code>X-Webhook-Signature</code></td><td>Que o corpo não foi alterado</td></tr></table>
      <p><b>Entrega e retentativas:</b> qualquer <code>2xx</code> em até 30 s conta como entregue. <code>401</code> não gera nova tentativa (secret recusado). <code>410 Gone</code> desativa o webhook. Qualquer outra resposta, timeout ou erro de rede é tentado de novo depois de 5 s, 30 s e 2 min, sempre com o mesmo <code>id</code>. Redirecionamentos não são seguidos.</p>
      <p>Na URL da v1, os eventos <code>charge.*</code> trazem também <code>X-MariaPay-Timestamp</code> e <code>X-MariaPay-Signature</code> (HMAC-SHA256 hex de <code>timestamp.corpo</code> com o secret). Os mesmos valores seguem em <code>X-SniperPay-Timestamp</code> e <code>X-SniperPay-Signature</code>, nomes de antes da troca de marca, para integrações antigas.</p>
      ${code('ts', `app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const ok = MariaPay.verifyWebhook(req.body, {
    secret: req.get('X-Webhook-Secret') ?? String(req.query.webhookSecret ?? ''),
    signature: req.get('X-Webhook-Signature')!,
  }, process.env.MARIAPAY_WEBHOOK_SECRET!);
  if (!ok) return res.sendStatus(401);
  const { event, data } = JSON.parse(req.body.toString());
  if (event === 'charge.paid') liberarPedido(data.metadata.pedido);
  res.sendStatus(200);
});`)}`],
    ['seguranca-webhooks', 'Segurança dos webhooks', `
      <p><b>Secret:</b> o valor de 32 caracteres ou mais que você definiu ao criar o webhook (ou que a Dona Maria Pay gerou e mostrou uma vez). Chega igual na URL e no header <code>X-Webhook-Secret</code>. Leia de um dos dois (o header não aparece nos logs de URL) e compare sempre em tempo constante.</p>
      <p><b>Assinatura:</b> <code>X-Webhook-Signature</code> = base64(HMAC-SHA256(corpo cru, chave pública da Dona Maria Pay)). A chave abaixo é a mesma para todas as contas e não tem relação com o seu secret: ela prova que o corpo está intacto, e quem prova a origem é o secret. Calcule sobre os bytes exatos que chegaram, antes de qualquer <code>JSON.parse</code> (no Express, <code>express.raw({ type: "application/json" })</code>).</p>
      ${code('text', KEY)}
      <p>Quando algo não confere, responda <code>401</code> e não processe nada. Um <code>401</code> não gera nova tentativa.</p>
      ${code('ts', `import crypto from "node:crypto";

const MARIAPAY_PUBLIC_KEY =
  "${KEY}";

function safeEqual(a: string, b: string): boolean {
  const A = Buffer.from(a, "utf8");
  const B = Buffer.from(b, "utf8");
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

export function verifyMariaPaySignature(rawBody: Buffer | string, signatureFromHeader: string): boolean {
  const expectedSig = crypto.createHmac("sha256", MARIAPAY_PUBLIC_KEY).update(rawBody).digest("base64");
  return safeEqual(expectedSig, signatureFromHeader);
}

// Express
app.post("/webhooks/mariapay", express.raw({ type: "application/json" }), (req, res) => {
  const received = req.get("X-Webhook-Secret") ?? String(req.query.webhookSecret ?? "");
  if (!safeEqual(received, process.env.WEBHOOK_SECRET!)) return res.status(401).json({ error: "Unauthorized" });
  if (!verifyMariaPaySignature(req.body, req.get("X-Webhook-Signature") ?? "")) return res.status(401).json({ error: "Unauthorized" });
  const event = JSON.parse(req.body.toString("utf8"));
  // guarde event.id para descartar repetidos e responda rápido
  res.sendStatus(200);
});`)}
      ${code('python', `import base64
import hashlib
import hmac
import os

MARIAPAY_PUBLIC_KEY = "${KEY}"

def secret_is_valid(received: str) -> bool:
    expected = os.environ["WEBHOOK_SECRET"]
    return hmac.compare_digest(received.encode("utf-8"), expected.encode("utf-8"))

def verify_mariapay_signature(raw_body: bytes, signature_from_header: str) -> bool:
    expected = hmac.new(MARIAPAY_PUBLIC_KEY.encode("utf-8"), raw_body, hashlib.sha256).digest()
    expected_b64 = base64.b64encode(expected).decode("utf-8")
    return hmac.compare_digest(expected_b64, signature_from_header)

# Flask
received = request.headers.get("X-Webhook-Secret") or request.args.get("webhookSecret", "")
if not secret_is_valid(received) or not verify_mariapay_signature(request.get_data(), request.headers.get("X-Webhook-Signature", "")):
    abort(401)`)}
      ${code('go', `package webhook

import (
    "crypto/hmac"
    "crypto/sha256"
    "crypto/subtle"
    "encoding/base64"
    "net/http"
    "os"
)

const mariaPayPublicKey = "${KEY}"

func SecretIsValid(r *http.Request) bool {
    received := r.Header.Get("X-Webhook-Secret")
    if received == "" {
        received = r.URL.Query().Get("webhookSecret")
    }
    expected := os.Getenv("WEBHOOK_SECRET")
    return subtle.ConstantTimeCompare([]byte(received), []byte(expected)) == 1
}

func VerifySignature(rawBody []byte, signatureFromHeader string) bool {
    mac := hmac.New(sha256.New, []byte(mariaPayPublicKey))
    mac.Write(rawBody)
    expected := base64.StdEncoding.EncodeToString(mac.Sum(nil))
    return hmac.Equal([]byte(expected), []byte(signatureFromHeader))
}`)}
      <p>Com o SDK: <code>MariaPay.verifyWebhook(rawBody, { secret, signature }, process.env.WEBHOOK_SECRET)</code> confere os dois de uma vez.</p>
      <p><b>Checklist:</b> URL HTTPS · secret aleatório com 32+ caracteres numa variável de ambiente · secret conferido em tempo constante · assinatura validada sobre o corpo cru · <code>401</code> quando algo não confere · eventos repetidos descartados pelo <code>id</code> · nada de schema rígido no payload (campos novos podem aparecer) · se o secret vazar, crie outro webhook e exclua o antigo.</p>`],
    ['checkout', 'Página de pagamento', `
      <p>Toda cobrança tem <code>paymentUrl</code>: uma página pronta com QR Code, copia e cola, linha digitável do boleto e atualização automática quando o pagamento entra. Basta enviar o link ao cliente por WhatsApp, e-mail ou SMS.</p>`],
    ['saldo', 'Saldo', `
      <p><span class="m get">GET</span> <code>/v1/merchant/balance</code>. Valor bruto recebido, taxas, reembolsos, saldo líquido e cobranças pendentes. O saldo é <code>net = gross - fees - refunded</code>: um reembolso sai do saldo pelo valor total, e a taxa da venda reembolsada continua cobrada.</p>
      ${code('json', `{ "data": { "paidCount": 2, "gross": 12000, "fees": ${FEES.pix * 2 + FEES.boleto}, "refundedCount": 1, "refunded": 1000, "net": ${12000 - FEES.pix * 2 - FEES.boleto - 1000}, "pendingCount": 3, "pendingAmount": 25000 }, "error": null }`)}`],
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
      <tr><td><code>methods</code></td><td><code>PIX</code> e/ou <code>BOLETO</code>. Com <code>BOLETO</code>, o total precisa ser de pelo menos R$ 10,00 (<code>1000</code>). Se um cupom deixar o total abaixo disso, a página esconde o boleto e o cliente paga com Pix; num checkout só com boleto, o cupom é recusado com <code>Boleto a partir de R$ 10,00</code>.</td></tr>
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
      <p>Pix devolve <code>brCode</code> (copia e cola) e <code>brCodeBase64</code> (QR Code). Boleto (<code>"method": "BOLETO"</code>, a partir de R$ 10,00 já com o cupom aplicado, <code>customer</code> com nome e CPF/CNPJ obrigatório) devolve também <code>barCode</code>, <code>identificationNumber</code> (linha digitável) e <code>url</code>. Repetir o <code>externalId</code> de um Pix ainda pendente devolve o mesmo Pix.</p>
      <p>Também: <span class="m get">GET</span> <code>/v2/transparents/list</code>, <span class="m get">GET</span> <code>/v2/transparents/get?id=</code>, <span class="m get">GET</span> <code>/v2/transparents/check?id=</code> (status do Pix), <span class="m post">POST</span> <code>/v2/transparents/simulate-payment?id=</code> (só com <code>sp_test_</code>) e <span class="m post">POST</span> <code>/v2/transparents/refund</code>.</p>`],
    ['v2-reembolso', 'Reembolso', `
      <p>Devolve ao cliente um pagamento por Pix. Regras:</p>
      <p>• <b>Só o valor total</b>, sem reembolso parcial. • <b>Só pagamento confirmado.</b> Boleto não tem reembolso. • <b>Sai do seu saldo</b> (<code>GET /v1/merchant/balance</code>, campo <code>net</code>); sem saldo suficiente, é recusado. • <b>A taxa não volta:</b> a taxa cobrada na venda continua cobrada. • Repetir o pedido não cria outro reembolso.</p>
      ${code('http', `POST /v2/checkouts/refund      { "id": "bill_...", "reason": "Pedido cancelado" }
POST /v2/payment-links/refund  { "id": "pix_char_..." }
POST /v2/transparents/refund   { "id": "pix_char_..." }`)}
      ${code('json', `{ "data": { "id": "tran_...", "status": "COMPLETE", "amount": 10000, "reason": "Pedido cancelado", "originalId": "bill_...", "createdAt": "2026-11-29T14:30:00.000Z" }, "success": true, "error": null }`)}
      <p>Com chave de teste o reembolso é imediato. Em produção, a devolução é pedida ao banco (exige <code>PIX_PROVIDER=efi</code>). <code>reason</code> é opcional (até 500 caracteres) e volta <code>null</code> quando não é enviado. Os erros respondem HTTP 400 com a mensagem em <code>error</code>:</p>
      <table><tr><th>Mensagem</th><th>Quando</th></tr>
      <tr><td><code>Cobrança não encontrada.</code></td><td>O <code>id</code> não existe nesta loja ou é de outro ambiente</td></tr>
      <tr><td><code>Esta cobrança já foi reembolsada.</code></td><td>O pagamento já foi reembolsado. Trate como "já reembolsado"</td></tr>
      <tr><td><code>Só é possível reembolsar cobranças pagas. O status atual desta cobrança não permite reembolso.</code></td><td>O pagamento ainda não foi confirmado</td></tr>
      <tr><td><code>Método de pagamento não suportado para reembolso.</code></td><td>Boleto</td></tr>
      <tr><td><code>Saldo insuficiente para realizar o reembolso.</code></td><td>Seu saldo é menor que o valor do pagamento</td></tr>
      <tr><td><code>Reembolso indisponível para este provedor no momento.</code></td><td>O provedor da cobrança não faz devolução Pix pela API (Cora). A devolução é feita direto no banco</td></tr>
      <tr><td><code>Outro reembolso está em andamento para esta loja. Tente novamente em instantes.</code></td><td>Já há um reembolso sendo processado</td></tr>
      <tr><td><code>Falha ao processar o reembolso.</code></td><td>O banco recusou a devolução. Tente de novo e, se repetir, fale com o suporte</td></tr>
      <tr><td><code>Não foi possível identificar o Pix desta cobrança para reembolso. Entre em contato com o suporte.</code></td><td>Falta a identificação do Pix original</td></tr></table>
      <p>Mensagens de rota: <code>Identificador inválido para esta rota. Use bill_, char_, pix_char_ ou card_.</code>, <code>Use a rota /v2/payment-links/refund ...</code>, <code>Use a rota /v2/transparents/refund ...</code> e afins dizem qual rota usar.</p>
      <p class="note">Operação: <code>REFUND_RETURNS_FEE=true</code> faz a taxa da venda voltar ao lojista nos reembolsos feitos a partir daí (padrão <code>false</code>). Cada reembolso guarda se a taxa voltou, então trocar a variável não muda o saldo de reembolsos antigos.</p>`],
    ['v2-webhooks', 'Webhooks da v2', `
      <p>Cadastre um ou mais webhooks por ambiente (a chave de teste cria <code>webh_dev_...</code>, a de produção <code>webh_prod_...</code>). Cada um recebe só os eventos marcados. Um webhook não é editado: para mudar URL, eventos ou secret, crie outro e exclua o antigo.</p>
      ${code('bash', `curl -X POST ${B}/v2/webhooks/create \\
  -H "Authorization: Bearer sp_live_..." -H "Content-Type: application/json" \\
  -d '{
    "name": "Pagamentos da loja",
    "endpoint": "https://meusite.com/webhooks/mariapay",
    "secret": "f72179170ec5a0c845c0fcd18457e241006d09363b2d2a7d296d7bffbcd027c4",
    "events": ["checkout.completed", "transparent.completed"]
  }'`)}
      ${code('json', `{ "data": { "id": "webh_prod_...", "name": "Pagamentos da loja", "endpoint": "https://meusite.com/webhooks/mariapay",
  "events": ["checkout.completed", "transparent.completed"], "devMode": false, "v2": true,
  "createdAt": "2026-11-29T00:00:00.000Z", "updatedAt": "2026-11-29T00:00:00.000Z" }, "error": null, "success": true }`)}
      <p>O <code>secret</code> é seu, com 32 caracteres ou mais (ex.: <code>openssl rand -hex 32</code>). Se não enviar, a Dona Maria Pay gera um e devolve em <code>data.secret</code> só nesta resposta. Também: <span class="m get">GET</span> <code>/v2/webhooks/list</code> (<code>search</code> por nome, id ou URL; paginação), <span class="m get">GET</span> <code>/v2/webhooks/get?id=</code> e <span class="m post">POST</span> <code>/v2/webhooks/delete?id=</code> (responde <code>{ "success": true, "error": null }</code>). Permissões: <code>WEBHOOK:CREATE</code>, <code>WEBHOOK:READ</code> e <code>WEBHOOK:DELETE</code>.</p>
      <table><tr><th>Erro (400)</th><th>Quando</th></tr>
      <tr><td><code>Webhook secret must be at least 32 characters long</code></td><td>Secret curto</td></tr>
      <tr><td><code>URL validation failed: Webhook URL must use HTTPS protocol</code></td><td>URL não é HTTPS</td></tr>
      <tr><td><code>URL validation failed: Webhook URL cannot point to a private or reserved IP address</code></td><td><code>localhost</code> ou IP privado</td></tr>
      <tr><td><code>URL validation failed: Webhook URL resolves to a private or reserved IP address</code></td><td>O domínio aponta para IP privado</td></tr>
      <tr><td><code>URL validation failed: Webhook URL hostname could not be resolved</code></td><td>O domínio não existe no DNS</td></tr>
      <tr><td><code>A webhook with this configuration already exists</code></td><td>Mesma URL e mesmos eventos</td></tr>
      <tr><td><code>Webhook not found</code></td><td>get/delete de um id inexistente ou excluído</td></tr></table>
      <p>Eventos emitidos hoje (os demais nomes de evento do padrão de mercado, como assinaturas, saques e disputas, já são aceitos no cadastro):</p>
      <table><tr><th>Evento</th><th>Quando</th></tr>
      <tr><td><code>checkout.completed</code></td><td>Pagamento confirmado num checkout ou link (também no cupom de 100%)</td></tr>
      <tr><td><code>checkout.refunded</code></td><td>Pagamento de checkout ou link reembolsado</td></tr>
      <tr><td><code>transparent.completed</code></td><td>Cobrança do checkout transparente paga</td></tr>
      <tr><td><code>transparent.refunded</code></td><td>Cobrança do checkout transparente reembolsada</td></tr></table>
      <p>Todo evento chega no mesmo envelope. O <code>id</code> é o mesmo em todas as retentativas: guarde-o para descartar repetidos. A URL da v1 (<code>PUT /v1/merchant/webhook</code>) também recebe os eventos da v2, com o mesmo esquema de secret e assinatura.</p>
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
      <tr><td><code>WEBHOOK:CREATE</code> · <code>READ</code> · <code>DELETE</code></td><td>webhooks</td></tr>
      <tr><td><code>V1:ALL</code></td><td>todas as rotas <code>/v1</code></td></tr></table>
      ${code('bash', `npm run create-key -- --merchant mer_... --mode live --permissions CHECKOUT:CREATE,CHECKOUT:READ`)}`],
    ...mcpSections(B, code),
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
<title>Documentação · Dona Maria Pay</title>
${brandHead({ title: 'Documentação · Dona Maria Pay', description: 'API de Pix, boleto, carnê, checkout e links de pagamento: guia completo com exemplos.', baseUrl: B, path: '/docs' })}
<style>
  :root{--bg:#030602;--panel:#0a0d09;--line:#1f231d;--txt:#ecece8;--mut:#9a9a92;--acc:#c9c9b4;--ok:#4ade80;--warn:#e5c07b}
  *{box-sizing:border-box;margin:0}
  body{background:var(--bg);color:var(--txt);font:15px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
  header{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:12px;padding:10px 20px;background:rgba(3,6,2,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
  header .back{flex:none;display:inline-grid;place-items:center;width:38px;height:38px;border-radius:10px;border:1px solid var(--line);color:var(--txt);text-decoration:none;transition:background .15s}
  header .back:hover,header .back:focus-visible{background:var(--panel)}
  header .back svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
  header img{height:44px} header .t{font-weight:700;letter-spacing:.3px} header .v{margin-left:auto;font-size:12px;color:var(--mut);border:1px solid var(--line);border-radius:99px;padding:2px 10px}
  .wrap{display:grid;grid-template-columns:230px 1fr;max-width:1180px;margin:0 auto}
  nav{position:sticky;top:65px;height:calc(100vh - 65px);overflow:auto;padding:24px 12px;border-right:1px solid var(--line)}
  nav a{display:block;padding:7px 12px;border-radius:8px;color:var(--mut);text-decoration:none;font-size:14px}
  nav a:hover,nav a.on{background:var(--panel);color:var(--txt)}
  main{padding:28px 40px 80px;min-width:0}
  section{padding:26px 0;border-bottom:1px solid var(--line);scroll-margin-top:66px} section:last-child{border:0}
  h2{font-size:22px;margin-bottom:12px;letter-spacing:-.2px}
  h3{font-size:16px;margin:24px 0 4px}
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
<header><a class="back" href="/app" aria-label="Voltar para a tela principal" title="Voltar para a tela principal"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></a><img src="/logo.png" alt="Dona Maria Pay"><span class="t">Documentação da API</span><span class="v">v1 · v2 · MCP</span></header>
<div class="wrap"><nav>${nav}</nav><main>${body}</main></div>
<script>
  document.querySelectorAll('.cp').forEach(b=>b.onclick=()=>{navigator.clipboard.writeText(b.nextElementSibling.innerText);b.textContent='Copiado';setTimeout(()=>b.textContent='Copiar',1500)});
  const links=[...document.querySelectorAll('nav a')];
  const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)links.forEach(a=>a.classList.toggle('on',a.hash==='#'+e.target.id))}),{rootMargin:"-70px 0px -70% 0px"});
  document.querySelectorAll('section').forEach(s=>io.observe(s));
</script>
</body></html>`;
}
