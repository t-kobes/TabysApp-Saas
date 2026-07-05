#!/usr/bin/env node
// Кабинет продавца — крон синка каталога. Для каждого привязанного магазина
// (merchants) читает его витрину Kaspi (q=:allMerchants:{id}, топ-24 по
// популярности), пишет снимок в merchant_products и АВТОМАТИЧЕСКИ ставит товары
// под демпинг-радар (tracked_products) с ценой магазина. Первый успешный синк
// подтверждается селлеру в Telegram.
//
// Kaspi отвечает только с KZ-IP → крон живёт на Mac (launchd), не на Edge.
// Зависимостей нет (Node 20+).
//
// Запуск:  node scripts/niche-radar/kaspi-shop-sync.mjs        # синк + подтверждения
//          node scripts/niche-radar/kaspi-shop-sync.mjs --dry   # без записи и отправки

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const DRY = process.argv.includes('--dry')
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
  const text = await res.text()
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${text.slice(0, 200)}`)
  return text ? JSON.parse(text) : null // 201/204 с return=minimal приходят пустыми
}

// ── Витрина магазина Kaspi (топ-24: эндпоинт отдаёт максимум 2 страницы) ─────
async function fetchCatalog(merchantId) {
  const cards = []
  let total = 0
  for (let p = 0; p < 2; p++) {
    const url =
      'https://kaspi.kz/yml/product-view/pl/filters?q=' +
      encodeURIComponent(`:allMerchants:${merchantId}`) +
      `&page=${p}`
    let data
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://kaspi.kz/shop/' },
      })
      if (!res.ok) throw new Error(`catalog ${res.status}`)
      data = (await res.json())?.data ?? {}
    } catch (e) {
      if (p === 0) throw e // первая страница обязана отвечать
      break // вторая — best-effort
    }
    total = data.total ?? total
    cards.push(...(data.cards ?? []))
    if (!data.cards?.length || cards.length >= total) break
    await sleep(300)
  }
  // Страницы могут пересекаться — дедуп по SKU.
  const seen = new Set()
  const uniq = cards.filter((c) => c.configSku && !seen.has(c.configSku) && seen.add(c.configSku))
  return {
    total,
    items: uniq.map((c) => ({
      sku: String(c.configSku),
      title: c.title ?? '',
      price: Math.round(c.unitSalePrice ?? c.unitPrice ?? 0) || null,
      isBest: String(c.bestMerchant ?? '') === String(merchantId),
    })),
  }
}

// ── Имя магазина: офферы первой карточки → оффер с нашим merchantId ──────────
async function fetchShopName(merchantId, sku) {
  try {
    const res = await fetch(`https://kaspi.kz/yml/offer-view/offers/${sku}`, {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Referer: 'https://kaspi.kz/shop/',
      },
      body: JSON.stringify({ cityId: '750000000', id: sku, limit: 64, page: 0, sort: true }),
    })
    if (!res.ok) return ''
    const offers = (await res.json())?.offers ?? []
    const mine = offers.find((o) => String(o.merchantId ?? '') === String(merchantId))
    return mine?.merchantName ?? ''
  } catch {
    return ''
  }
}

// ── Telegram-подтверждение через бота ────────────────────────────────────────
async function notify(chatId, text) {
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
        inline_keyboard: [[{ text: '🏪 Открыть кабинет', web_app: { url: TMA_URL } }]],
      },
    }),
  }).catch((e) => console.log('  notify fail:', e.message))
}

