#!/usr/bin/env node
// QA: показывает последние записи threads_posts — статус, threads_post_id, метрики.
// Запуск:  node scripts/threads/qa-status.mjs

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
const SB_URL = get('SUPABASE_URL')
const SB_KEY = get('SUPABASE_SERVICE_KEY')

const rows = await fetch(
  `${SB_URL}/rest/v1/threads_posts?select=id,status,threads_post_id,posted_at,views_24h,likes_24h,replies_24h,views_72h,draft_text&order=created_at.desc&limit=10`,
  { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } },
).then(r => r.json())

if (!rows.length) { console.log('Записей нет.'); process.exit(0) }

for (const r of rows) {
  const short = (r.draft_text || '').slice(0, 40).replace(/\n/g, ' ')
  const metrics = r.views_24h != null ? ` | 24h: 👁${r.views_24h} ❤️${r.likes_24h} 💬${r.replies_24h}` : ''
  const m72 = r.views_72h != null ? ` | 72h: 👁${r.views_72h}` : ''
  console.log(`[${r.status.padEnd(8)}] ${short}${metrics}${m72}`)
  if (r.threads_post_id) console.log(`           threads_post_id: ${r.threads_post_id}  posted: ${r.posted_at}`)
}
