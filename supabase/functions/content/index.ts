// Edge Function `content` — ежедневный контент-пакет для founder'а.
// Живёт в облаке (не на Mac!) → стреляет точно по pg_cron, без зависимости от
// твоей машины. Это «единственная точка выхода» в аутрич, поэтому: ретраи на
// каждый сетевой вызов + страж content_log (два cron-вызова шлют ≤1 пакет/день).
//
// Читает niche_snapshots (реальные данные радара) → Gemini делает длинные блоки
// (TG-канал/LinkedIn) + 5 коротких хуков для Threads → шлёт founder'у в Telegram
// (хуки — каждый отдельным сообщением). Защита вызова — заголовок x-content-secret.

const SECRET = Deno.env.get('CONTENT_CRON_SECRET')!
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const GK = Deno.env.get('GEMINI_API_KEY')!
const BOT = Deno.env.get('BOT_TOKEN')!
const FOUNDER = Deno.env.get('FOUNDER_TG_ID')!

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const fmt = (n: number) => Number(n).toLocaleString('ru-RU')
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } })

// Ретрай для любого сетевого вызова — транзиентные сбои (429/500/таймаут) не валят рассылку.
async function retry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown
  for (let i = 0; i < tries; i++) {
    try {
      return await fn()
    } catch (e) {
      last = e
      await sleep(1500 * (i + 1))
    }
  }
  throw last
}

async function sb(path: string, init: RequestInit = {}): Promise<any> {
  return retry(async () => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      headers: {
        apikey: SERVICE_ROLE,
        Authorization: `Bearer ${SERVICE_ROLE}`,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    })
    if (!res.ok) throw new Error(`${path} → ${res.status}`)
    return res.status === 204 ? null : res.json()
  })
}

// ── Ротация тем (день года → тема) ───────────────────────────────────────────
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
  'как работать с поставщиками из Китая: проверка и предоплата',
  'контент карточки: фото и инфографика, которые поднимают конверсию',
  'как читать спрос на маркетплейсе без доступа к чужой аналитике',
  'кассовый разрыв у селлера: почему прибыль есть, а денег нет',
  'акции и рассрочка Kaspi: как они влияют на твою маржу',
  'мифы о маркетплейсах, в которые верят новички',
  'как посчитать, сколько реально зарабатывает товар по числу отзывов',
]

// Ниши, которые не используем в контенте (не «лицо» продукта / деликатные).
const BLOCKED_CODES = new Set<string>(['Milk formula'])
const BLOCKED_ROOTS = new Set<string>(['Товары для взрослых'])

