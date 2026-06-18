-- БЕЗОПАСНОСТЬ: политики «Enable all for service-role only» на users/calculations/
-- seo_cards по факту были cmd=ALL, roles=public, qual=true — то есть открывали
-- ЧТЕНИЕ И ЗАПИСЬ всем (anon-ключ публичен в бандле TMA). service_role обходит RLS,
-- поэтому tg-auth/bot не зависят от этих политик. Закрываем публичный доступ.

drop policy if exists "Enable all for service-role only" on public.users;
-- Логиненный юзер может читать только свою строку; anon — ничего.
create policy "users_select_own" on public.users
  for select using (tg_id = public.tg_claim());

-- Легаси china-calculator: доступ только service_role (политик нет → RLS всё режет).
drop policy if exists "Enable all for service-role only" on public.calculations;
drop policy if exists "Enable all for service-role only" on public.seo_cards;
