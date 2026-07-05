#!/usr/bin/env node
// Обновление Threads long-lived токена (запускай раз в ~50 дней).
// Нужны в .env: THREADS_ACCESS_TOKEN, SUPABASE_ACCESS_TOKEN

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

function upsertEnv(path, key, value) {
  let txt = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const line = `${key}=${value}`
  const re = new RegExp(`^${key}=.*$`, 'm')
  txt = re.test(txt) ? txt.replace(re, line) : (txt.endsWith('\n') || txt === '' ? txt : txt + '\n') + line + '\n'
  writeFileSync(path, txt)
}

const envPath = resolve(process.cwd(), '.env')
const env = {}
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^([^#=\s]+)\s*=\s*(.*)$/)
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
}
const get = (k) => process.env[k] ?? env[k]

const ACCESS_TOKEN = get('THREADS_ACCESS_TOKEN')
const PAT          = get('SUPABASE_ACCESS_TOKEN')
const PROJECT      = get('SUPABASE_PROJECT_REF') ?? 'jhddgirrugxhmzqkpmox'

if (!ACCESS_TOKEN) { console.error('❌ THREADS_ACCESS_TOKEN не найден в .env'); process.exit(1) }

const res = await fetch(
  `https://graph.threads.net/refresh_access_token` +
  `?grant_type=th_refresh_token&access_token=${ACCESS_TOKEN}`
)
const data = await res.json()
if (!data.access_token) {
  console.error('❌ Ошибка обновления:', JSON.stringify(data, null, 2))
  process.exit(1)
}
const days = Math.round(data.expires_in / 86400)
console.log(`✅ Новый токен получен (действует ~${days} дней)`)

if (PAT) {
  const r = await fetch(`https://api.supabase.com/v1/projects/${PROJECT}/secrets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ name: 'THREADS_ACCESS_TOKEN', value: data.access_token }]),
  })
  console.log(r.ok ? '✅ Supabase secret обновлён' : `⚠️  Supabase: ${await r.text()}`)
} else {
  console.warn('⚠️  SUPABASE_ACCESS_TOKEN не найден — обнови secret вручную')
  console.log('Новый токен:', data.access_token)
}

// Локальный .env тоже обновляем — иначе следующий refresh пойдёт от протухшего.
upsertEnv(envPath, 'THREADS_ACCESS_TOKEN', data.access_token)
console.log('✅ Локальный .env обновлён')

console.log(`\nСледующее обновление: через ~${days - 10} дней`)
