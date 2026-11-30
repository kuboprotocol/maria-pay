# mariapay

SDK da [Dona Maria Pay](https://sniperpay-api-production.up.railway.app/docs) para Node 18+, Deno e Bun. Sem dependências.

```bash
npm install mariapay
```

```ts
import MariaPay from 'mariapay';

const mp = new MariaPay(process.env.MARIAPAY_API_KEY!);
const pix = await mp.pix.create({ amount: 1990, description: 'Plano Pro' }); // R$ 19,90
// pix.brCode: Pix copia e cola · pix.brCodeBase64: QR Code em PNG
```

Valores sempre em centavos. Chaves `sp_test_` para desenvolver e `sp_live_` em produção.

## Webhooks

Confira o secret e a assinatura com o corpo cru, antes do `JSON.parse`:

```ts
const ok = MariaPay.verifyWebhook(rawBody, {
  secret: req.get('X-Webhook-Secret') ?? req.query.webhookSecret,
  signature: req.get('X-Webhook-Signature'),
}, process.env.MARIAPAY_WEBHOOK_SECRET!);
```

## API v2

`mp.v2` cobre produtos, clientes, cupons, checkout, links de pagamento, checkout transparente (Pix e boleto), reembolso e webhooks. Guia completo em [/docs](https://sniperpay-api-production.up.railway.app/docs).

Quem já usava os nomes `SniperPay`, `SniperPayError` e `SNIPERPAY_WEBHOOK_PUBLIC_KEY` pode continuar: eles são exportados como apelidos.

## Licença

MIT
