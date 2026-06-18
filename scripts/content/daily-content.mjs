#!/usr/bin/env node
// Движок контента: каждый день собирает РЕАЛЬНЫЕ факты из радара ниш + ротацию
// тем по теме «селлер маркетплейсов KZ» → Gemini делает пакет сырых черновиков
// (инсайт по данным / образовательный пост / хук / продуктовый угол) → присылает
// founder'у в Telegram. Текст черновой — дорабатываешь и публикуешь.
//
// Запуск:  node scripts/content/daily-content.mjs            # собрать + прислать в TG
//          node scripts/content/daily-content.mjs --no-send   # только показать/сохранить
//
// Данные читаются из Supabase + Gemini (оба доступны из любой точки) — KZ-IP НЕ
// нужен, так что движок можно гонять где угодно; пока на Mac через launchd.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const NO_SEND = process.argv.includes('--no-send')

const env = Object.fromEntries(
  readFileSync(join(REPO_ROOT, '.env'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
)
const SB = env.SUPABASE_URL
const KEY = env.SUPABASE_SERVICE_KEY
const GK = env.GEMINI_API_KEY
const BOT = env.TELEGRAM_BOT_TOKEN
const FOUNDER = env.FOUNDER_TG_ID
if (!SB || !KEY || !GK) throw new Error('нет SUPABASE_URL/SERVICE_KEY/GEMINI_API_KEY в .env')

const fmt = (n) => Number(n).toLocaleString('ru-RU')

async function sb(path) {
  const res = await fetch(`${SB}/rest/v1/${path}`, {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}` },
  })
  if (!res.ok) throw new Error(`${path} → ${res.status}`)
  return res.json()
}

// ── Ротация образовательных тем (день года → тема; каждый день другая) ────────
const TOPICS = [
  'как считать настоящую юнит-экономику товара на Kaspi (а не «цена минус закуп»)',
  'комиссии Kaspi по категориям: почему важно знать свою до закупа',
  'карго из Китая: как оно убивает маржу, если его не заложить',
  'SEO карточки на Kaspi: как заголовок и атрибуты влияют на показы',
  'налоги ИП на маркетплейсах в 2026: упрощёнка против ОУР простыми словами',
  'демпинг и ценовые войны: что делать, когда конкурент сбивает цену',
  'как выбрать нишу для старта: спрос против конкуренции',
  'отзывы и рейтинг: почему они = деньги на Kaspi',
  'сезонность спроса: как не закупить товар к спаду',
  'Kaspi или Wildberries: где новичку выгоднее стартовать в Казахстане',
  'оборачиваемость товара: почему «дешёвый закуп» не всегда выгода',
  'топ-3 ошибки новичка-селлера, которые сжигают деньги',
  'точка безубыточности: при какой цене ты выходишь в ноль',
  'как работать с поставщиками из Китача: проверка и предоплата',
  'контент карточки: фото и инфографика, которые поднимают конверсию',
  'как читать спрос на маркетплейсе без доступа к чужой аналитике',
  'кассовый разрыв у селлера: почему прибыль есть, а денег нет',
  'акции и рассрочка Kaspi: как они влияют на твою маржу',
  'мифы о маркетплейсах, в которые верят новички',
  'как посчитать, сколько реально зарабатывает товар по числу отзывов',
]
const dayOfYear = Math.floor((Date.now() - Date.parse(new Date().getFullYear() + '-01-01')) / 864e5)
const topic = TOPICS[dayOfYear % TOPICS.length]

// Ниши, которые не используем в контенте (не «лицо» продукта / деликатные).
const BLOCKED_CODES = new Set(['Milk formula'])
const BLOCKED_ROOTS = new Set(['Товары для взрослых'])

// ── Реальные факты из радара (заземляют инсайт, чтобы не выдумывать) ──────────
async function buildBrief() {
  // Контент привязан к Kaspi (основной рынок); WB-данные не подмешиваем.
  const dates = await sb('niche_snapshots?select=snapshot_date&platform=eq.kaspi&order=snapshot_date.desc&limit=400')
  const uniq = [...new Set(dates.map((r) => r.snapshot_date))].sort().reverse()
  const [d0, d1] = uniq
  if (!d0) return { brief: 'Данных радара пока нет.', facts: [] }

  const cols = 'code,title,root,demand_median,listings,price_median,potential_floor,entry,opportunity,tier'
  const raw = await sb(`niche_snapshots?select=${cols}&platform=eq.kaspi&snapshot_date=eq.${d0}&order=opportunity.desc`)
  const today = raw.filter((n) => !BLOCKED_CODES.has(n.code) && !BLOCKED_ROOTS.has(n.root))
  const prevRows = d1 ? await sb(`niche_snapshots?select=code,demand_median,listings&platform=eq.kaspi&snapshot_date=eq.${d1}`) : []
  const prev = new Map(prevRows.map((r) => [r.code, r]))

  const facts = []
  // 1) Топ-3 перспективных ниши
  facts.push(
    '— Топ перспективных ниш сегодня: ' +
      today.slice(0, 3).map((n) => `«${n.title}» (спрос ${fmt(n.demand_median)}, конкурентов ${fmt(n.listings)}, вход ${n.entry})`).join('; '),
  )
  // 2) «Золотая»: высокий спрос, мало конкурентов
  const golden = [...today].filter((n) => n.demand_median > 200).sort((a, b) => a.listings - b.listings)[0]
  if (golden) facts.push(`— Низкая конкуренция при спросе: «${golden.title}» — всего ${fmt(golden.listings)} товаров, спрос ${fmt(golden.demand_median)}, чек ~${fmt(golden.price_median)} ₸`)
  // 3) Перенасыщенная (антипример)
  const crowded = [...today].sort((a, b) => b.listings - a.listings)[0]
  if (crowded) facts.push(`— Перегретая ниша (туда лучше не лезть новичку): «${crowded.title}» — ${fmt(crowded.listings)} товаров конкурируют`)
  // 4) Движение спроса день-к-дню
  if (prev.size) {
    let best = null
    for (const n of today) {
      const p = prev.get(n.code)
      if (!p) continue
      const d = n.demand_median - p.demand_median
      if (!best || d > best.d) best = { title: n.title, d, listings: n.listings }
    }
    if (best && best.d > 0) facts.push(`— Спрос растёт: «${best.title}» +${best.d} отзывов у лидеров за сутки`)
  }
  // 5) Высокий потенциал оборота
  const rich = [...today].sort((a, b) => b.potential_floor - a.potential_floor)[0]
  if (rich) facts.push(`— Денежная ниша: «${rich.title}» — оборот лидеров минимум ${fmt(Math.round(rich.potential_floor / 1e6))} млн ₸`)

  return { brief: facts.join('\n'), d0 }
}

// ── Gemini: пакет черновиков ─────────────────────────────────────────────────
const SYSTEM = `Ты — контент-стратег проекта «Табыс» — это приложение для продавцов маркетплейсов Казахстана (Kaspi, Wildberries): считает маржу, находит прибыльные ниши (живые данные Kaspi), следит за демпингом конкурентов, делает SEO-карточки и считает налоги.
Пишешь ЧЕРНОВИКИ постов на русском для Telegram-канала и LinkedIn. Тон — эксперт-практик, по-деловому, без воды, без хэштег-спама, без кликбейта. Цель контента — давать пользу селлерам, чтобы они сами тянулись к продукту (не «купите», а «вот полезное»).`

async function gemini(prompt, temp = 0.9) {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent?key=${GK}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: temp },
      }),
    },
  )
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const data = await res.json()
  return data?.candidates?.[0]?.content?.parts?.[0]?.text || ''
}

// Длинные блоки — для TG-канала и LinkedIn.
async function generateLong(brief) {
  return gemini(`Сделай 3 блока, каждый — готовый черновик поста, разделяй блоки строкой «———».

[1. ИНСАЙТ ПО ДАННЫМ]
Короткий пост на основе РЕАЛЬНЫХ цифр радара ниш ниже. Возьми 1–2 самых интересных факта, объясни, что это значит для селлера. Не выдумывай числа, бери только из данных.
Данные радара (${new Date().toLocaleDateString('ru-RU')}):
${brief}

[2. ОБРАЗОВАТЕЛЬНЫЙ ПОСТ]
Полезный пост по теме: «${topic}». Конкретно, с примером, чтобы новичок понял. Без привязки к продукту.

[3. ПРОДУКТОВЫЙ УГОЛ]
Мягкий пост, где польза переходит в ненавязчивое упоминание возможностей Табыса (одной фичи, уместной сегодня). Без «купите/подключите», по-человечески.`)
}

// Хуки для Threads — батч коротких постов на вечер (постит 2–4/день).
async function generateHooks(brief) {
  const raw = await gemini(
    `Сделай 5 коротких постов для THREADS. Аккаунт — личный, от основателя, который глубоко в теме продаж на Kaspi и Wildberries в Казахстане.

Threads любит ЖИВОЙ контент: личные мысли, инсайты, провокационные вопросы, короткие списки, неочевидные факты. НЕ вылизанную рекламу.

Правила каждого поста:
- Очень коротко: 1–4 строки. ПЕРВАЯ строка — крючок, который останавливает скролл.
- Живой голос от первого лица, как пишет реальный человек, а не бренд. Можно резко, честно, с характером, с эмоцией.
- Без хэштегов, без «подпишись/купи», без ссылок. Цель — зацепить и вызвать желание ответить в комментах или зайти в профиль.
- Большинство постов должны провоцировать ответ (вопрос, спорное утверждение).

Разные форматы — по одному на пост:
1) Провокационный вопрос селлерам.
2) Контрарное мнение или развенчание мифа о маркетплейсах.
3) Короткий список/подборка (3 пункта) — польза.
4) Личный инсайт или мини-история «я заметил, что…».
5) Неожиданный факт из реальных данных Kaspi ниже (бери только эти числа).

