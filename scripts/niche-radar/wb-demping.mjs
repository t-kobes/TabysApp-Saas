#!/usr/bin/env node
// WB-демпинг — крон слежки за ценами карточек Wildberries. На WB карточка =
// один продавец, поэтому селлер добавляет карточки КОНКУРЕНТОВ (+ свою цену), а
// крон ловит, когда конкурент опускает цену, и шлёт алерт в Telegram.
//
// WB режет Node/Deno-fetch по TLS (403) → тянем через curl (локально, как WB-радар).
// Зависимостей нет. Запуск: node scripts/niche-radar/wb-demping.mjs [--dry]

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const execFileP = promisify(execFile)

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const DRY = process.argv.includes('--dry')
const DEST = '123585487' // Казахстан → цены в тенге
const TMA_URL = 'https://kaspi-seller-miniapp.vercel.app'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const env = Object.fromEntries(
  readFileSync(join(REPO_ROOT, '.env'), 'utf8').split('\n').filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
)
const SB = env.SUPABASE_URL
const KEY = env.SUPABASE_SERVICE_KEY
const BOT = env.TELEGRAM_BOT_TOKEN
if (!SB || !KEY) throw new Error('нет SUPABASE_URL / SUPABASE_SERVICE_KEY в .env')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fmt = (n) => Number(n).toLocaleString('ru-RU')

async function sb(path, init = {}) {
  for (let a = 0; a < 3; a++) {
    try {
      const res = await fetch(`${SB}/rest/v1/${path}`, {
        ...init,
        headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
      })
      if (!res.ok) throw new Error(`${path} → ${res.status}: ${(await res.text()).slice(0, 150)}`)
      return res.status === 204 ? null : res.json()
    } catch (e) { if (a === 2) throw e; await sleep(1200 * (a + 1)) }
  }
}

// ── Цена карточки WB по nmId (curl; WAF режет fetch). Ретраи. ─────────────────
// Возвращает { price, name, brand } или null (карточка пропала / нет в наличии).
async function fetchCard(nmId) {
  const url = `https://card.wb.ru/cards/v4/detail?appType=1&curr=kzt&dest=${DEST}&spp=30&nm=${nmId}`
  for (let a = 0; a < 3; a++) {
    try {
      const { stdout } = await execFileP('curl', [
        '-s', '-m', '15', '-H', `User-Agent: ${UA}`, '-H', 'Accept: */*',
        '-H', 'Origin: https://www.wildberries.ru', '-H', 'Referer: https://www.wildberries.ru/', url,
      ], { maxBuffer: 8 * 1024 * 1024 })
      const data = JSON.parse(stdout)
      const p = (data?.data?.products || data?.products || [])[0]
      if (!p) return null // карточка удалена/недоступна
      const prices = (p.sizes || []).map((s) => (s.price || {}).product).filter((x) => x > 0)
      if (!prices.length) return { price: null, name: p.name || '', brand: p.brand || '' } // нет в наличии
      return { price: Math.round(Math.min(...prices) / 100), name: p.name || '', brand: p.brand || '' }
    } catch (e) { if (a === 2) throw e; await sleep(1000 * (a + 1)) }
  }
}

async function alert(chatId, text) {
  if (DRY || !BOT) { console.log(`  [dry] → ${chatId}:\n${text}\n`); return }
  await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[{ text: '📡 Открыть Табыс', web_app: { url: TMA_URL } }]] } }),
  }).catch((e) => console.log('  alert fail:', e.message))
}

async function main() {
  const tracked = await sb('tracked_products?select=id,telegram_id,sku,title,my_price,last_min_price,notify&platform=eq.wb')
  if (!tracked.length) { console.log('Нет WB-товаров на слежении.'); return }

  const bySku = new Map()
  for (const t of tracked) { if (!bySku.has(t.sku)) bySku.set(t.sku, []); bySku.get(t.sku).push(t) }
  console.log(`Проверяю ${bySku.size} карточек WB (${tracked.length} подписок)${DRY ? ' [dry]' : ''}…`)

  let alerts = 0
  for (const [sku, rows] of bySku) {
    // nmId WB — только цифры. Нечисловой SKU (вставленный напрямую под JWT) в curl-URL не пускаем.
    if (!/^\d{4,}$/.test(String(sku))) { console.log(`  ${sku}: нечисловой SKU — пропуск`); continue }
    let card
    try { card = await fetchCard(sku) } catch (e) { console.log(`  ${sku}: ошибка (${e.message}) — пропуск`); await sleep(300); continue }
    if (card === null) { console.log(`  ${sku}: карточка недоступна — пропуск`); await sleep(300); continue }
    if (card.price == null) { console.log(`  ${sku}: нет в наличии — пропуск`); await sleep(300); continue }

    await sb('price_checks', {
      method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({ platform: 'wb', sku, min_price: card.price, min_merchant: card.brand, offers_count: null }),
    }).catch(() => {})

    for (const t of rows) {
      const prev = t.last_min_price
      await sb(`tracked_products?id=eq.${t.id}`, {
        method: 'PATCH', headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ title: t.title || card.name, last_min_price: card.price, last_min_merchant: card.brand, last_checked_at: new Date().toISOString() }),
      }).catch(() => {})

      if (!t.notify) continue
      const name = t.title || card.name || 'товар'
      const dropped = prev != null && card.price < prev
      const undercutFirst = prev == null && t.my_price != null && card.price < t.my_price

      let text = null
      if (dropped) {
        text = `📉 Конкурент на WB снизил цену:\n«${name}» ${fmt(prev)} → ${fmt(card.price)} ₸`
        if (t.my_price != null) {
          text += card.price < t.my_price
            ? `\n⚠️ Это дешевле твоей цены (${fmt(t.my_price)} ₸) на ${fmt(t.my_price - card.price)} ₸`
            : `\n✅ Ты пока дешевле (твоя ${fmt(t.my_price)} ₸)`
        }
      } else if (undercutFirst) {
        text = `👀 Конкурент на WB «${name}» дешевле тебя:\n${fmt(card.price)} ₸ против твоих ${fmt(t.my_price)} ₸ (на ${fmt(t.my_price - card.price)} ₸)`
      }
      if (text) { await alert(t.telegram_id, text); alerts++ }
    }
    await sleep(300)
  }
  console.log(`Готово. Карточек: ${bySku.size}, алертов: ${alerts}.`)
}

main().catch((e) => {
  const offline = /ENOTFOUND|fetch failed|ETIMEDOUT|EAI_AGAIN/.test(String(e))
  console.error(offline ? `Сеть недоступна — пропуск.` : e); process.exit(0)
})
