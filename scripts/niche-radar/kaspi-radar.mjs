#!/usr/bin/env node
// Радар ниш Kaspi — Фаза 0.6 (ниши + что популярно внутри + сложность входа + потенциал).
// Ниши берутся из РЕАЛЬНОГО дерева категорий Kaspi (1800+ листьев, у каждого —
// собственный счётчик популярности Kaspi), товары тянутся точным категорийным
// запросом q=:category:<code> (без шума текстового поиска), комиссия — живая
// из Supabase platform_rates.
//
// Запуск:  node scripts/niche-radar/kaspi-radar.mjs                  # топ-60 ниш по популярности
//          node scripts/niche-radar/kaspi-radar.mjs --top 150        # больше ниш
//          node scripts/niche-radar/kaspi-radar.mjs --root "Одежда"  # только одна ветка дерева
//          node scripts/niche-radar/kaspi-radar.mjs --detail "Молочные смеси"  # карточка ниши: топ-товары + метрики
//
// ВАЖНО: Kaspi отвечает только с казахстанского IP → скрипт живёт локально
// (Mac), НЕ на Supabase Edge. Зависимостей нет (Node 20+, глобальный fetch).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// ── CLI ───────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const argVal = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const TOP_N = Number(argVal('--top', 60));
const ROOT_FILTER = argVal('--root', null); // напр. "Одежда" — только эта ветка
const DETAIL = argVal('--detail', null); // карточка одной ниши по названию
const PUSH = argv.includes('--push'); // upsert снапшота в Supabase niche_snapshots

// ── Комиссии: корень дерева Kaspi → категория в platform_rates ────────────────
// platform_rates хранит ставки по корневым категориям TMA; дерево Kaspi шире,
// поэтому часть корней маппится на ближайшую ставку. Нет маппинга → DEFAULT_RATE.
const ROOT_TO_RATE_CATEGORY = {
  'Телефоны и гаджеты': 'Смартфоны и гаджеты',
  'Бытовая техника': 'Бытовая техника',
  'ТВ, Аудио, Видео': 'Электроника',
  'Компьютеры': 'Компьютеры и ноутбуки',
  'Мебель': 'Дом и кухня',
  'Красота, здоровье': 'Красота и здоровье',
  'Детские товары': 'Детские товары',
  'Аптека': 'Красота и здоровье',
  'Строительство, ремонт': 'Дом и кухня',
  'Спорт, туризм': 'Спорт и отдых',
  'Автотовары': 'Автотовары',
  'Украшения': 'Аксессуары',
  'Аксессуары': 'Аксессуары',
  'Одежда': 'Одежда',
  'Обувь': 'Обувь',
  'Товары для дома и дачи': 'Дом и кухня',
  'Товары для животных': 'Зоотовары',
};
const DEFAULT_RATE = 10; // %, для корней без ставки (Досуг, Подарки, Канцелярия…)

// Фолбэк, если Supabase недоступен (снимок platform_rates от 2026-06-12).
const FALLBACK_RATES = {
  'Автотовары': 5, 'Аксессуары': 12, 'Бытовая техника': 7, 'Детские товары': 8,
  'Дом и кухня': 8, 'Зоотовары': 8, 'Компьютеры и ноутбуки': 5,
  'Красота и здоровье': 10, 'Обувь': 10, 'Одежда': 12,
  'Смартфоны и гаджеты': 3, 'Спорт и отдых': 8, 'Электроника': 5,
};

// ── Утилиты ───────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stripHtml = (s) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function getJSON(url, { referer } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'ru-RU,ru;q=0.9',
          ...(referer ? { Referer: referer } : {}),
        },
      });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      clearTimeout(t);
      if (attempt === 1) throw e;
      await sleep(700);
    }
  }
}

