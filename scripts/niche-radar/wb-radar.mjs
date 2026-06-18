#!/usr/bin/env node
// Радар ниш Wildberries — пишет снапшоты в ту же niche_snapshots с platform='wb'.
// WB доступен из любой точки (не нужен KZ-IP) → этот парсер можно унести на Edge.
// Дерево категорий WB → каталог v4 по каждой ветке → сигналы спроса/конкуренции.
// Зависимостей нет (Node 20+). Запуск: node scripts/niche-radar/wb-radar.mjs [--top N] [--push]

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const execFileP = promisify(execFile)

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const argv = process.argv.slice(2)
const argVal = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const TOP_N = Number(argVal('--top', 200))
const PUSH = argv.includes('--push')

const DEST = '123585487' // Казахстан → цены в тенге
const WB_COMMISSION = 17 // %, грубая оценка для WB-KZ (уточним по категориям позже)
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
const HEADERS = { 'User-Agent': UA, Accept: '*/*', Origin: 'https://www.wildberries.ru', Referer: 'https://www.wildberries.ru/' }

const env = Object.fromEntries(
  readFileSync(join(REPO_ROOT, '.env'), 'utf8').split('\n').filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

// WB WAF режет Node/Deno-fetch по TLS-отпечатку (JA3) → 403. curl проходит,
// поэтому тянем через curl (он есть на Mac/любом *nix; на Edge WB не пойдёт).
async function getJSON(url) {
  for (let a = 0; a < 2; a++) {
    try {
      const { stdout } = await execFileP('curl', [
        '-s', '-m', '15',
        '-H', `User-Agent: ${UA}`,
        '-H', 'Accept: */*',
        '-H', 'Origin: https://www.wildberries.ru',
        '-H', 'Referer: https://www.wildberries.ru/',
        url,
      ], { maxBuffer: 32 * 1024 * 1024 })
      return JSON.parse(stdout)
    } catch (e) { if (a === 1) throw e; await sleep(700) }
  }
}

// Деликатные/18+ ветки — не собираем вовсе (не «лицо» продукта).
const SKIP_ROOTS = new Set(['Товары для взрослых'])

// ── Дерево WB → листовые категории (shard + query cat=) ──────────────────────
async function fetchNiches() {
  const menu = await getJSON('https://static-basket-01.wbbasket.ru/vol0/data/main-menu-ru-ru-v3.json')
  const leaves = []
  const walk = (n, path, root) => {
    const ch = n.childs || []
    const name = n.name
    if (SKIP_ROOTS.has(root)) return
    if (n.shard && n.shard !== 'c2c' && /(?:^|&|\?|;)cat=\d+/.test(n.query || '') && !ch.length) {
      const cat = (n.query.match(/cat=(\d+)/) || [])[1]
      leaves.push({ code: cat, title: name, root: root || name, path: [...path, name].join(' › '), shard: n.shard, query: n.query })
    }
    for (const c of ch) walk(c, [...path, name], root || name)
  }
  for (const n of menu) walk(n, [], null)
  return leaves
}

// ── Сигналы по одной нише (каталог v4) ───────────────────────────────────────
async function probeNiche(n) {
  const url = `https://catalog.wb.ru/catalog/${n.shard}/v4/catalog?ab_testing=false&appType=1&${n.query}&curr=kzt&dest=${DEST}&sort=popular&spp=30&lang=ru`
  const data = await getJSON(url)
  const products = (data?.products || [])
  if (!products.length) return { ...n, ok: false, listings: data?.total ?? 0 }

  const items = products.map((p) => {
    const pr = (p.sizes?.[0]?.price) || {}
    return {
      sku: String(p.id), title: p.name || '', brand: p.brand || '',
      price: Math.round((pr.product || pr.basic || 0) / 100),
      reviews: p.feedbacks ?? p.nmFeedbacks ?? 0,
      rating: p.reviewRating ?? p.rating ?? 0,
      merchant: p.supplierId ?? null,
      isFresh: false, // WB-каталог не отдаёт дату создания
      link: `https://www.wildberries.ru/catalog/${p.id}/detail.aspx`,
    }
  }).filter((i) => i.price > 0)
  items.sort((a, b) => b.reviews - a.reviews)

  const reviews = items.map((i) => i.reviews)
  const prices = items.map((i) => i.price)
  const ratings = items.map((i) => i.rating).filter(Boolean)
  const totalReviews = reviews.reduce((a, b) => a + b, 0)

  return {
    ...n, ok: true,
    listings: data.total ?? items.length,
    demandMedian: Math.round(median(reviews)),
    demandMax: Math.max(0, ...reviews),
    priceMedian: Math.round(median(prices)),
    priceMin: Math.min(...prices), priceMax: Math.max(...prices),
    rating: ratings.length ? +(ratings.reduce((a, b) => a + b) / ratings.length).toFixed(2) : 0,
    topMerchants: new Set(items.map((i) => i.merchant).filter(Boolean)).size,
    concentration: totalReviews ? +(reviews.slice(0, 3).reduce((a, b) => a + b, 0) / totalReviews).toFixed(2) : 0,
    freshShare: null,
    potentialFloor: items.reduce((a, i) => a + i.reviews * i.price, 0),
    topProducts: items.slice(0, 10),
    sampledCards: items.length,
  }
}

// ── Скоринг (относительный по партии) ────────────────────────────────────────
function score(rows) {
  const ok = rows.filter((r) => r.ok && r.listings > 0)
  const logn = (x) => Math.log10((x || 0) + 1)
  const range = (xs) => { const mn = Math.min(...xs), mx = Math.max(...xs); return (v) => (mx === mn ? 0.5 : (v - mn) / (mx - mn)) }
  const nRev = range(ok.map((r) => logn(r.demandMedian)))
  const nComp = range(ok.map((r) => logn(r.listings)))
  const nPrice = range(ok.map((r) => logn(r.priceMedian)))
  for (const r of ok) {
    const demand = nRev(logn(r.demandMedian))
    const comp = nComp(logn(r.listings))
    const price = nPrice(logn(r.priceMedian))
    r.opportunity = Math.round((0.5 * demand + 0.35 * (1 - comp) + 0.15 * price) * 100)
    // freshShare у WB нет → нейтральные 0.5 в формуле сложности
    r.difficulty = Math.round((0.30 * comp + 0.25 * demand + 0.20 * r.concentration + 0.10 * price + 0.15 * 0.5) * 100)
    r.entry = r.difficulty < 40 ? 'лёгкий' : r.difficulty < 65 ? 'средний' : 'тяжёлый'
    r.commissionPct = WB_COMMISSION
    r.marginPerSale = Math.round(r.priceMedian * (1 - WB_COMMISSION / 100))
  }
  ok.sort((a, b) => b.opportunity - a.opportunity)
  ok.forEach((r, i) => { const p = i / ok.length; r.tier = p < 0.2 ? 'hot' : p < 0.8 ? 'mid' : 'cold' })
  return ok
}

// ── Заливка снапшота (platform='wb') ─────────────────────────────────────────
async function pushSnapshot(rows) {
  const key = env.SUPABASE_SERVICE_KEY
  if (!env.SUPABASE_URL || !key) throw new Error('нет SUPABASE_URL/SERVICE_KEY в .env')
  const today = new Date().toISOString().slice(0, 10)
  const payload = rows.map((r) => ({
    snapshot_date: today, platform: 'wb', code: r.code, title: r.title, root: r.root, path: r.path,
    kaspi_popularity: 0, listings: r.listings, demand_median: r.demandMedian, demand_max: r.demandMax,
    price_median: r.priceMedian, price_min: r.priceMin, price_max: r.priceMax, rating: r.rating,
    top_merchants: r.topMerchants, concentration: r.concentration, fresh_share: r.freshShare,
    potential_floor: r.potentialFloor, commission_pct: r.commissionPct, opportunity: r.opportunity,
    difficulty: r.difficulty, entry: r.entry, tier: r.tier, top_products: r.topProducts, sampled_cards: r.sampledCards,
  }))
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/niche_snapshots`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(`push: ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return { date: today, count: payload.length }
}

// ── Main ──────────────────────────────────────────────────────────────────────
;(async () => {
  console.log('Тяну дерево категорий WB…')
  const all = await fetchNiches()
  // Диверсификация: round-robin по корневым веткам (иначе топ забит одеждой —
  // у WB нет счётчика популярности, а дерево начинается с «Женщинам»).
  const byRoot = new Map()
  for (const n of all) { if (!byRoot.has(n.root)) byRoot.set(n.root, []); byRoot.get(n.root).push(n) }
  const queues = [...byRoot.values()]
  const niches = []
  let qi = 0
  while (niches.length < TOP_N && queues.some((q) => q.length)) {
    const q = queues[qi % queues.length]; if (q.length) niches.push(q.shift()); qi++
  }
  console.log(`  листовых ниш: ${all.length} в ${queues.length} ветках, беру ${niches.length} (round-robin)`)

  console.log(`Зондирую ${niches.length} ниш WB…`)
  const rows = []
  for (const n of niches) {
    try { rows.push(await probeNiche(n)); process.stdout.write('·') }
    catch (e) { rows.push({ ...n, ok: false }); process.stdout.write('!') }
    await sleep(250)
  }
  console.log('')
  const ranked = score(rows)

  console.log(`\n📡 ТОП-15 НИШ WB:`)
  ranked.slice(0, 15).forEach((r, i) => console.log(
    `  ${String(i + 1).padStart(2)}. ${r.title.slice(0, 26).padEnd(26)} спрос ${String(r.demandMedian).padStart(5)} | конкур ${String(r.listings).padStart(6)} | чек ${String(r.priceMedian).padStart(6)}₸ | вход ${r.entry} | opp ${r.opportunity}`,
  ))
  writeFileSync(join(__dirname, 'wb-last-run.json'), JSON.stringify({ ts: new Date().toISOString(), niches: ranked }, null, 2))

  if (PUSH) { const { date, count } = await pushSnapshot(ranked); console.log(`\n✓ WB-снапшот ${date} загружен (${count} ниш, platform=wb)`) }
})().catch((e) => {
  const offline = /ENOTFOUND|fetch failed|ETIMEDOUT|EAI_AGAIN/.test(String(e))
  console.error(offline ? `Сеть недоступна — пропуск.` : e); process.exit(0)
})
