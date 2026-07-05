-- Threads posts: черновики, статус апрува, аналитика 24h/72h.

create table if not exists public.threads_posts (
  id           uuid primary key default gen_random_uuid(),
  draft_text   text        not null,
  status       text        not null default 'pending'
                 check (status in ('pending','editing','posted','skipped','failed')),
  tg_message_id bigint,
  threads_post_id text,
  editing_at   timestamptz,   -- когда нажали «Свой» → окно для приёма кастомного текста
  posted_at    timestamptz,
  views_24h    int,
  likes_24h    int,
  replies_24h  int,
  views_72h    int,
  likes_72h    int,
  replies_72h  int,
  created_at   timestamptz default now()
);

-- Только service-role; пользовательского доступа нет.
alter table public.threads_posts enable row level security;
