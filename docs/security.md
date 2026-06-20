# Безопасность — базовая линия и ранбук проверки

Полный аудит: **2026-06-21**. Критичных уязвимостей нет. Ниже — что проверено, что
усилено и как перепроверить перед каждым крупным релизом.

## Что проверено и безопасно

- **RLS (главное).** `tg_claim()` читает claim `telegram_id` из JWT (минтит `tg-auth`).
  Каждая пользовательская таблица: `telegram_id bigint default public.tg_claim()` +
  `with check (telegram_id = tg_claim())` → подделать чужой id нельзя, на UPDATE
  Postgres использует USING как проверку. Анон не читает и не пишет приватные таблицы.
- **Вебхук бота** закрыт заголовком `x-telegram-bot-api-secret-token` (сравнение за
  постоянное время) → чужой не зальёт фейковые апдейты.
- **Авторизация TMA**: `verifyInitData` по спецификации Telegram WebApp (HMAC-SHA256,
  ключ `WebAppData`) + окно 24ч против replay. `telegram_id` с клиента не принимается.
- **verify_jwt** (config.toml): `tg-auth`/`bot`/`fx-update`/`content` = false, но каждая
  закрыта своим секрет-заголовком; `seo` — по умолчанию true (только из TMA с JWT).
- **Скраперы**: хост запроса захардкожен (нет SSRF на чужой хост), `execFile` с массивом
  аргументов (нет shell-инъекции). SKU из БД дополнительно фильтруется как числовой.
- **Секреты**: `.env` не в git. Анон-ключ публичен
  by design (защищает RLS). service-role — только в env Edge Functions.

## Усиления 2026-06-21 (defense-in-depth, задеплоено)

1. Сравнение секретов/HMAC за постоянное время (`tg-auth`, `bot`).
2. Общие тексты ошибок вместо `String(e)` (`tg-auth`, `seo`) — не светим внутренности.
3. Лимиты длины входа в `seo` (анти-злоупотребление бюджетом Gemini).
4. Allowlist схемы URL + `noopener,noreferrer` в `openTelegram` (TMA) — блок `javascript:`.
5. Числовой guard SKU в демпинг-скраперах.
6. CHECK-констрейнт `tracked_products_sku_numeric` (`sku ~ '^[0-9]{4,20}$'`, NOT VALID).

## Ранбук перепроверки (read-only, перед релизом)

Анон-ключ публичен — им проверяем, что RLS реально закрывает данные.

```bash
U="https://jhddgirrugxhmzqkpmox.supabase.co"; K="<VITE_SUPABASE_ANON_KEY>"
# Приватные таблицы должны вернуть [] :
for t in users margin_calcs interest seller_profile tracked_products content_log processed_updates calculations seo_cards; do
  printf "%-18s " "$t:"; curl -s "$U/rest/v1/$t?select=*&limit=1" -H "apikey: $K" -H "Authorization: Bearer $K"; echo
done
# Запись анона должна быть отклонена (42501):
curl -s -X POST "$U/rest/v1/interest" -H "apikey: $K" -H "Authorization: Bearer $K" \
  -H "Content-Type: application/json" -d '{"telegram_id":-1,"service_id":"probe"}'
```

**Правило:** любую НОВУЮ таблицу прогнать этим ранбуком. `roles={public}` + `qual=true`
на приватной таблице = утечка (имя политики может вводить в заблуждение — смотри
определение, а не название). Историю инцидента см. в миграции `20260618120000_fix_rls_leak.sql`.

## Деплой усилений (как делалось)

```bash
SUPABASE_ACCESS_TOKEN=<PAT> ~/.local/bin/supabase functions deploy bot tg-auth seo \
  --project-ref jhddgirrugxhmzqkpmox
# Миграция — через Management API (db push в проекте не используется):
#   POST https://api.supabase.com/v1/projects/<ref>/database/query  { "query": "<sql>" }
# TMA: vercel build --prod --yes && vercel deploy --prebuilt --prod --yes
#   → ОБЯЗАТЕЛЬНО проверить, что живой бандл содержит "supabase.co" (curl --compressed | grep).
```