// ── Реальные факты из радара ─────────────────────────────────────────────────
async function buildBrief(): Promise<string> {
  // Контент привязан к Kaspi (основной рынок); WB-данные сюда не подмешиваем.
  const dates = await sb('niche_snapshots?select=snapshot_date&platform=eq.kaspi&order=snapshot_date.desc&limit=400')
  const uniq = [...new Set(dates.map((r: any) => r.snapshot_date))].sort().reverse()
  const [d0, d1] = uniq as string[]
  if (!d0) return 'Данных радара пока нет.'
  const cols = 'code,title,root,demand_median,listings,price_median,potential_floor,entry'
  const raw = await sb(`niche_snapshots?select=${cols}&platform=eq.kaspi&snapshot_date=eq.${d0}&order=opportunity.desc`)
  const today = raw.filter((n: any) => !BLOCKED_CODES.has(n.code) && !BLOCKED_ROOTS.has(n.root))
  const prevRows = d1 ? await sb(`niche_snapshots?select=code,demand_median&platform=eq.kaspi&snapshot_date=eq.${d1}`) : []
  const prev = new Map(prevRows.map((r: any) => [r.code, r.demand_median]))

  const f: string[] = []
  f.push('— Топ перспективных ниш: ' + today.slice(0, 3).map((n: any) => `«${n.title}» (спрос ${fmt(n.demand_median)}, конкурентов ${fmt(n.listings)}, вход ${n.entry})`).join('; '))
  const golden = [...today].filter((n: any) => n.demand_median > 200).sort((a: any, b: any) => a.listings - b.listings)[0]
  if (golden) f.push(`— Низкая конкуренция при спросе: «${golden.title}» — всего ${fmt(golden.listings)} товаров, спрос ${fmt(golden.demand_median)}, чек ~${fmt(golden.price_median)} ₸`)
  const crowded = [...today].sort((a: any, b: any) => b.listings - a.listings)[0]
  if (crowded) f.push(`— Перегретая ниша: «${crowded.title}» — ${fmt(crowded.listings)} товаров конкурируют`)
  if (prev.size) {
    let best: any = null
    for (const n of today) {
      const p = prev.get(n.code)
      if (p == null) continue
      const d = n.demand_median - p
      if (!best || d > best.d) best = { title: n.title, d }
    }
    if (best && best.d > 0) f.push(`— Спрос растёт: «${best.title}» +${best.d} отзывов у лидеров за сутки`)
  }
  const rich = [...today].sort((a: any, b: any) => b.potential_floor - a.potential_floor)[0]
  if (rich) f.push(`— Денежная ниша: «${rich.title}» — оборот лидеров минимум ${fmt(Math.round(rich.potential_floor / 1e6))} млн ₸`)
  return f.join('\n')
}

// ── Gemini ───────────────────────────────────────────────────────────────────
const SYSTEM = `Ты — контент-стратег проекта «Табыс» — приложение для продавцов маркетплейсов Казахстана (Kaspi, Wildberries): считает маржу, находит прибыльные ниши (живые данные Kaspi), следит за демпингом конкурентов, делает SEO-карточки и считает налоги.
Пишешь ЧЕРНОВИКИ постов на русском. Тон — эксперт-практик, по-деловому, без воды, без хэштег-спама, без кликбейта. Цель — давать пользу селлерам, чтобы они сами тянулись к продукту.`

async function gemini(prompt: string, temp = 0.9): Promise<string> {
  return retry(async () => {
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
    if (!res.ok) throw new Error(`Gemini ${res.status}`)
    const data = await res.json()
    const t = data?.candidates?.[0]?.content?.parts?.[0]?.text
    if (!t) throw new Error('Gemini пусто')
    return t as string
  })
}

const dayOfYear = () => Math.floor((Date.now() - Date.parse(new Date().getFullYear() + '-01-01')) / 864e5)

function generateLong(brief: string, topic: string) {
  return gemini(`Сделай 3 блока, каждый — готовый черновик поста, разделяй блоки строкой «———».

[1. ИНСАЙТ ПО ДАННЫМ]
Короткий пост на основе РЕАЛЬНЫХ цифр радара ниш ниже. Возьми 1–2 факта, объясни, что это значит для селлера. Не выдумывай числа.
Данные радара:
${brief}

[2. ОБРАЗОВАТЕЛЬНЫЙ ПОСТ]
Полезный пост по теме: «${topic}». Конкретно, с примером. Без привязки к продукту.

[3. ПРОДУКТОВЫЙ УГОЛ]
Мягкий пост, где польза переходит в ненавязчивое упоминание одной фичи Табыса, уместной сегодня. Без «купите», по-человечески.`)
}

