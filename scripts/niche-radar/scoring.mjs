// Чистые функции скоринга ниш — общие для Kaspi и WB радаров.
// Вынесены из *-radar.mjs, чтобы (1) не держать одну и ту же формулу в двух
// файлах (риск тихого расхождения), (2) покрыть тестами (node --test).
// Без зависимостей и I/O — только арифметика.

/** log10(x+1): сглаживает тяжёлые хвосты (отзывы/листинги/цены). x ≤ 0 → 0. */
export const logn = (x) => Math.log10((x || 0) + 1)

/**
 * Нормировщик значения в [0,1] по диапазону выборки. Вырожденный случай
 * (все значения равны, в т.ч. выборка из одного элемента) → 0.5 (нейтрально).
 */
export function makeNorm(values) {
  const mn = Math.min(...values)
  const mx = Math.max(...values)
  return (v) => (mx === mn ? 0.5 : (v - mn) / (mx - mn))
}

/**
 * Балл возможности 0..100: спрос важнее всего, низкая конкуренция — плюс,
 * высокий чек — небольшой плюс. Все входы — доли [0,1].
 */
export const opportunityScore = ({ demand, comp, price }) =>
  Math.round((0.5 * demand + 0.35 * (1 - comp) + 0.15 * price) * 100)

/**
 * Балл сложности входа 0..100: насыщенность + укоренённость лидеров +
 * концентрация + капитал (чек) − лёгкость, если новички пробиваются в топ.
 * freshShare == null (нет данных, напр. WB) → нейтральные 0.5.
 */
export const difficultyScore = ({ comp, rev, price, concentration, freshShare }) =>
  Math.round(
    (0.3 * comp +
      0.25 * rev +
      0.2 * concentration +
      0.1 * price +
      0.15 * (1 - (freshShare ?? 0.5))) *
      100,
  )

/** Метка входа по баллу сложности. */
export const entryFromDifficulty = (d) =>
  d < 40 ? 'лёгкий' : d < 65 ? 'средний' : 'тяжёлый'

/** Перцентильный бейдж: топ-20% выборки = hot, низ-20% = cold, остальное mid. */
export const tierForIndex = (i, n) => {
  const pct = i / n
  return pct < 0.2 ? 'hot' : pct < 0.8 ? 'mid' : 'cold'
}
