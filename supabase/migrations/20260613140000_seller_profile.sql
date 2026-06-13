-- Профиль селлера: лёгкая анкета ПОСЛЕ первого расчёта (не блокирует активацию).
-- Даёт сегментацию Wave 1 (кто пришёл) и персонализацию. Одна строка на юзера.
-- Пишет сам селлер из TMA под своим JWT (RLS на tg_claim), как margin_calcs.

create table if not exists public.seller_profile (
  telegram_id bigint primary key default public.tg_claim(),
  marketplaces text[] not null default '{}',   -- ['kaspi','wb','ozon']
  city text,
  scale text,                                   -- '<10' | '10-50' | '50+' заказов/день
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.seller_profile enable row level security;

create policy "seller_profile_select_own" on public.seller_profile
  for select using (telegram_id = public.tg_claim());
create policy "seller_profile_insert_own" on public.seller_profile
  for insert with check (telegram_id = public.tg_claim());
create policy "seller_profile_update_own" on public.seller_profile
  for update using (telegram_id = public.tg_claim());
