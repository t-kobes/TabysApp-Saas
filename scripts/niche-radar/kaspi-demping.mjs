#!/usr/bin/env node
// Демпинг-радар — крон проверки цен. Для каждого отслеживаемого товара читает
// офферы карточки Kaspi (все продавцы + цены), пишет историю мин. цены и шлёт
// алерт в Telegram, если кто-то опустил цену / обошёл селлера.
//
// Kaspi отвечает только с KZ-IP → крон живёт на Mac (launchd), не на Edge.
// Зависимостей нет (Node 20+). Алерты идут через того же бота (TELEGRAM_BOT_TOKEN).
//
// Запуск:  node scripts/niche-radar/kaspi-demping.mjs           # проверить + алертить
//          node scripts/niche-radar/kaspi-demping.mjs --dry      # без отправки алертов

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const DRY = process.argv.includes('--dry')
const CITY = '750000000' // Алматы — крупнейший рынок (цены могут зависеть от города)
const TMA_URL = 'https://kaspi-seller-miniapp.vercel.app'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const env = Object.fromEntries(
  readFileSync(join(REPO_ROOT, '.env'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
)
const SB = env.SUPABASE_URL
const KEY = env.SUPABASE_SERVICE_KEY
const BOT = env.TELEGRAM_BOT_TOKEN
if (!SB || !KEY) throw new Error('нет SUPABASE_URL / SUPABASE_SERVICE_KEY в .env')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fmt = (n) => Number(n).toLocaleString('ru-RU')

// ── Supabase (service role) ──────────────────────────────────────────────────
async function sb(path, init = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  })
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return res.status === 204 ? null : res.json()
}

// ── Офферы карточки Kaspi (все продавцы + цены) ──────────────────────────────
async function fetchOffers(sku) {
  const res = await fetch(`https://kaspi.kz/yml/offer-view/offers/${sku}`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Referer: 'https://kaspi.kz/shop/',
    },
    body: JSON.stringify({ cityId: CITY, id: sku, limit: 12, page: 0, sort: true }),
  })
  if (!res.ok) throw new Error(`offers ${res.status}`)
  const data = await res.json()
  const offers = (data.offers || []).filter((o) => typeof o.price === 'number')
  if (!offers.length) return null
  const cheapest = offers.reduce((a, b) => (b.price < a.price ? b : a))
  return {
    minPrice: Math.round(cheapest.price),
    minMerchant: cheapest.merchantName || '—',
    offersCount: data.total ?? offers.length,
    title: cheapest.title || '',
  }
}

// ── Telegram-алерт через бота ────────────────────────────────────────────────
async function alert(chatId, text) {
  if (DRY || !BOT) {
    console.log(`  [dry] → ${chatId}:\n${text}\n`)
    return
  }
  await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      reply_markup: {
        inline_keyboard: [[{ text: '📡 Открыть Табыс', web_app: { url: TMA_URL } }]],
      },
    }),
  }).catch((e) => console.log('  alert fail:', e.message))
}

// ── Главное ───────────────────────────────────────────────────────────────────
async function main() {
const tracked = await sb(
  'tracked_products?select=id,telegram_id,sku,title,my_price,last_min_price,last_min_merchant,notify',
)
if (!tracked.length) {
  console.log('Нет отслеживаемых товаров.')
  return
}

// группируем по SKU — один запрос офферов на товар, даже если следят несколько
const bySku = new Map()
for (const t of tracked) {
  if (!bySku.has(t.sku)) bySku.set(t.sku, [])
  bySku.get(t.sku).push(t)
}
console.log(`Проверяю ${bySku.size} товаров (${tracked.length} подписок)${DRY ? ' [dry]' : ''}…`)

let alerts = 0
for (const [sku, rows] of bySku) {
  // SKU кладёт пользователь (через TMA — числовой; но строку можно вставить и
  // напрямую под своим JWT). В URL пускаем только цифры — без сюрпризов в запросе.
  if (!/^\d{4,}$/.test(String(sku))) {
    console.log(`  ${sku}: нечисловой SKU — пропуск`)
    continue
  }
  let o
  try {
    o = await fetchOffers(sku)
  } catch (e) {
    console.log(`  ${sku}: ошибка офферов (${e.message}) — пропуск`)
    await sleep(300)
    continue
  }
  if (!o) {
    console.log(`  ${sku}: нет офферов — пропуск`)
    await sleep(300)
    continue
  }

  // история (одна запись на SKU за прогон)
  await sb('price_checks', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({
      sku,
      min_price: o.minPrice,
      min_merchant: o.minMerchant,
      offers_count: o.offersCount,
    }),
  }).catch(() => {})

  for (const t of rows) {
    const prev = t.last_min_price
    // обновляем состояние подписки
    await sb(`tracked_products?id=eq.${t.id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        title: t.title || o.title,
        last_min_price: o.minPrice,
        last_min_merchant: o.minMerchant,
        last_offers_count: o.offersCount,
        last_checked_at: new Date().toISOString(),
      }),
    }).catch(() => {})

    if (!t.notify) continue
    const name = t.title || o.title || 'товар'
    const dropped = prev != null && o.minPrice < prev
    const undercutFirst = prev == null && t.my_price != null && o.minPrice < t.my_price

    let text = null
    if (dropped) {
      text =
        `📉 Демпинг: «${name}»\n` +
        `Минимальная цена упала: ${fmt(prev)} → ${fmt(o.minPrice)} ₸\n` +
        `Дешевле всех: ${o.minMerchant}`
      if (t.my_price != null) {
        text +=
          o.minPrice < t.my_price
            ? `\n⚠️ Твоя цена ${fmt(t.my_price)} ₸ — тебя обошли на ${fmt(t.my_price - o.minPrice)} ₸`
            : `\n✅ Ты пока дешевле (твоя ${fmt(t.my_price)} ₸)`
      }
    } else if (undercutFirst) {
      text =
        `👀 По «${name}» уже есть дешевле тебя:\n` +
        `${o.minMerchant} — ${fmt(o.minPrice)} ₸ (твоя ${fmt(t.my_price)} ₸, обошли на ${fmt(t.my_price - o.minPrice)} ₸)`
    }

    if (text) {
      await alert(t.telegram_id, text)
      alerts++
    }
  }
  await sleep(300)
}

  console.log(`Готово. Обновлено товаров: ${bySku.size}, алертов: ${alerts}.`)
}

main().catch((e) => {
  // Сетевой сбой (Mac офлайн) — не валим launchd крашем, попробуем в след. раз.
  const offline = /ENOTFOUND|fetch failed|ETIMEDOUT|EAI_AGAIN/.test(String(e))
  console.error(offline ? `Сеть недоступна (${e.message}) — пропускаю прогон.` : e)
  process.exit(0)
})
