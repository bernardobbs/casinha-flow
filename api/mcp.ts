/**
 * Servidor MCP remoto do Casinha Hub — somente leitura.
 *
 * Expõe as RPCs de análise como ferramentas para o Claude (app, Desktop e,
 * pelo que se observa na prática, o Duet, que usa os conectores da conta).
 *
 * Duas decisões de segurança que valem ser lidas antes de mexer:
 *
 * 1. NÃO usa a service_role. Ela ignora RLS inteiramente e jogaria fora o
 *    trabalho de fechar as RPCs por auth.uid(). Em vez disso o servidor faz
 *    login como um usuário Supabase dedicado e chama tudo com o JWT dele, de
 *    modo que current_family_id() e todas as políticas continuam valendo.
 *
 * 2. Somente leitura, de propósito. O Duet age por iniciativa própria; a regra
 *    do projeto é que o bot não apaga nem edita nada sem confirmação. Não
 *    adicione ferramenta de escrita aqui sem passar pela espera de 72h.
 *
 * Variáveis de ambiente (Vercel):
 *   MCP_BEARER_TOKEN       segredo que o Claude envia no Authorization
 *   MCP_SUPABASE_EMAIL     usuário dedicado (ex.: ...+duet@...)
 *   MCP_SUPABASE_PASSWORD  senha desse usuário
 */

const SUPABASE_URL = "https://mmqoyozyeidxbgbxqnda.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_UvQKkzE7smFYlWpeOxnv6A_MEYtwUYX";

const LATEST_PROTOCOL_VERSION = "2025-11-25";
const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

// ---------------------------------------------------------------- Supabase

let tokenCache: { token: string; expiraEm: number } | null = null;

