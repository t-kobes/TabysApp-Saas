// Edge Function `bot` — Telegram webhook бота-консьержа Табыс.
//
// Бот НЕ считает — весь функционал в TMA, он только заводит туда.
//   /start          → что уже работает + вопрос «боль?» + кнопки + «Открыть Табыс»
//   нажатие кнопки  → точечный ответ по боли + web_app «Открыть Табыс»
//   любое сообщение → короткая консультация (Gemini), всегда возврат в TMA
//
// Telegram'у отвечаем 200 СРАЗУ (иначе ретраит → дубли), работу доделываем
// в фоне через EdgeRuntime.waitUntil. Gemini грузится лениво (динамический
// import) — /start и кнопки не платят за холодный старт SDK.

const BOT_TOKEN = Deno.env.get('BOT_TOKEN')!
const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY')!
const WEBHOOK_SECRET = Deno.env.get('BOT_WEBHOOK_SECRET')!
const TMA_URL = Deno.env.get('TMA_URL') ?? 'https://kaspi-seller-miniapp.vercel.app'
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const FOUNDER_ID = Number(Deno.env.get('FOUNDER_TG_ID') ?? '0')
const THREADS_TOKEN = Deno.env.get('THREADS_ACCESS_TOKEN')!
const THREADS_USER_ID = Deno.env.get('THREADS_USER_ID')!

const API = `https://api.telegram.org/bot${BOT_TOKEN}`

const OPEN_APP_ROW = [{ text: '🚀 Открыть Табыс', web_app: { url: TMA_URL } }]
const OPEN_APP = { inline_keyboard: [OPEN_APP_ROW] }

// ════════════════ PRODUCT_STATE — единое место правды о продукте ═══════════════
// Закончили фичу → обновляем ТОЛЬКО этот блок → supabase functions deploy bot.
// Из него собираются: интро /start и system-промпт Gemini (бот всегда в курсе).
const FEATURES = [
  '🏪 Кабинет продавца — привяжи свой магазин Kaspi по ссылке, и все товары сами встанут под демпинг-радар',
  '📊 Маржа + сравнение Kaspi·WB: реальные комиссии, налоги → чистыми, рассрочка Kaspi, выкуп и хранение WB',
  '📡 Радар ниш — где спрос и мало конкурентов (Kaspi и Wildberries, живые данные)',
  '📉 Демпинг-радар — алерт сюда, если конкурент сбил цену (Kaspi и Wildberries)',
  '✍️ SEO-карточки на двух языках (рус + каз)',
  '💱 Валютный калькулятор с живым курсом НБ РК',
  '🧾 Налоговый: упрощёнка vs ОУР для ИП, ставки 2026',
  '🕘 История расчётов — в профиле по аватарке',
]
const FEATURES_PLAIN = FEATURES.map((f) => f.replace(/^\S+\s/, '')).join('; ')
// ═══════════════════════════════════════════════════════════════════════════════

// Старт: квалификация по боли + быстрый вход в приложение.
const START_KB = {
  inline_keyboard: [
    [{ text: '📉 Конкуренты сбивают цену', callback_data: 'pain_demping' }],
    [{ text: '📊 Не знаю реальную маржу', callback_data: 'pain_margin' }],
    [{ text: '⚖️ Где выгоднее — Kaspi или WB', callback_data: 'pain_compare' }],
    [{ text: '📝 Карточки плохо находят', callback_data: 'pain_seo' }],
    [{ text: '🔍 Ищу нишу для старта', callback_data: 'pain_niche' }],
    OPEN_APP_ROW,
  ],
}

// Точечный ответ на боль → всегда возврат в приложение. Отражает живые фичи.
const PAIN_REPLY: Record<string, string> = {
  pain_margin:
    'Калькулятор маржи уже работает 💰\nВбей закуп, цену, категорию и вес — за 30 секунд увидишь прибыль и ROI на Kaspi и WB сразу + где выгоднее. Есть точный расчёт: налоги, рассрочка Kaspi, выкуп WB. Открывай 👇',
  pain_compare:
    'Сравнение Kaspi vs WB — наша главная фишка ⚖️\nОдин товар, обе площадки рядом, сразу видно где прибыль выше. На реальных комиссиях. Открой и сравни 👇',
  pain_seo:
    'SEO-генератор уже работает ✍️\nДвуязычные описания (рус + каз), ключевые слова и советы по оформлению карточки — за пару секунд. Открой 👇',
  pain_demping:
    'Это к Кабинету продавца 🏪\nПривяжи свой магазин Kaspi по ссылке — 30 секунд, и ВСЕ твои товары сами встанут под демпинг-радар. Конкурент собьёт цену — сразу пришлю алерт прямо сюда. Отдельные товары (и WB) можно добавить руками. Открывай 👇',
  pain_niche:
    'Радар ниш уже работает 📡\nЖивые данные Kaspi и WB: где есть спрос, мало конкурентов и какой вход — лёгкий или тяжёлый. Внутри ниши — топ-товары и потенциал оборота. Обновляется ежедневно. Открывай 👇',
}

