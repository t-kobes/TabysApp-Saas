#!/usr/bin/env node
// QA-диагностика: прямой 2-шаговый постинг в Threads с ПОЛНЫМ выводом ответов.
// Показывает точную ошибку, если публикация падает.
// Запуск:  node scripts/threads/qa-publish-test.mjs ["текст"]
// Нужны в .env: THREADS_ACCESS_TOKEN, THREADS_USER_ID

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
const TOKEN = get('THREADS_ACCESS_TOKEN')
const UID   = get('THREADS_USER_ID')

if (!TOKEN || !UID) {
  console.error('❌ Нет THREADS_ACCESS_TOKEN / THREADS_USER_ID в .env')
  console.error('   Сначала: node scripts/threads/get-token.mjs')
  process.exit(1)
}

const text = process.argv[2] || '🧪 QA direct publish test — можно удалить.'
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// 0) проверим токен — кто я
console.log('— Проверка токена (/me) —')
const me = await fetch(`https://graph.threads.net/v1.0/me?fields=id,username&access_token=${TOKEN}`).then(r => r.json())
console.log(JSON.stringify(me, null, 2))

// 1) контейнер
console.log('\n— Шаг 1: создаём контейнер —')
const createRes = await fetch(`https://graph.threads.net/v1.0/${UID}/threads`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ media_type: 'TEXT', text }),
})
const created = await createRes.json()
console.log('HTTP', createRes.status, JSON.stringify(created, null, 2))
if (!created.id) { console.error('\n❌ Контейнер не создан — см. ошибку выше.'); process.exit(1) }

// 2) пауза
console.log('\n— Шаг 2: пауза 32с —')
await sleep(32000)

// 3) публикация
console.log('— Шаг 3: публикуем —')
const pubRes = await fetch(`https://graph.threads.net/v1.0/${UID}/threads_publish`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ creation_id: created.id }),
})
const published = await pubRes.json()
console.log('HTTP', pubRes.status, JSON.stringify(published, null, 2))
console.log(published.id ? '\n✅ ОПУБЛИКОВАНО. id поста: ' + published.id : '\n❌ Публикация не прошла — см. ошибку выше.')
