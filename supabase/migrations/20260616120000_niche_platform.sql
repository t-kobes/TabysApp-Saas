-- Мультиплатформенность радара: WB пишет снапшоты в ту же таблицу с platform='wb'.
alter table public.niche_snapshots add column if not exists platform text not null default 'kaspi';
alter table public.niche_snapshots drop constraint if exists niche_snapshots_pkey;
alter table public.niche_snapshots add primary key (snapshot_date, platform, code);
