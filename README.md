# Табыс — бэкенд

Бэкенд платформы **Табыс** (Telegram Mini App + бот для продавцов маркетплейсов Казахстана — Kaspi, Wildberries).

Архитектура — **serverless + локальные парсеры**, без всегда-включённого сервера:

## 1. Supabase Edge Functions (облако)

`supabase/functions/`:

| Функция | Назначение |
|---|---|
| `bot` | Telegram-вебхук бота-консьерж: квалификация по боли, консультации (Gemini), вход в Mini App. Не считает — всё в TMA. |
| `tg-auth` | Проверяет `initData` Mini App (HMAC), минтит Supabase-JWT с claim `telegram_id` → RLS. |
| `seo` | Двуязычные SEO-карточки (рус + каз) через Gemini. |
| `fx-update` | Курсы валют НБ РК → `fx_rates` (ежедневно, pg_cron). |
| `content` | Ежедневный контент-пакет (данные радара + Gemini) основателю в Telegram (pg_cron). |

Данные — Supabase Postgres с RLS (`supabase/migrations/`).

## 2. Локальные парсеры рынков (`scripts/`)

Kaspi отвечает только с KZ-IP, WB режет облачный fetch по TLS — поэтому парсеры живут локально (launchd на Mac), тянут через `curl`/`fetch` и пишут в Supabase. Зависимостей нет (Node 20+, глобальный fetch).

| Скрипт | Что делает |
|---|---|
| `niche-radar/kaspi-radar.mjs`, `wb-radar.mjs` | Радар ниш: спрос/конкуренция/цены → `niche_snapshots` (ежедневно). |
| `niche-radar/kaspi-demping.mjs`, `wb-demping.mjs` | Слежка за ценами конкурентов → алерты в Telegram (каждые 3 ч). |
| `content/daily-content.mjs` | Локальный фолбэк контент-движка (основной — Edge `content`). |
| `metrics/dashboard.mjs` | Дашборд метрик продукта для основателя (локальный HTML). |
| `set-menu-button.mjs` | Настройка кнопки меню бота (BotFather). |

Расписание — `launchctl` (`com.tabys.*.plist` рядом со скриптами). Команды-обёртки — в `package.json` (`npm run radar:kaspi` и т.д.).

## Фронтенд

Mini App (TMA) — **отдельный репозиторий** `kaspi-seller-miniapp` (React + Vite + Tailwind, деплой на Vercel). Общается с Supabase напрямую под RLS.

## Конфигурация

`.env` (gitignored): `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `FOUNDER_TG_ID`. Секреты Edge Functions задаются через `supabase secrets set`.