Данные Kaspi на сегодня:
${brief}

Раздели 5 постов строкой ровно из трёх тильд: ~~~
Без нумерации и заголовков — только тексты постов.`,
    1.0,
  )
  return raw
    .split(/\n?~~~+\n?/)
    .map((s) => s.trim())
    .filter((s) => s.length > 10)
}

// ── Отправка в Telegram ──────────────────────────────────────────────────────
async function sendOne(text) {
  if (NO_SEND || !BOT || !FOUNDER) return
  await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: FOUNDER, text, disable_web_page_preview: true }),
  }).catch((e) => console.log('  TG fail:', e.message))
}

// Длинный текст — бьём на части ≤4096 по границам блоков.
async function sendTg(text) {
  if (NO_SEND || !BOT || !FOUNDER) return
  let rest = text
  while (rest.length > 3800) {
    let cut = rest.lastIndexOf('\n———', 3800)
    if (cut < 1000) cut = rest.lastIndexOf('\n', 3800)
    if (cut < 1) cut = 3800
    await sendOne(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  await sendOne(rest)
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log('Собираю факты из радара…')
  const { brief } = await buildBrief()
  console.log(`Тема дня: ${topic}`)
  console.log('Генерирую контент (Gemini)…')
  const [long, hooks] = await Promise.all([generateLong(brief), generateHooks(brief)])
  if (!long && !hooks.length) throw new Error('Gemini вернул пусто')

  const date = new Date().toISOString().slice(0, 10)
  const header = `📅 Контент-пакет Табыс · ${new Date().toLocaleDateString('ru-RU')}\nТема дня: ${topic}\n${'═'.repeat(24)}\n\n`
  const hooksMd = hooks.map((h, i) => `${i + 1}.\n${h}`).join('\n\n———\n\n')
  const full = `${header}${long}\n\n${'═'.repeat(24)}\n🧵 ХУКИ ДЛЯ THREADS (${hooks.length})\n${'═'.repeat(24)}\n\n${hooksMd}\n`

  const outDir = join(__dirname, 'out')
  mkdirSync(outDir, { recursive: true })
  const outPath = join(outDir, `${date}.md`)
  writeFileSync(outPath, full)
  console.log(`\n${full}\n`)
  console.log(`Сохранено → ${outPath}`)

  // Длинная часть (TG-канал/LinkedIn) — одним потоком; хуки — каждый отдельным
  // сообщением, чтобы вечером копировать в один тап под Threads.
  await sendTg(header + long)
  if (!NO_SEND && hooks.length) {
    await sendOne(`🧵 Хуки для Threads на вечер (${hooks.length}) — постишь по 2–4, копируй по одному:`)
    for (const h of hooks) await sendOne(h)
  }
  console.log(NO_SEND ? '(отправка пропущена: --no-send)' : `✓ Отправлено founder'у (${FOUNDER}): пакет + ${hooks.length} хуков`)
}

main().catch((e) => {
  const offline = /ENOTFOUND|fetch failed|ETIMEDOUT|EAI_AGAIN/.test(String(e))
  console.error(offline ? `Сеть недоступна — пропуск.` : e)
  process.exit(0)
})

