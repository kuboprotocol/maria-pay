# Roteador Pix: InfinitePay + Woovi

Desligado por padrão. Com `PIX_ROUTER_ENABLED` vazio ou `false`, a Dona Maria Pay funciona exatamente como antes: nenhuma rota nova existe, nenhum provedor novo é chamado e o campo `routing` das cobranças é ignorado.

Decisão do Laércio (02/12/2026, "Positivo vamos assim"): Pix comum vai para a InfinitePay (Pix R$ 0, MEI/CPF/CNPJ). A Woovi entra quando precisamos do QR/copia e cola dentro do nosso app com a nossa marca, de split ou de Pix Automático. Se um provedor falha, tenta o outro.

## O que vai para onde

| Pedido | Provedor | Plano B se falhar |
|---|---|---|
| Pix comum (v1 sem `routing`; v2 checkout e link de pagamento) | InfinitePay (link hospedado; `/pay/:id` redireciona) | Woovi, se a loja tiver conta |
| QR no app / marca própria (`routing.inAppQr` ou `routing.brand`; v2 transparente) | Woovi | InfinitePay só com `routing.allowHostedFallback: true` (aí volta link, sem QR) |
| Split (`routing.split`; `splits` do v2 transparente) | Woovi | nenhum (a InfinitePay não faz split) |
| Pix Automático (`POST /v1/pix/automatico`) | Woovi (jornada 3, `PAYMENT_ON_APPROVAL`) | nenhum |
| Loja fora de `PIX_ROUTER_MERCHANT_IDS`, loja sem contas no roteador ou chave `sp_test_` | caminho antigo (`PIX_PROVIDER`) | igual a antes |

Falha que troca de provedor: tempo esgotado (`PIX_ROUTER_TIMEOUT_MS`), erro de rede, 5xx, 429, 401/403 (credencial recusada). Um 400/422 não troca: é dado ruim e o outro recusaria igual. Cada tentativa fica gravada em `sp_pix_routes.attempts`.

## Confirmação de pagamento (nunca pela URL de retorno)

- **InfinitePay:** o webhook não é assinado. A rota `POST /psp/infinitepay/:PSP_WEBHOOK_TOKEN` só guarda `invoice_slug` e `transaction_nsu` e chama `POST https://api.checkout.infinitepay.io/payment_check` (handle + order_nsu + transaction_nsu + slug). A baixa só acontece com `success: true, paid: true` e com o valor original (`amount`) igual ao da cobrança. `paid_amount` maior é aceito (juros de parcelamento repassados); menor, não. A volta do comprador (`/pay/:id/retorno`) faz a mesma coisa: os parâmetros servem só para chamar o `payment_check`. Se a confirmação falhar, o webhook responde 400 para a InfinitePay reenviar.
- **Woovi:** a rota que já existia (`/psp/woovi/:token`) confere a assinatura RSA (`x-webhook-signature`). Para cobranças do roteador, ela consulta a cobrança com as credenciais da própria loja (conta própria ou subconta) antes da baixa.
- `GET /pay/:id`, `GET /v1/pix/charges/:id` e a v2 também consultam o provedor da rota.

## Contas por loja (cada vendedor recebe na própria conta)

Credenciais ficam em `sp_psp_accounts`, cifradas com AES-256-GCM (`PIX_ROUTER_CREDENTIALS_KEY`, presas ao lojista + provedor). Nunca voltam em resposta nenhuma; o painel vê só uma dica (`$doc*** + api key`, `conta própria`, `subconta da plataforma`).

Cadastro (rota admin, `ADMIN_TOKEN`):

