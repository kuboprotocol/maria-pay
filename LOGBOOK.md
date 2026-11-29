# Diário de bordo

## 2026-11-29 · Publicado em produção: versão 1.4.0 com MCP (PR #2, squash `18017be`)
- OK do Laércio (17:13). Build e os cinco testes (`smoke`, `cora`, `inter`, `woovi`, `mcp`) passaram antes do merge. Versão 1.4.0 no `package.json`, em `GET /` e no `User-Agent` dos webhooks (`SniperPay/1.4`). PR #2 marcado como pronto e mesclado (squash) no `main`; o Railway publicou sozinho (deploy `6ac769b8`, SUCCESS). Variáveis do Railway sem mudança.
- Backup antes de mexer no banco: `work/backups/sniperpay-prod-20261129T201850Z.dump` e `.sql` (fora do repo), por um proxy TCP temporário do Railway, já removido.
- Conferido ao vivo com uma chave de teste temporária: `POST /mcp` (Bearer) e `POST /mcp/k/:key` com o cliente MCP do SDK, 46 ferramentas, Pix criar → simular → consultar (PAID, taxa 99) → reembolsar (REFUNDED); `GET /mcp/tools.json` (46 funções), `POST /mcp/call`, `GET /llms.txt`; sem chave ou chave inválida: 401 com `WWW-Authenticate`. O pacote stdio (`packages/mcp/dist/cli.js`) fez o mesmo fluxo contra produção.
- Limpeza: chave temporária revogada; lojista temporário e o antigo "Hark smoke test (interno)" apagados com as cobranças de teste (cascata). Dona Maria, Vertal Dev e VERTAL COMPANY intactos.
- `sniperpay-mcp` 0.1.0 pronto para `npm publish` (`npm pack --dry-run` limpo, instala e roda sozinho; nome ainda livre). Não publicado.
- Pendente: o SDK `sniperpay` citado em `/docs` não tem pacote próprio (só `sdk/index.ts`; o `package.json` da raiz chama `sniperpay`, é o servidor e não tem `"private": true`). No modo teste o copia e cola mostra a chave Pix `teste@sniperpay.dev`.

## 2026-11-29 · MCP completo para agentes de IA (branch `feat/mcp`, PR em rascunho)
- Pedido do Laércio: integração com DeepSeek, Codex, Claude "e muito mais". Nada publicado: sem merge, sem deploy, sem tocar no Railway.
- **MCP remoto** em `POST /mcp` (SDK oficial `@modelcontextprotocol/sdk` 1.32, transporte Streamable HTTP sem sessão, resposta JSON). Autenticação `Authorization: Bearer` com as mesmas chaves da API; sem chave ou chave inválida: 401 com `WWW-Authenticate`. GET/DELETE: 405 (não há sessão). `POST /mcp/k/:key` faz o mesmo com a chave na URL, para ChatGPT e Claude na web, que não mandam header.
- Cada ferramenta vira uma requisição interna à própria API (`app.request`) com a mesma chave, então valem as permissões, o modo teste/produção e o limite de 100 req/s por lojista (o próprio `/mcp` também conta no limite). Ferramentas sem a permissão da chave nem aparecem; com `sp_live_` as de simulação somem (menos quando o provedor está em sandbox).
- **46 ferramentas** em 7 grupos (`pix`, `boleto`, `billing`, `catalog`, `webhooks`, `account`, `v1`), descrições em português e inglês, schemas zod, `readOnlyHint` nas consultas e `destructiveHint` em reembolso, cancelamento e exclusões. `?toolsets=` / `SNIPERPAY_TOOLSETS` filtra os grupos. O QR em base64 sai do texto devolvido ao modelo.
- Recursos `sniperpay://docs/guia`, `sniperpay://docs/integracao`, `sniperpay://fees`; prompts `criar_cobranca_pix`, `integrar_sniperpay`, `resumo_recebimentos`.
- **Pacote npm `sniperpay-mcp`** em `packages/mcp` (stdio, `npx -y sniperpay-mcp`, `SNIPERPAY_API_KEY`, `SNIPERPAY_BASE_URL`). Também exporta `openAITools()`, `executeTool()` e `httpCaller()`. Pronto para `npm publish`, ainda não publicado (nome livre no npm em 29/11). A API importa as ferramentas do mesmo código (`tsconfig` inclui `packages/mcp/src`).
- **Function calling** (DeepSeek, Groq, OpenRouter...): `GET /mcp/tools.json` (formato OpenAI, `additionalProperties: false`, `?toolsets=`, `?mode=live`) e `POST /mcp/call { name, arguments }`, que executa com a chave. `GET /llms.txt` descreve a API para agentes.
- `/docs` ganhou "Agentes de IA (MCP)", "Configurar no seu agente" (Claude Code, Claude Desktop, Codex CLI, Cursor, VS Code, Windsurf, Gemini CLI, ChatGPT/Claude web) e "DeepSeek e function calling" com exemplo em Python. README atualizado.
- `test/mcp.ts` (entrou no `npm test`): cliente MCP do SDK contra o app em memória, Pix criar → simular → consultar → reembolsar, boleto, carnê, checkout, link, catálogo, webhooks, recursos, prompts, 401, permissões, modo produção, toolsets, chave na URL, limite (429), tools.json, `/mcp/call`, `/llms.txt` e o pacote stdio de verdade contra a API em HTTP.
- Fora: transporte HTTP+SSE antigo (especificação de 2024) não foi feito; não há OAuth para conectores (por isso a chave na URL); o SDK `sniperpay` citado em `/docs` também ainda não está no npm.