// ── Supabase (.env в корне репо) ──────────────────────────────────────────────
function readEnv() {
  return Object.fromEntries(
    readFileSync(join(REPO_ROOT, '.env'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
  );
}

// ── Живые комиссии из Supabase (public read) ──────────────────────────────────
async function fetchRates() {
  try {
    const env = readEnv();
    if (!env.SUPABASE_URL || !env.SUPABASE_KEY) throw new Error('нет SUPABASE_URL/KEY в .env');
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/platform_rates?platform=eq.kaspi&select=category,rate`,
      { headers: { apikey: env.SUPABASE_KEY, Authorization: `Bearer ${env.SUPABASE_KEY}` } },
    );
    if (!res.ok) throw new Error(`PostgREST ${res.status}`);
    const rows = await res.json();
    if (!rows.length) throw new Error('platform_rates пуст');
    return { rates: Object.fromEntries(rows.map((r) => [r.category, Number(r.rate)])), live: true };
  } catch (e) {
    return { rates: FALLBACK_RATES, live: false, why: String(e.message || e) };
  }
}

// ── Заливка снапшота в Supabase (service role; PK = snapshot_date+code) ───────
async function pushSnapshot(rows) {
  const env = readEnv();
  // Запись требует service role (RLS пускает только чтение); anon-ключ не подойдёт.
  const key = env.SUPABASE_SERVICE_KEY;
  if (!env.SUPABASE_URL || !key) throw new Error('нет SUPABASE_URL/SUPABASE_SERVICE_KEY в .env');
  const today = new Date().toISOString().slice(0, 10);
  const payload = rows.map((r) => ({
    snapshot_date: today,
    code: r.code,
    title: r.title,
    root: r.root,
    path: r.path,
    kaspi_popularity: r.kaspiPopularity,
    listings: r.listings,
    demand_median: r.demandMedian,
    demand_max: r.demandMax,
    price_median: r.priceMedian,
    price_min: r.priceMin,
    price_max: r.priceMax,
    rating: r.rating,
    top_merchants: r.topMerchants,
    concentration: r.concentration,
    fresh_share: r.freshShare,
    potential_floor: r.potentialFloor,
    commission_pct: r.commissionPct,
    opportunity: r.opportunity,
    difficulty: r.difficulty,
    entry: r.entry,
    tier: r.tier,
    top_products: r.topProducts,
    sampled_cards: r.sampledCards,
  }));
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/niche_snapshots`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates', // повторный прогон за день = upsert
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`push: PostgREST ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return { date: today, count: payload.length };
}

// ── Дерево категорий Kaspi → листовые ниши ────────────────────────────────────
async function fetchNiches() {
  const tree = await getJSON(
    'https://kaspi.kz/yml/main-navigation/n/n/desktop-menu?depth=3&city=750000000',
    { referer: 'https://kaspi.kz/shop/' },
  );
  const leaves = [];
  (function walk(node, depth, path) {
    const title = stripHtml(node.title);
    const subs = node.subNodes ?? [];
    if (depth >= 2 && !subs.length) {
      leaves.push({
        code: node.code,
        title,
        root: path[0] ?? title, // корневая ветка (уровень 1) — ключ к комиссии
        path: path.join(' › '),
        kaspiPopularity: node.popularity ?? 0,
      });
    }
    // path не включает сам корень дерева (depth 0 — «весь каталог»)
    for (const s of subs) walk(s, depth + 1, depth === 0 ? [] : [...path, title]);
  })(tree, 0, []);
  return leaves;
}

// ── Сигналы по одной нише (pages страниц по 12 лидеров) ───────────────────────
const YEAR_MS = 365 * 864e5;

async function probeNiche(niche, pages = 1) {
  let total = 0;
  const cards = [];
  // Kaspi отдаёт максимум 2 страницы по этому эндпоинту (page>=2 → HTTP 400).
  for (let p = 0; p < Math.min(pages, 2); p++) {
    const url =
      'https://kaspi.kz/yml/product-view/pl/filters?q=' +
      encodeURIComponent(`:category:${niche.code}`) +
      `&page=${p}`;
    let data;
    try {
      data = (await getJSON(url, { referer: 'https://kaspi.kz/shop/' }))?.data ?? {};
    } catch (e) {
      if (p === 0) throw e; // первая страница обязана отвечать
      break; // дальние страницы — best-effort
    }
    total = data.total ?? total;
    cards.push(...(data.cards ?? []));
    if (!data.cards?.length || cards.length >= total) break;
    if (p < pages - 1) await sleep(300);
  }
  if (!cards.length) return { ...niche, ok: false, listings: total };

  // Страницы могут пересекаться — дедуп по SKU.
  const seen = new Set();
  const uniq = cards.filter((c) => !seen.has(c.configSku) && seen.add(c.configSku));

  const now = Date.now();
  const items = uniq.map((c) => ({
    sku: c.configSku,
    title: c.title,
    brand: c.brand,
    price: c.unitSalePrice ?? c.unitPrice ?? 0,
    reviews: c.reviewsQuantity ?? 0,
    rating: c.rating ?? 0,
    merchant: c.bestMerchant ?? null,
    isFresh: c.createdTime ? now - Date.parse(c.createdTime) <= YEAR_MS : false,
    link: c.shopLink ? `https://kaspi.kz/shop${c.shopLink}` : null,
  }));
  items.sort((a, b) => b.reviews - a.reviews);

  const reviews = items.map((i) => i.reviews);
  const prices = items.map((i) => i.price).filter(Boolean);
  const ratings = items.map((i) => i.rating).filter(Boolean);
  const totalReviews = reviews.reduce((a, b) => a + b, 0);

  return {
    ...niche,
    ok: true,
    listings: total, // всего товаров в категории = насыщенность
    demandMedian: Math.round(median(reviews)), // медиана отзывов лидеров ≈ спрос
    demandMax: Math.max(0, ...reviews),
    priceMedian: Math.round(median(prices)),
    priceMin: Math.min(...prices),
    priceMax: Math.max(...prices),
    rating: ratings.length ? +(ratings.reduce((a, b) => a + b) / ratings.length).toFixed(2) : 0,
    topMerchants: new Set(items.map((i) => i.merchant).filter(Boolean)).size,
    // Концентрация: какую долю отзывов топа держат 3 первых товара (0..1).
    concentration: totalReviews ? +(reviews.slice(0, 3).reduce((a, b) => a + b, 0) / totalReviews).toFixed(2) : 0,
    // «Свежая кровь»: доля товаров топа, созданных за последние 12 мес.
    freshShare: +(items.filter((i) => i.isFresh).length / items.length).toFixed(2),
    // Потенциал (нижняя граница): Σ отзывы×цена по лидерам. Отзывов ≤ покупок,
    // поэтому это доказуемый МИНИМУМ оборота топа за всё время, не месячный оборот.
    potentialFloor: items.reduce((a, i) => a + i.reviews * i.price, 0),
    topProducts: items.slice(0, 10),
    sampledCards: items.length,
  };
}

