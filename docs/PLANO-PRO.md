# Plano R$ 50

Pedido do Laércio (06/12/2026): o cliente paga R$ 50 e a nossa taxa cai para 0,45% por venda.

## Como fica para a loja

| | Padrão | Plano R$ 50 |
|---|---|---|
| Mensalidade | Nenhuma | R$ 50,00 a cada 30 dias |
| Pix | R$ 0,49 por Pix pago (R$ 0,25 com API key própria) | 0,45% do valor da venda |
| Boleto | R$ 5,25 por boleto pago (R$ 3,15 com API key própria), a partir de R$ 10,00 | 0,45% do valor da venda |
| Cartão de crédito | Taxa da InfinitePay + 40% (à vista 5,88%) | 0,45% do valor da venda |

Arredondamento: 0,45% do valor, em centavos, para cima. R$ 100,00 paga R$ 0,45. R$ 12,34 paga R$ 0,06.

## Como a loja assina

1. No app, em **Conta → Plano R$ 50**, toca em **Assinar Plano R$ 50**.
2. Sai um Pix de R$ 50,00 (vale 24 horas). Tocar de novo enquanto ele está aberto mostra o mesmo Pix.
3. Quando o Pix é pago, o plano vale por 30 dias. Na tela aparece "Ativo até ..." e quantos dias faltam.
4. Pagou de novo antes de vencer: os 30 dias novos começam no fim do período atual.
5. Não pagou: a loja volta sozinha para o Padrão no fim do período. Nada para cancelar.

A taxa fica gravada em cada cobrança quando ela é criada. No cartão, quando o pagamento é confirmado. Uma cobrança criada com o plano ativo e paga depois do vencimento fica com 0,45%.

A loja do dono (faixa `owner`, Pix sem taxa) não assina: o botão explica que o plano não muda nada para ela.

## Como funciona por dentro

- A mensalidade é uma cobrança Pix comum, criada na conta da loja que recebe os planos (`PLAN_BILLING_MERCHANT_ID`, a loja da Vertal). Passa pelo mesmo caminho de qualquer Pix real (roteador InfinitePay/Woovi ou `PIX_PROVIDER`).
- A cobrança leva nos metadados `mariapayPlan: "pro"`, a loja assinante, o valor e o período.
- Quando qualquer cobrança é dada como paga (`markPaid`: webhook do provedor ou consulta), `src/plan.ts` confere: conta que recebeu = `PLAN_BILLING_MERCHANT_ID`, modo produção, metadados do plano e valor igual ao do plano. Só então soma os dias.
- Cada mensalidade paga vira uma linha em `sp_plan_payments` com `charge_id` único. O mesmo pagamento avisado duas vezes não soma dois meses.
- A faixa gravada (`sp_merchants.fee_tier`) não muda. O plano vem de `sp_merchants.plan_expires_at`: enquanto essa data está no futuro, a taxa é 0,45%; depois, volta a da faixa.
- Uma loja não consegue ligar o plano criando uma cobrança com os mesmos metadados na própria conta: só conta Pix recebido na conta da Vertal.

## Rotas

- `GET /app/api/plan`: situação (`active`, `expiresAt`, `daysLeft`), preço, percentual, Pix em aberto (`pendingCharge`) e últimos pagamentos. Consultar já confere o Pix em aberto no provedor.
- `POST /app/api/plan/subscribe`: gera o Pix da mensalidade (ou devolve o que está aberto). Sem `PLAN_BILLING_MERCHANT_ID`: 503 "O Plano R$ 50 ainda não está liberado. Fale com o suporte."
- `GET /app/api/me`: `merchant.effectiveTier` (`pro` com o plano ativo) e `merchant.plan`.
- `GET /v1/fees` e `/fees`: cada linha ganha `proFee` (em %) e `proFeeFormatted` ("0,45%").

## Variáveis de ambiente

| Variável | Padrão | O que faz |
|---|---|---|
| `PLAN_BILLING_MERCHANT_ID` | vazio (assinatura desligada) | Loja que recebe as mensalidades. Precisa poder gerar Pix real (aprovada e no roteador, ou `PIX_PROVIDER` de produção). |
| `PLAN_PRO_PRICE_CENTS` | `5000` | Mensalidade em centavos. |
| `PLAN_PRO_PERIOD_DAYS` | `30` | Dias que cada pagamento libera. |
| `FEE_PRO_PERCENT_BPS` | `45` | Taxa por venda com o plano, em pontos-base (45 = 0,45%). |

## Banco

`sql/011_plano_pro.sql` só acrescenta: colunas `plan_expires_at` e `plan_charge_id` em `sp_merchants` e a tabela `sp_plan_payments`. Nada é apagado nem muda de valor.

## Margem (para o dono decidir, a regra não foi mudada)

Custos dos provedores que estão no código hoje: Pix InfinitePay R$ 0,00; boleto Woovi R$ 2,99 por boleto pago; cartão InfinitePay 4,20% à vista a 16,66% em 12x.

| Venda de R$ 100,00 | Taxa com o plano | Custo do provedor | Resultado por venda |
|---|---|---|---|
| Pix (InfinitePay) | R$ 0,45 | R$ 0,00 | + R$ 0,45 |
| Boleto (Woovi) | R$ 0,45 | R$ 2,99 | − R$ 2,54 |
| Cartão à vista (InfinitePay) | R$ 0,45 | R$ 4,20 | − R$ 3,75 |
| Cartão 12x (InfinitePay) | R$ 0,45 | R$ 16,66 | − R$ 16,21 |

- Boleto só cobre o custo da Woovi a partir de R$ 664,45 por boleto.
- No cartão, o plano nunca cobre a taxa da InfinitePay. Se a venda cai na conta InfinitePay da própria loja, a InfinitePay já desconta a taxa dela da loja e esses números não são prejuízo da Vertal; se a Vertal paga a InfinitePay, são.
- Pix com o plano fica mais caro para a loja que no Padrão em vendas acima de R$ 108,88 (acima de R$ 55,55 para quem tem API key própria). Em R$ 1.000,00, R$ 4,50 em vez de R$ 0,49.