async function generateHooks(brief: string): Promise<string[]> {
  const raw = await gemini(
    `Сделай 5 коротких постов для THREADS. Аккаунт — личный, от основателя, который глубоко в теме продаж на Kaspi и Wildberries в Казахстане.
Threads любит ЖИВОЙ контент: личные мысли, инсайты, провокационные вопросы, списки, неожиданные факты. НЕ вылизанную рекламу.
Правила каждого поста:
- Очень коротко: 1–4 строки. ПЕРВАЯ строка — крючок, останавливающий скролл.
- Живой голос от первого лица, как реальный человек, с характером и эмоцией.
- Без хэштегов, без «подпишись/купи», без ссылок. Цель — зацепить и вызвать ответ в комментах.
Форматы (по одному на пост): 1) провокационный вопрос; 2) контрарное мнение/миф; 3) короткий список из 3 пунктов; 4) личный инсайт «я заметил, что…»; 5) неожиданный факт из данных Kaspi ниже (только эти числа).
Данные Kaspi:
${brief}
Раздели 5 постов строкой ровно из трёх тильд: ~~~  Без нумерации и заголовков.`,
    1.0,
  )
  return raw.split(/\n?~~~+\n?/).map((s) => s.trim()).filter((s) => s.length > 10)
}

// ── Telegram ─────────────────────────────────────────────────────────────────
async function sendOne(text: string) {
  await retry(async () => {
    const res = await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: FOUNDER, text, disable_web_page_preview: true }),
    })
    if (!res.ok) throw new Error(`TG ${res.status}`)
  })
}

async function sendHookWithApproval(hook: string): Promise<void> {
  // Сохраняем черновик в БД → получаем ID → шлём с кнопками.
  const rows = await sb('threads_posts', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ draft_text: hook, status: 'pending' }),
  })
  const id: string = rows[0].id

  const kb = {
    inline_keyboard: [[
      { text: '✅ Опубликовать', callback_data: `tp_ok:${id}` },
      { text: '✏️ Свой', callback_data: `tp_edit:${id}` },
      { text: '⏭ Пропустить', callback_data: `tp_skip:${id}` },
    ]],
  }
  await retry(async () => {
    const res = await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: FOUNDER,
        text: `🧵 Threads черновик:\n\n${hook}`,
        reply_markup: kb,
        disable_web_page_preview: true,
      }),
    })
    if (!res.ok) throw new Error(`TG ${res.status}`)
    const data = await res.json()
    // Сохраняем tg_message_id для потенциального редактирования.
    const msgId: number | undefined = data?.result?.message_id
    if (msgId) {
      await sb(`threads_posts?id=eq.${id}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify({ tg_message_id: msgId }),
      }).catch(() => {})
    }
  })
}

async function sendLong(text: string) {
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

// ── Handler ──────────────────────────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  if (req.headers.get('x-content-secret') !== SECRET) return new Response('forbidden', { status: 401 })

  const url = new URL(req.url)
  const dry = url.searchParams.get('dry') === '1'
  const force = url.searchParams.get('force') === '1'
  const today = new Date().toISOString().slice(0, 10)

  // Страж: за сегодня уже отправляли — выходим (если не force).
  if (!force && !dry) {
    const seen = await sb(`content_log?select=sent_date&sent_date=eq.${today}&limit=1`).catch(() => [])
    if (seen?.length) return json({ skipped: 'already_sent', date: today })
  }

  try {
    const brief = await buildBrief()
    const topic = TOPICS[dayOfYear() % TOPICS.length]
    const [long, hooks] = await Promise.all([generateLong(brief, topic), generateHooks(brief)])

    if (dry) return json({ dry: true, topic, hooks: hooks.length, longChars: long.length, hooksPreview: hooks })

    const header = `📅 Контент-пакет Табыс · ${new Date().toLocaleDateString('ru-RU')}\nТема дня: ${topic}\n${'═'.repeat(24)}\n\n`
    await sendLong(header + long)
    if (hooks.length) {
      await sendOne(`🧵 ${hooks.length} черновиков для Threads — апруви каждый:`)
      for (const h of hooks) await sendHookWithApproval(h)
    }

    await sb('content_log', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ sent_date: today, hooks: hooks.length }),
    }).catch(() => {})

    return json({ sent: true, date: today, hooks: hooks.length })
  } catch (e) {
    // Не логируем день при ошибке → следующий cron-вызов повторит.
    return json({ error: String((e as Error)?.message || e) }, 500)
  }
})