/** Faz login como o usuário dedicado e guarda o JWT até perto de expirar. */
async function getUserToken(): Promise<string> {
  const agora = Date.now();
  if (tokenCache && tokenCache.expiraEm > agora + 60_000) return tokenCache.token;

  const email = process.env.MCP_SUPABASE_EMAIL;
  const password = process.env.MCP_SUPABASE_PASSWORD;
  if (!email || !password) {
    throw new Error("faltam MCP_SUPABASE_EMAIL / MCP_SUPABASE_PASSWORD");
  }

  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login do Supabase falhou (${res.status})`);

  const j = (await res.json()) as { access_token: string; expires_in: number };
  tokenCache = { token: j.access_token, expiraEm: agora + j.expires_in * 1000 };
  return j.access_token;
}

async function sbFetch(caminho: string, init?: RequestInit): Promise<unknown> {
  const token = await getUserToken();
  const res = await fetch(`${SUPABASE_URL}${caminho}`, {
    ...init,
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const corpo = await res.text();
  if (!res.ok) {
    // O corpo do PostgREST pode citar nomes de coluna; devolver só o status.
    throw new Error(`Supabase respondeu ${res.status}`);
  }
  return corpo ? JSON.parse(corpo) : null;
}

const rpc = (nome: string) =>
  sbFetch(`/rest/v1/rpc/${nome}`, { method: "POST", body: "{}" });

// ---------------------------------------------------------------- ferramentas

const ISO_DATA = /^\d{4}-\d{2}-\d{2}$/;

function normalizar(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

type Lancamento = {
  data: string;
  descricao: string | null;
  valor: number;
  tipo: string;
  tipo_especial: string | null;
  categories: { nome: string } | null;
};

/**
 * Busca lançamentos por período e filtra texto/categoria em JS de propósito:
 * assim nenhum valor vindo do modelo entra num filtro do PostgREST.
 */
async function buscarLancamentos(args: Record<string, unknown>) {
  const de = typeof args.de === "string" && ISO_DATA.test(args.de) ? args.de : null;
  const ate = typeof args.ate === "string" && ISO_DATA.test(args.ate) ? args.ate : null;
  if (!de || !ate) throw new Error("de e ate são obrigatórios no formato AAAA-MM-DD");

  const limite = Math.min(
    Math.max(typeof args.limite === "number" ? args.limite : 50, 1),
    200,
  );
  const texto = typeof args.texto === "string" ? normalizar(args.texto) : null;
  const categoria = typeof args.categoria === "string" ? normalizar(args.categoria) : null;
  const tipo = args.tipo === "receita" || args.tipo === "despesa" ? args.tipo : null;
  const incluirTransferencias = args.incluir_transferencias === true;

  const qs = new URLSearchParams({
    select: "data,descricao,valor,tipo,tipo_especial,categories(nome)",
    data: `gte.${de}`,
    order: "data.desc",
    limit: "2000",
  });
  qs.append("data", `lte.${ate}`);
  if (tipo) qs.append("tipo", `eq.${tipo}`);

  const linhas = (await sbFetch(`/rest/v1/transactions?${qs}`)) as Lancamento[];

  const filtradas = linhas.filter((t) => {
    if (!incluirTransferencias && (t.tipo_especial ?? "normal") !== "normal") return false;
    if (texto && !normalizar(t.descricao ?? "").includes(texto)) return false;
    if (categoria && !normalizar(t.categories?.nome ?? "").includes(categoria)) return false;
    return true;
  });

  const total = filtradas.reduce((s, t) => s + Number(t.valor), 0);
  return {
    periodo: { de, ate },
    encontrados: filtradas.length,
    total,
    truncado: linhas.length >= 2000,
    lancamentos: filtradas.slice(0, limite).map((t) => ({
      data: t.data,
      descricao: t.descricao,
      valor: Number(t.valor),
      tipo: t.tipo,
      categoria: t.categories?.nome ?? null,
    })),
  };
}

async function saldosContas() {
  const qs = new URLSearchParams({
    select: "nome,tipo,saldo_atual,limite_credito",
    ativo: "is.true",
    order: "saldo_atual.desc",
  });
  const contas = (await sbFetch(`/rest/v1/accounts?${qs}`)) as {
    nome: string;
    tipo: string;
    saldo_atual: number;
    limite_credito: number | null;
  }[];
  return {
    contas: contas.map((c) => ({ ...c, saldo_atual: Number(c.saldo_atual) })),
    soma: contas.reduce((s, c) => s + Number(c.saldo_atual), 0),
  };
}

type Ferramenta = {
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => Promise<unknown>;
};

const SEM_ARGS = { type: "object", properties: {}, additionalProperties: false };

const FERRAMENTAS: Record<string, Ferramenta> = {
  revisao_semanal: {
    description:
      "Revisão semanal do orçamento: consumo contra o teto do mês (provisões " +
      "excluídas, porque são transferência e não gasto), ritmo dos últimos 14 " +
      "dias, contas a vencer e até que data a fatura do cartão foi importada. " +
      "Use para a pergunta geral 'como estou este mês'.",
    inputSchema: SEM_ARGS,
    run: () => rpc("get_revisao_semanal"),
  },
  projecao_fim_mes: {
    description:
      "Projeção de fechamento do mês. Cada categoria é projetada pela sua " +
      "frequência real: conta fixa pelo que falta pagar, gasto difuso pelo " +
      "ritmo. Nada é projetado antes do dia 7.",
    inputSchema: SEM_ARGS,
    run: () => rpc("get_projecao_fim_mes"),
  },
  projecao_categorias: {
    description:
      "Planejado, gasto e projetado por categoria no mês corrente, com o " +
      "percentual atingido e o status da projeção.",
    inputSchema: SEM_ARGS,
    run: () => rpc("get_projecao_categorias"),
  },
  metas_status: {
    description: "Situação das metas de economia da família.",
    inputSchema: SEM_ARGS,
    run: () => rpc("get_metas_status"),
  },
  alerta_aniversarios: {
    description:
      "Aniversários próximos e o valor provisionado para presentes.",
    inputSchema: SEM_ARGS,
    run: () => rpc("get_alerta_aniversarios"),
  },
  compras_em_espera: {
    description:
      "Compras na lista de espera de 72 horas que já venceram o prazo e " +
      "aguardam uma decisão (comprou, desistiu ou adiou).",
    inputSchema: SEM_ARGS,
    run: () => rpc("cooldown_pendentes"),
  },
  saldos_contas: {
    description:
      "Saldo atual de cada conta e cartão ativo. Cartão aparece com saldo " +
      "negativo quando há fatura em aberto.",
    inputSchema: SEM_ARGS,
    run: saldosContas,
  },
  buscar_lancamentos: {
    description:
      "Busca lançamentos num período, com filtro opcional por texto da " +
      "descrição e por nome de categoria. Por padrão exclui transferências e " +
      "pagamentos de fatura, que não são consumo. Use para perguntas pontuais " +
      "do tipo 'quanto gastei em farmácia em novembro'.",
    inputSchema: {
      type: "object",
      properties: {
        de: { type: "string", description: "data inicial, AAAA-MM-DD" },
        ate: { type: "string", description: "data final, AAAA-MM-DD" },
        texto: { type: "string", description: "trecho da descrição (sem acento também funciona)" },
        categoria: { type: "string", description: "trecho do nome da categoria" },
        tipo: { type: "string", enum: ["receita", "despesa"] },
        incluir_transferencias: {
          type: "boolean",
          description: "inclui transferência, pagamento de fatura e ajuste de saldo",
        },
        limite: { type: "number", description: "máximo de linhas, 1 a 200 (padrão 50)" },
      },
      required: ["de", "ate"],
      additionalProperties: false,
    },
    run: buscarLancamentos,
  },
};

// ---------------------------------------------------------------- JSON-RPC

type Req = { jsonrpc: string; id?: string | number | null; method: string; params?: any };

const erro = (id: any, code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

async function tratar(msg: Req): Promise<object | null> {
  const { id, method, params } = msg;

  // Notificação: sem id, sem resposta.
  if (id === undefined || id === null) return null;

  switch (method) {
    case "initialize": {
      const pedida = params?.protocolVersion;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(pedida)
            ? pedida
            : LATEST_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "casinha-hub", version: "1.0.0" },
          instructions:
            "Finanças da família no Casinha Hub. Somente leitura: nada aqui " +
            "cria, altera ou apaga lançamento. Valores em reais. Os totais já " +
            "excluem transferências e pagamento de fatura, que movem o mesmo " +
            "dinheiro duas vezes. Antes de afirmar que um gasto não existe, " +
            "confira em revisao_semanal até que data o cartão foi importado: " +
            "compras posteriores ainda não estão no banco.",
        },
      };
    }

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: Object.entries(FERRAMENTAS).map(([name, f]) => ({
            name,
            description: f.description,
            inputSchema: f.inputSchema,
          })),
        },
      };

    case "tools/call": {
      const nome = params?.name;
      const ferramenta = FERRAMENTAS[nome];
      if (!ferramenta) return erro(id, -32602, `ferramenta desconhecida: ${nome}`);
      try {
        const dados = await ferramenta.run(params?.arguments ?? {});
        return {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(dados, null, 1) }] },
        };
      } catch (e: any) {
        // Erro da ferramenta vai no result com isError, não como erro de
        // protocolo: assim o modelo vê a mensagem e pode corrigir a chamada.
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: `Erro: ${e?.message ?? "falha desconhecida"}` }],
            isError: true,
          },
        };
      }
    }

    default:
      return erro(id, -32601, `método não suportado: ${method}`);
  }
}

// ---------------------------------------------------------------- handler

/** Comparação de tempo constante, para o token não vazar por timing. */
function tokensIguais(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return json({ error: "method not allowed" }, 405);
  }

  const esperado = process.env.MCP_BEARER_TOKEN;
  if (!esperado) return json({ error: "server misconfigured" }, 500);

  // O prefixo é exigido: sem ele, um header com o segredo cru passaria, e o
  // formato aceito deixaria de ser exatamente o que o conector envia.
  const cabecalho = req.headers.get("authorization") ?? "";
  const m = /^Bearer (.+)$/.exec(cabecalho);
  if (!m || !tokensIguais(m[1], esperado)) {
    return json({ error: "unauthorized" }, 401);
  }

  let corpo: unknown;
  try {
    corpo = await req.json();
  } catch {
    return json(erro(null, -32700, "JSON inválido"), 400);
  }

  const mensagens: Req[] = Array.isArray(corpo) ? corpo : [corpo as Req];
  const respostas = (await Promise.all(mensagens.map(tratar))).filter(Boolean);

  // Só notificações: 202 sem corpo, como manda o transporte HTTP do MCP.
  if (respostas.length === 0) return new Response(null, { status: 202 });

  return json(Array.isArray(corpo) ? respostas : respostas[0]);
}
