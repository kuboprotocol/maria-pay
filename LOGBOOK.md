# Diário de bordo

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