// ── Скоринг (относительный по партии; лог-нормализация) ───────────────────────
function score(rows, rates) {
  const ok = rows.filter((r) => r.ok && r.listings > 0);
  const logn = (x) => Math.log10((x || 0) + 1);
  const range = (xs) => {
    const min = Math.min(...xs), max = Math.max(...xs);
    return (v) => (max === min ? 0.5 : (v - min) / (max - min));
  };
  const nRev = range(ok.map((r) => logn(r.demandMedian)));
  const nPop = range(ok.map((r) => logn(r.kaspiPopularity)));
  const nComp = range(ok.map((r) => logn(r.listings)));
  const nPrice = range(ok.map((r) => logn(r.priceMedian)));

  for (const r of ok) {
    // Спрос = отзывы лидеров (продажи) + собственная популярность категории у Kaspi
    const demand = 0.7 * nRev(logn(r.demandMedian)) + 0.3 * nPop(logn(r.kaspiPopularity));
    const comp = nComp(logn(r.listings));
    const price = nPrice(logn(r.priceMedian));
    r.opportunity = Math.round((0.5 * demand + 0.35 * (1 - comp) + 0.15 * price) * 100);
    // Сложность входа: насыщенность + укоренённость лидеров + концентрация
    // + капитал на вход − лёгкость, если новички уже пробиваются в топ.
    r.difficulty = Math.round(
      (0.30 * comp +
        0.25 * nRev(logn(r.demandMedian)) +
        0.20 * r.concentration +
        0.10 * price +
        0.15 * (1 - r.freshShare)) * 100,
    );
    r.entry = r.difficulty < 40 ? 'лёгкий' : r.difficulty < 65 ? 'средний' : 'тяжёлый';
    r.commissionPct = rates[ROOT_TO_RATE_CATEGORY[r.root]] ?? DEFAULT_RATE;
    r.marginPerSale = Math.round(r.priceMedian * (1 - r.commissionPct / 100)); // до себестоимости/карго
  }
  ok.sort((a, b) => b.opportunity - a.opportunity);
  // Скор относительный → бейджи перцентильные: топ-20% партии = hot, низ-20% = cold.
  ok.forEach((r, i) => {
    const pct = i / ok.length;
    r.tier = pct < 0.2 ? 'hot' : pct < 0.8 ? 'mid' : 'cold';
  });
  return ok;
}

// ── Печать ────────────────────────────────────────────────────────────────────
const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m',
};
const badge = (tier) => (tier === 'hot' ? `${C.green}🟢` : tier === 'mid' ? `${C.yellow}🟡` : `${C.red}🔴`) + C.reset;
const entryColor = (e) =>
  (e === 'лёгкий' ? C.green : e === 'средний' ? C.yellow : C.red) + e + C.reset;
