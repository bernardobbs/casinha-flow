# Atenção: esta pasta está desatualizada

O último arquivo aqui é de **maio de 2026**. Desde então as migrações foram
aplicadas direto no projeto Supabase (`mmqoyozyeidxbgbxqnda`) e **não** foram
copiadas para cá. Reproduzir o schema a partir desta pasta não funciona.

O histórico verdadeiro está na tabela `supabase_migrations.schema_migrations`:

```sql
select version, name from supabase_migrations.schema_migrations order by version;
```

Para trazer tudo de volta para o repositório, use o CLI com o projeto linkado:

```bash
supabase link --project-ref mmqoyozyeidxbgbxqnda
supabase db pull
```

## Migrações de 16/12/2026 (segurança e categorização)

Aplicadas direto no banco, nesta ordem:

| versão | o que faz |
|---|---|
| `20261216123245_seguranca_rpcs_derivam_family_de_auth_uid` | tira o `EXECUTE` do papel `anon` das RPCs `SECURITY DEFINER` e cria wrappers que derivam o `family_id` de `auth.uid()` |
| `20261216125709_seguranca_projecao_categorias_e_learn_rule` | mesma correção em `get_projecao_categorias`; fecha o grant a `PUBLIC` em `learn_categorization_rule` |
| `20261216130206_rpcs_compat_family_id_validado` | mantém a chamada com `p_family_id` funcionando, mas validando contra `auth.uid()` em vez de obedecer |
| `20261216130549_categorizacao_nivel3_contraparte` | `normalize_counterparty`: reduz a descrição ao nome da contraparte |
| `20261216130644_normalize_counterparty_limite_de_palavra` | corrige a remoção de palavras vizinhas na normalização |
| `20261216131447_categorize_transaction_auto_apply_e_contraparte` | devolve a coluna `auto_apply`, que o frontend já lia e que nunca existiu no banco |
| `20261216131719_categorizacao_match_por_limite_de_palavra` | nível 2 e 3 passam a casar por palavra inteira: `gas` não pega mais `CHAGAS` nem `DROGASIL` |
| `20261216132903_corrige_mapa_de_acentos_normalize` | corrige o `translate` que tinha um `o` sobrando e fazia `ú→o`, `ç→u`, `Á→c` |
| `20261216133233_normalize_description_colapsa_espacos` | colapsa espaço duplicado deixado pela pontuação removida |
| `20261216141641_funde_categorias_duplicadas` | funde `Casa — Internet`, `Casa — TV`, `Casa — Streaming / TV` e `Alimentação — Feira / Produtores` nas sobreviventes |
| `…_corrige_lancamentos_contaminados_por_regra_curta` | POSTO GASOCEL vai para Transporte e DROGASIL para Saúde |
| `…_esvazia_categoria_dos_pix_contaminados` | solta sete Pix a pessoas que a regra `gas`/`tim` tinha capturado |
| `…_recorrentes_dedup_por_recorrente_nao_por_categoria` | coluna `transactions.recurring_id`; a geração deixa de ser bloqueada por um recorrente irmão na mesma categoria |
| `…_recorrentes_fallback_restrito_a_categoria` | o fallback por valor passa a exigir a mesma categoria, senão qualquer despesa da faixa bloqueava a geração |

A suíte de regressão correspondente está em `supabase/tests/categorizacao.sql`.

## Cuidado ao rodar `generate_recurring_transactions`

Em 16/12/2026 uma execução geraria quatro lançamentos, entre eles
**`Equatorial Energia` R$ 1.030 em 10/12** — a transação que foi apagada por não
ter contrapartida no extrato. Como ela não existe mais no mês, o recorrente
quer recriá-la. Confira antes de rodar.
