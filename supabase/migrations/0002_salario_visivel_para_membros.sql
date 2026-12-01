-- Aplicada em 01/12/2026 (Supabase: 20261201_salario_visivel_para_membros).
-- Salário passa a ser visível para todo usuário ativo (antes: só admin).
-- Gravação continua só admin (políticas salario_incluir e salario_alterar intactas).
-- Só aparece o salário de vagas que a pessoa já pode ver (a subconsulta respeita o RLS de vagas,
-- então salário de vaga excluída segue só para admin).
drop policy if exists salario_ler on public.vagas_salario;
create policy salario_ler on public.vagas_salario for select to authenticated
  using ((select app.is_membro()) and exists (select 1 from public.vagas v where v.id = vaga_id));

-- Histórico: o membro também vê as mudanças de salário na trilha da vaga.
drop policy if exists auditoria_ler on public.auditoria;
create policy auditoria_ler on public.auditoria for select to authenticated
  using ((select app.is_admin()) or ((select app.is_membro()) and tabela in ('vagas', 'vagas_salario')));

-- Tempo real: telas abertas recebem a mudança de salário na hora.
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'vagas_salario') then
    alter publication supabase_realtime add table public.vagas_salario;
  end if;
end $$;
