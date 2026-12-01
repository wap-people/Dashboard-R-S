-- Aplicada em 01/12/2026 (Supabase: salario_gravavel_por_membros).
-- Todo usuário ativo pode incluir e alterar salário (antes: só admin),
-- desde que a vaga seja visível para ele (vaga excluída segue só para admin).
-- A trilha de auditoria continua registrando quem alterou, quando, antes e depois.
drop policy if exists salario_incluir on public.vagas_salario;
create policy salario_incluir on public.vagas_salario for insert to authenticated
  with check ((select app.is_membro()) and exists (select 1 from public.vagas v where v.id = vaga_id));

drop policy if exists salario_alterar on public.vagas_salario;
create policy salario_alterar on public.vagas_salario for update to authenticated
  using ((select app.is_membro()) and exists (select 1 from public.vagas v where v.id = vaga_id))
  with check ((select app.is_membro()) and exists (select 1 from public.vagas v where v.id = vaga_id));
