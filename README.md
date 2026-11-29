<p align="center"><img src="assets/logo.png" width="260" alt="SniperPay"></p>

# 🎯 SniperPay

**Gateway Pix com integração em 3 linhas.** Um produto KUBO Protocol, no mesmo estilo do AbacatePay: uma API key, um endpoint e um webhook.

```ts
import SniperPay from 'sniperpay';
const sp = new SniperPay(process.env.SNIPERPAY_KEY!);
const pix = await sp.pix.create({ amount: 1990, description: 'Plano Pro' }); // R$ 19,90
// pix.brCode → "Pix Copia e Cola" | pix.brCodeBase64 → QR Code PNG pronto para <img>
```

---

## 💰 Taxas

| Método | AbacatePay | **SniperPay** | Quando cobra |
|---|---|---|---|
| Pix | R$ 0,80 | **R$ 0,81** | só se pago |
| Boleto (e cada parcela do carnê) | R$ 2,50 | **R$ 2,55** | só se pago |

Taxa fixa 2% acima da referência do AbacatePay, sem mensalidade. A taxa já vem em cada cobrança (`fee` e `netAmount`) e no saldo (`GET /v1/merchant/balance`). Dá para ajustar com `FEE_PIX_CENTS` e `FEE_BOLETO_CENTS`.

---

## Como funciona

| Chave | Para que serve |
|---|---|
| `sp_test_...` | Ambiente de testes. Gera QR válido, nenhum dinheiro real entra. Permite `simulate-payment`. |
| `sp_live_...` | Produção. Cobrança real pelo provedor configurado (`PIX_PROVIDER`). |

As chaves são salvas **só como hash SHA-256**. A chave em texto aparece uma única vez, quando é criada.

### Provedores Pix (modo live)
- **`static`**: gera o BR Code oficial do Banco Central (EMV + CRC16) com a **sua chave Pix**. O dinheiro cai direto na sua conta, mas o pagamento **não é confirmado automaticamente**, porque não há PSP avisando. Serve para começar hoje.
- **`efi`**: Efí Bank (API Pix oficial, mTLS). O webhook confirma o pagamento sozinho, e a SniperPay sempre consulta o PSP de novo antes de marcar como pago (não confia só no payload).

A arquitetura de provedores (`src/providers/`) já está pronta para receber outros PSPs, como Mercado Pago, Asaas, Woovi ou um banco próprio no futuro (Vibe Bank).

---

## Subir em 5 minutos

```bash
npm install
npm run dev          # sem DATABASE_URL: roda em memória e imprime uma chave sp_test_
npm test             # teste ponta a ponta (API + SDK + webhook assinado)
```

### Produção (Supabase + Railway)
1. No **SQL Editor** do Supabase, rode `sql/001_init.sql` e depois `sql/002_boleto_taxas_chaves.sql`.
2. Copie `.env.example` para `.env` e preencha `DATABASE_URL`, `PIX_KEY`, `PIX_MERCHANT_NAME` e `PIX_MERCHANT_CITY`.
3. As tabelas são criadas sozinhas quando o servidor sobe (`sql/*.sql`, controladas em `sp_migrations`).
   Para cadastrar um lojista e receber as chaves `sp_test_` e `sp_live_`:
   ```bash
   curl -X POST https://SEU_HOST/admin/merchants -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H "Content-Type: application/json" -d '{"name":"KUBO Vibe"}'
   ```
   Ou pela linha de comando:
   ```bash
   npm run create-key -- --name "KUBO Vibe" --mode test
   npm run create-key -- --merchant mer_XXXX --mode live
   ```
4. Faça o deploy no Railway (o `Dockerfile` já está incluído) com as mesmas variáveis.
5. **Boleto em produção:** `BOLETO_PROVIDER=efi` (usa as mesmas credenciais `EFI_*`).
6. **Se usar a Efí:** coloque o certificado `.p12` em `certs/`, defina `PIX_PROVIDER=efi`, `EFI_*`, `PUBLIC_URL` e `PSP_WEBHOOK_TOKEN`, e depois rode `npm run efi:webhook`.

---

## API

Base: `https://SEU_HOST` · Header: `Authorization: Bearer sp_test_...` · Resposta: `{ "data": ..., "error": null }`

