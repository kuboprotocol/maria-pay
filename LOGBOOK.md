# Diário de bordo

## 2026-11-29 · Webhooks e reembolso iguais à AbacatePay (branch `feat/v2-vender`)

- **Webhooks:** toda entrega traz o secret do webhook na URL (`?webhookSecret=`) e no header `X-Webhook-Secret`, e `X-Webhook-Signature` = base64(HMAC-SHA256(corpo cru, chave pública da SniperPay)). A chave pública tem 256 caracteres, fica em `src/webhooks.ts` (`SNIPERPAY_WEBHOOK_PUBLIC_KEY`), no SDK e em `/docs` com exemplos em Node, Python e Go; `WEBHOOK_SIGNATURE_KEY` troca a chave.
- Só HTTPS e endereço público (localhost, IP privado e domínio que resolve para IP privado são recusados, com as mensagens da AbacatePay). `http://` só em modo memória, nos testes ou com `WEBHOOK_ALLOW_INSECURE=true`. Vale também para `PUT /v1/merchant/webhook`.
- Entrega: 2xx = ok; 401 não repete; 410 desativa o webhook; o resto repete (5 s, 30 s, 2 min) com o mesmo `id`. Timeout de 30 s, sem seguir redirecionamentos, `User-Agent: SniperPay/...`.
- Novas rotas `POST /v2/webhooks/create`, `GET /v2/webhooks/list` (`search`), `GET /v2/webhooks/get`, `POST /v2/webhooks/delete`, com permissões `WEBHOOK:CREATE/READ/DELETE`. Id `webh_dev_`/`webh_prod_`, secret de 32+ caracteres (ou gerado e mostrado uma vez). Migração `sql/004_webhooks_reembolso.sql` (tabela `sp_webhooks`).
- Eventos da v2 vão para os webhooks cadastrados com o evento marcado e para a URL da v1, sempre no esquema novo. Eventos `charge.*` da v1 mantêm também `X-SniperPay-Timestamp/Signature`.
- SDK: `SniperPay.verifyWebhook(rawBody, { secret, signature }, secret)` (o formato antigo `{ timestamp, signature }` continua), `verifyWebhookSignature` e `sp.v2.webhooks.*`.
- **Reembolso:** valor total, sai do saldo e a taxa da venda não volta. Saldo = pago − taxas − reembolsado (`GET /v1/merchant/balance` ganhou `refunded` e `refundedCount`). Mensagens da AbacatePay: `Saldo insuficiente para realizar o reembolso.`, `Esta cobrança já foi reembolsada.`, `Cobrança não encontrada.`, `Método de pagamento não suportado para reembolso.`, entre outras. Um reembolso por vez por loja (trava na memória do processo). `REFUND_RETURNS_FEE=true` devolve a taxa; cada reembolso guarda `feeReturned`.
- Testes em memória cobrindo tudo isso e conferência do Postgres (PGlite) com as quatro migrações. Nada publicado: sem merge, sem deploy, sem tocar no banco de produção.

## 2026-11-29 · API v2, fase "Vender" (branch `feat/v2-vender`)

- Nova API `/v2` com o mesmo formato de rotas, corpos e respostas usado no mercado (`{ data, success, error }`, centavos, 400/401/422/429): produtos, clientes (upsert por CPF/CNPJ > e-mail > celular), cupons (PERCENTAGE/FIXED, limite de usos, validade), checkout hospedado, links de pagamento, checkout transparente (Pix e boleto) e reembolso.
- Página `/pay/bill_...` para checkout e link: itens, cupom, dados do cliente, Pix ou boleto, UTM. Gera as cobranças pelos provedores atuais (static/Efí e boleto teste/Efí).
- Reembolso Pix: em teste marca `REFUNDED`; em produção usa a devolução da Efí (`PUT /v2/pix/:e2eId/devolucao/:id`). Boleto sem reembolso.
- Webhooks `checkout.completed/refunded` e `transparent.completed/refunded` pelo envio assinado que já existia. Cobranças v1 seguem com `charge.*`.
- Permissões por chave (`sp_api_keys.permissions`, null = todas, `V1:ALL` para as rotas v1), via admin e `create-key --permissions`. Limite de 100 req/s por lojista com headers `RateLimit-*` (memória do processo).
- Migração `sql/003_v2_vender.sql` (novas tabelas `sp_products`, `sp_customers`, `sp_coupons`, `sp_checkouts`; colunas novas em `sp_charges`; status `REFUNDED`).
- SDK com `sp.v2.*`, seção v2 em `/docs` e no README, testes de ponta a ponta em memória para todas as rotas novas. Também conferido contra Postgres (PGlite) com as três migrações.
- Fora desta fase: cartão, assinaturas, upsell, split, exclusão de checkout, webhooks cadastráveis pela API.
- Nada foi publicado: PR em rascunho, sem merge e sem deploy.
