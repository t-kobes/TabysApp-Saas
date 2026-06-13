-- Демпинг-радар: товары, за ценой которых следит селлер, + история мин. цены.
-- Селлер добавляет свой товар Kaspi (+ свою цену) → локальный крон с KZ-IP
-- читает офферы карточки, пишет историю и шлёт алерт в Telegram при демпинге.
-- Запись/обновление last_* делает крон через service role (RLS обходит).

create table if not exists public.tracked_products (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null default public.tg_claim(),
  sku text not null,                 -- masterSku карточки Kaspi
  title text not null default '',
  link text,
  my_price integer,                  -- цена селлера для сравнения (опц.)
  my_merchant text,                  -- имя магазина селлера на Kaspi (опц.)
  last_min_price integer,            -- последняя мин. цена на карточке
  last_min_merchant text,
  last_offers_count integer,
  last_checked_at timestamptz,
  notify boolean not null default true,
  created_at timestamptz not null default now(),
  unique (telegram_id, sku)
);

alter table public.tracked_products enable row level security;

create policy "tracked_select_own" on public.tracked_products
  for select using (telegram_id = public.tg_claim());
create policy "tracked_insert_own" on public.tracked_products
  for insert with check (telegram_id = public.tg_claim());
create policy "tracked_update_own" on public.tracked_products
  for update using (telegram_id = public.tg_claim());
create policy "tracked_delete_own" on public.tracked_products
  for delete using (telegram_id = public.tg_claim());

-- История мин. цены по SKU (публичное чтение — цены не секретны; для спарклайна).
-- Одна запись на SKU за прогон, общая для всех, кто следит за этим товаром.
create table if not exists public.price_checks (
  sku text not null,
  checked_at timestamptz not null default now(),
  min_price integer not null,
  min_merchant text,
  offers_count integer,
  primary key (sku, checked_at)
);

alter table public.price_checks enable row level security;

create policy "price_checks_public_read" on public.price_checks
  for select using (true);
