-- Радар ниш: ежедневные снапшоты сигналов спроса/конкуренции по категориям Kaspi.
-- Пишет локальный парсер (scripts/niche-radar/kaspi-radar.mjs --push) с KZ-IP
-- через service role (RLS обходится). TMA читает публично — данные не секретны.
-- Дельта между снапшотами (день к дню) = скорость спроса; история = тренды.

create table if not exists public.niche_snapshots (
  snapshot_date date not null,
  code text not null,                 -- код категории Kaspi = устойчивый ключ ниши
  title text not null,
  root text not null,                 -- корневая ветка дерева (ключ к комиссии)
  path text not null default '',
  kaspi_popularity bigint not null default 0,
  listings integer not null,          -- всего товаров в категории (насыщенность)
  demand_median integer not null,     -- медиана отзывов лидеров (≈ спрос)
  demand_max integer not null default 0,
  price_median integer not null default 0,
  price_min integer,
  price_max integer,
  rating numeric,
  top_merchants integer,
  concentration numeric,              -- доля отзывов топ-3 (0..1)
  fresh_share numeric,                -- доля товаров топа младше 12 мес (0..1)
  potential_floor bigint,             -- Σ отзывы×цена по топу = ниж. граница оборота
  commission_pct numeric,
  opportunity integer,
  difficulty integer,
  entry text,                         -- лёгкий | средний | тяжёлый
  tier text,                          -- hot | mid | cold (перцентили партии)
  top_products jsonb,                 -- топ-10 товаров [{sku,title,price,reviews,rating,isFresh,link}]
  sampled_cards integer,
  created_at timestamptz not null default now(),
  primary key (snapshot_date, code)
);

alter table public.niche_snapshots enable row level security;

-- Публичное чтение (как fx_rates/platform_rates); запись только service role.
create policy "niche_snapshots_public_read" on public.niche_snapshots
  for select using (true);
