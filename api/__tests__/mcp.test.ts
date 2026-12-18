import { beforeAll, describe, expect, it } from "vitest";
import handler from "../mcp";

const TOKEN = "segredo-de-teste";

beforeAll(() => {
  process.env.MCP_BEARER_TOKEN = TOKEN;
  // Credenciais propositalmente ausentes: nenhum teste aqui fala com o
  // Supabase. O que se verifica é o protocolo e a porta de entrada.
  delete process.env.MCP_SUPABASE_EMAIL;
  delete process.env.MCP_SUPABASE_PASSWORD;
});

function post(corpo: unknown, token: string | null = TOKEN) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  return handler(
    new Request("https://x.test/api/mcp", {
      method: "POST",
      headers,
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }),
  );
}

describe("porta de entrada", () => {
  it("recusa qualquer método que não seja POST", async () => {
    const r = await handler(new Request("https://x.test/api/mcp", { method: "GET" }));
    expect(r.status).toBe(405);
  });

  it("recusa token errado", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "errado");
    expect(r.status).toBe(401);
  });

  it("recusa requisição sem Authorization", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, null);
    expect(r.status).toBe(401);
  });

  it("recusa o segredo cru, sem o prefixo Bearer", async () => {
    // Já falhou uma vez: o replace() antigo aceitava o header sem prefixo.
    const r = await handler(
      new Request("https://x.test/api/mcp", {
        method: "POST",
        headers: { Authorization: TOKEN },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    expect(r.status).toBe(401);
  });

  it("um token de tamanho diferente não derruba a comparação", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "x");
    expect(r.status).toBe(401);
  });
});

describe("handshake", () => {
  it("ecoa a versão de protocolo pedida quando é suportada", async () => {
    const r = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {} },
    });
    const j = await r.json();
    expect(j.result.protocolVersion).toBe("2025-06-18");
    expect(j.result.capabilities.tools).toBeDefined();
    expect(j.result.serverInfo.name).toBe("casinha-hub");
  });

  it("cai na versão mais nova quando a pedida é desconhecida", async () => {
    const r = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect((await r.json()).result.protocolVersion).toBe("2025-11-25");
  });

  it("avisa nas instruções que o cartão pode estar defasado", async () => {
    // Sem isso o modelo afirma que um gasto não existe quando ele só não
    // foi importado ainda — o erro que já custou caro no WhatsApp.
    const r = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect((await r.json()).result.instructions).toMatch(/importad/i);
  });

  it("responde 202 sem corpo a uma notificação", async () => {
    const r = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(r.status).toBe(202);
    expect(await r.text()).toBe("");
  });
});

describe("catálogo de ferramentas", () => {
  it("expõe as oito ferramentas de leitura", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const nomes = (await r.json()).result.tools.map((t: { name: string }) => t.name);
    expect(nomes.sort()).toEqual(
      [
        "alerta_aniversarios",
        "buscar_lancamentos",
        "compras_em_espera",
        "metas_status",
        "projecao_categorias",
        "projecao_fim_mes",
        "revisao_semanal",
        "saldos_contas",
      ].sort(),
    );
  });

  it("não expõe nenhuma ferramenta de escrita", async () => {
    // A regra do projeto: o bot não cria, edita nem apaga sem confirmação.
    const r = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const nomes: string[] = (await r.json()).result.tools.map(
      (t: { name: string }) => t.name,
    );
    const perigosas = /criar|inserir|registrar|atualizar|editar|apagar|excluir|deletar|pagar|decidir/i;
    expect(nomes.filter((n) => perigosas.test(n))).toEqual([]);
  });

  it("toda ferramenta tem descrição e schema de objeto", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    for (const t of (await r.json()).result.tools) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object");
    }
  });
});

describe("erros", () => {
  it("método desconhecido devolve -32601", async () => {
    const r = await post({ jsonrpc: "2.0", id: 1, method: "resources/list" });
    expect((await r.json()).error.code).toBe(-32601);
  });

  it("ferramenta inexistente devolve -32602", async () => {
    const r = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "apagar_tudo" },
    });
    expect((await r.json()).error.code).toBe(-32602);
  });

  it("JSON malformado devolve -32700", async () => {
    const r = await post("{nao json");
    expect(r.status).toBe(400);
    expect((await r.json()).error.code).toBe(-32700);
  });

  it("data inválida falha antes de tocar no Supabase", async () => {
    // Sem credenciais no ambiente: se chegasse ao Supabase, o erro seria
    // outro. Ver a mensagem de formato prova que a validação veio antes.
    const r = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "buscar_lancamentos", arguments: { de: "ontem", ate: "hoje" } },
    });
    const j = await r.json();
    expect(j.result.isError).toBe(true);
    expect(j.result.content[0].text).toMatch(/AAAA-MM-DD/);
  });

  it("erro de ferramenta vem como isError, não como erro de protocolo", async () => {
    const r = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "revisao_semanal", arguments: {} },
    });
    const j = await r.json();
    expect(j.error).toBeUndefined();
    expect(j.result.isError).toBe(true);
    expect(j.result.content[0].text).toMatch(/MCP_SUPABASE_EMAIL/);
  });
});

describe("lote", () => {
  it("responde só às mensagens que têm id", async () => {
    const r = await post([
      { jsonrpc: "2.0", id: 7, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/cancelled" },
    ]);
    const j = await r.json();
    expect(j).toHaveLength(1);
    expect(j[0].id).toBe(7);
  });
});