## 2026-11-29 · Publicado em produção: versão 1.3.0 (PR #1, squash `5430a44`)
- OK do Laércio (16:31). Antes de tudo, backup do banco de produção (Railway Postgres 18 do projeto `sniperpay`, não Supabase) com `pg_dump` por um proxy TCP temporário, já removido. Arquivos fora do repo (`work/backups/sniperpay-prod-20261129T193618Z.dump` e `.sql`).
- PR #1 marcado como pronto e mesclado (squash) no `main`. O Railway publicou sozinho no push (deploy `9c4d6dea`, SUCCESS). A versão em `GET /` passou para 1.3.0.
- Migrações `003_v2_vender.sql` e `004_webhooks_reembolso.sql` aplicadas no boot (`sp_migrations`). Dados antigos intactos.
- Conferido ao vivo: `/docs` com R$ 0,99 e R$ 3,49; v2 transparente Pix criado, pago por simulação (taxa 99), consultado e reembolsado; v1 Pix criado e pago (taxa 99, líquido 101); webhooks v2 respondendo. A chave de teste usada nisso foi revogada.
- Variáveis de produção sem mudança: `PIX_PROVIDER=static`, `BOLETO_PROVIDER=none`, sem `PSP_PROVIDER` e sem `FEE_*` (vale o padrão 99/349). Com `static` uma cobrança live não é confirmada sozinha, então as chaves novas são de teste.
- Chaves internas criadas (modo teste, acesso total): lojistas "Dona Maria" e "Vertal Dev". Guardadas no cofre do Hark, fora do repo.
- Falta: ligar um provedor de verdade (Woovi quando liberar o AppID, ou Inter) e então criar chaves `sp_live_` para os dois apps; `User-Agent` dos webhooks ainda diz `SniperPay/1.2`.

## 2026-11-29 · Taxas novas: Pix R$ 0,99, boleto R$ 3,49
- Padrão em `src/fees.ts` passa de 81/255 para 99/349 centavos (ainda dá para mudar por `FEE_PIX_CENTS`/`FEE_BOLETO_CENTS`).
- Motivo: cobrir o custo do provedor (Woovi: R$ 0,85 por Pix no plano fixo, R$ 2,99 por boleto pago) com margem pequena, sem passar de R$ 1 no Pix.
- README, `.env.example` e testes atualizados. Taxa continua cobrada só quando pago e não volta no reembolso.

## 2026-11-29 · Provedor Woovi, temporário até o Inter aprovar (branch `feat/v2-vender`)

