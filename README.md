<p align="center"><img src="assets/og.png" width="600" alt="Dona Maria Pay"></p>

# Dona Maria Pay

**Gateway Pix e boleto com integração em 3 linhas.** Um produto VERTAL COMPANY: uma API key, um endpoint e um webhook.

```ts
import MariaPay from 'mariapay';
const sp = new MariaPay(process.env.MARIAPAY_KEY!);
const pix = await sp.pix.create({ amount: 1990, description: 'Plano Pro' }); // R$ 19,90
// pix.brCode → "Pix Copia e Cola" | pix.brCodeBase64 → QR Code PNG pronto para <img>
```

---

## 💰 Taxas

Duas formas de pagar: **Padrão** (sem mensalidade, taxa fixa por venda paga, tabela abaixo) ou **Plano R$ 50** (R$ 50,00 a cada 30 dias e **0,45% do valor** em cada venda paga, em Pix, boleto ou cartão).

| | Padrão | Plano R$ 50 |
|---|---|---|
| Mensalidade | Nenhuma | R$ 50,00 a cada 30 dias |
| Pix | R$ 0,49 (R$ 0,25 com API key própria) | 0,45% da venda |
| Boleto | R$ 5,25 (R$ 3,15 com API key própria) | 0,45% da venda |
| Cartão | InfinitePay + 40% (à vista 5,88%) | 0,45% da venda |

A loja assina no app (**Conta → Plano R$ 50 → Assinar**): sai um Pix de R$ 50,00 na conta da Vertal e, quando ele é pago, o plano vale 30 dias. Sem renovar, volta sozinha para o Padrão. Detalhes, variáveis (`PLAN_BILLING_MERCHANT_ID`, `PLAN_PRO_PRICE_CENTS`, `PLAN_PRO_PERIOD_DAYS`, `FEE_PRO_PERCENT_BPS`) e margem por meio de pagamento em [`docs/PLANO-PRO.md`](docs/PLANO-PRO.md).

### Padrão

Duas faixas por lojista (`sp_merchants.fee_tier`): **Donas / plataforma** (lojas da própria plataforma: Donas e Dona Maria Pix, Splittpeças, apps da Vertal) paga a taxa cheia; **desenvolvedores via API key** (cadastro pelo app, com a própria chave) têm 50% de desconto na parte da Vertal.

| Método | Provedor | Donas / plataforma | Desenvolvedores via API key | Quando cobra |
|---|---|---|---|---|
| Pix | InfinitePay | **R$ 0,49** | **R$ 0,25** | só se pago |
| Boleto (e cada parcela do carnê) | Woovi | **R$ 5,25** | **R$ 3,15** | só se pago |
| Cartão de crédito 1x a 12x (link InfinitePay) | InfinitePay | **taxa InfinitePay + 40%** (à vista 5,88%) | **taxa InfinitePay + 20%** (à vista 5,04%) | só se pago |

Em R$ 100,00: Pix rende R$ 99,51 / R$ 99,75; boleto R$ 94,75 / R$ 96,85; cartão à vista R$ 94,12 / R$ 94,96. Sem débito (o Checkout da InfinitePay não aceita).

**Boleto a partir de R$ 10,00** (`1000` centavos) em todas as rotas: `/v1/boletos`, carnê (cada parcela), checkout, link de pagamento e checkout transparente (já com o cupom aplicado; no checkout com Pix e boleto, o boleto some da página se o cupom deixar o total abaixo de R$ 10,00). Abaixo disso: HTTP 400 `Boleto a partir de R$ 10,00`.

Arredondamento: Pix com desconto = metade de R$ 0,49 arredondada para cima no meio centavo (R$ 0,245 → R$ 0,25). Cartão: taxa em centavos arredondada para cima. Boleto: valor fixo por faixa (custo Woovi R$ 2,99 por boleto pago).

Faixa: cadastro pelo app (`/app/api/signup`, Entrar com Google/GitMoon) = `developer`; `POST /admin/merchants` e `npm run create-key` = `platform` (padrão; aceitam `feeTier` / `--fee-tier`). Lojistas que já existiam antes da migração `sql/008_fee_tier.sql` ficam `platform`. Trocar: `PATCH /admin/merchants/:id { "feeTier": "developer" }`.

No Padrão não há mensalidade. A taxa já vem em cada cobrança (`fee` e `netAmount`) e no saldo (`GET /v1/merchant/balance`), na faixa do lojista. Dá para ajustar com `FEE_PIX_CENTS`, `FEE_BOLETO_CENTS`, `FEE_BOLETO_DEVELOPER_CENTS` e `FEE_CARD_MARKUP`.

---

## Como funciona