| Método | Rota | Descrição |
|---|---|---|
| `POST` | `/v1/pix/charges` | Cria uma cobrança Pix |
| `GET` | `/v1/pix/charges/:id` | Consulta o status (`PENDING`, `PAID`, `EXPIRED` ou `CANCELLED`) |
| `GET` | `/v1/pix/charges?limit=20` | Lista as cobranças |
| `POST` | `/v1/pix/charges/:id/cancel` | Cancela uma cobrança pendente |
| `POST` | `/v1/pix/charges/:id/simulate-payment` | Simula o pagamento (só com `sp_test_`) |
| `POST` | `/v1/pix/keys` | **Gera chave Pix aleatória** (sem body) ou cadastra uma existente (`{"key": "..."}`) |
| `GET` | `/v1/pix/keys` | Lista as chaves (a mais recente é a padrão das cobranças) |
| `POST` | `/v1/pix/static` | **Pix com valor fixo**: QR estático reutilizável (`{"amount": 2500}`) |
| `POST` | `/v1/boletos` | **Cria boleto** (com Pix embutido, multa e juros) |
| `POST` | `/v1/boletos/carne` | **Boleto parcelado (carnê)** de 2 a 24 parcelas mensais |
| `GET` | `/v1/boletos/carne/:carnetId` | Status do carnê e das parcelas |
| `GET` | `/v1/boletos/:id` · `.../cancel` · `.../simulate-payment` | Consultar, cancelar e simular |
| `GET` | `/v1/merchant/balance` | Bruto, taxas e líquido |
| `GET` | `/v1/fees` | Tabela de taxas |
| `PUT` | `/v1/merchant/webhook` | Define a URL do webhook e devolve o `secret` |
| `GET` | `/pay/:id` | **Página pública de pagamento** com a marca (QR, copia e cola, contador e atualização automática). Vem em `paymentUrl` |

### Criar cobrança
```bash
curl -X POST https://SEU_HOST/v1/pix/charges \
  -H "Authorization: Bearer sp_test_..." -H "Content-Type: application/json" \
  -d '{"amount":1000,"expiresIn":3600,"description":"Pedido #42",
       "customer":{"name":"Maria","email":"maria@x.com","taxId":"12345678909"},
       "metadata":{"pedido":42}}'
```
```json
{ "data": { "id": "pix_char_...", "amount": 1000, "status": "PENDING", "devMode": true,
  "brCode": "000201...6304ABCD", "brCodeBase64": "data:image/png;base64,...",
  "expiresAt": "...", "paidAt": null }, "error": null }
```

### Boleto e carnê
```ts
const boleto = await sp.boletos.create({
  amount: 15000, dueDate: '2026-12-20', description: 'Mensalidade',
  customer: { name: 'Maria Silva', taxId: '529.982.247-25', email: 'maria@x.com' },
  finePercent: 2, interestMonthly: 1,
});
// boleto.boleto.digitableLine · boleto.brCode (Pix) · boleto.paymentUrl

const carne = await sp.boletos.createCarne({
  totalAmount: 120000, installments: 12, firstDueDate: '2026-12-20',
  description: 'Curso anual', customer: { name: 'Maria Silva', taxId: '52998224725' },
});
// carne.parcels[0..11] — cada parcela é uma cobrança, com webhook próprio
```

### Chave Pix e Pix de valor fixo
```ts
const chave = await sp.pix.keys.create();                        // gera chave aleatória
const qr = await sp.pix.staticQr({ amount: 2500, description: 'Doacao' }); // QR com valor fixo
```

### Webhooks
Eventos: `charge.paid`, `charge.expired` e `charge.cancelled` (o campo `data.kind` diz se é `pix` ou `boleto`). Cada envio traz estes headers:
`X-SniperPay-Event`, `X-SniperPay-Timestamp` e `X-SniperPay-Signature: sha256=HMAC(secret, "timestamp.body")`.
Se falhar, a SniperPay tenta de novo depois de 5 s, 30 s e 2 min.

```ts
app.post('/webhook', express.raw({ type: '*/*' }), (req, res) => {
  const ok = SniperPay.verifyWebhook(req.body.toString(), {
    timestamp: req.header('x-sniperpay-timestamp')!,
    signature: req.header('x-sniperpay-signature')!,
  }, process.env.SNIPERPAY_WEBHOOK_SECRET!);
  if (!ok) return res.sendStatus(401);
  const { event, data } = JSON.parse(req.body);
  if (event === 'charge.paid') liberarPedido(data.metadata.pedido);
  res.sendStatus(200);
});
```

---

## Estrutura
```
src/app.ts            rotas da API
src/brcode.ts         gerador BR Code Pix (EMV/CRC16)
src/providers/        static | efi  (adicione novos PSPs aqui)
src/store.ts          Postgres (Supabase) + memória
src/webhooks.ts       envio assinado com retentativas
sdk/index.ts          SDK TypeScript sem dependências
sql/001_init.sql      schema
scripts/              criar API key, registrar webhook Efí
```

## Próximos passos no roadmap
Painel web do lojista (chaves, extrato e webhooks), split de pagamentos, Pix Automático (recorrência), checkout hospedado, saques e liquidação via Vibe Bank, além de recompensas em token para os lojistas.
