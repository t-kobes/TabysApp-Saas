-- Страж двойной отправки контент-пакета: одна строка на дату = «за этот день
-- уже отправлено». Edge Function `content` проверяет/пишет сюда, поэтому два
-- ежедневных вызова pg_cron (основной + резервный) шлют максимум один пакет.
create table if not exists public.content_log (
  sent_date date primary key,
  hooks integer,
  created_at timestamptz not null default now()
);

alter table public.content_log enable row level security;
-- Политик нет → доступ только service role (Edge Function). Публично не читается.
