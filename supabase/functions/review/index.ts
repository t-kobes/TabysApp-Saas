// Edge Function `review` — приём отзыва из TMA + мгновенный пинг основателю в TG.
// verify_jwt включён (default, как у `seo`) → зовётся авторизованным юзером из
// Mini App. telegram_id берём из уже проверенного JWT; пишем через service role;
// отзыв сразу уходит основателю в Telegram — живой поток фидбэка.

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const BOT_TOKEN = Deno.env.get('BOT_TOKEN')!
const FOUNDER_ID = Number(Deno.env.get('FOUNDER_TG_ID') ?? '0')

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

// telegram_id из payload JWT. Подпись уже проверена edge verify_jwt — декодируем
// payload только чтобы узнать автора (claim telegram_id кладёт tg-auth).
function tgIdFromJwt(auth: string | null): number | null {
  const m = auth?.match(/^Bearer\s+(.+)$/i)
  if (!m) return null
  const parts = m[1].split('.')
  if (parts.length < 2) return null
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(atob(b64))
    const id = Number(payload.telegram_id)
    return Number.isFinite(id) && id > 0 ? id : null
  } catch {
    return null
  }
}

interface ReviewInput {
  rating?: number
  comment?: string
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const tgId = tgIdFromJwt(req.headers.get('Authorization'))
  if (!tgId) return json({ error: 'unauthorized' }, 401)

  const body = ((await req.json().catch(() => ({}))) as ReviewInput) ?? {}
  const rating = Number(body.rating)
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return json({ error: 'rating 1-5 required' }, 400)
  }
  const comment =
    typeof body.comment === 'string' && body.comment.trim()
      ? body.comment.trim().slice(0, 1000)
      : null

  // Вставка через service role (RLS обходим, telegram_id ставим явно из токена).
  const ins = await fetch(`${SUPABASE_URL}/rest/v1/reviews`, {
    method: 'POST',
    headers: {
      apikey: SERVICE_ROLE,
      Authorization: `Bearer ${SERVICE_ROLE}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ telegram_id: tgId, rating, comment }),
  })
  if (!ins.ok) {
    console.error('[review] insert failed:', ins.status, await ins.text())
    return json({ error: 'save failed' }, 500)
  }

  // Пинг основателю (best-effort — сбой уведомления не роняет сохранение отзыва).
  if (FOUNDER_ID) {
    const stars = '⭐'.repeat(rating) + '☆'.repeat(5 - rating)
    const text = [
      '📝 Новый отзыв о Табыс',
      `${stars}  (${rating}/5)`,
      comment ? `\n«${comment}»` : '',
      `\nОт: id ${tgId}`,
    ]
      .filter(Boolean)
      .join('\n')
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: FOUNDER_ID, text }),
    }).catch(() => {})
  }

  return json({ ok: true })
})
