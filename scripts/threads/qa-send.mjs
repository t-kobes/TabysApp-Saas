#!/usr/bin/env node
// QA: вставляет тестовый черновик в threads_posts и шлёт его founder'у в TG
// с кнопками апрува — БЕЗ Gemini. Тестирует флоу апрув → публикация → аналитика.
// Запуск:  node scripts/threads/qa-send.mjs ["свой текст черновика"]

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

const SB_URL  = get('SUPABASE_URL')
const SB_KEY  = get('SUPABASE_SERVICE_KEY')
const BOT     = get('TELEGRAM_BOT_TOKEN')
const FOUNDER = get('FOUNDER_TG_ID')

if (!SB_URL || !SB_KEY || !BOT || !FOUNDER) {
  console.error('❌ Нужны SUPABASE_URL, SUPABASE_SERVICE_KEY, TELEGRAM_BOT_TOKEN, FOUNDER_TG_ID')
  process.exit(1)
}

const draft = process.argv[2] ||
  '🧪 QA-тест Табыс. Это тестовый пост для проверки автопостинга — можно удалить после публикации.'

// 1) вставляем черновик
const insRes = await fetch(`${SB_URL}/rest/v1/threads_posts`, {
  method: 'POST',
  headers: {
    apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`,
    'Content-Type': 'application/json', Prefer: 'return=representation',
  },
  body: JSON.stringify({ draft_text: draft, status: 'pending' }),
})
if (!insRes.ok) { console.error('❌ Вставка не удалась:', await insRes.text()); process.exit(1) }
const id = (await insRes.json())[0].id
console.log('✅ Черновик создан, id:', id)

// 2) шлём с кнопками (callback_data → deployed bot)
const kb = { inline_keyboard: [[
  { text: '✅ Опубликовать', callback_data: `tp_ok:${id}` },
  { text: '✏️ Свой',         callback_data: `tp_edit:${id}` },
  { text: '⏭ Пропустить',    callback_data: `tp_skip:${id}` },
]] }

const sendRes = await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    chat_id: FOUNDER,
    text: `🧵 [QA] Threads черновик:\n\n${draft}`,
    reply_markup: kb,
    disable_web_page_preview: true,
  }),
})
const sent = await sendRes.json()
if (!sent.ok) { console.error('❌ Отправка в TG не удалась:', JSON.stringify(sent)); process.exit(1) }

const msgId = sent.result.message_id
await fetch(`${SB_URL}/rest/v1/threads_posts?id=eq.${id}`, {
  method: 'PATCH',
  headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
  body: JSON.stringify({ tg_message_id: msgId }),
})

console.log('✅ Отправлено в Telegram founder\'у. Проверь чат с ботом и жми кнопки.')
console.log('   Проверить статус:  node scripts/threads/qa-status.mjs')
