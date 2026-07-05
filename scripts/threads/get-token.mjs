#!/usr/bin/env node
// Threads OAuth — одноразовый обмен code → long-lived token → Supabase secrets
// Запуск: node scripts/threads/get-token.mjs
// Нужны в .env: ID_THREADS, SECRET_THREADS, SUPABASE_ACCESS_TOKEN

import { createInterface } from 'node:readline'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

// Upsert ключа в локальный .env (gitignored): заменяет строку или дописывает.
function upsertEnv(path, key, value) {
  let txt = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const line = `${key}=${value}`
  const re = new RegExp(`^${key}=.*$`, 'm')
  txt = re.test(txt) ? txt.replace(re, line) : (txt.endsWith('\n') || txt === '' ? txt : txt + '\n') + line + '\n'
  writeFileSync(path, txt)
}

// --- читаем .env ---
const envPath = resolve(process.cwd(), '.env')
const env = {}
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([^#=\s]+)\s*=\s*(.*)$/)
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
}
const get = (k) => process.env[k] ?? env[k]

const APP_ID     = get('ID_THREADS')
const APP_SECRET = get('SECRET_THREADS')
const PAT        = get('SUPABASE_ACCESS_TOKEN')
const PROJECT    = get('SUPABASE_PROJECT_REF') ?? 'jhddgirrugxhmzqkpmox'
const REDIRECT   = 'https://kaspi-seller-miniapp.vercel.app'
const SCOPES     = 'threads_basic,threads_content_publish,threads_manage_insights'

if (!APP_ID || !APP_SECRET) {
  console.error('❌ ID_THREADS или SECRET_THREADS не найдены в .env')
  process.exit(1)
}

// --- шаг 1: печатаем ссылку ---
const authUrl =
  `https://threads.net/oauth/authorize` +
  `?client_id=${APP_ID}` +
  `&redirect_uri=${encodeURIComponent(REDIRECT)}` +
  `&scope=${SCOPES}` +
  `&response_type=code`

console.log('\n=== Threads OAuth ===\n')
console.log('1. Открой эту ссылку в браузере (в котором залогинен в Threads):')
console.log('\n' + authUrl + '\n')
console.log('2. Разреши доступ → тебя редиректнет на kaspi-seller-miniapp.vercel.app')
console.log('3. Скопируй ПОЛНЫЙ URL из адресной строки (там будет ?code=...)\n')

const rl = createInterface({ input: process.stdin, output: process.stdout })
const ask = (q) => new Promise((r) => rl.question(q, r))

const redirected = await ask('Вставь полный URL после редиректа: ')
rl.close()

// --- извлекаем code ---
let code
try {
  const u = new URL(redirected.trim())
  code = u.searchParams.get('code')
} catch {
  code = redirected.trim().match(/code=([^&]+)/)?.[1]
}
if (!code) {
  console.error('❌ Не удалось найти code в URL')
  process.exit(1)
}
console.log('\n✅ code получен, обмениваем...\n')

// --- шаг 2: code → short-lived token ---
const tokenRes = await fetch('https://graph.threads.net/oauth/access_token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    client_id: APP_ID,
    client_secret: APP_SECRET,
    grant_type: 'authorization_code',
    redirect_uri: REDIRECT,
    code,
  }),
})
const tokenData = await tokenRes.json()
if (!tokenData.access_token) {
  console.error('❌ Ошибка получения токена:', JSON.stringify(tokenData, null, 2))
  process.exit(1)
}
const { access_token: shortToken, user_id } = tokenData
console.log('✅ Short-lived token получен. User ID:', user_id)

// --- шаг 3: short → long-lived (60 дней) ---
const longRes = await fetch(
  `https://graph.threads.net/access_token` +
  `?grant_type=th_exchange_token` +
  `&client_secret=${APP_SECRET}` +
  `&access_token=${shortToken}`
)
const longData = await longRes.json()
if (!longData.access_token) {
  console.error('❌ Ошибка обмена на long-lived:', JSON.stringify(longData, null, 2))
  process.exit(1)
}
const { access_token: longToken, expires_in } = longData
const days = Math.round(expires_in / 86400)
console.log(`✅ Long-lived token получен (действует ~${days} дней)\n`)

// --- ВАЖНО: для постинга нужен id из /me, НЕ user_id из OAuth-ответа ---
// (OAuth отдаёт app-scoped id, который НЕ работает в /{id}/threads — known gotcha).
const meRes = await fetch(`https://graph.threads.net/v1.0/me?fields=id,username&access_token=${longToken}`)
const me = await meRes.json()
const threadsUserId = me.id || String(user_id)
console.log(`✅ Threads user id (из /me): ${threadsUserId} (@${me.username ?? '?'})`)
if (me.id && String(user_id) !== me.id) {
  console.log(`   (OAuth отдал ${user_id} — используем правильный из /me)`)
}

// --- шаг 4: сохраняем в Supabase secrets (если есть PAT) ---
if (PAT) {
  console.log('Сохраняю в Supabase secrets...')
  const secrets = [
    { name: 'THREADS_ACCESS_TOKEN', value: longToken },
    { name: 'THREADS_USER_ID',      value: threadsUserId },
  ]
  const r = await fetch(
    `https://api.supabase.com/v1/projects/${PROJECT}/secrets`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(secrets),
    }
  )
  if (r.ok) {
    console.log('✅ THREADS_ACCESS_TOKEN + THREADS_USER_ID → Supabase secrets')
  } else {
    console.warn('⚠️  Supabase secrets не сохранены:', await r.text())
    console.warn('   Сохрани токен вручную (см. ниже)')
  }
} else {
  console.warn('⚠️  SUPABASE_ACCESS_TOKEN не найден — secrets не обновлены автоматически')
}

// --- шаг 5: сохраняем локально в .env (для insights.mjs / refresh-token.mjs) ---
upsertEnv(envPath, 'THREADS_ACCESS_TOKEN', longToken)
upsertEnv(envPath, 'THREADS_USER_ID', threadsUserId)
console.log('✅ THREADS_ACCESS_TOKEN + THREADS_USER_ID → локальный .env')

// --- итог ---
console.log('\n=== Готово ===')
console.log('THREADS_USER_ID   =', user_id)
console.log('THREADS_ACCESS_TOKEN = <скрыт, сохранён в Supabase secrets + .env>')
console.log(`\nТокен истекает через ~${days} дней.`)
console.log('Обновление: node scripts/threads/refresh-token.mjs\n')
