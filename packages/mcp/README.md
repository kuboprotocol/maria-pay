# mariapay-mcp

Servidor MCP da [Dona Maria Pay](https://sniperpay-api-production.up.railway.app/docs): Pix, boleto, carnê, checkout, links de pagamento, reembolso e webhooks para agentes de IA (Claude Desktop, Claude Code, Codex CLI, Cursor, VS Code, Windsurf, Gemini CLI e qualquer cliente MCP).

Valores sempre em centavos (R$ 19,90 = `1990`).

## Uso

```bash
MARIAPAY_API_KEY=sp_test_... npx -y mariapay-mcp
```

| Variável | |
|---|---|
| `MARIAPAY_API_KEY` | chave da API (`sp_test_` ou `sp_live_`), obrigatória |
| `MARIAPAY_BASE_URL` | padrão `https://sniperpay-api-production.up.railway.app` |
| `MARIAPAY_TOOLSETS` | grupos: `pix`, `boleto`, `billing`, `catalog`, `webhooks`, `account`, `v1` (padrão: todos) |

Os nomes antigos `SNIPERPAY_API_KEY`, `SNIPERPAY_BASE_URL` e `SNIPERPAY_TOOLSETS` também são aceitos.

Com chave `sp_live_`, as ferramentas de simulação de pagamento não aparecem.

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "maria-pay": {
      "command": "npx",
      "args": ["-y", "mariapay-mcp"],
      "env": { "MARIAPAY_API_KEY": "sp_test_..." }
    }
  }
}
```

### Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.maria-pay]
command = "npx"
args = ["-y", "mariapay-mcp"]
env = { MARIAPAY_API_KEY = "sp_test_..." }
```

### Claude Code

```bash
claude mcp add maria-pay --env MARIAPAY_API_KEY=sp_test_... -- npx -y mariapay-mcp
```

Sem instalar nada, use o servidor remoto: `https://sniperpay-api-production.up.railway.app/mcp` com `Authorization: Bearer sp_test_...`. Configuração de Cursor, VS Code, Windsurf, Gemini CLI e ChatGPT em [/docs#mcp-clientes](https://sniperpay-api-production.up.railway.app/docs#mcp-clientes).

## Function calling (DeepSeek, Groq, OpenRouter, OpenAI)

```ts
import OpenAI from 'openai';
import { openAITools, executeTool, httpCaller } from 'mariapay-mcp';

const llm = new OpenAI({ apiKey: process.env.DEEPSEEK_API_KEY, baseURL: 'https://api.deepseek.com' });
const call = httpCaller({ apiKey: process.env.MARIAPAY_API_KEY! });
const tools = openAITools({ toolsets: ['pix', 'account'] });

const messages: any[] = [{ role: 'user', content: 'Crie um Pix de R$ 25,00 para o pedido 42.' }];
for (;;) {
  const msg = (await llm.chat.completions.create({ model: 'deepseek-chat', messages, tools })).choices[0].message;
  messages.push(msg);
  if (!msg.tool_calls?.length) { console.log(msg.content); break; }
  for (const tc of msg.tool_calls) {
    const r = await executeTool(tc.function.name, JSON.parse(tc.function.arguments || '{}'), call);
    messages.push({ role: 'tool', tool_call_id: tc.id, content: r.content[0].text });
  }
}
```

## Ferramentas

`create_pix_charge`, `get_charge`, `check_pix_status`, `list_charges`, `simulate_pix_payment`, `refund_charge`, `cancel_charge`, `create_static_pix_qr`, `create_boleto`, `create_carne`, `get_carne`, `create_checkout`, `get_checkout`, `list_checkouts`, `refund_checkout`, `create_payment_link`, `get_payment_link`, `list_payment_links`, `refund_payment_link`, `create_product`, `get_product`, `list_products`, `delete_product`, `create_customer`, `get_customer`, `list_customers`, `delete_customer`, `create_coupon`, `get_coupon`, `list_coupons`, `toggle_coupon`, `delete_coupon`, `create_webhook`, `list_webhooks`, `get_webhook`, `delete_webhook`, `get_balance`, `get_fee_table`, `list_pix_keys`, `register_pix_key`, `set_legacy_webhook_url`, `v1_create_pix_charge`, `v1_create_boleto`, `v1_get_charge`, `v1_list_charges`, `v1_simulate_payment`.

Reembolso, cancelamento e exclusões são marcados como destrutivos; o cliente MCP pede confirmação antes. Recursos: `mariapay://docs/guia`, `mariapay://docs/integracao`, `mariapay://fees`. Prompts: `criar_cobranca_pix`, `integrar_mariapay`, `resumo_recebimentos`.

## Licença

MIT · VERTAL COMPANY