// ── Главное ───────────────────────────────────────────────────────────────────
async function main() {
  const merchants = await sb(
    'merchants?select=telegram_id,merchant_id,name,last_synced_at',
  )
  if (!merchants.length) {
    console.log('Нет привязанных магазинов.')
    return
  }
  console.log(`Синк ${merchants.length} магазинов${DRY ? ' [dry]' : ''}…`)

  for (const m of merchants) {
    // merchant_id кладёт селлер (в TMA — из ссылки; но под своим JWT можно вставить
    // напрямую). CHECK в БД пускает только цифры, но страхуемся и здесь — как демпинг.
    if (!/^\d{4,20}$/.test(String(m.merchant_id))) {
      console.log(`  ${m.merchant_id}: нечисловой merchantId — пропуск`)
      continue
    }

    let cat
    try {
      cat = await fetchCatalog(m.merchant_id)
    } catch (e) {
      console.log(`  ${m.merchant_id}: ошибка витрины (${e.message}) — пропуск`)
      await sleep(300)
      continue
    }
    if (!cat.items.length) {
      console.log(`  ${m.merchant_id}: витрина пуста — пропуск`)
      await sleep(300)
      continue
    }

    // имя магазина — один раз, при первом синке
    let name = m.name
    if (!name) name = await fetchShopName(m.merchant_id, cat.items[0].sku)

    const firstSync = !m.last_synced_at
    const undercut = cat.items.filter((i) => !i.isBest)

    if (DRY) {
      console.log(
        `  [dry] ${name || m.merchant_id}: ${cat.total} товаров, синк ${cat.items.length}, обошли по ${undercut.length}`,
      )
      continue
    }

    // снимок каталога
    await sb(`merchant_products?on_conflict=merchant_id,sku`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(
        cat.items.map((i) => ({
          merchant_id: m.merchant_id,
          sku: i.sku,
          title: i.title,
          price: i.price,
          is_best: i.isBest,
          updated_at: new Date().toISOString(),
        })),
      ),
    })

    // автотрекинг: все товары магазина → демпинг-радар. Цену магазина знаем
    // только когда его оффер лучший (цена карточки = его цена); иначе my_price
    // не трогаем (там может жить цена, введённая селлером руками).
    const base = { telegram_id: m.telegram_id, platform: 'kaspi', my_merchant: name || null }
    const best = cat.items.filter((i) => i.isBest)
    const rest = cat.items.filter((i) => !i.isBest)
    const upsertTracked = (rows) =>
      rows.length
        ? sb(`tracked_products?on_conflict=telegram_id,platform,sku`, {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify(rows),
          })
        : null
    await upsertTracked(
      best.map((i) => ({ ...base, sku: i.sku, title: i.title, my_price: i.price })),
    )
    await upsertTracked(rest.map((i) => ({ ...base, sku: i.sku, title: i.title })))

    // состояние привязки
    await sb(`merchants?telegram_id=eq.${m.telegram_id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        name,
        products_total: cat.total,
        last_synced_at: new Date().toISOString(),
      }),
    })

    console.log(
      `  ${name || m.merchant_id}: ${cat.total} товаров, синк ${cat.items.length}, обошли по ${undercut.length}`,
    )

    // первый синк — подтверждение селлеру (дальше говорит демпинг-радар)
    if (firstSync) {
      let text =
        `🏪 Магазин «${name || m.merchant_id}» привязан!\n` +
        `Товаров на витрине: ${cat.total}${cat.total > cat.items.length ? ` (слежу за топ-${cat.items.length})` : ''}\n` +
        `📉 Все они уже под демпинг-радаром — если конкурент собьёт цену, узнаешь первым.`
      if (undercut.length) {
        const worst = undercut
          .slice(0, 3)
          .map((i) => `• ${i.title.slice(0, 40)} — дешевле у других${i.price ? ` (мин. ${fmt(i.price)} ₸)` : ''}`)
          .join('\n')
        text += `\n\n⚠️ Уже сейчас тебя обошли по ${undercut.length} товарам:\n${worst}`
      }
      await notify(m.telegram_id, text)
    }

    await sleep(500)
  }

  console.log('Готово.')
}

main().catch((e) => {
  // Сетевой сбой (Mac офлайн) — не валим launchd крашем, попробуем в след. раз.
  const offline = /ENOTFOUND|fetch failed|ETIMEDOUT|EAI_AGAIN/.test(String(e))
  console.error(offline ? `Сеть недоступна (${e.message}) — пропускаю прогон.` : e)
  process.exit(0)
})
