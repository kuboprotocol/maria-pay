# Caixinhas

Uma conta (ex.: **Vertal Company**, CNPJ 65.822.139/0001-66) com até **10 caixinhas**, uma por negócio. Quando um
pagamento entra, ele cai no saldo da caixinha certa, e o app avisa: "Entrou R$ 45,50 na caixinha Dona Maria Pix".

## Desenho escolhido (o menos invasivo)

**Caixinha = lojista (`sp_merchants`) que já existe, agora dentro de uma conta.**

Tudo que uma caixinha precisa já era por lojista: chaves de API, webhooks (v1 e v2), cobranças Pix e boleto,
taxas, reembolsos, saldo (`summary`), marca branca (#13) e Pix do lojista (#11). Então:

- não há coluna `caixinha_id` nova em cobranças: o `merchant_id` de cada cobrança, taxa e reembolso **é** a caixinha;
- nenhuma rota de pagamento muda; a chave de API de uma caixinha só cria e vê cobranças dela;
- o que é novo é só o "em cima": `sp_accounts` (a conta), `sp_merchants.account_id` (a que conta a caixinha pertence),
  o limite de 10 e os movimentos entre caixinhas.

Alternativa descartada: uma tabela `sp_caixinhas` dentro do lojista, com `caixinha_id` em cobranças, chaves, webhooks,
produtos, clientes, cupons e checkouts. Exigiria mexer em todas as consultas e em todas as tabelas, com risco de
misturar saldos durante a transição. Não traz nada que o desenho acima não entregue.

### Banco (migração `sql/008_caixinhas.sql`, só acrescenta)

| O quê | Para quê |
|---|---|
| `sp_accounts (id acc_..., name, tax_id, created_at)` | a conta dona das caixinhas |
| `sp_merchants.account_id` | a conta de cada caixinha |
| preenchimento | todo lojista que já existe vira a caixinha única da própria conta `acc_<mesmo sufixo do mer_>` (nada muda para ele) |
| trigger `sp_caixinhas_limit` | no máximo 10 caixinhas por conta, também com cadastros ao mesmo tempo (trava a linha da conta) |
| `sp_caixinha_transfers` | movimentos entre caixinhas da mesma conta; não se edita nem se apaga (trigger) |

Pode rodar de novo sem efeito extra. Roda sozinha no boot (`migrate()`), como as anteriores.

### Saldo

`net = pago − taxas − reembolsado + movido para cá − movido daqui`. `GET /v1/merchant/balance` ganhou
`transfersIn` e `transfersOut`. O reembolso continua conferindo o `net` da caixinha.

Mover dinheiro é só controle entre as caixinhas da mesma conta (o dinheiro já está na mesma conta bancária).
O saldo de origem é conferido dentro de uma transação com trava por caixinha e ambiente.

### Quem vê o quê

- Quem entra no app por qualquer caixinha da conta vê **todas** as caixinhas da conta (modelo "dono").
- Outra conta não abre, não lê extrato, não renomeia e não move dinheiro de caixinhas de fora (404).
- A caixinha aberta fica na sessão. Se ela sair da conta, a sessão volta para a caixinha principal do usuário.

## O que o Laércio vê no app (`/app`, web e Android)

- **Nome da caixinha no topo**: toca e escolhe outra caixinha. Tudo (Início, Cobranças, Links, Integração) passa a ser dela.
- **Aba Caixinhas**: total da conta, saldo de cada caixinha, "Aberta agora", botões Extrato, Abrir e Renomear;
  "Nova caixinha" até 10 ("Você já tem 10 caixinhas, que é o limite."); "Mover dinheiro entre caixinhas".
- **Extrato da caixinha**: o que entrou (com a taxa), devoluções e movimentos ("Veio da caixinha Splittpeças").
- **Avisos**: com o app aberto, a cada 20 s: "Entrou R$ X na caixinha Y" (e aviso do sistema se o navegador já tiver permissão).
- **Integração**: cada caixinha cria as próprias chaves de teste e webhooks.

## API

- `GET /v1/caixinha` → `{ id, name, accountId, balance, balanceFormatted }` da chave usada.
- Cobranças da v1 trazem `caixinhaId`. Todo webhook (v1 `charge.*` e v2 `checkout.*`/`transparent.*`) traz
  `data.caixinha = { id, name, accountId }`. Cada caixinha recebe só os webhooks dela.
- App: `GET/POST /app/api/caixinhas`, `POST /app/api/caixinhas/:id/open|rename`, `GET /app/api/caixinhas/:id/statement`,
  `POST /app/api/caixinhas/transfer`, `GET /app/api/caixinhas/news?since=`.
- Admin (`ADMIN_TOKEN`): `POST /admin/accounts`, `GET /admin/accounts/:id`, `POST /admin/accounts/:id/caixinhas`
  (`{ merchantId }`, liga um lojista existente), `GET /admin/merchants/:id/account`, `POST /admin/merchants` com `accountId`.

## Plano: Splittpeças e Dona Maria Pix como caixinhas da Vertal

Nada disso foi feito em produção. Passos, depois do merge e do deploy (que aplica a 008 no boot):

1. **Corrigir o `ADMIN_TOKEN` no Railway** (hoje a produção responde 403 ao token do cofre e o QR mostra "DONA MARIA":
   as variáveis parecem fora de sincronia com o que está rodando). Conferir as variáveis do serviço "Dona Maria Pay" e
   fazer o deploy com elas.
2. Descobrir o lojista da Dona Maria Pix: `GET /v1/caixinha` com a chave "SniperPay key - Dona Maria" → `id` (`mer_...`).
   Ligar só o lojista da **plataforma** Dona Maria Pix. Os lojistas de cada lojinha (criados por dona-maria#4) são
   de terceiros e **não** entram na conta da Vertal.
3. Conferir quem tem acesso ao app por esse lojista (`select email from sp_merchant_users where merchant_id = '<mer da DMP>'`).
   Depois de ligar, essas pessoas veem também a Splittpeças.
4. Criar a conta: `POST /admin/accounts { "name": "Vertal Company", "taxId": "65822139000166" }` → `acc_...`.
5. Ligar as duas: `POST /admin/accounts/acc_.../caixinhas { "merchantId": "mer_HB204gsM7oouvzM9TQaSjWSu" }` e o mesmo com o `mer_` da Dona Maria Pix.
6. Conferir: `GET /admin/accounts/acc_...` lista as duas; entrar no app com `kuboprotocol+splittpecas@gmail.com` mostra
   2 caixinhas, cada uma com o saldo dela; `GET /v1/caixinha` com cada chave mostra o `accountId` novo.
   As chaves, webhooks e saldos não mudam.
7. (Opcional) Renomear no app a caixinha da Dona Maria Pix e pôr os logos.

Sem o `ADMIN_TOKEN`, o mesmo pode ser feito por SQL no banco, numa transação (o trigger garante o limite):

```sql
begin;
insert into sp_accounts (id, name, tax_id) values ('acc_vertal', 'Vertal Company', '65822139000166') on conflict do nothing;
update sp_merchants set account_id = 'acc_vertal' where id in ('mer_HB204gsM7oouvzM9TQaSjWSu', '<mer da Dona Maria Pix>');
select id, name, account_id from sp_merchants where account_id = 'acc_vertal';
commit;
```

Para desfazer: `update sp_merchants set account_id = 'acc_' || substr(id, strpos(id, '_') + 1) where account_id = 'acc_vertal';`

## Limites conhecidos

- Os avisos são do app aberto (consulta a cada 20 s), não push com o app fechado.
- Reembolso e movimento usam travas diferentes (reembolso: memória do processo; movimento: trava no banco). Com uma réplica
  só, como hoje, não há corrida prática; com várias, um reembolso e um movimento no mesmo instante poderiam deixar a
  caixinha alguns centavos negativa.
- O app continua só no modo de teste; movimentos e saldos são separados por modo (teste e produção).