const pad = (s, n) => String(s).padEnd(n).slice(0, n);
const padL = (s, n) => String(s).padStart(n);
const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n));
const fmtMoney = (n) =>
  n >= 1e9 ? (n / 1e9).toFixed(1) + ' млрд' : n >= 1e6 ? Math.round(n / 1e6) + ' млн' : fmt(n);

function printTable(rows, ratesLive) {
  console.log(`\n${C.bold}📡 РАДАР НИШ KASPI${C.reset}  ${C.dim}(категории из дерева Kaspi · комиссии ${ratesLive ? 'live из platform_rates' : 'fallback (Supabase недоступен)'})${C.reset}\n`);
  const head =
    '  #  ' + pad('Ниша', 28) + pad('Ветка', 18) +
    padL('Спрос', 7) + padL('Конкур.', 9) + padL('Чек ₸', 8) +
    padL('Маржа*', 8) + '  ' + pad('Вход', 8) + padL('Потенц.₸', 10) + '  Opp';
  console.log(C.dim + head + C.reset);
  console.log(C.dim + '  ' + '─'.repeat(108) + C.reset);
  rows.forEach((r, i) => {
    console.log(
      ' ' + badge(r.tier) + ' ' + padL(i + 1, 2) + ' ' +
      pad(r.title, 28) + C.dim + pad(r.root, 18) + C.reset +
      padL(fmt(r.demandMedian), 7) + padL(fmt(r.listings), 9) +
      padL(fmt(r.priceMedian), 8) + padL(fmt(r.marginPerSale), 8) +
      '  ' + entryColor(r.entry) + ' '.repeat(Math.max(0, 8 - r.entry.length)) +
      padL('≥' + fmtMoney(r.potentialFloor), 9) +
      '  ' + C.bold + padL(r.opportunity, 3) + C.reset,
    );
  });
  console.log(
    `\n${C.dim}  Спрос = медиана отзывов лидеров (+поправка на popularity Kaspi).  Конкур. = всего товаров в категории.` +
    `\n  Маржа* = чек − реальная комиссия категории (до себестоимости/карго).` +
    `\n  Вход = насыщенность + сила лидеров + концентрация + капитал − новички в топе.` +
    `\n  Потенц. = НИЖНЯЯ граница оборота лидеров за всё время (отзывы ≤ покупок), не месячный оборот.` +
    `\n  Opp — относительный рейтинг по этой партии ниш: 🟢 топ-20% / 🟡 середина / 🔴 низ-20%.` +
    `\n  Детали ниши: node scripts/niche-radar/kaspi-radar.mjs --detail "<название>"${C.reset}`,
  );
}

