#!/usr/bin/env node
// Собирает метрики Threads постов: views/likes/replies за 24h и 72h.
// Запускать ежедневно (launchd или вручную).
// Нужны в .env: THREADS_ACCESS_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const envPath = resolve(process.cwd(), '.env')
const env = {}
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([^#=\s]+)\s*=\s*(.*)$/)
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
}
const get = (k) => process.env[k] ?? env[k]

const TOKEN   = get('THREADS_ACCESS_TOKEN')
const SB_URL  = get('SUPABASE_URL')
const SB_KEY  = get('SUPABASE_SERVICE_KEY')

if (!TOKEN || !SB_URL || !SB_KEY) {
  console.error('❌ Нужны THREADS_ACCESS_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY')
  process.exit(1)
}

const now = Date.now()
const H24  = 24 * 3600 * 1000
const H72  = 72 * 3600 * 1000
// Проверяем посты старше 24h но не старше 4 дней
const cutOff24  = new Date(now - H24).toISOString()
const cutOff72  = new Date(now - H72).toISOString()
const cutOffMax = new Date(now - 4 * 24 * 3600 * 1000).toISOString()

// Посты которым нужны 24h метрики (posted, нет views_24h, старше 24h)
const need24 = await fetch(
  `${SB_URL}/rest/v1/threads_posts?status=eq.posted&views_24h=is.null&posted_at=lt.${cutOff24}&posted_at=gt.${cutOffMax}&select=id,threads_post_id`,
  { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }
).then(r => r.json()).catch(() => [])

// Посты которым нужны 72h метрики (posted, нет views_72h, старше 72h)
const need72 = await fetch(
  `${SB_URL}/rest/v1/threads_posts?status=eq.posted&views_72h=is.null&posted_at=lt.${cutOff72}&posted_at=gt.${cutOffMax}&select=id,threads_post_id`,
  { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }
).then(r => r.json()).catch(() => [])

async function fetchInsights(threadsPostId) {
  const res = await fetch(
    `https://graph.threads.net/v1.0/${threadsPostId}/insights` +
    `?metric=views,likes,replies&access_token=${TOKEN}`
  )
  const data = await res.json()
  if (!data.data) return null
  const m = {}
  for (const item of data.data) m[item.name] = item.values?.[0]?.value ?? item.total_value?.value ?? 0
  return { views: m.views ?? 0, likes: m.likes ?? 0, replies: m.replies ?? 0 }
}

async function patch(id, fields) {
  await fetch(`${SB_URL}/rest/v1/threads_posts?id=eq.${id}`, {
    method: 'PATCH',
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify(fields),
  })
}

let updated = 0
for (const post of need24) {
  const ins = await fetchInsights(post.threads_post_id)
  if (!ins) continue
  await patch(post.id, { views_24h: ins.views, likes_24h: ins.likes, replies_24h: ins.replies })
  console.log(`24h [${post.threads_post_id}]: views=${ins.views} likes=${ins.likes} replies=${ins.replies}`)
  updated++
}
for (const post of need72) {
  const ins = await fetchInsights(post.threads_post_id)
  if (!ins) continue
  await patch(post.id, { views_72h: ins.views, likes_72h: ins.likes, replies_72h: ins.replies })
  console.log(`72h [${post.threads_post_id}]: views=${ins.views} likes=${ins.likes} replies=${ins.replies}`)
  updated++
}

console.log(`\nОбновлено: ${updated} постов`)
