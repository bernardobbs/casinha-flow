# Conector MCP — Casinha Hub no Claude

Endpoint: `POST https://<dominio-de-producao>/api/mcp` (`api/mcp.ts`).

Expõe as análises do Casinha Hub como ferramentas para o Claude. **Somente
leitura.** Serve ao app Claude e ao Claude Desktop, que são os casos que a
Anthropic documenta, e na prática também ao Duet, que usa os conectores da
conta — isso último não está na documentação oficial, está em relatos de
terceiros.

## Decisões que não devem ser revertidas sem pensar

**Não usa a `service_role`.** Ela ignora RLS e jogaria fora o trabalho de
fechar as RPCs por `auth.uid()`. O servidor faz login como um usuário Supabase
dedicado e chama tudo com o JWT dele, então `current_family_id()` e todas as
políticas continuam valendo. Se esse usuário não estiver vinculado a uma
família, o conector falha fechado — é o comportamento desejado.

**Somente leitura, de propósito.** O Duet age por iniciativa própria, e a regra
do projeto é que o bot não apaga nem edita nada sem confirmação. Um teste em
`api/__tests__/mcp.test.ts` falha se alguém adicionar ferramenta com nome de
escrita. Escrita, se um dia entrar, passa pela espera de 72 horas.

**Token estático.** O endpoint é público na internet e protegido por um
segredo. Quem tiver o segredo lê as finanças inteiras. É uma exposição real que
não existia quando o banco só era alcançável pelo app e pelo VPS.

## Instalação

### 1. Usuário dedicado no Supabase

No painel do Supabase, **Authentication → Users → Add user**:

- e-mail: `bernardobs+duet@gmail.com` (ou outro alias)
- senha: gere uma longa e aleatória
- marque **Auto Confirm User** — sem isso o login por senha não funciona

O gatilho `handle_new_user` cria o perfil com `family_id` nulo, porque já existe
uma família. Vincule:

```sql
update profiles
   set family_id = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'
 where id = (select id from auth.users where email = 'bernardobs+duet@gmail.com');
```

### 2. Variáveis na Vercel

Em Settings → Environment Variables, no ambiente de produção:

| Variável | Valor |
|---|---|
| `MCP_BEARER_TOKEN` | segredo longo e aleatório que você vai colar no Claude |
| `MCP_SUPABASE_EMAIL` | o e-mail do passo 1 |
| `MCP_SUPABASE_PASSWORD` | a senha do passo 1 |

Faça o redeploy depois de salvar.

### 3. Conectar no Claude

Em `claude.ai/customize/connectors` → **+ Add** → **Add custom connector**:

- URL: `https://<dominio-de-producao>/api/mcp` — sem porta; a Anthropic só
  conecta na 443
- Autenticação: **API key**, enviada como **Bearer**, com o `MCP_BEARER_TOKEN`

A conexão parte da infraestrutura da Anthropic, não do seu aparelho, então o
endpoint precisa estar acessível pela internet pública.

### 4. Conferir

```bash
curl -s https://<dominio>/api/mcp \
  -H "Authorization: Bearer $MCP_BEARER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | head -c 400
```

Sem o header deve vir `401`.

## Ferramentas

| Nome | O que devolve |
|---|---|
| `revisao_semanal` | consumo contra o teto, ritmo de 14 dias, contas a vencer, defasagem do cartão |
| `projecao_fim_mes` | projeção de fechamento pela frequência real de cada categoria |
| `projecao_categorias` | planejado, gasto e projetado por categoria |
| `metas_status` | situação das metas de economia |
| `alerta_aniversarios` | aniversários próximos e o provisionado |
| `compras_em_espera` | itens da espera de 72h com prazo vencido |
| `saldos_contas` | saldo de cada conta e cartão ativo |
| `buscar_lancamentos` | lançamentos por período, texto e categoria |

`buscar_lancamentos` filtra texto e categoria em JavaScript, não no PostgREST,
para que nenhum valor vindo do modelo entre num filtro de consulta.

## Relação com o Hermes

O Hermes continua sendo o canal proativo no WhatsApp. Este conector é o canal
sob demanda: serve para perguntar, não para ser avisado. Os dois leem a mesma
base, então um alerta configurado nos dois lados chega duas vezes.