// Сравнение секрета вебхука за постоянное время (timing side-channel).
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

async function tg(method: string, payload: unknown): Promise<void> {
  await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

function sendMessage(
  chatId: number,
  text: string,
  replyMarkup?: unknown,
): Promise<void> {
  return tg('sendMessage', { chat_id: chatId, text, reply_markup: replyMarkup })
}

const SYSTEM = `Ты — Табыс, дружелюбный ассистент продавца маркетплейсов Казахстана (Kaspi, Wildberries).
В приложении Табыс УЖЕ работают бесплатно: ${FEATURES_PLAIN}.
Отвечай коротко: 2–4 предложения, по-деловому и тепло, дай одну конкретную полезную мысль.
НЕ выдумывай точные числа, комиссии и курсы — для этого есть калькуляторы и радар ниш.
В конце всегда мягко направь в приложение Табыс (кнопка ниже). Отвечай на языке пользователя.`

const FALLBACK =
  'Помогу с маржой, выбором площадки, закупом и SEO. Всё это уже в приложении Табыс 👇'

// Gemini грузится лениво — только когда реально нужна консультация.
async function consult(userText: string): Promise<string> {
  try {
    const { GoogleGenerativeAI } = await import('@google/generative-ai')
    const model = new GoogleGenerativeAI(GEMINI_API_KEY).getGenerativeModel({
      model: 'gemini-3.5-flash',
      systemInstruction: SYSTEM,
    })
    const r = await model.generateContent(userText)
    return r.response.text() || FALLBACK
  } catch {
    return FALLBACK
  }
}

function intro(name: string): string {
  return [
    `Привет, ${name}! 👋`,
    '',
    'Табыс — приложение для продавцов Kaspi и WB. Уже бесплатно работает:',
    ...FEATURES,
    '',
    'Открывай ниже 👇 А чтобы подсказать точнее — что сейчас главная боль?',
  ].join('\n')
}

// ════════════════ THREADS POSTING ════════════════════════════════════════════

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function sbPatch(path: string, body: unknown): Promise<void> {
  await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: 'PATCH',
    headers: {
      apikey: SERVICE_ROLE,
      Authorization: `Bearer ${SERVICE_ROLE}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(body),
  }).catch(() => {})
}

async function sbGet(path: string): Promise<any[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_ROLE, Authorization: `Bearer ${SERVICE_ROLE}` },
  })
  return res.ok ? res.json() : []
}

// ════════════════ АТРИБУЦИЯ / БАЗА ЧАТОВ ════════════════════════════════════

// Каждое сообщение фиксирует чат в bot_chats (база для рассылок), а payload
// из deep-link /start <source> — источник трафика. Первое касание побеждает:
// ignore-duplicates не перезаписывает source повторными /start (иначе платная
// закупка украла бы органику и наоборот). last_seen обновляем всегда.
async function touchChat(
  tgId: number,
  username: string | undefined,
  firstName: string | undefined,
  source: string | null,
): Promise<void> {
  if (!tgId) return
  await fetch(`${SUPABASE_URL}/rest/v1/bot_chats`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_ROLE,
      Authorization: `Bearer ${SERVICE_ROLE}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates,return=minimal',
    },
    body: JSON.stringify({
      tg_id: tgId,
      username: username ?? null,
      first_name: firstName ?? null,
      source,
    }),
  }).catch(() => {})
  await sbPatch(`bot_chats?tg_id=eq.${tgId}`, {
    last_seen: new Date().toISOString(),
    username: username ?? null,
    first_name: firstName ?? null,
  })
}

const THREADS_MAX = 500 // лимит символов поста Threads