| Chave | Para que serve |
|---|---|
| `sp_test_...` | Ambiente de testes. Gera QR válido, nenhum dinheiro real entra. Permite `simulate-payment`. |
| `sp_live_...` | Produção. Cobrança real pelo provedor configurado (`PIX_PROVIDER` / `BOLETO_PROVIDER`, ou `PSP_PROVIDER`). |

As chaves são salvas **só como hash SHA-256**. A chave em texto aparece uma única vez, quando é criada.

### Provedores Pix (modo live)
- **`static`**: gera o BR Code oficial do Banco Central (EMV + CRC16) com a **sua chave Pix**. O dinheiro cai direto na sua conta, mas o pagamento **não é confirmado automaticamente**, porque não há PSP avisando. Serve para começar hoje.
- **`efi`**: Efí Bank (API Pix oficial, mTLS). O webhook confirma o pagamento sozinho, e a Dona Maria Pay sempre consulta o PSP de novo antes de marcar como pago (não confia só no payload).
- **`cora`**: Cora, modalidade Integração Direta (mTLS com `client_id`, certificado e chave privada). Pix por QR Code de cobrança e boleto registrado que já sai com QR Code Pix. A Cora avisa por webhook e a Dona Maria Pay consulta a fatura antes de marcar como paga. Detalhes em [Cora](#cora).
- **`inter`**: Banco Inter (Inter Empresas), OAuth com `client_id` + `client_secret` e certificado mTLS. Pix por cobrança imediata da API Pix (com devolução para reembolso) e boleto com Pix pela API Cobrança v3. O Inter avisa por webhook e a Dona Maria Pay consulta a cobrança antes de marcar como paga. Detalhes em [Inter](#inter).
- **`woovi`**: Woovi (antiga OpenPix), autenticação só com o AppID. Pix por cobrança dinâmica (com reembolso), boleto com Pix quando a Woovi libera o boleto na conta, webhook assinado (RSA) e consulta da cobrança antes de marcar como paga. Provedor **temporário** enquanto o Inter não aprova a integração. Detalhes em [Woovi](#woovi).

Escolha do provedor em produção, nesta ordem: `PIX_PROVIDER` e `BOLETO_PROVIDER`; depois `PSP_PROVIDER` (`inter`, `woovi`, `cora` ou `efi`, vale para os dois); depois Inter, se `INTER_CLIENT_ID`, `INTER_CLIENT_SECRET`, `INTER_CERT_BASE64` e `INTER_KEY_BASE64` estiverem definidos; depois Woovi, se `WOOVI_APP_ID` estiver definido; depois Cora, se `CORA_CLIENT_ID`, `CORA_CERT_BASE64` e `CORA_KEY_BASE64` estiverem definidos; por fim `static` (Pix) e `none` (boleto). O log de subida mostra o resultado.

A arquitetura de provedores (`src/providers/`) já está pronta para receber outros PSPs ou um banco próprio no futuro (Vibe Bank).

---

### Roteador Pix (InfinitePay + Woovi), desligado por padrão
Com `PIX_ROUTER_ENABLED=true`, cada loja liberada usa as próprias contas: Pix comum vai para a InfinitePay (Pix R$ 0, link hospedado) e QR dentro do app, split ou Pix Automático vão para a Woovi, com plano B se um provedor falhar. Baixa só depois de confirmar no provedor (InfinitePay pelo `payment_check`, Woovi com webhook assinado + consulta). Regras, variáveis, cadastro das contas e o ponto jurídico em [`docs/PIX-ROUTER.md`](docs/PIX-ROUTER.md).

## Subir em 5 minutos

```bash
npm install
npm run dev          # sem DATABASE_URL: roda em memória e imprime uma chave sp_test_
npm test             # teste ponta a ponta (API + SDK + webhook assinado), Cora, Inter e Woovi com API simulada
```

### Produção (Supabase + Railway)
1. As migrações (`sql/001_init.sql`, `sql/002_boleto_taxas_chaves.sql`, `sql/003_v2_vender.sql`) rodam sozinhas quando o servidor sobe. Se preferir, rode no **SQL Editor** do Supabase na ordem.
2. Copie `.env.example` para `.env` e preencha `DATABASE_URL`, `PIX_KEY`, `PIX_MERCHANT_NAME` e `PIX_MERCHANT_CITY`.
3. As tabelas são criadas sozinhas quando o servidor sobe (`sql/*.sql`, controladas em `sp_migrations`).
   Para cadastrar um lojista e receber as chaves `sp_test_` e `sp_live_`:
   ```bash
   curl -X POST https://SEU_HOST/admin/merchants -H "Authorization: Bearer $ADMIN_TOKEN" \
     -H "Content-Type: application/json" -d '{"name":"VERTAL COMPANY"}'
   ```
   Ou pela linha de comando:
   ```bash
   npm run create-key -- --name "VERTAL COMPANY" --mode test
   npm run create-key -- --merchant mer_XXXX --mode live
   # chave só com algumas permissões (sem --permissions = acesso total)
   npm run create-key -- --merchant mer_XXXX --mode live --permissions CHECKOUT:CREATE,CHECKOUT:READ
   ```
   Pela API admin: `POST /admin/merchants/:id/keys?mode=live` com `{"permissions": ["CHECKOUT:CREATE"]}`.
4. Faça o deploy no Railway (o `Dockerfile` já está incluído) com as mesmas variáveis.
5. **Boleto em produção:** `BOLETO_PROVIDER=efi` (usa as mesmas credenciais `EFI_*`).
6. **Se usar a Efí:** coloque o certificado `.p12` em `certs/`, defina `PIX_PROVIDER=efi`, `EFI_*`, `PUBLIC_URL` e `PSP_WEBHOOK_TOKEN`, e depois rode `npm run efi:webhook`.
7. **Se usar a Cora, o Inter ou a Woovi:** veja abaixo.

### Cora

1. Conta PJ (MEI serve) na Cora, plano CoraPro ativo e uma chave Pix cadastrada na conta (sem chave a Cora não gera o QR).
2. No app ou no Cora Web, peça as credenciais de **Integração Direta**: você recebe o `client_id`, o `certificate.pem` e o `private-key.key`. Stage e produção têm credenciais diferentes.
3. Variáveis:
   ```bash
   PSP_PROVIDER=cora                 # ou PIX_PROVIDER=cora e BOLETO_PROVIDER=cora
   CORA_ENV=stage                    # production quando for para valer
   CORA_CLIENT_ID=int-...
   CORA_CERT_BASE64=$(base64 -w0 certificate.pem)
   CORA_KEY_BASE64=$(base64 -w0 private-key.key)
   PUBLIC_URL=https://sua-api
   PSP_WEBHOOK_TOKEN=um-segredo-longo
   ```
4. `npm run cora:webhook` cadastra `PUBLIC_URL/psp/cora/PSP_WEBHOOK_TOKEN` para o evento `invoice.paid`. Rodar de novo com a mesma URL não duplica.

Como funciona:
- O token da Cora vale 24 h e fica em memória; é renovado sozinho (e de novo se a Cora responder 401).
- A Cora exige nome e CPF/CNPJ do pagador também no Pix, e o valor mínimo do Pix é R$ 5,00. Boleto: a partir de R$ 10,00, como em toda a Dona Maria Pay. Sem isso a API responde 400 com a mensagem.
- O aviso da Cora chega sem corpo e sem assinatura. Por isso a URL leva o `PSP_WEBHOOK_TOKEN` e a Dona Maria Pay sempre consulta a fatura (`GET /v2/invoices/:id`) antes de dar baixa. Um Pix pago depois de expirado também é baixado, porque o dinheiro entrou.
- Cancelar uma cobrança cancela a fatura na Cora (a Cora cobra tarifa por cancelamento de boleto).
- Carnê: uma fatura por parcela, com vencimento mês a mês.
- Com `CORA_ENV=stage`, `simulate-payment` também funciona com chave `sp_live_`: chama o pagamento de teste da Cora e confirma pela consulta. Em produção continua só para `sp_test_`.
- **Reembolso:** a API da Cora não faz devolução nem transferência Pix. Com a Cora, `/refund` responde 400 `Reembolso indisponível para este provedor no momento.`; a devolução é feita no app da Cora (Pix recebido > "Devolver pagamento Pix", até 90 dias).

### Inter

1. Conta Inter Empresas **PJ**. Pela Central de Ajuda do Inter, as APIs não estão disponíveis para contas PF e MEI.
2. Uma chave Pix cadastrada na conta (vai em `INTER_PIX_KEY`; sem ela o boleto sai sem QR Code Pix).
3. No Internet Banking: Soluções para sua empresa > Nova Integração. Marque as permissões de Pix (cobrança imediata, consulta, devolução e webhook) e de Cobrança (emitir, consultar e cancelar boleto com Pix). Baixe o `.crt` e o `.key` e ative a integração. O certificado vale 1 ano.
4. Variáveis:
   ```bash
   PSP_PROVIDER=inter                # ou PIX_PROVIDER=inter e BOLETO_PROVIDER=inter
   INTER_ENV=sandbox                 # production quando for para valer
   INTER_CLIENT_ID=...
   INTER_CLIENT_SECRET=...
   INTER_CERT_BASE64=$(base64 -w0 Inter_API_Certificado.crt)
   INTER_KEY_BASE64=$(base64 -w0 Inter_API_Chave.key)
   INTER_PIX_KEY=00000000000000      # chave Pix da conta Inter
   # INTER_ACCOUNT=12345678          # só se a integração tiver mais de uma conta (header x-conta-corrente)
   PUBLIC_URL=https://sua-api
   PSP_WEBHOOK_TOKEN=um-segredo-longo
   ```
5. `npm run inter:webhook` cadastra os dois webhooks: Pix em `PUBLIC_URL/psp/inter/PSP_WEBHOOK_TOKEN` e Cobrança em `PUBLIC_URL/psp/inter/PSP_WEBHOOK_TOKEN/cobranca`. O Inter usa PUT, então rodar de novo só troca a URL.

Como funciona:
- Token de 60 min em memória, com os escopos de Pix, webhook e cobrança; renovado sozinho e de novo se o Inter responder 401.
- Pix: `PUT /pix/v2/cob/:txid` (txid de 32 caracteres). Nome e CPF/CNPJ do pagador são opcionais. Cancelar muda a cob para `REMOVIDA_PELO_USUARIO_RECEBEDOR`.
- Boleto: `POST /cobranca/v3/cobrancas` com `BOLETO` e `PIX`. O Inter exige o **endereço do pagador** (CEP, rua, cidade e UF): envie `customer.address` em `/v1/boletos`, no checkout transparente, ou deixe no cadastro do cliente. O Inter aceita a partir de R$ 2,50, mas a Dona Maria Pay só emite boleto a partir de R$ 10,00. A emissão é assíncrona: a Dona Maria Pay consulta algumas vezes até a linha digitável aparecer e, se ainda não veio, completa na próxima consulta. O PDF sai em `/pay/:id/boleto.pdf`.
- Webhook sem assinatura: a URL leva o `PSP_WEBHOOK_TOKEN` e a Dona Maria Pay sempre consulta a cobrança no Inter antes de dar baixa. O `endToEndId` do Pix fica guardado na cobrança. Daí saem `charge.paid`, `checkout.completed` e `transparent.completed`.
- **Reembolso:** devolução Pix (`PUT /pix/v2/pix/:e2eId/devolucao/:id`) do valor total; a taxa da venda não volta (`REFUND_RETURNS_FEE`). Boleto não tem reembolso. Prazo do Pix: 90 dias.
- Com `INTER_ENV=sandbox`, `simulate-payment` também funciona com chave `sp_live_`: paga no sandbox do Inter (`/pix/v2/cob/pagar/:txid` e `/cobranca/v3/cobrancas/:id/pagar`) e confirma pela consulta.

### Woovi

Provedor temporário para testes reais enquanto o Inter não aprova a integração. A troca para o Inter é só de variável de ambiente (ver no fim desta seção).

1. Conta PJ na Woovi (MEI é aceito: na abertura entra o CCMEI no lugar do contrato social). Teste primeiro no sandbox (`app.woovi-sandbox.com`), que tem AppID próprio.
2. No painel: **API/Plugins** > **Nova API/Plugin** > tipo **API** > salvar > confirmar com o segundo fator > abrir a API criada e copiar o **AppID**.
3. Variáveis:
   ```bash
   PSP_PROVIDER=woovi                # ou PIX_PROVIDER=woovi e BOLETO_PROVIDER=woovi
   WOOVI_ENV=sandbox                 # production quando for para valer
   WOOVI_APP_ID=...                  # AppID da API (vai no header Authorization)
   PUBLIC_URL=https://sua-api
   PSP_WEBHOOK_TOKEN=um-segredo-longo
   ```
4. `npm run woovi:webhook` cadastra `PUBLIC_URL/psp/woovi/PSP_WEBHOOK_TOKEN` no evento `OPENPIX:CHARGE_COMPLETED` (Pix e boleto pagos). Rodar de novo não duplica.

Como funciona:
- Pix: `POST /api/v1/charge` com valor em centavos e `correlationID` = txid da Dona Maria Pay (32 caracteres). A Woovi exige no mínimo 5 minutos de expiração; um `expiresIn` menor vira 300 s no QR. Cliente opcional (nome + CPF/CNPJ ou e-mail). Cancelar exclui a cobrança (`DELETE /api/v1/charge/:id`).
- Boleto: a mesma rota com `type: BOLETO`; o boleto já sai com QR Code Pix. A Woovi exige **endereço completo** do pagador (CEP, rua, número, bairro, cidade e UF). Multa em % e juros convertidos de % ao mês para % ao dia, em basis points. Carnê = uma cobrança por parcela (cada uma de no mínimo R$ 10,00). O boleto só funciona depois que a Woovi libera o recurso na conta (pedido ao suporte); a confirmação de boleto leva de 1 a 3 dias úteis.
- Webhook: a Dona Maria Pay confere `x-webhook-signature` (RSA-SHA256 do corpo cru com a chave pública da Woovi, que já está no código; se a Woovi trocar a chave, a nova é buscada em `/api/v1/webhook/public-keys`). Sem assinatura válida responde 401 e não muda nada. Mesmo assinado, consulta a cobrança na Woovi antes de dar baixa. Daí saem `charge.paid`, `checkout.completed` e `transparent.completed`. Pix pago depois de expirado também é baixado.
- **Reembolso:** `POST /api/v1/charge/:id/refund` do valor total; a taxa da venda não volta (`REFUND_RETURNS_FEE`). Boleto não tem reembolso. Os eventos `checkout.refunded` e `transparent.refunded` saem na hora do pedido, com status `PROCESSING` quando a Woovi ainda processa a devolução.
- Com `WOOVI_ENV=sandbox`, `simulate-payment` também funciona com chave `sp_live_`: paga pelo endpoint de teste da Woovi (`/openpix/testing`) e confirma pela consulta.
- **Trocar para o Inter depois, sem mudar código:** preencha as `INTER_*` e mude `PSP_PROVIDER=inter` (ou apague o `PSP_PROVIDER`: com as `INTER_*` preenchidas o Inter passa na frente da Woovi). Mantenha `WOOVI_APP_ID` enquanto houver cobranças da Woovi pendentes ou para reembolsar: cada cobrança continua no provedor em que foi criada. Depois rode `npm run inter:webhook`.

---

## Entrar com Google e com GitMoon (app do lojista)

O app do lojista (`/app`, web e Android) aceita, além de e-mail e senha, **Entrar com Google** e **Entrar com GitMoon**.
OpenID Connect no servidor: authorization code + PKCE (S256), `state` e `nonce`; o `id_token` é conferido pela
assinatura (JWKS do provedor), `iss`, `aud`, `exp` e `nonce`.

| Variável | Para quê |
| --- | --- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (ou `MARIAPAY_GOOGLE_*`) | cliente OAuth Web do Google; redirect `https://SEU_HOST/app/auth/google/callback` |
| `GITMOON_CLIENT_ID` / `GITMOON_CLIENT_SECRET` | cliente "Dona Maria Pay" no servidor OAuth 2.1 do Supabase Auth do GitMoon; redirect `https://SEU_HOST/app/auth/gitmoon/callback` |
| `GITMOON_ISSUER` | opcional; padrão `https://kotfoozekafcjbrbmxvq.supabase.co/auth/v1` |
| `GITMOON_TRUST_EMAIL` | `true` só se o GitMoon passar a confirmar e-mail no cadastro (padrão: não confia) |

Sem as duas variáveis de um provedor, o botão dele não aparece. O redirect usa `PUBLIC_URL` (ou `MARIAPAY_APP_URL`). Com vários domínios, liste-os em `MARIAPAY_APP_URLS` (separados por vírgula): o callback volta para o domínio onde o login começou, e cada um precisa estar cadastrado no Google e no GitMoon.

- E-mail **verificado pelo Google** igual ao de uma conta existente entra nessa conta. O GitMoon aceita cadastro sem
  confirmar e-mail, então um e-mail do GitMoon nunca entra numa conta existente: a pessoa entra com senha/Google e
  usa **Conta › Formas de entrar › Conectar**.
- Sem conta: cria uma loja nova no modo de teste, com o nome da pessoa. CPF/CNPJ fica para depois (Conta) e é
  obrigatório antes das chaves de produção.
- **Android:** o Google não aceita login dentro de WebView. O botão abre o navegador do sistema (Custom Tabs,
  `@capacitor/browser`); o servidor volta para `com.vertal.mariapay://auth/callback?code=...` com um código de uso
  único (2 min) que só vale junto com o verificador PKCE que o app guardou (`POST /app/api/oauth/handoff`).
  Quem tem o APK antigo precisa instalar o novo para usar os botões (o login por e-mail continua igual).
- Tabelas: `sp_merchant_identities` (provedor + `sub`) e `sp_oauth_handoffs` (migração `006`, só acrescenta).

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
| `GET` | `/v1/merchant/balance` | Bruto, taxas, reembolsos e saldo (`net = gross - fees - refunded`) |
| `GET` | `/v1/fees` | Tabela de taxas |
| `GET` | `/docs` | Painel de documentação |
| `PUT` | `/v1/merchant/webhook` | Define a URL do webhook (só HTTPS público) e devolve o `secret` |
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
  amount: 15000, dueDate: '2026-12-20', description: 'Mensalidade', // mínimo R$ 10,00
  customer: { name: 'Maria Silva', taxId: '529.982.247-25', email: 'maria@x.com' },
  finePercent: 2, interestMonthly: 1,
});
// boleto.boleto.digitableLine · boleto.brCode (Pix) · boleto.paymentUrl

const carne = await sp.boletos.createCarne({
  totalAmount: 120000, installments: 12, firstDueDate: '2026-12-20',
  description: 'Curso anual', customer: { name: 'Maria Silva', taxId: '52998224725' },
});
// carne.parcels[0..11] — cada parcela é uma cobrança (mínimo R$ 10,00), com webhook próprio
```

### Chave Pix e Pix de valor fixo
```ts
const chave = await sp.pix.keys.create();                        // gera chave aleatória
const qr = await sp.pix.staticQr({ amount: 2500, description: 'Doacao' }); // QR com valor fixo
```

### Webhooks
Cada entrega traz duas provas; confira as duas:

| Prova | Onde vem | O que garante |
|---|---|---|
| Secret (32+ caracteres) | Na URL (`?webhookSecret=`) e no header `X-Webhook-Secret` | Que veio da Dona Maria Pay |
| Assinatura | `X-Webhook-Signature` = base64(HMAC-SHA256(corpo cru, chave pública da Dona Maria Pay)) | Que o corpo não foi alterado |

A chave pública é uma só para todas as contas: está em `src/webhooks.ts` (`MARIAPAY_WEBHOOK_PUBLIC_KEY`), no SDK e em `/docs` (com exemplos em Node, Python e Go). Dá para trocar por outra com `WEBHOOK_SIGNATURE_KEY`.

Eventos da v1: `charge.paid`, `charge.expired` e `charge.cancelled` (o campo `data.kind` diz se é `pix` ou `boleto`). Na URL da v1 eles também trazem `X-MariaPay-Timestamp` e `X-MariaPay-Signature: sha256=HMAC(secret, "timestamp.body")`. Os mesmos valores seguem em `X-SniperPay-Timestamp` e `X-SniperPay-Signature`, nomes de antes da troca de marca, para quem já valida por eles.

Entrega: `2xx` em até 30 s = entregue. `401` não tenta de novo. `410` desativa o webhook. O resto (outros status, timeout, erro de rede) tenta de novo depois de 5 s, 30 s e 2 min, com o mesmo `id`. A URL precisa ser HTTPS e pública (`localhost` e IPs privados são recusados); `http://` só em modo memória ou com `WEBHOOK_ALLOW_INSECURE=true`.

```ts
app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const ok = MariaPay.verifyWebhook(req.body, {
    secret: req.get('X-Webhook-Secret') ?? String(req.query.webhookSecret ?? ''),
    signature: req.get('X-Webhook-Signature')!,
  }, process.env.MARIAPAY_WEBHOOK_SECRET!);
  if (!ok) return res.sendStatus(401);
  const { event, data } = JSON.parse(req.body.toString());
  if (event === 'charge.paid') liberarPedido(data.metadata.pedido);
  res.sendStatus(200);
});
```

---

## API v2: catálogo, checkout, links e checkout transparente

Mesma chave (`sp_test_` / `sp_live_`), base `https://SEU_HOST/v2`. Respostas em `{ "data": ..., "success": true, "error": null }`, valores em centavos. Regra de negócio ou registro inexistente responde **400**; corpo fora do formato responde **422**; chave sem a permissão da rota responde **401** `Insufficient permissions`; mais de 100 requisições por segundo na loja responde **429** (headers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`).

| Método | Rota | Permissão | O que faz |
|---|---|---|---|
| `POST` | `/v2/products/create` | `PRODUCT:CREATE` | Cria produto (`externalId` único, `cycle` opcional para assinaturas futuras) |
| `GET` | `/v2/products/list` · `/v2/products/get` | `PRODUCT:READ` | Lista (cursor) e busca por `id`, `externalId` ou `name` |
| `POST` | `/v2/products/delete?id=` | `PRODUCT:DELETE` | Arquiva o produto |
| `POST` | `/v2/customers/create` | `CUSTOMER:CREATE` | Cria ou atualiza (procura por CPF/CNPJ, e-mail, celular) |
| `GET` | `/v2/customers/list` · `/v2/customers/get` | `CUSTOMER:READ` | Lista e busca por `id`, `email` ou `taxId` |
| `POST` | `/v2/customers/delete?id=` | `CUSTOMER:DELETE` | Tira da lista (as cobranças continuam) |
| `POST` | `/v2/coupons/create` | `COUPON:CREATE` | `PERCENTAGE` ou `FIXED`, `maxRedeems`, validade. Mesmo código devolve o existente |
| `GET` | `/v2/coupons/list` · `/v2/coupons/get?id=` | `COUPON:READ` | |
| `POST` | `/v2/coupons/toggle` · `/v2/coupons/delete?id=` | `COUPON:UPDATE` · `COUPON:DELETE` | Ativa/desativa · exclui |
| `POST` | `/v2/checkouts/create` | `CHECKOUT:CREATE` | Página de pagamento pronta (`url`) para um pagamento, Pix e/ou boleto |
| `GET` | `/v2/checkouts/list` · `/v2/checkouts/get` | `CHECKOUT:READ` | Por `id`, `externalId` ou `customerId` |
| `POST` | `/v2/checkouts/refund` | `REFUND:CREATE` | Reembolso total do Pix pago (`bill_...` ou `pix_char_...`) |
| `POST` | `/v2/payment-links/create` | `CHECKOUT:CREATE` | Link que vários clientes pagam |
| `GET` | `/v2/payment-links/list` · `/v2/payment-links/get` | `CHECKOUT:READ` | |
| `POST` | `/v2/payment-links/refund` | `REFUND:CREATE` | Reembolso de um pagamento do link (`pix_char_...`) |
| `POST` | `/v2/transparents/create` | `TRANSPARENT:CREATE` | Pix (`brCode`, `brCodeBase64`) ou boleto (`barCode`, `identificationNumber`, `url`) na hora |
| `GET` | `/v2/transparents/list` · `/get` · `/check` | `TRANSPARENT:READ` | |
| `POST` | `/v2/transparents/simulate-payment?id=` | `TRANSPARENT:CREATE` | Só com `sp_test_` |
| `POST` | `/v2/transparents/refund` | `REFUND:CREATE` | Reembolso total do Pix pago |
| `POST` | `/v2/webhooks/create` | `WEBHOOK:CREATE` | `name`, `endpoint` (HTTPS), `secret` (32+; sem ele a Dona Maria Pay gera e devolve uma vez), `events` |
| `GET` | `/v2/webhooks/list` · `/v2/webhooks/get?id=` | `WEBHOOK:READ` | Lista (`search`, cursor) e busca |
| `POST` | `/v2/webhooks/delete?id=` | `WEBHOOK:DELETE` | Exclui (responde `{ "success": true, "error": null }`) |

```ts
const sp = new MariaPay(process.env.MARIAPAY_KEY!);
const produto = await sp.v2.products.create({ externalId: 'plano-pro', name: 'Plano Pro', price: 4990 });
const checkout = await sp.v2.checkouts.create({
  items: [{ id: produto.id, quantity: 1 }], methods: ['PIX', 'BOLETO'],
  coupons: ['BEMVINDO10'], externalId: 'pedido-123', completionUrl: 'https://seusite.com/obrigado',
});
// checkout.url → página com itens, cupom, dados do cliente, Pix ou boleto
```

- **Página de pagamento** (`/pay/bill_...`): lista os itens, aceita os cupons liberados em `coupons`, pede nome, e-mail e CPF/CNPJ quando o checkout não tem cliente, e gera o Pix ou o boleto pelos mesmos provedores da v1. Guarda `utm_source`, `utm_medium`, `utm_campaign`, `utm_term` e `utm_content` da URL. `?skip_customer=true` gera o Pix sem pedir os dados.
- **externalId**: repetir num checkout ou link devolve o que já existe; num Pix transparente ainda pendente, devolve o mesmo Pix.
- **Reembolso**: só Pix pago, sempre do valor total, **sai do saldo do lojista** e **a taxa da venda não volta**. Sem saldo: 400 `Saldo insuficiente para realizar o reembolso.`; repetido: 400 `Esta cobrança já foi reembolsada.`; boleto: 400 `Método de pagamento não suportado para reembolso.` Resposta `{ id: "tran_...", status: "COMPLETE", amount, reason, originalId, createdAt }`. Em teste é imediato; em produção usa a devolução Pix do Inter (`PIX_PROVIDER=inter`), o reembolso da Woovi (`PIX_PROVIDER=woovi`) ou a devolução da Efí (`PIX_PROVIDER=efi`); com a Cora responde 400 `Reembolso indisponível para este provedor no momento.` `REFUND_RETURNS_FEE=true` faz a taxa voltar nos reembolsos seguintes (cada reembolso guarda `feeReturned`, então o histórico não muda).
- **Webhooks**: cadastre quantos quiser em `/v2/webhooks/create`, cada um com seus eventos e seu secret. Emitidos hoje: `checkout.completed`, `checkout.refunded`, `transparent.completed` e `transparent.refunded`, com `{ id, event, apiVersion: 2, devMode, data }`, secret na URL e em `X-Webhook-Secret` e `X-Webhook-Signature` (veja Webhooks acima). A URL da v1 também recebe esses eventos, no mesmo esquema. Cobranças da v1 continuam com `charge.*`.
- **Ainda não**: cartão (`CARD` responde 400 `CARD not available yet`), assinaturas, upsell, split e exclusão de checkout.

---

## Agentes de IA (MCP)

A Dona Maria Pay fala MCP, então Claude, Codex, Cursor, VS Code, Windsurf, Gemini CLI e ChatGPT conseguem criar cobranças, consultar, simular (em teste) e reembolsar direto da conversa. Guia completo com a configuração de cada cliente em `/docs#mcp`.

| Forma | Endereço |
|---|---|
| Servidor remoto (Streamable HTTP, sem sessão) | `POST /mcp` com `Authorization: Bearer sp_test_...` |
| Chave na URL (ChatGPT e Claude na web, que não mandam header) | `POST /mcp/k/<chave>` |
| Servidor local (stdio) | `npx -y mariapay-mcp` com `MARIAPAY_API_KEY` (pacote em `packages/mcp`) |
| Function calling (DeepSeek, Groq, OpenRouter, qualquer API no formato OpenAI) | `GET /mcp/tools.json` + `POST /mcp/call { name, arguments }` |
| API descrita para agentes | `GET /llms.txt` |

```bash
# Claude Code
claude mcp add --transport http maria-pay https://donamariapay.app/mcp \
  --header "Authorization: Bearer sp_test_..."
```

- 46 ferramentas em 7 grupos (`pix`, `boleto`, `billing`, `catalog`, `webhooks`, `account`, `v1`), cobrindo a v2 e as rotas da v1 que a v2 não tem (carnê, QR estático, chaves Pix, saldo, cancelamento). `?toolsets=pix,account` ou `MARIAPAY_TOOLSETS` carrega só alguns grupos.
- Cada ferramenta vira uma chamada à própria API com a mesma chave: valem as permissões da chave (ferramentas sem permissão nem aparecem), o modo teste/produção e o limite de 100 req/s por lojista. Com `sp_live_`, as ferramentas de simulação somem.
- Reembolso, cancelamento e exclusões vão marcados como destrutivos (`destructiveHint`); consultas como somente leitura (`readOnlyHint`).
- Recursos `mariapay://docs/guia`, `mariapay://docs/integracao` e `mariapay://fees`; prompts `criar_cobranca_pix`, `integrar_mariapay` e `resumo_recebimentos`.
- O QR em base64 sai da resposta para o modelo (ficam o `brCode` e a `url`), para não gastar contexto.
- Os nomes antigos `SNIPERPAY_API_KEY`, `SNIPERPAY_BASE_URL` e `SNIPERPAY_TOOLSETS` continuam aceitos pelo pacote, e os recursos `sniperpay://` respondem com o mesmo conteúdo.
- Publicar o pacote: `cd packages/mcp && npm publish` (o `prepublishOnly` compila).

---

## Estrutura
```
src/app.ts            rotas da API v1, autenticação e página /pay
src/v2.ts             rotas da API v2 (produtos, clientes, cupons, checkout, links, transparente, reembolso)
src/hosted.ts         página de pagamento do checkout e do link (/pay/bill_...)
src/permissions.ts    permissões por chave e limite de requisições
src/mcp.ts            /mcp (MCP remoto), /mcp/tools.json, /mcp/call e /llms.txt
packages/mcp/         pacote npm mariapay-mcp: ferramentas, servidor MCP e CLI stdio
packages/sdk/         pacote npm mariapay: o SDK de sdk/index.ts compilado para publicar
src/brcode.ts         gerador BR Code Pix (EMV/CRC16)
src/providers/        static | efi | cora | inter  (adicione novos PSPs aqui)
src/store.ts          Postgres (Supabase) + memória
src/webhooks.ts       envio (secret + X-Webhook-Signature), retentativas, validação de URL e chave pública
sdk/index.ts          SDK TypeScript sem dependências
sql/*.sql             migrações (rodam no boot)
scripts/              criar API key, registrar webhook Efí, Cora e Inter
```

## Próximos passos no roadmap
Painel web do lojista (chaves, extrato e webhooks), assinaturas, cartão, split de pagamentos, Pix Automático (recorrência), saques e liquidação via Vibe Bank, além de recompensas em token para os lojistas.

## Marca branca por lojista

`PUT /v1/merchant/brand` com `{ "whiteLabel": true, "name": "Sua Loja", "logoUrl": "https://..." }` (logo só HTTPS).
Com a marca branca ligada, as páginas que o pagador vê (`/pay/:id` da v1 e o checkout hospedado da v2) mostram só o
nome e o logo do lojista — sem logo, nome, favicon ou prévia de link da Dona Maria Pay — e o nome cadastrado vai no QR
Pix quando o lojista tem chave Pix própria. `GET /v1/merchant/brand` lê a configuração. Atenção: o nome que o app do
banco mostra ao pagar um Pix é o do titular da chave Pix que recebe; isso não muda por API.
