# Табыс

[![CI](https://github.com/t-kobes/TabysApp-Saas/actions/workflows/ci.yml/badge.svg)](https://github.com/t-kobes/TabysApp-Saas/actions/workflows/ci.yml)

**Telegram Mini App и бот для продавцов Kaspi и Wildberries:** радар прибыльных ниш, слежка за ценами конкурентов, точный расчёт маржи и SEO-карточки на русском и казахском.

**Бот:** [@TabysApp_bot](https://t.me/TabysApp_bot) — Mini App открывается из него. Код Mini App — в репозитории [tabys-miniapp](https://github.com/t-kobes/tabys-miniapp).

> **EN:** Tabys is a Telegram Mini App and bot for marketplace sellers in Kazakhstan (Kaspi, Wildberries): niche radar, competitor price tracking, exact margin calculation and bilingual RU/KK SEO listings. Serverless backend on Supabase Edge Functions with Postgres RLS, plus local market scrapers. This repository is the backend.

## Что умеет

- **Радар ниш** — каждый день собирает спрос, конкуренцию и цены по категориям Kaspi и WB и считает оценку ниши.
- **Демпинг-радар** — следит за ценами конкурентов на товары продавца и присылает алерт в Telegram.
- **Кабинет продавца** — привязка магазина Kaspi: каталог синхронизируется сам, и товары сразу встают под слежку за ценами.
- **Юнит-экономика** — маржа с комиссиями площадки и курсами Нацбанка РК, которые обновляются каждый день.
- **SEO-карточки** — на русском и казахском через Gemini.
- **Бот-консьерж** — выясняет, что болит у продавца, консультирует и ведёт в Mini App.
- **Отзывы** — приходят основателю в Telegram в момент отправки.

## Архитектура

Без постоянного сервера: облачная логика — в Supabase Edge Functions, данные — в Postgres под RLS, а парсеры рынков работают локально.

```
Telegram ──► bot ──► Mini App (React 19, Vite, Vercel)
                         │  initData
                         ▼
                      tg-auth: HMAC-проверка → JWT с telegram_id
                         │
                         ▼
              Supabase Postgres + RLS  ◄── seo, review
                ▲                ▲
   pg_cron: fx-update, content   └── парсеры Kaspi и WB (launchd)
```

### Edge Functions — `supabase/functions/`

| Функция | Назначение |
|---|---|
| `bot` | Вебхук бота-консьержа: квалификация по боли, консультации на Gemini, вход в Mini App |
| `tg-auth` | Проверяет `initData` Mini App (HMAC-SHA256) и выпускает Supabase-JWT с claim `telegram_id` для RLS |
| `seo` | SEO-карточки на русском и казахском через Gemini |
| `review` | Принимает отзыв из Mini App и сразу пересылает основателю в Telegram |
| `fx-update` | Курсы валют Нацбанка РК → `fx_rates`, ежедневно через pg_cron |
| `content` | Ежедневный пакет контента по данным радара, через pg_cron |

### Парсеры рынков — `scripts/`

Kaspi отвечает только на запросы с казахстанских IP, а WB режет облачные запросы по TLS. Поэтому парсеры работают на Mac по расписанию `launchd` и пишут результат в Supabase. Внешних зависимостей нет: Node 20+, встроенный `fetch`.

| Скрипт | Что делает |
|---|---|
| `niche-radar/kaspi-radar.mjs`, `wb-radar.mjs` | Радар ниш: спрос, конкуренция, цены → `niche_snapshots` |
| `niche-radar/kaspi-demping.mjs`, `wb-demping.mjs` | Цены конкурентов → алерты в Telegram |
| `niche-radar/kaspi-shop-sync.mjs` | Синхронизация каталога привязанных магазинов для кабинета продавца |
| `threads/` | Публикация контента в Threads после одобрения в Telegram |
| `metrics/dashboard.mjs` | Дашборд метрик продукта |

## Безопасность

- **RLS по `telegram_id` из JWT.** Значение по умолчанию и проверка на запись берутся из claim, поэтому подделать чужой id нельзя. Анонимный ключ не читает приватные таблицы.
- **Вебхук бота и служебные функции** закрыты секретными заголовками, сравнение идёт за постоянное время.
- **`initData`** проверяется по спецификации Telegram, с окном против повторного использования.
- **Ключ service role** есть только в окружении Edge Functions.

Чек-лист перепроверки перед релизом — в [docs/security.md](docs/security.md).

## Стек

TypeScript (Deno) · Supabase: Postgres, RLS, Edge Functions, pg_cron · Telegram Bot API и Mini Apps · Gemini API · Node.js 20 · React 19, Vite (Mini App) · Vercel

## Запуск

Переменные в `.env`: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `FOUNDER_TG_ID`. Секреты Edge Functions задаются через `supabase secrets set`.

```bash
npm test                              # тесты (node --test)
npm run radar:kaspi                   # радар ниш Kaspi
supabase functions deploy <функция>   # выкатить Edge Function
```

## История

Начинался в мае 2026 как Telegram-бот на NestJS — калькулятор маржи для продавцов Kaspi. В июне бэкенд целиком переехал на Supabase Edge Functions: постоянный сервер стал не нужен, и NestJS удалён.

## Лицензия

© 2026 Тамерлан Кобес. Все права защищены. Код открыт для просмотра.

## Автор

Тамерлан Кобес — [github.com/t-kobes](https://github.com/t-kobes) · [портфолио](https://tamerlan-portfolio.vercel.app)
