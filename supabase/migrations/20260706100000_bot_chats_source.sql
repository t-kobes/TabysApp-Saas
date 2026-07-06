-- Атрибуция трафика: откуда пришёл юзер (deep-link t.me/bot?start=<source>).
-- Пишется ОДИН раз при первом касании (ignore-duplicates в боте) — первый
-- источник не перезатирается повторными /start. Для платной рекламы в TG-чатах:
-- каждой закупке — свой код (promo_*), потом считаем старты по source.
alter table public.bot_chats add column if not exists source text;
