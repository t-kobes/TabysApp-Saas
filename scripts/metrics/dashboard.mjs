#!/usr/bin/env node
// Дашборд продукта Табыс — для основателя. Тянет агрегаты из Supabase
// service-ключом (RLS режет чужие строки → нужен service role; ключ уже в .env
// от радара) и генерит самодостаточный HTML с SVG-графиками (ноль зависимостей),
// затем открывает его в браузере. $0, локально, ключ не светится.
//
// Запуск:  node scripts/metrics/dashboard.mjs          → собрать и открыть
//          node scripts/metrics/dashboard.mjs --no-open → только собрать html

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const TZ = 'Asia/Almaty'
const DAYS = 30

// ── .env ──────────────────────────────────────────────────────────────────────
const env = Object.fromEntries(
  readFileSync(join(REPO_ROOT, '.env'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
)
const SB = env.SUPABASE_URL
const KEY = env.SUPABASE_SERVICE_KEY
if (!SB || !KEY) {
  console.error('Нет SUPABASE_URL / SUPABASE_SERVICE_KEY в .env')
  process.exit(1)
}

// ── PostgREST ────────────────────────────────────────────────────────────────
async function q(path, { count = false } = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, {
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      ...(count ? { Prefer: 'count=exact' } : {}),
    },
  })
  if (!res.ok) throw new Error(`${path} → ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const rows = await res.json()
  let total = rows.length
  if (count) {
    const cr = res.headers.get('content-range') // "0-9/123"
    const m = cr && cr.match(/\/(\d+)$/)
    if (m) total = Number(m[1])
  }
  return { rows, total }
}

// ── даты/утилиты ──────────────────────────────────────────────────────────────
const dayKey = (iso) =>
  new Date(iso).toLocaleDateString('en-CA', { timeZone: TZ }) // YYYY-MM-DD
const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ })
const daysAgoISO = (n) => new Date(Date.now() - n * 864e5).toISOString()

// массив последних DAYS дат (YYYY-MM-DD) по TZ
function lastDays(n) {
  const out = []
  for (let i = n - 1; i >= 0; i--)
    out.push(new Date(Date.now() - i * 864e5).toLocaleDateString('en-CA', { timeZone: TZ }))
  return out
}
function bucketByDay(rows, field = 'created_at') {
  const m = new Map()
  for (const r of rows) m.set(dayKey(r[field]), (m.get(dayKey(r[field])) ?? 0) + 1)
  return m
}
const within = (iso, n) => Date.now() - Date.parse(iso) <= n * 864e5

// ── сбор данных ───────────────────────────────────────────────────────────────
console.log('Собираю метрики из Supabase…')
const [users, calcs, interest, botAll, snapDates, profiles, tracked] = await Promise.all([
  q('users?select=tg_id,tg_username,name,created_at&order=created_at.asc'),
  q('margin_calcs?select=telegram_id,category,kaspi_profit,wb_profit,kaspi_roi,wb_roi,created_at'),
  q('interest?select=telegram_id,service_id,created_at'),
  q(`processed_updates?select=created_at&created_at=gte.${daysAgoISO(DAYS)}`, { count: true }),
  q('niche_snapshots?select=snapshot_date'),
  q('seller_profile?select=marketplaces,city,scale'),
  q('tracked_products?select=telegram_id', { count: true }),
])

// ── вычисления ────────────────────────────────────────────────────────────────
const U = users.rows
const C = calcs.rows
const I = interest.rows

const newUsers7 = U.filter((u) => within(u.created_at, 7)).length
const newUsers30 = U.filter((u) => within(u.created_at, 30)).length
const namedUsers = U.filter((u) => u.name && u.name.trim()).length

// активность по пользователям из расчётов
const byUser = new Map() // tg_id -> {calcs, days:Set, last}
for (const c of C) {
  const id = c.telegram_id
  if (!byUser.has(id)) byUser.set(id, { calcs: 0, days: new Set(), last: null })
  const e = byUser.get(id)
  e.calcs++
  e.days.add(dayKey(c.created_at))
  if (!e.last || c.created_at > e.last) e.last = c.created_at
}
const activatedIds = new Set([...byUser.keys()])
const activation = U.length ? Math.round((activatedIds.size / U.length) * 100) : 0
const returningUsers = [...byUser.values()].filter((e) => e.days.size >= 2).length
const calcs7 = C.filter((c) => within(c.created_at, 7)).length

// ряды по дням
const days = lastDays(DAYS)
const uDay = bucketByDay(U)
const cDay = bucketByDay(C)
const bDay = bucketByDay(botAll.rows)
const seriesUsers = days.map((d) => ({ label: d, value: uDay.get(d) ?? 0 }))
const seriesCalcs = days.map((d) => ({ label: d, value: cDay.get(d) ?? 0 }))
const seriesBot = days.map((d) => ({ label: d, value: bDay.get(d) ?? 0 }))

// interest: боли (из бота) vs спрос на фичи (fake door / pro)
const intCount = new Map()
for (const r of I) intCount.set(r.service_id, (intCount.get(r.service_id) ?? 0) + 1)
const LABELS = {
  pain_margin: 'Не знает маржу',
  pain_compare: 'Kaspi или WB',
  pain_seo: 'Карточки не находят',
  pain_niche: 'Ищет нишу',
  analytics: 'Радар ниш',
  reviews: 'Ответы на отзывы',
  waitlist_analytics: 'Аналитика (старый FD)',
  waitlist_reviews: 'Ответы на отзывы',
  pro: 'Хочет Pro',
  infographic: 'AI-инфографика',
}
const lab = (id) => LABELS[id] ?? id
const pains = [...intCount].filter(([k]) => k.startsWith('pain_'))
  .map(([k, v]) => ({ label: lab(k), value: v })).sort((a, b) => b.value - a.value)
const wants = [...intCount].filter(([k]) => !k.startsWith('pain_'))
  .map(([k, v]) => ({ label: lab(k), value: v })).sort((a, b) => b.value - a.value)

// калькулятор: топ-категории + Kaspi vs WB победитель
const catCount = new Map()
let kWin = 0, wWin = 0, tie = 0
for (const c of C) {
  if (c.category) catCount.set(c.category, (catCount.get(c.category) ?? 0) + 1)
  const k = c.kaspi_profit ?? 0, w = c.wb_profit ?? 0
  if (k === w) tie++; else if (k > w) kWin++; else wWin++
}
const topCats = [...catCount].map(([label, value]) => ({ label, value }))
  .sort((a, b) => b.value - a.value).slice(0, 8)

// профиль селлеров (сегментация Wave 1)
const MP_LABEL = { kaspi: 'Kaspi', wb: 'Wildberries', ozon: 'Ozon', none: 'Ещё не продаёт' }
const mpCount = new Map()
const scaleCount = new Map()
for (const p of profiles.rows) {
  for (const m of p.marketplaces || []) mpCount.set(m, (mpCount.get(m) ?? 0) + 1)
  if (p.scale) scaleCount.set(p.scale, (scaleCount.get(p.scale) ?? 0) + 1)
}
const mpBars = [...mpCount].map(([k, v]) => ({ label: MP_LABEL[k] ?? k, value: v })).sort((a, b) => b.value - a.value)
const scaleBars = [...scaleCount].map(([k, v]) => ({ label: k + ' зак/день', value: v })).sort((a, b) => b.value - a.value)

// датасет-актив (радар)
const snapTotal = snapDates.total
const snapDays = new Set(snapDates.rows.map((r) => r.snapshot_date))
const lastSnap = [...snapDays].sort().pop() ?? '—'

// таблица пользователей
const userRows = U.map((u) => {
  const e = byUser.get(u.tg_id)
  return {
    name: (u.name && u.name.trim()) || u.tg_username || `id${u.tg_id}`,
    username: u.tg_username,
    joined: dayKey(u.created_at),
    calcs: e?.calcs ?? 0,
    activeDays: e?.days.size ?? 0,
    last: e?.last ? dayKey(e.last) : '—',
  }
}).sort((a, b) => b.calcs - a.calcs || (b.joined < a.joined ? -1 : 1))

// ── рендер ────────────────────────────────────────────────────────────────────
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
const fmt = (n) => (n >= 1000 ? (n / 1000).toFixed(1).replace('.0', '') + 'k' : String(n))

function barsSVG(series, color) {
  const W = 520, H = 130, pad = 18
  const max = Math.max(1, ...series.map((s) => s.value))
  const bw = (W - pad * 2) / series.length
  const bars = series.map((s, i) => {
    const h = (s.value / max) * (H - 34)
    const x = pad + i * bw
    const y = H - 16 - h
    return `<rect x="${(x + bw * 0.12).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw * 0.76).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${color}" opacity="${s.value ? 0.9 : 0.12}"><title>${s.label}: ${s.value}</title></rect>`
  }).join('')
  const ticks = [0, Math.floor(series.length / 2), series.length - 1].map((i) => {
    const x = pad + i * bw + bw / 2
    const d = series[i].label.slice(5) // MM-DD
    return `<text x="${x.toFixed(1)}" y="${H - 2}" font-size="9" fill="#9aa0a6" text-anchor="middle">${d}</text>`
  }).join('')
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="xMidYMid meet">
    <text x="${pad}" y="12" font-size="10" fill="#9aa0a6">макс ${max}</text>${bars}${ticks}</svg>`
}

function hbars(data, color) {
  if (!data.length) return '<p class="empty">Пока нет данных</p>'
  const max = Math.max(1, ...data.map((d) => d.value))
  return `<div class="hbars">${data.map((d) => `
    <div class="hb">
      <span class="hb-l" title="${esc(d.label)}">${esc(d.label)}</span>
      <span class="hb-track"><span class="hb-fill" style="width:${(d.value / max) * 100}%;background:${color}"></span></span>
      <span class="hb-v">${d.value}</span>
    </div>`).join('')}</div>`
}

function kpi(value, label, accent = '#111') {
  return `<div class="kpi"><div class="kpi-v" style="color:${accent}">${value}</div><div class="kpi-l">${label}</div></div>`
}

const gen = new Date().toLocaleString('ru-RU', { timeZone: TZ, dateStyle: 'long', timeStyle: 'short' })
const kvsw = kWin + wWin + tie || 1

const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Табыс · Дашборд</title>
<style>
  :root{--bg:#f4f5f7;--card:#fff;--bd:#ececf0;--ink:#16181d;--mut:#8a9099;--blue:#2563eb;--red:#ef3124;--green:#16a34a}
  *{box-sizing:border-box;margin:0}
  body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);padding:28px 20px 60px}
  .wrap{max-width:920px;margin:0 auto}
  .top{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:18px}
  .top h1{font-size:20px;font-weight:800;letter-spacing:-.02em}
  .top .gen{font-size:12px;color:var(--mut)}
  .grid{display:grid;gap:14px}
  .kpis{grid-template-columns:repeat(6,1fr)}
  @media(max-width:760px){.kpis{grid-template-columns:repeat(3,1fr)}}
  .two{grid-template-columns:1fr 1fr}
  @media(max-width:680px){.two{grid-template-columns:1fr}}
  .card{background:var(--card);border:1px solid var(--bd);border-radius:16px;padding:16px}
  .kpi{background:var(--card);border:1px solid var(--bd);border-radius:14px;padding:14px}
  .kpi-v{font-size:24px;font-weight:800;letter-spacing:-.02em}
  .kpi-l{font-size:11px;color:var(--mut);margin-top:2px;line-height:1.25}
  .card h2{font-size:13px;font-weight:700;margin-bottom:10px;color:#3c4149}
  .card .sub{font-size:11px;color:var(--mut);font-weight:400}
  .hbars{display:flex;flex-direction:column;gap:7px}
  .hb{display:grid;grid-template-columns:130px 1fr 28px;align-items:center;gap:8px}
  .hb-l{font-size:12px;color:#3c4149;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .hb-track{height:8px;background:#f0f1f3;border-radius:5px;overflow:hidden}
  .hb-fill{display:block;height:100%;border-radius:5px}
  .hb-v{font-size:12px;font-weight:700;text-align:right}
  .empty{font-size:12px;color:var(--mut);padding:8px 0}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th{text-align:left;font-size:11px;color:var(--mut);font-weight:600;padding:6px 8px;border-bottom:1px solid var(--bd)}
  td{padding:8px;border-bottom:1px solid #f4f5f7}
  td.n{text-align:right;font-variant-numeric:tabular-nums}
  .pill{display:inline-block;font-size:11px;font-weight:700;padding:1px 7px;border-radius:20px}
  .split{display:flex;height:14px;border-radius:7px;overflow:hidden;margin-top:6px}
  .split span{display:block}
  .legend{display:flex;gap:14px;margin-top:8px;font-size:12px;color:#3c4149;flex-wrap:wrap}
  .dot{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:5px;vertical-align:middle}
  .foot{text-align:center;color:var(--mut);font-size:11px;margin-top:26px}
</style></head><body><div class="wrap">

<div class="top">
  <h1>Табыс · Дашборд</h1>
  <span class="gen">обновлено ${gen}</span>
</div>

<div class="grid kpis" style="margin-bottom:14px">
  ${kpi(U.length, `Пользователей<br>+${newUsers7} за 7 дн`, 'var(--blue)')}
  ${kpi(calcs.total, `Расчётов маржи<br>+${calcs7} за 7 дн`)}
  ${kpi(activation + '%', `Активация<br>${activatedIds.size} сделали расчёт`, activation >= 40 ? 'var(--green)' : 'var(--ink)')}
  ${kpi(returningUsers, `Вернулись<br>≥2 дня активны`, returningUsers ? 'var(--green)' : 'var(--mut)')}
  ${kpi(botAll.total, `Запросов к боту<br>за 30 дн`)}
  ${kpi(snapTotal, `Снапшотов ниш<br>${snapDays.size} дн · до ${lastSnap.slice(5)}`, 'var(--blue)')}
</div>

<div class="grid two" style="margin-bottom:14px">
  <div class="card"><h2>Новые пользователи <span class="sub">/ день · 30 дн</span></h2>${barsSVG(seriesUsers, '#2563eb')}</div>
  <div class="card"><h2>Расчёты маржи <span class="sub">/ день · 30 дн</span></h2>${barsSVG(seriesCalcs, '#ef3124')}</div>
</div>

<div class="card" style="margin-bottom:14px"><h2>Активность бота <span class="sub">/ день · 30 дн</span></h2>${barsSVG(seriesBot, '#16a34a')}</div>

<div class="grid two" style="margin-bottom:14px">
  <div class="card"><h2>Боли селлеров <span class="sub">выбор в боте</span></h2>${hbars(pains, '#ef3124')}</div>
  <div class="card"><h2>Спрос на фичи <span class="sub">Fake Door / Pro</span></h2>${hbars(wants, '#2563eb')}</div>
</div>

<div class="grid two" style="margin-bottom:14px">
  <div class="card"><h2>Категории в расчётах <span class="sub">топ-8</span></h2>${hbars(topCats, '#7c3aed')}</div>
  <div class="card"><h2>Кто выгоднее в расчётах</h2>
    <div class="split">
      <span style="width:${(kWin / kvsw) * 100}%;background:#ef3124" title="Kaspi ${kWin}"></span>
      <span style="width:${(wWin / kvsw) * 100}%;background:#7c3aed" title="WB ${wWin}"></span>
      <span style="width:${(tie / kvsw) * 100}%;background:#cbd0d6" title="Поровну ${tie}"></span>
    </div>
    <div class="legend">
      <span><span class="dot" style="background:#ef3124"></span>Kaspi ${kWin}</span>
      <span><span class="dot" style="background:#7c3aed"></span>WB ${wWin}</span>
      <span><span class="dot" style="background:#cbd0d6"></span>Поровну ${tie}</span>
    </div>
    <p class="sub" style="margin-top:10px">Онбординг: имя заполнено у ${namedUsers} из ${U.length}</p>
  </div>
</div>

<div class="grid two" style="margin-bottom:14px">
  <div class="card"><h2>Профиль селлеров <span class="sub">${profiles.rows.length} заполнили</span></h2>
    ${mpBars.length ? hbars(mpBars, '#ef3124') : '<p class="empty">Пока никто не заполнил анкету</p>'}
    ${scaleBars.length ? `<div style="margin-top:10px">${hbars(scaleBars, '#2563eb')}</div>` : ''}
  </div>
  <div class="card"><h2>Демпинг-радар</h2>
    <div class="kpi-v" style="color:#db2777">${tracked.total}</div>
    <p class="sub" style="margin-top:2px">товаров на слежении за ценой</p>
  </div>
</div>

<div class="card"><h2>Пользователи <span class="sub">${U.length} всего · отсортированы по активности</span></h2>
<table><thead><tr><th>Кто</th><th>Регистрация</th><th class="n">Расчётов</th><th class="n">Дней активен</th><th>Последний раз</th></tr></thead><tbody>
${userRows.map((r) => `<tr>
  <td>${esc(r.name)}${r.username ? ` <span class="sub">@${esc(r.username)}</span>` : ''}</td>
  <td>${r.joined}</td>
  <td class="n">${r.calcs}</td>
  <td class="n">${r.activeDays >= 2 ? `<span class="pill" style="background:#dcfce7;color:#16a34a">${r.activeDays}</span>` : r.activeDays}</td>
  <td>${r.last}</td>
</tr>`).join('')}
${userRows.length ? '' : '<tr><td colspan="5" class="empty">Пока нет пользователей</td></tr>'}
</tbody></table></div>

<p class="foot">Табыс · сгенерировано локально из Supabase · только для основателя</p>
</div></body></html>`

const out = join(__dirname, 'dashboard.html')
writeFileSync(out, html)
console.log(`✓ Дашборд готов: ${out}`)
console.log(`  Пользователей: ${U.length} · расчётов: ${calcs.total} · активация: ${activation}% · вернулись: ${returningUsers}`)

if (!process.argv.includes('--no-open')) {
  execFile('open', [out], (e) => e && console.log('  (открой вручную: ' + out + ')'))
}
