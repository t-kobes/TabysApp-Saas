// Тесты чистого скоринга ниш. Запуск: npm test  (node --test, без зависимостей).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  logn,
  makeNorm,
  opportunityScore,
  difficultyScore,
  entryFromDifficulty,
  tierForIndex,
} from './scoring.mjs'

test('logn: log10(x+1), хвосты и нулевой/пустой вход', () => {
  assert.equal(logn(0), 0) // log10(1)
  assert.equal(logn(9), 1) // log10(10)
  assert.equal(logn(99), 2) // log10(100)
  // Гард `|| 0` ловит пустые значения (метрики никогда не бывают < 0).
  assert.equal(logn(undefined), 0)
  assert.equal(logn(null), 0)
})

test('makeNorm: линейная нормировка в [0,1]', () => {
  const n = makeNorm([10, 20, 30])
  assert.equal(n(10), 0)
  assert.equal(n(30), 1)
  assert.equal(n(20), 0.5)
})

test('makeNorm: вырожденная выборка (все равны / один элемент) → 0.5', () => {
  assert.equal(makeNorm([5, 5, 5])(5), 0.5)
  assert.equal(makeNorm([7])(7), 0.5) // одиночная партия (путь --probe)
})

test('opportunityScore: спрос 0.5, конкуренция 0.35, цена 0.15', () => {
  assert.equal(opportunityScore({ demand: 1, comp: 0, price: 1 }), 100)
  assert.equal(opportunityScore({ demand: 0, comp: 1, price: 0 }), 0)
  assert.equal(opportunityScore({ demand: 0.5, comp: 0.5, price: 0.5 }), 50)
  // Реалистичная ниша: высокий спрос, низкая конкуренция → высокий балл
  assert.equal(opportunityScore({ demand: 0.8, comp: 0.3, price: 0.6 }), 74)
})

test('difficultyScore: насыщенность + лидеры + концентрация + чек − приток новичков', () => {
  assert.equal(
    difficultyScore({ comp: 1, rev: 1, price: 1, concentration: 1, freshShare: 0 }),
    100,
  )
  assert.equal(
    difficultyScore({ comp: 0, rev: 0, price: 0, concentration: 0, freshShare: 1 }),
    0,
  )
})

test('difficultyScore: freshShare == null (WB) трактуется как нейтральные 0.5', () => {
  const wb = difficultyScore({ comp: 0, rev: 0, price: 0, concentration: 0, freshShare: null })
  const half = difficultyScore({ comp: 0, rev: 0, price: 0, concentration: 0, freshShare: 0.5 })
  assert.equal(wb, half)
  assert.equal(wb, 8) // round(0.15 * 0.5 * 100) = round(7.5)
})

test('entryFromDifficulty: пороги 40 и 65', () => {
  assert.equal(entryFromDifficulty(0), 'лёгкий')
  assert.equal(entryFromDifficulty(39), 'лёгкий')
  assert.equal(entryFromDifficulty(40), 'средний')
  assert.equal(entryFromDifficulty(64), 'средний')
  assert.equal(entryFromDifficulty(65), 'тяжёлый')
  assert.equal(entryFromDifficulty(100), 'тяжёлый')
})

test('tierForIndex: перцентили 20% / 80%', () => {
  assert.equal(tierForIndex(0, 10), 'hot')
  assert.equal(tierForIndex(1, 10), 'hot') // 0.1 < 0.2
  assert.equal(tierForIndex(2, 10), 'mid') // 0.2 не < 0.2
  assert.equal(tierForIndex(7, 10), 'mid') // 0.7 < 0.8
  assert.equal(tierForIndex(8, 10), 'cold') // 0.8 не < 0.8
  assert.equal(tierForIndex(9, 10), 'cold')
})