function printDetail(r) {
  console.log(`\n${C.bold}🔍 ${r.path} › ${r.title}${C.reset}  ${C.dim}[${r.code}]${C.reset}\n`);
  const line = (label, val, note = '') =>
    console.log('  ' + pad(label, 26) + C.bold + val + C.reset + (note ? C.dim + '  ' + note + C.reset : ''));
  line('Вход:', entryColor(r.entry), `сложность ${r.difficulty}/100`);
  line('Товаров в категории:', fmt(r.listings), 'насыщенность/конкуренция');
  line('Спрос (медиана отзывов):', fmt(r.demandMedian), `у лидера ${fmt(r.demandMax)}`);
  line('Потенциал (мин. оборот):', '≥ ' + fmtMoney(r.potentialFloor) + ' ₸', `Σ отзывы×цена по топ-${r.sampledCards}; отзывов ≤ покупок`);
  line('Чек (медиана топа):', fmt(r.priceMedian) + ' ₸', `разброс ${fmt(r.priceMin)}–${fmt(r.priceMax)} ₸`);
  line('Комиссия Kaspi:', r.commissionPct + '%', `маржа с чека ≈ ${fmt(r.marginPerSale)} ₸ (до себестоимости/карго)`);
  line('Концентрация топ-3:', Math.round(r.concentration * 100) + '%', r.concentration > 0.6 ? 'топ монополизирован' : 'отзывы размазаны — лидеров можно подвинуть');
  line('Новички в топе (≤12 мес):', Math.round(r.freshShare * 100) + '%', r.freshShare >= 0.3 ? 'ниша пробиваемая' : 'топ устоявшийся');
  line('Рейтинг лидеров:', String(r.rating), r.rating < 4.7 ? '⚡ лидеры слабые — можно выиграть качеством' : 'лидеры держат качество');
  line('Продавцов в топе:', String(r.topMerchants));

  console.log(`\n  ${C.bold}Что популярно в нише (топ по отзывам):${C.reset}`);
  console.log(C.dim + '   ' + pad('Товар', 46) + padL('Цена ₸', 9) + padL('Отзывы', 8) + padL('★', 6) + '   ' + C.reset);
  for (const p of r.topProducts) {
    console.log(
      '   ' + pad(p.title, 46) + padL(fmt(p.price), 9) + padL(fmt(p.reviews), 8) + padL(p.rating || '—', 6) +
      (p.isFresh ? `  ${C.green}NEW${C.reset}` : '   '),
    );
  }
  if (r.topProducts[0]?.link) console.log(`\n${C.dim}  Лидер: ${r.topProducts[0].link}${C.reset}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────
(async () => {
  const { rates, live, why } = await fetchRates();
  if (!live) console.log(`${C.yellow}⚠ комиссии из фолбэка (${why})${C.reset}`);

  console.log(`${C.cyan}Тяну дерево категорий Kaspi…${C.reset}`);
  const allNiches = await fetchNiches();
  console.log(`  листовых ниш в дереве: ${allNiches.length}`);

  // ── Режим карточки одной ниши ──────────────────────────────────────────────
  if (DETAIL) {
    const q = DETAIL.toLowerCase();
    const matches = allNiches.filter((n) => n.title.toLowerCase().includes(q));
    if (!matches.length) {
      console.log(`${C.red}Ниша «${DETAIL}» не найдена в дереве Kaspi.${C.reset}`);
      process.exit(1);
    }
    const niche = matches.find((n) => n.title.toLowerCase() === q) ??
      matches.sort((a, b) => b.kaspiPopularity - a.kaspiPopularity)[0];
    if (matches.length > 1)
      console.log(C.dim + `  совпадений ${matches.length}, беру самую популярную: ${niche.title}` + C.reset);
    console.log(`${C.cyan}Тяну топ-24 товара ниши…${C.reset}`);
    const probed = await probeNiche(niche, 2);
    if (!probed.ok) {
      console.log(`${C.red}Категория не отдала товары.${C.reset}`);
      process.exit(1);
    }
    // Скорим в контексте топ-60 популярных ниш, чтобы вход/Opp были сопоставимы
    const ranked = score([probed], rates); // одиночная партия: нормировка вырожденная,
    // поэтому difficulty считаем честно только по абсолютным компонентам — пометим.
    printDetail(ranked[0]);
    console.log(`${C.dim}\n  ⚠ Вход/Opp в режиме --detail приблизительны (нет партии для сравнения — relative-метрики вырождаются).${C.reset}\n`);
    return;
  }

  // ── Режим таблицы ───────────────────────────────────────────────────────────
  let niches = allNiches;
  if (ROOT_FILTER) {
    niches = niches.filter((n) => n.root.toLowerCase().includes(ROOT_FILTER.toLowerCase()));
    console.log(`  фильтр по ветке «${ROOT_FILTER}»: ${niches.length}`);
  }
  niches.sort((a, b) => b.kaspiPopularity - a.kaspiPopularity);
  niches = niches.slice(0, TOP_N);

  console.log(`${C.cyan}Зондирую ${niches.length} ниш (точный категорийный запрос)…${C.reset}`);
  const rows = [];
  for (const n of niches) {
    try {
      rows.push(await probeNiche(n));
      process.stdout.write('·');
    } catch (e) {
      rows.push({ ...n, ok: false, error: String(e.message || e) });
      process.stdout.write('!');
    }
    await sleep(300); // вежливость к Kaspi
  }
  console.log('');

  const ranked = score(rows, rates);
  printTable(ranked, live);

  const failed = rows.filter((r) => !r.ok);
  if (failed.length) console.log(`\n${C.dim}  Не отдали данные (${failed.length}): ${failed.map((f) => f.title).join(', ')}${C.reset}`);

  const outPath = join(__dirname, 'last-run.json');
  writeFileSync(outPath, JSON.stringify({ ts: new Date().toISOString(), ratesLive: live, niches: ranked }, null, 2));
  console.log(`\n${C.dim}  JSON сохранён → ${outPath}${C.reset}`);

  if (PUSH) {
    const { date, count } = await pushSnapshot(ranked);
    console.log(`${C.green}  ✓ снапшот ${date} загружен в Supabase (${count} ниш)${C.reset}\n`);
  } else {
    console.log('');
  }
})().catch((e) => {
  // Сетевой сбой (Mac офлайн в момент крона) — не валим launchd крашем.
  const offline = /ENOTFOUND|fetch failed|ETIMEDOUT|EAI_AGAIN/.test(String(e));
  console.error(offline ? `Сеть недоступна (${e.message}) — пропускаю прогон.` : e);
  process.exit(0);
});
