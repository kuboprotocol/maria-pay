// Texto para agentes: servido em /llms.txt e como recurso MCP mariapay://docs/guia.
export const DEFAULT_BASE_URL = 'https://sniperpay-api-production.up.railway.app';

export function llmsTxt(baseUrl = DEFAULT_BASE_URL): string {
  const B = baseUrl.replace(/\/$/, '');
  return `# Dona Maria Pay

> Gateway brasileiro de pagamentos por Pix, boleto e carnê, com API REST simples. Valores sempre em centavos (R$ 19,90 = 1990). Taxa só quando pago: Pix R$ 0,49 (R$ 0,25 para desenvolvedores com API key própria), boleto R$ 5,25 (R$ 3,15 para desenvolvedores), cartão = taxa InfinitePay + 40% (+ 20% para desenvolvedores).

Base URL: ${B}
Autenticação: header \`Authorization: Bearer <chave>\`. Chaves \`sp_test_...\` (teste, nada é cobrado de verdade, permite simular pagamento) e \`sp_live_...\` (produção). A chave fica só no servidor, nunca no front-end ou no app.
Respostas v2: \`{ "data": ..., "success": true, "error": null }\`; listas trazem \`pagination: { hasMore, next, before }\`. Erros: 400/401/404/409/422/429 com \`error\` em texto.
Limite: 100 requisições por segundo por loja (headers RateLimit-*).

## Pix (checkout transparente, v2)
- POST /v2/transparents/create  \`{ "method": "PIX", "data": { "amount": 1990, "description": "Pedido 42", "expiresIn": 3600, "externalId": "pedido-42", "customer": { "name": "...", "taxId": "CPF/CNPJ" } } }\` → \`id\` (pix_char_...), \`brCode\` (copia e cola), \`brCodeBase64\` (PNG), \`url\` (página de pagamento), \`status\`.
- GET /v2/transparents/get?id=  ·  GET /v2/transparents/check?id=  ·  GET /v2/transparents/list?method=PIX&status=PAID
- POST /v2/transparents/simulate-payment \`{ "id" }\` (só sp_test_)
- POST /v2/transparents/refund \`{ "id", "reason" }\` (valor total; sai do saldo; a taxa não volta)
- POST /v1/pix/charges/:id/cancel (cancela pendente)

## Boleto e carnê
- Boleto a partir de R$ 10,00 (1000 centavos), já com cupom; no carnê, cada parcela. Abaixo disso: 400 "Boleto a partir de R$ 10,00".
- POST /v2/transparents/create \`{ "method": "BOLETO", "data": { "amount": 5000, "dueDate": "YYYY-MM-DD", "customer": { "name", "taxId", "address"? }, "interest"?: { "value" }, "fine"?: { "value", "type": "PERCENTAGE|FIXED" } } }\`
- POST /v1/boletos/carne \`{ "description", "customer", "totalAmount", "installments": 2..24, "firstDueDate" }\`  ·  GET /v1/boletos/carne/:carnetId

## Checkout hospedado e links de pagamento
- POST /v2/products/create \`{ "externalId", "name", "price" }\`
- POST /v2/checkouts/create \`{ "items": [{ "id": "prod_...", "quantity": 1 }], "methods": ["PIX","BOLETO"], "completionUrl"? }\` → \`url\` para o cliente pagar
- POST /v2/payment-links/create (mesmo corpo, vários pagamentos)
- GET /v2/checkouts/get|list  ·  POST /v2/checkouts/refund
- Clientes: /v2/customers/create|list|get|delete  ·  Cupons: /v2/coupons/create|list|get|toggle|delete

## Webhooks
- POST /v2/webhooks/create \`{ "name", "endpoint": "https://...", "events": ["transparent.completed","checkout.completed", ...], "secret"? }\`  ·  GET /v2/webhooks/list|get  ·  POST /v2/webhooks/delete
- Cada entrega traz o secret em \`?webhookSecret=\` e no header \`X-Webhook-Secret\`, e \`X-Webhook-Signature\` = base64(HMAC-SHA256(corpo cru, chave pública da Dona Maria Pay)). Confira os dois antes de dar baixa no pedido. A chave pública está em ${B}/docs#seguranca-webhooks.
- Eventos: transparent.completed, transparent.refunded, checkout.completed, checkout.refunded. API v1: charge.paid, charge.expired, charge.cancelled.
- Responda 2xx rápido. Falhas são repetidas (5 s, 30 s, 2 min) com o mesmo \`id\`; trate duplicadas.

## Conta
- GET /v1/merchant/balance (bruto, taxas, reembolsado, líquido)  ·  GET /fees (público)  ·  GET/POST /v1/pix/keys

## Para agentes de IA
- Servidor MCP remoto (Streamable HTTP): ${B}/mcp com \`Authorization: Bearer <chave>\`.
- Servidor MCP local (stdio): \`npx -y mariapay-mcp\` com a variável MARIAPAY_API_KEY.
- Ferramentas no formato de function calling da OpenAI (DeepSeek, Groq, OpenRouter, etc.): GET ${B}/mcp/tools.json. Para executar uma chamada: POST ${B}/mcp/call \`{ "name", "arguments" }\` com a mesma chave.
- Boas práticas: confirme com o usuário antes de reembolsar ou cancelar; teste com sp_test_ e simule o pagamento; nunca exponha a chave.

## Documentação
- ${B}/docs : guia completo em português
- ${B}/docs#mcp : configuração para Claude, Codex, Cursor, VS Code, Windsurf, Gemini CLI, ChatGPT e DeepSeek
`;
}

export const INTEGRATION_GUIDE = `Como integrar a Dona Maria Pay num app:
1. Guarde a chave (sp_test_ para desenvolver) numa variável de ambiente do servidor, ex.: MARIAPAY_API_KEY. Nunca no front-end.
2. No checkout do seu app, o servidor chama POST /v2/transparents/create com method PIX, amount em centavos e externalId = id do pedido.
3. Mostre ao cliente o brCode (copia e cola) e o QR (brCodeBase64 em <img>), ou redirecione para url.
4. Cadastre um webhook (POST /v2/webhooks/create, evento transparent.completed) apontando para uma rota HTTPS do seu servidor.
5. Na rota do webhook: confira X-Webhook-Secret e X-Webhook-Signature, ache o pedido por data.externalId (ou pelo id da cobrança) e marque como pago. Seja idempotente.
6. Em teste, use POST /v2/transparents/simulate-payment para disparar o webhook sem dinheiro real.
7. Troque para sp_live_ quando for para produção.
SDK Node/TypeScript: npm install mariapay (sp.v2.transparents.create, sp.v2.webhooks.create, MariaPay.verifyWebhook).`;