// Перевод ошибки Graph API в человекочитаемую причину (для основателя в TG).
// Чтобы сообщение не врало: «токен» ≠ «лимит» ≠ «блок приложения в Meta».
function threadsReason(resp: any): string {
  const e = resp?.error ?? {}
  const code = e.code
  const msg: string = e.message ?? 'неизвестная ошибка'
  if (code === 190) return 'токен Threads истёк/невалиден — обнови: node scripts/threads/refresh-token.mjs'
  if (code === 200 || msg === 'API access blocked.')
    return 'доступ приложения к Threads заблокирован в Meta — проверь дашборд (Live-режим / роли / верификация)'
  if ([4, 17, 32, 613].includes(code)) return 'лимит запросов/постов Threads — попробуй позже'
  return `${msg} (code ${code ?? '?'})`
}

// Публикация в Threads (2 шага + пауза ≥30с).
// Возвращает null при успехе, иначе — причину для показа основателю.
async function publishToThreads(postId: string, text: string): Promise<string | null> {
  const body = text.slice(0, THREADS_MAX)

  // Step 1: контейнер
  const createRes = await fetch(`https://graph.threads.net/v1.0/${THREADS_USER_ID}/threads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${THREADS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ media_type: 'TEXT', text: body }),
  })
  const created = await createRes.json().catch(() => ({}))
  if (!created.id) {
    console.error('[threads] контейнер не создан:', createRes.status, JSON.stringify(created))
    await sbPatch(`threads_posts?id=eq.${postId}`, { status: 'failed' })
    return threadsReason(created)
  }

  // Step 2: пауза (требование Threads — контейнер должен «осесть»)
  await sleep(32000)

  // Step 3: публикация
  const pubRes = await fetch(`https://graph.threads.net/v1.0/${THREADS_USER_ID}/threads_publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${THREADS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ creation_id: created.id }),
  })
  const published = await pubRes.json().catch(() => ({}))
  if (published.id) {
    await sbPatch(`threads_posts?id=eq.${postId}`, {
      status: 'posted',
      threads_post_id: published.id,
      posted_at: new Date().toISOString(),
    })
    return null
  }
  console.error('[threads] публикация не прошла:', pubRes.status, JSON.stringify(published))
  await sbPatch(`threads_posts?id=eq.${postId}`, { status: 'failed' })
  return threadsReason(published)
}

// Снять кнопки с сообщения апрува (защита от двойного клика + чистый UX).
function stripButtons(chatId: number, messageId: number): Promise<void> {
  return tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } })
}

async function handleThreadsApproval(
  chatId: number,
  messageId: number,
  callbackId: string,
  action: string,
  postId: string,
): Promise<void> {
  await tg('answerCallbackQuery', { callback_query_id: callbackId })

  if (action === 'tp_skip') {
    await sbPatch(`threads_posts?id=eq.${postId}`, { status: 'skipped' })
    await stripButtons(chatId, messageId)
    await sendMessage(chatId, '⏭ Пропущено')
    return
  }

  if (action === 'tp_edit') {
    // Гасим любые прежние «editing» — активным остаётся только этот пост.
    await sbPatch(`threads_posts?status=eq.editing`, { status: 'pending', editing_at: null })
    await sbPatch(`threads_posts?id=eq.${postId}`, { status: 'editing', editing_at: new Date().toISOString() })
    await stripButtons(chatId, messageId)
    await sendMessage(chatId, '✏️ Пришли свой вариант текста следующим сообщением — опубликую его в Threads')
    return
  }

  if (action === 'tp_ok') {
    const rows = await sbGet(`threads_posts?id=eq.${postId}&select=draft_text,status`)
    const row = rows[0]
    if (!row?.draft_text) { await sendMessage(chatId, '❌ Черновик не найден'); return }
    if (row.status === 'posted') { await sendMessage(chatId, 'Уже опубликован ранее'); return }
    await stripButtons(chatId, messageId) // сразу снимаем кнопки → нельзя кликнуть дважды
    await sendMessage(chatId, '⏳ Публикую в Threads (~35 сек)...')
    const err = await publishToThreads(postId, row.draft_text)
    await sendMessage(chatId, err ? `❌ Не удалось опубликовать: ${err}` : '✅ Опубликовано в Threads!')
  }
}

// ═════════════════════════════════════════════════════════════════════════════

