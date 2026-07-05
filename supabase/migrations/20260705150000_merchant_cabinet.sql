-- Кабинет продавца: селлер привязывает свой магазин Kaspi (merchantId из ссылки
-- kaspi.kz/shop/info/merchant/{id}/...) → локальный крон с KZ-IP тянет его каталог
-- (pl/filters q=:allMerchants:{id}, максимум 2 страницы × 12 = топ-24) и
-- автоматически ставит все товары под демпинг-радар с его же ценой.
-- Каталог пишет только крон (service role); привязку делает сам селлер из TMA.

-- Привязка магазина: один магазин на селлера (MVP).
create table if not exists public.merchants (
  telegram_id bigint primary key default public.tg_claim(),
  merchant_id text not null,
  name text not null default '',           -- имя магазина (крон подставит из офферов)
  products_total integer,                    -- сколько всего товаров видит Kaspi
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  -- merchant_id подставляется кроном в URL Kaspi → только цифры (как SKU у демпинга)
  constraint merchants_id_numeric check (merchant_id ~ '^[0-9]{4,20}$')
);

alter table public.merchants enable row level security;

create policy "merchants_select_own" on public.merchants
  for select using (telegram_id = public.tg_claim());
create policy "merchants_insert_own" on public.merchants
  for insert with check (telegram_id = public.tg_claim());
create policy "merchants_update_own" on public.merchants
  for update using (telegram_id = public.tg_claim());
create policy "merchants_delete_own" on public.merchants
  for delete using (telegram_id = public.tg_claim());

-- Снимок каталога магазина. Ключ — (merchant_id, sku): данные публичные (витрина
-- Kaspi), общие для всех, кто привязал этот магазин. Чтение публичное — как у
-- price_checks (цены не секретны); пишет только крон через service role.
create table if not exists public.merchant_products (
  merchant_id text not null,
  sku text not null,
  title text not null default '',
  price integer,                             -- мин. цена карточки (best-оффер)
  is_best boolean not null default false,    -- best-оффер = этот магазин (иначе его обошли)
  updated_at timestamptz not null default now(),
  primary key (merchant_id, sku)
);

alter table public.merchant_products enable row level security;

create policy "merchant_products_public_read" on public.merchant_products
  for select using (true);
