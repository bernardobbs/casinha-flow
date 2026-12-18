-- Suíte de regressão da normalização e da categorização.
-- Não altera nenhum dado: só lê e compara. Qualquer falha aborta.
--   psql "$DATABASE_URL" -v fam="'<family_id>'" -f supabase/tests/categorizacao.sql
--
-- LIMITAÇÃO CONHECIDA (não é falha): normalize_text não remove pontuação, então
-- uma regra gravada como "olho d'água" não casa com o extrato "OLHO D AGUA".
-- Resolver isso exige passar o casamento para normalize_description e recalcular
-- os 343 termos de novo, com risco de novas colisões de chave única.

\set ON_ERROR_STOP on

do $$
begin
  -- Mapa de acentos. O bug corrigido em 16/12/2026 tinha um "o" sobrando no
  -- destino do translate, o que fazia ú->o, ç->u, Á->c, É->a, Ó->i.
  assert normalize_text('Saúde')       = 'saude',       'ú deveria virar u';
  assert normalize_text('ALIMENTAÇÃO') = 'alimentacao', 'Ç deveria virar c';
  assert normalize_text('ÓLEO')        = 'oleo',        'Ó deveria virar o';
  assert normalize_text('Café')        = 'cafe',        'é deveria virar e';

  assert normalize_description('Saúde — Farmácia 24h') = 'saude farmacia 24h',
    'normalize_description deveria tirar pontuação e colapsar espaço';

  -- Reduz a descrição ao nome da contraparte.
  assert normalize_counterparty('Pix - Recebido — 00002701569338 THAINARA CA') = 'thainara ca',
    'deveria remover prefixo do Pix e o CPF';
  assert normalize_counterparty('Lar das Essencias — Visa 8708') = 'lar essencias',
    'deveria remover bandeira e final do cartão';
  assert normalize_counterparty('Equatorial Energia') = 'equatorial energia',
    'não deveria mexer em nome de empresa';
  assert normalize_counterparty('') is null, 'texto vazio deveria virar nulo';
end $$;

do $$
declare r record; fam uuid := :fam;
begin
  -- Regra curta não pode casar dentro de outra palavra.
  select * into r from categorize_transaction(fam, 'Resgate de Investimento', false) limit 1;
  assert r.category_id is null, 'a regra "tim" casou com inves-TIM-ento';

  select * into r from categorize_transaction(fam, 'Pix - Enviado — FRANCISCO DAS CHAGAS NASC', false) limit 1;
  assert r.category_id is null, 'a regra "gas" casou com CHA-GAS';

  -- E, ao parar de casar errado, estes passaram a cair no lugar certo.
  select * into r from categorize_transaction(fam, 'Compra com Cartão — DROGASIL 3166', false) limit 1;
  assert (select nome from categories where id = r.category_id) like 'Saúde%',
    'DROGASIL deveria cair em Saúde';

  select * into r from categorize_transaction(fam, 'POSTO GASOCEL II ALTOS', false) limit 1;
  assert (select nome from categories where id = r.category_id) like 'Transporte%',
    'posto de combustível deveria cair em Transporte';

  -- Casamentos legítimos continuam funcionando.
  select * into r from categorize_transaction(fam, 'Spindola Gás', false) limit 1;
  assert (select nome from categories where id = r.category_id) = 'Casa — Gás', 'Spindola Gás';
  assert r.nivel = 1,     'match exato deveria ser nível 1';
  assert r.auto_apply,    'match exato deveria aplicar sozinho';

  select * into r from categorize_transaction(fam, 'TIM Controle', false) limit 1;
  assert (select nome from categories where id = r.category_id) like 'Casa — Telefone%', 'TIM Controle';

  select * into r from categorize_transaction(fam, 'Café Melitta Regiões Cerrado', false) limit 1;
  assert r.category_id is not null, 'regra acentuada deveria casar consigo mesma';

  -- Níveis 3 e 4 sugerem, nunca aplicam sozinhos.
  select * into r from categorize_transaction(fam, 'Pix - Recebido — 05957363000133 TRIBUNAL RE', false) limit 1;
  if r.nivel >= 3 then
    assert not r.auto_apply, 'nível 3/4 não pode aplicar sozinho';
  end if;
end $$;

-- Escopo por família: a RPC recusa id de outra família.
do $$
declare ok boolean := false;
begin
  begin perform assert_family('00000000-0000-0000-0000-000000000001'::uuid);
  exception when others then ok := true; end;
  assert ok, 'assert_family aceitou family_id de outra família';
end $$;

select 'suite de categorizacao: ok' as resultado;
