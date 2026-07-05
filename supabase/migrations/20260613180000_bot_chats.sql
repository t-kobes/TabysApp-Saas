-- Кто писал боту (chat_id) — для адресной рассылки (ретеншн-дайджест, алерты).
-- users (из TMA) хранит только тех, кто открыл Mini App; бот же знает всех, кто
-- нажал /start. Пишет сам бот (service role); публично не читается.
create table if not exists public.bot_chats (
  tg_id bigint primary key,
  username text,
  first_name text,
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.bot_chats enable row level security;
-- Политик нет → только service role (Edge Function bot).
