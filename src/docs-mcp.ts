// Seções de /docs sobre agentes de IA: MCP remoto e local, configuração por cliente e function calling.
import { TOOLS, TOOLSETS } from '../packages/mcp/src/tools.js';

type Code = (lang: string, s: string) => string;

const toolsetLabel: Record<string, string> = {
  pix: 'Pix', boleto: 'Boleto e carnê', billing: 'Checkout e links', catalog: 'Produtos, clientes e cupons',
  webhooks: 'Webhooks', account: 'Conta', v1: 'API v1',
};

export function mcpSections(B: string, code: Code): [string, string, string][] {
  const rows = TOOLSETS.map(ts => {
    const names = TOOLS.filter(t => t.toolset === ts).map(t => `<code>${t.name}</code>`).join(' ');
    return `<tr><td><code>${ts}</code><br><small>${toolsetLabel[ts]}</small></td><td>${names}</td></tr>`;
  }).join('');

  return [
    ['mcp', 'Agentes de IA (MCP)', `
      <p class="lead">Claude, Codex, Cursor, VS Code, Windsurf, Gemini CLI e ChatGPT podem criar cobranças, consultar pagamentos e reembolsar usando a SniperPay pelo <b>MCP</b> (Model Context Protocol). Para DeepSeek e outros modelos com function calling, veja <a href="#mcp-function-calling">DeepSeek e function calling</a>.</p>
      <table><tr><th>Forma</th><th>Endereço</th></tr>
      <tr><td>Servidor remoto (Streamable HTTP)</td><td><code>${B}/mcp</code> com <code>Authorization: Bearer sp_test_...</code></td></tr>
      <tr><td>Servidor local (stdio)</td><td><code>npx -y sniperpay-mcp</code> com a variável <code>SNIPERPAY_API_KEY</code></td></tr>
      <tr><td>Ferramentas para function calling</td><td><span class="m get">GET</span> <code>${B}/mcp/tools.json</code></td></tr>
      <tr><td>Guia da API para agentes</td><td><span class="m get">GET</span> <code>${B}/llms.txt</code></td></tr></table>
      <p>O agente usa a mesma chave da API, com as mesmas regras: chave de teste só mexe em dados de teste, as permissões da chave definem quais ferramentas aparecem e o limite de 100 requisições por segundo vale para tudo junto. Com chave <code>sp_live_</code> as ferramentas de simulação não aparecem.</p>
      <div class="note warn">Comece com uma chave <code>sp_test_</code>. Para produção, emita uma chave só com as permissões que o agente precisa (veja <a href="#v2-permissoes">Permissões das chaves</a>). Reembolso, cancelamento e exclusão são marcados como ações destrutivas, e os clientes MCP pedem confirmação antes de executar.</div>
      <p><b>Ferramentas</b> (${TOOLS.length}). Dá para carregar só alguns grupos com <code>?toolsets=pix,account</code> na URL ou <code>SNIPERPAY_TOOLSETS=pix,account</code> no servidor local, útil em clientes com limite de ferramentas.</p>
      <table><tr><th>Grupo</th><th>Ferramentas</th></tr>${rows}</table>
      <p><b>Recursos:</b> <code>sniperpay://docs/guia</code> (guia da API), <code>sniperpay://docs/integracao</code> (passo a passo) e <code>sniperpay://fees</code> (taxas). <b>Prompts:</b> <code>criar_cobranca_pix</code>, <code>integrar_sniperpay</code> e <code>resumo_recebimentos</code>.</p>`],

    ['mcp-clientes', 'Configurar no seu agente', `
      <p>Troque <code>sp_test_...</code> pela sua chave.</p>
      <h3>Claude Code</h3>
      ${code('bash', `claude mcp add --transport http sniperpay ${B}/mcp \\
  --header "Authorization: Bearer sp_test_..."`)}
      <p>Ou local: <code>claude mcp add sniperpay --env SNIPERPAY_API_KEY=sp_test_... -- npx -y sniperpay-mcp</code></p>
      <h3>Claude Desktop</h3>
      <p>Em <b>Configurações → Desenvolvedor → Editar configuração</b> (<code>claude_desktop_config.json</code>):</p>
      ${code('json', `{
  "mcpServers": {
    "sniperpay": {
      "command": "npx",
      "args": ["-y", "sniperpay-mcp"],
      "env": { "SNIPERPAY_API_KEY": "sp_test_..." }
    }
  }
}`)}
      <h3>Codex CLI</h3>
      <p>Em <code>~/.codex/config.toml</code>:</p>
      ${code('toml', `[mcp_servers.sniperpay]
command = "npx"
args = ["-y", "sniperpay-mcp"]
env = { SNIPERPAY_API_KEY = "sp_test_..." }`)}
      <p>Remoto, nas versões com suporte a HTTP, lendo a chave de uma variável de ambiente:</p>
      ${code('toml', `[mcp_servers.sniperpay]
url = "${B}/mcp"
bearer_token_env_var = "SNIPERPAY_API_KEY"`)}
      <h3>Cursor</h3>
      <p>Em <code>.cursor/mcp.json</code> (no projeto) ou <code>~/.cursor/mcp.json</code>:</p>
      ${code('json', `{
  "mcpServers": {
    "sniperpay": {
      "url": "${B}/mcp",
      "headers": { "Authorization": "Bearer sp_test_..." }
    }
  }
}`)}
      <h3>VS Code (Copilot)</h3>
      <p>Em <code>.vscode/mcp.json</code>. A chave é pedida uma vez e fica guardada pelo VS Code:</p>
      ${code('json', `{
  "inputs": [
    { "type": "promptString", "id": "sniperpay-key", "description": "Chave da SniperPay", "password": true }
  ],
  "servers": {
    "sniperpay": {
      "type": "http",
      "url": "${B}/mcp",
      "headers": { "Authorization": "Bearer \${input:sniperpay-key}" }
    }
  }
}`)}
      <h3>Windsurf</h3>
      <p>Em <code>~/.codeium/windsurf/mcp_config.json</code>:</p>
      ${code('json', `{
  "mcpServers": {
    "sniperpay": {
      "serverUrl": "${B}/mcp",
      "headers": { "Authorization": "Bearer sp_test_..." }
    }
  }
}`)}
      <h3>Gemini CLI</h3>
      <p>Em <code>~/.gemini/settings.json</code>:</p>
      ${code('json', `{
  "mcpServers": {
    "sniperpay": {
      "httpUrl": "${B}/mcp",
      "headers": { "Authorization": "Bearer sp_test_..." }
    }
  }
}`)}
      <h3>ChatGPT e Claude na web</h3>
      <p>Esses apps não deixam mandar header, então a chave vai na URL. No ChatGPT: <b>Configurações → Apps e conectores → Avançado → Modo desenvolvedor</b>, criar conector com a URL abaixo e autenticação <b>Nenhuma</b>. No Claude: <b>Configurações → Conectores → Adicionar conector personalizado</b>.</p>
      ${code('text', `${B}/mcp/k/sp_test_...`)}
      <div class="note warn">Quem tiver essa URL usa a chave. Use uma chave de teste ou uma chave só com as permissões necessárias, e revogue se vazar.</div>
      <h3>Qualquer outro cliente MCP</h3>
      <p>Servidor remoto: <code>${B}/mcp</code>, transporte Streamable HTTP, sem sessão, header <code>Authorization: Bearer</code>. Clientes que só falam stdio usam <code>npx -y sniperpay-mcp</code>; para apontar para outro ambiente, defina <code>SNIPERPAY_BASE_URL</code>.</p>`],

    ['mcp-function-calling', 'DeepSeek e function calling', `
      <p>Modelos sem MCP, mas com function calling no formato da OpenAI (DeepSeek, Groq, OpenRouter, Mistral, Ollama, a própria OpenAI), usam as mesmas ferramentas. <span class="m get">GET</span> <code>/mcp/tools.json</code> devolve a lista pronta para o campo <code>tools</code>, e <span class="m post">POST</span> <code>/mcp/call</code> executa a chamada que o modelo pediu, com a sua chave.</p>
      ${code('bash', `curl -X POST ${B}/mcp/call \\
  -H "Authorization: Bearer sp_test_..." -H "Content-Type: application/json" \\
  -d '{"name":"create_pix_charge","arguments":{"amount":1990,"description":"Pedido 42"}}'`)}
      <p>A resposta tem o formato de resultado de ferramenta: <code>{ "content": [{ "type": "text", "text": "..." }] }</code>, com <code>"isError": true</code> quando a API recusa. O <code>text</code> volta para o modelo como mensagem <code>tool</code>. <code>arguments</code> pode ser objeto ou texto JSON, do jeito que vem do modelo.</p>
      ${code('python', `# pip install openai requests
import os, requests
from openai import OpenAI

SP = "${B}"
KEY = os.environ["SNIPERPAY_API_KEY"]
llm = OpenAI(api_key=os.environ["DEEPSEEK_API_KEY"], base_url="https://api.deepseek.com")
tools = requests.get(f"{SP}/mcp/tools.json", params={"toolsets": "pix,account"}).json()

messages = [{"role": "user", "content": "Crie um Pix de R$ 25,00 para o pedido 42 e me mande o copia e cola."}]
while True:
    msg = llm.chat.completions.create(model="deepseek-chat", messages=messages, tools=tools).choices[0].message
    messages.append(msg)
    if not msg.tool_calls:
        print(msg.content)
        break
    for call in msg.tool_calls:
        r = requests.post(f"{SP}/mcp/call", headers={"Authorization": f"Bearer {KEY}"},
                          json={"name": call.function.name, "arguments": call.function.arguments}).json()
        messages.append({"role": "tool", "tool_call_id": call.id, "content": r["content"][0]["text"]})`)}
      <p>Em Node, o pacote <code>sniperpay-mcp</code> faz o mesmo sem passar por <code>/mcp/call</code>: <code>openAITools()</code> devolve as definições e <code>executeTool(nome, args, httpCaller({ apiKey }))</code> chama a API direto.</p>
      <p><code>tools.json</code> aceita <code>?toolsets=</code> e <code>?mode=live</code> (tira as ferramentas de simulação). Os nomes seguem o padrão <code>^[a-z0-9_]+$</code> e os parâmetros são JSON Schema com <code>additionalProperties: false</code>.</p>`],
  ];
}