- Novo provedor `woovi` (`src/providers/woovi.ts`) para Pix e boleto, ao lado de Efí, Cora e Inter. Autenticação só com o AppID no header `Authorization` (sem OAuth nem certificado). Base `api.woovi.com` (produção) e `api.woovi-sandbox.com` (sandbox), conferidas na OpenAPI oficial.
- Pix: `POST /api/v1/charge?return_existing=true` com valor em centavos e `correlationID` = txid da SniperPay (32). Expiração mínima da Woovi de 5 min (`expiresIn` menor vira 300 s). Consulta `GET /api/v1/charge/:id` (`COMPLETED` = pago); o `endToEndId` vem de `GET /api/v1/transaction?charge=`. Cancelamento por `DELETE`.
- Reembolso: `POST /api/v1/charge/:id/refund` do valor total, `correlationID` = id do reembolso (`tran_...`); taxa não volta (`REFUND_RETURNS_FEE`). `PixProvider` ganhou `refundByTxid` e o reembolso recebe o `txid`, porque a Woovi reembolsa pela cobrança.
- Boleto com Pix: mesma rota com `type: BOLETO`; exige endereço completo do pagador (com número e bairro). Multa em basis points; juros convertidos de % ao mês para % ao dia (a Woovi cobra juros diários). Carnê = uma cobrança por parcela. Precisa ser liberado na conta pela Woovi.
- Webhook `POST /psp/woovi/:PSP_WEBHOOK_TOKEN`: confere `x-webhook-signature` (RSA-SHA256 do corpo cru) com as chaves públicas da Woovi (produção e sandbox no código, `WOOVI_WEBHOOK_PUBLIC_KEY` opcional, busca em `/api/v1/webhook/public-keys` se a chave mudar). Sem assinatura válida: 401. Assinado: responde 200 e consulta a cobrança antes da baixa; daí saem `charge.paid`, `checkout.completed`, `transparent.completed`. `npm run woovi:webhook` cadastra `OPENPIX:CHARGE_COMPLETED` (idempotente pela URL).
- Sandbox: com `WOOVI_ENV=sandbox`, `simulate-payment` aceita chave `sp_live_` e usa `GET /openpix/testing?transactionID=`.
- Escolha: `PIX_PROVIDER`/`BOLETO_PROVIDER` > `PSP_PROVIDER` > Inter se `INTER_*` > Woovi se `WOOVI_APP_ID` > Cora > `static`/`none`. Trocar para o Inter é só env (`PSP_PROVIDER=inter`, ou apagar `PSP_PROVIDER` com as `INTER_*` preenchidas). Variáveis novas: `WOOVI_APP_ID`, `WOOVI_ENV` (padrão `sandbox`), `WOOVI_WEBHOOK_PUBLIC_KEY` (opcional).
- Taxas da SniperPay iguais (Pix R$ 0,81, boleto R$ 2,55). `test/woovi.ts` roda tudo contra uma Woovi falsa em memória, com webhooks assinados por chave RSA gerada no teste (inclui rotação de chave). Sem migração.
- Atenção: na tabela pública da Woovi o Pix custa R$ 0,85 (plano fixo) ou 0,80% (mín. R$ 0,50) e o boleto R$ 2,99, acima das taxas da SniperPay. A Central de Ajuda da Woovi recomenda que gateways/intermediadores entrem pelo programa de parceiros. Nada publicado: sem merge, sem deploy, sem tocar em banco ou variáveis de produção.

## 2026-11-29 · Provedor Banco Inter (Inter Empresas) (branch `feat/v2-vender`)

- Novo provedor `inter` (`src/providers/inter.ts`) para Pix e boleto, ao lado de Efí e Cora. OAuth `client_credentials` com `client_id` + `client_secret` e certificado mTLS (`.crt` + `.key`) em todas as chamadas; token de 60 min em cache (renova um minuto antes e de novo no 401), escopos de cob, pix, webhook e boleto-cobranca. Header `x-conta-corrente` quando `INTER_ACCOUNT` está definido. Base `cdpj(-sandbox).partners...`.
- Pix: `PUT /pix/v2/cob/:txid` (txid de 32), consulta `GET /pix/v2/cob/:txid` (`CONCLUIDA` = pago, guarda o `endToEndId`), cancelamento por `PATCH` com `REMOVIDA_PELO_USUARIO_RECEBEDOR`. Devedor opcional.
- Reembolso: devolução Pix `PUT /pix/v2/pix/:e2eId/devolucao/:id`, valor total, taxa não volta (regra `REFUND_RETURNS_FEE` de sempre). Boleto sem reembolso.
- Boleto com Pix: API Cobrança v3 (`POST /cobranca/v3/cobrancas`, `BOLETO` + `PIX`). O Inter exige endereço do pagador: `customer.address` passou a ser aceito em `/v1/boletos`, carnê e checkout transparente, e o endereço do cadastro do cliente é usado quando existe. Emissão assíncrona: consulta até a linha digitável aparecer; se não vier, a próxima consulta completa (`getBoleto`). PDF em `/pay/:id/boleto.pdf` (busca na API na hora). Cancelamento por `/cancelar`. Carnê = uma cobrança por parcela.
- Webhooks: `POST /psp/inter/:PSP_WEBHOOK_TOKEN` (Pix, também com `/pix` no fim) e `/psp/inter/:PSP_WEBHOOK_TOKEN/cobranca`. Responde 200 na hora, consulta a cobrança no Inter antes da baixa e daí saem `charge.paid`, `checkout.completed`, `transparent.completed`. `npm run inter:webhook` cadastra os dois (PUT, idempotente).
- Sandbox: com `INTER_ENV=sandbox`, `simulate-payment` aceita chave `sp_live_` e usa `/pix/v2/cob/pagar/:txid` e `/cobrancas/:id/pagar`.
- Escolha: `PIX_PROVIDER`/`BOLETO_PROVIDER` > `PSP_PROVIDER` > Inter se `INTER_*` preenchidas > Cora se `CORA_*` > `static`/`none`. Variáveis novas: `INTER_ENV` (padrão `sandbox`), `INTER_CLIENT_ID`, `INTER_CLIENT_SECRET`, `INTER_CERT_BASE64`, `INTER_KEY_BASE64` (ou `_PATH`), `INTER_PIX_KEY`, `INTER_ACCOUNT`.
- `PgStore.updateCharge` passou a gravar `boleto` e `br_code` (para completar a linha digitável). Sem migração nova.
- Taxas iguais (Pix R$ 0,81, boleto R$ 2,55). `test/inter.ts` roda tudo contra um Inter falso em memória; mTLS conferido à parte contra um servidor HTTPS local que exige certificado do cliente.
- Atenção: a Central de Ajuda do Inter diz que as APIs são só para PJ e que **contas MEI não têm acesso**. Nada publicado: sem merge, sem deploy, sem tocar em banco ou variáveis de produção.