```bash
# InfinitePay da loja: InfiniteTag sem o $ e, de preferência, a API key do Checkout Integrado (inchk_...)
curl -X PUT $URL/admin/pix-router/merchants/mer_XXX/accounts/infinitepay -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"credentials":{"handle":"docesdamaria","apiKey":"inchk_..."}}'

# Woovi da própria loja (preferido) + cadastro do webhook nessa conta
curl -X PUT $URL/admin/pix-router/merchants/mer_XXX/accounts/woovi -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"credentials":{"appId":"..."},"registerWebhook":true}'

# ou: subconta da loja dentro da conta Woovi da plataforma (ver ponto jurídico)
curl -X PUT $URL/admin/pix-router/merchants/mer_XXX/accounts/woovi -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' -d '{"credentials":{"subaccountPixKey":"chave-pix-da-loja"},"createSubaccount":true}'

curl $URL/admin/pix-router/merchants/mer_XXX/accounts -H "Authorization: Bearer $ADMIN_TOKEN"        # lista (sem segredos)
curl "$URL/admin/pix-router/merchants/mer_XXX/plan?split=1" -H "Authorization: Bearer $ADMIN_TOKEN" # simula a escolha
```

Sem a API key da InfinitePay o link funciona, mas não expira (`valid_until`) e aceita mais de um pagamento (`single_payment`). Recomendado exigir a key.

### Ponto jurídico (importante)

Receber pela conta da plataforma (Vertal Company) o dinheiro de vendas de terceiros e repassar depois é arriscado: pode caracterizar atividade de instituição de pagamento / subcredenciamento sem autorização do Banco Central, exige cuidado fiscal (a receita não é da Vertal) e de PLD. A própria InfinitePay pede que cada integração use a chave da conta de quem vende ("os pagamentos caem nessa conta"). Por isso:

- O roteador foi feito para **cada loja usar a própria conta**: InfiniteTag/API key da loja na InfinitePay e AppID da conta Woovi da loja.
- O modo **subconta Woovi** (conta da plataforma + split para a subconta) fica disponível porque a Woovi, que é a instituição de pagamento autorizada, oferece o produto. Mesmo assim o saldo fica sob a conta da plataforma até o saque. Usar só depois de conversar com advogado/contador e com a Woovi.
- Nunca cadastrar a InfiniteTag da Vertal como conta de outra loja.

### Taxa da Dona Maria Pay

A cobrança continua registrando a taxa (`fee`, na faixa do lojista: Pix R$ 0,49 para Donas/plataforma e R$ 0,25 para desenvolvedores com API key própria; no cartão, taxa da InfinitePay + 40% ou + 20%; boleto Woovi R$ 5,25 para Donas/plataforma e R$ 3,15 para desenvolvedores, boleto a partir de R$ 10,00; ver README e `src/fees.ts`), mas na InfinitePay e na Woovi conta própria o dinheiro cai inteiro na loja: a taxa precisa ser cobrada à parte (fatura mensal, por exemplo). Só a subconta Woovi retém a taxa na hora (o split manda à loja o valor menos a taxa). Alternativa futura: Vertal como parceira Woovi com `SPLIT_PARTNER`.

## Variáveis de ambiente

| Variável | Padrão | O que faz |
|---|---|---|
| `PIX_ROUTER_ENABLED` | vazio (desligado) | `true` liga o roteador. Exige `PIX_ROUTER_CREDENTIALS_KEY`, `PUBLIC_URL` e `PSP_WEBHOOK_TOKEN`. |
| `PIX_ROUTER_CREDENTIALS_KEY` | vazio | 32 bytes em base64 ou hex (`openssl rand -base64 32`). Sem ela o roteador não liga (aviso no log). Trocar a chave invalida as credenciais salvas. |
| `PIX_ROUTER_MERCHANT_IDS` | vazio (nenhuma loja) | Lojas liberadas, separadas por vírgula; `*` = todas. Para desligar aos poucos, esvazie esta lista em vez de desligar a flag: as cobranças já criadas continuam sendo confirmadas. |
| `PIX_ROUTER_TIMEOUT_MS` | `8000` | Tempo por tentativa antes de ir ao outro provedor. |
| `PIX_ROUTER_FAILOVER` | `true` | `false` desliga o plano B. |
| `PIX_ROUTER_DEFAULT_PROVIDER` | `infinitepay` | Provedor do Pix comum. |
| `PIX_ROUTER_WOOVI_ENV` | o de `WOOVI_ENV` (sandbox) | `production` para dinheiro real. |
| `PIX_ROUTER_WOOVI_APP_ID` | o de `WOOVI_APP_ID` | AppID da conta Woovi da **plataforma**, só para o modo subconta. |

