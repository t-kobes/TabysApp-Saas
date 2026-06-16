-- WB-демпинг: tracked_products и price_checks получают platform ('kaspi'|'wb').
-- WB: sku = nmId карточки; цена = собственная цена карточки (на WB один продавец),
-- селлер добавляет карточки КОНКУРЕНТОВ + свою цену для сравнения.
alter table public.tracked_products add column if not exists platform text not null default 'kaspi';
alter table public.tracked_products drop constraint if exists tracked_products_telegram_id_sku_key;
alter table public.tracked_products add constraint tracked_products_uniq unique (telegram_id, platform, sku);

alter table public.price_checks add column if not exists platform text not null default 'kaspi';
alter table public.price_checks drop constraint if exists price_checks_pkey;
alter table public.price_checks add primary key (platform, sku, checked_at);