## 2026-11-29 · Provedor Cora, Integração Direta (branch `feat/v2-vender`)

- Novo provedor `cora` (`src/providers/cora.ts`) para Pix e boleto, ao lado da Efí. mTLS com `client_id` + `certificate.pem` + `private-key.key` em todas as chamadas, token `client_credentials` em cache por 24 h (renova um minuto antes e de novo se vier 401). Base `matls-clients.api(.stage).cora.com.br`.
- Pix: `POST /v2/invoices` com `payment_forms: ["PIX"]`, copia e cola em `pix.emv`. A cobrança guarda o id da fatura (`inv_...`) no `txid`. A Cora exige nome e CPF/CNPJ do pagador e mínimo de R$ 5,00: a SniperPay valida antes e responde 400 com a mensagem.
- Boleto: mesma rota com `["BANK_SLIP", "PIX"]` (boleto já sai com QR Pix), multa e juros em `%`. Carnê = uma fatura por parcela. Status por `GET /v2/invoices/:id`, cancelamento por `DELETE /v2/invoices/:id`.
- Webhook: `POST /psp/cora/:PSP_WEBHOOK_TOKEN`. A Cora manda só headers (`webhook-event-type: invoice.PAID`, `webhook-resource-id`), sem assinatura. Responde 200 na hora e consulta a fatura antes de marcar como paga; daí saem os webhooks da SniperPay (`charge.paid`, `checkout.completed`, `transparent.completed`). Pix pago depois de expirado também é baixado. `npm run cora:webhook` cadastra o endpoint (`invoice`/`paid`, idempotente pela URL).
- Stage: com `CORA_ENV=stage`, `simulate-payment` aceita chave `sp_live_` e chama `POST /v2/invoices/pay`. Em produção, só `sp_test_`.
- Reembolso: a API da Cora não tem devolução nem transferência Pix (só TED por dados bancários, com aprovação no app). Com a Cora o `/refund` responde 400 `Reembolso indisponível para este provedor no momento.`; a devolução fica no app da Cora.
- Escolha do provedor: `PIX_PROVIDER`/`BOLETO_PROVIDER` > `PSP_PROVIDER` > Cora se `CORA_*` preenchidas > `static`/`none`. Variáveis novas: `PSP_PROVIDER`, `CORA_ENV` (padrão `stage`), `CORA_CLIENT_ID`, `CORA_CERT_BASE64`, `CORA_KEY_BASE64` (ou `CORA_CERT_PATH`/`CORA_KEY_PATH`).
- Taxas da SniperPay iguais (Pix R$ 0,81, boleto R$ 2,55); taxa não volta no reembolso.
- `test/cora.ts` roda a API inteira contra uma Cora falsa em memória (sem rede). mTLS conferido à parte contra um servidor HTTPS local que exige certificado do cliente. Nada publicado: sem merge, sem deploy, sem tocar em banco ou variáveis de produção.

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
