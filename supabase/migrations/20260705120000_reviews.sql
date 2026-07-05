-- Отзывы селлеров из TMA (умный мягкий гейт на ~5-м заходе приложения).
-- telegram_id — из JWT-клейма (tg_claim), клиент его не присылает. Публичного
-- чтения НЕТ намеренно: отзывы приватны, читает только основатель (service role
-- / дашборд). Прод-путь вставки — Edge Function `review` (service role), она же
-- мгновенно пингует основателя в Telegram.

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null default public.tg_claim(),
  rating smallint not null check (rating between 1 and 5),
  comment text check (comment is null or char_length(comment) <= 1000),
  created_at timestamptz not null default now()
);

alter table public.reviews enable row level security;

-- Селлер может вставить только СВОЙ отзыв. Прод идёт через service role в функции
-- `review`, но политика страхует при любом прямом доступе (defense-in-depth).
create policy "reviews_insert_own" on public.reviews
  for insert with check (telegram_id = public.tg_claim());

-- SELECT-политики нет намеренно: ни анон, ни юзер не читают отзывы (приватно).