Desligar a flag (`PIX_ROUTER_ENABLED=false`) volta tudo ao caminho antigo, inclusive para cobranças InfinitePay ainda pendentes (elas deixam de ser confirmadas e expiram aqui; o dinheiro já pago fica na conta da loja na InfinitePay).

## API

`POST /v1/pix/charges` aceita, só com o roteador ligado, o campo opcional:

```json
"routing": {
  "inAppQr": true,
  "split": [{ "pixKey": "parceiro@exemplo.com", "amount": 500, "type": "SPLIT_SUB_ACCOUNT" }],
  "allowHostedFallback": false
}
```

A resposta ganha `routing: { provider, reason, failover }`. Na InfinitePay, `brCode` vem `null` e `paymentUrl` é o link da InfinitePay (a página da InfinitePay é deles; não dá para embutir nem mudar o visual). Na v2, o checkout transparente continua com a mesma resposta (QR via Woovi) e passa a aceitar `splits` (`subAccountId` = chave Pix da subconta Woovi) quando a loja tem Woovi no roteador.

`POST /v1/pix/automatico` (chave `sp_live_`, loja com Woovi): `{ amount, frequency, contract (< 30 caracteres), dayDue, customer { name, taxId, email?, cellphone?, address {...} } }` → `{ id, status, emv, paymentUrl }`. As parcelas seguintes ainda não viram cobranças na Dona Maria Pay (próximo passo: webhooks `PIX_AUTOMATIC_*`).

## Limitações conhecidas

- InfinitePay não tem sandbox: o primeiro teste real é um Pix de R$ 1,00 numa conta real. Os testes daqui usam fetch falso.
- O cartão de crédito fica sempre ligado no link da InfinitePay (regra deles). Se o comprador pagar no cartão, a loja paga a taxa do cartão; o `capture_method` fica gravado na rota.
- A doc da InfinitePay não diz o nome do campo da URL na resposta de `/links`; o adaptador aceita `url`, `link`, `payment_url`, `checkout_url`. Conferir no primeiro teste real.
- Cancelamento e estorno da InfinitePay só pelo app dela (sem API). Reembolso automático pela Dona Maria Pay não existe para cobranças InfinitePay.
- Reembolso de cobrança Woovi em conta própria ainda usa o AppID da plataforma no fluxo v2 antigo (falha com erro, não devolve errado). Próximo passo.
- Split e subconta precisam ser liberados pelo suporte da Woovi na conta.

## Produção: aprovação da loja

Chaves `sp_live_` pelo app só depois da aprovação do admin (coluna `sp_merchants.live_approved_at`, sql/010):

```bash
curl -X PATCH $URL/admin/merchants/mer_XXX -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' -d '{"liveApproved":true}'
```

Com a loja aprovada (e CPF/CNPJ em Conta), o lojista cria a chave de produção em `/app` → Integração → Chaves de API → "Criar chave de produção" (aparece uma vez). `{"liveApproved":false}` tira a liberação (chaves já criadas continuam até serem revogadas). O admin também revoga: `POST /admin/merchants/:id/keys/:keyId/revoke` (`keyId` volta em `POST /admin/merchants/:id/keys`).

Aprovar não liga o roteador: o Pix real vai para a InfinitePay só se a loja estiver em `PIX_ROUTER_MERCHANT_IDS` e tiver conta cadastrada. Fora disso, `sp_live_` segue o caminho antigo (`PIX_PROVIDER`).