// Сегментация: какую боль выбрал селлер → interest (PK гасит повторы; 409 = ок).
function savePain(telegramId: number | undefined, pain: string): void {
  if (!telegramId) return
  fetch(`${SUPABASE_URL}/rest/v1/interest`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_ROLE,
      Authorization: `Bearer ${SERVICE_ROLE}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ telegram_id: telegramId, service_id: pain }),
  }).catch(() => {}) // best-effort: сегментация не должна ломать ответ
}

// Обработка апдейта (в фоне, после ACK Telegram).
async function processUpdate(update: Record<string, any>): Promise<void> {
  const cq = update.callback_query
  if (cq) {
    const chatId: number | undefined = cq.message?.chat?.id
    const data: string = cq.data ?? ''

    // Threads approval кнопки
    const tpMatch = data.match(/^(tp_ok|tp_edit|tp_skip):(.+)$/)
    if (tpMatch && chatId) {
      const messageId: number = cq.message?.message_id ?? 0
      await handleThreadsApproval(chatId, messageId, cq.id, tpMatch[1], tpMatch[2])
      return
    }

    await tg('answerCallbackQuery', { callback_query_id: cq.id })
    const reply = PAIN_REPLY[data]
    if (chatId && reply) {
      savePain(cq.from?.id, data)
      await sendMessage(chatId, reply, OPEN_APP)
    }
    return
  }

  const msg = update.message ?? update.edited_message
  const text: string | undefined = msg?.text
  if (msg && text) {
    const chatId = msg.chat.id
    const fromId: number = msg.from?.id ?? 0
    const name = msg.from?.first_name ?? 'продавец'

    // Основатель прислал кастомный текст для Threads — ТОЛЬКО если недавно (≤30 мин)
    // нажал «Свой». Окно защищает: иначе любое обычное сообщение улетело бы в Threads.
    if (fromId === FOUNDER_ID && !text.trim().startsWith('/')) {
      const cutoff = new Date(Date.now() - 30 * 60_000).toISOString()
      const editing = await sbGet(
        `threads_posts?status=eq.editing&editing_at=gte.${cutoff}&order=editing_at.desc&limit=1`,
      )
      if (editing.length) {
        const post = editing[0]
        // Сразу выводим из editing → повторное сообщение уже не опубликуется.
        await sbPatch(`threads_posts?id=eq.${post.id}`, { status: 'pending', editing_at: null })
        await sendMessage(chatId, '⏳ Публикую в Threads (~35 сек)...')
        const err = await publishToThreads(post.id, text.trim())
        await sendMessage(chatId, err ? `❌ Не удалось опубликовать: ${err}` : '✅ Опубликовано в Threads!')
        return
      }
    }

    // Атрибуция: /start promo_xxx из рекламной ссылки → source (первое касание).
    // Формат payload ограничен [\w-] — мусор из подделанных ссылок не пролезает.
    const source = text.trim().match(/^\/start\s+([\w-]{1,64})$/)?.[1] ?? null
    await touchChat(fromId, msg.from?.username, name, source)

    if (text.trim().startsWith('/start')) {
      await sendMessage(chatId, intro(name), START_KB)
    } else {
      await sendMessage(chatId, await consult(text), OPEN_APP)
    }
  }
}

// Дедуп: пытаемся застолбить update_id. 201 — новый (обрабатываем),
// 409 (конфликт PK) — дубликат, пропускаем. Ошибка → не теряем апдейт.
async function claimUpdate(updateId: number): Promise<boolean> {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/processed_updates`, {
      method: 'POST',
      headers: {
        apikey: SERVICE_ROLE,
        Authorization: `Bearer ${SERVICE_ROLE}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({ update_id: updateId }),
    })
    return res.status !== 409
  } catch {
    return true
  }
}

Deno.serve(async (req: Request) => {
  if (!safeEqual(req.headers.get('x-telegram-bot-api-secret-token') ?? '', WEBHOOK_SECRET)) {
    return new Response('forbidden', { status: 401 })
  }

  let update: Record<string, any>
  try {
    update = await req.json()
  } catch {
    return new Response('ok')
  }

  // Дубликат доставки → молча подтверждаем и выходим.
  if (typeof update.update_id === 'number') {
    const isNew = await claimUpdate(update.update_id)
    if (!isNew) return new Response('ok')
  }

  // ACK Telegram СРАЗУ, работу — в фон.
  const work = processUpdate(update).catch(() => {})
  ;(globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } })
    .EdgeRuntime?.waitUntil?.(work)

  return new Response('ok')
})
