// Версии правил «Живого мира Lite». Версия хранится в состоянии вселенной и меняется только событием.
// Вселенные без поля rules (созданные до v3.4) живут по правилам v3.3: их журналы воспроизводятся
// без расхождений, а новое поведение включает только явный перевод владельцем (upgrade_rules).
export const RULES_V33 = 'lite-3.3';
export const RULES_V34 = 'lite-3.4';
// v3.5: живое окружение (места, фон, следы вне присутствия). Всё поведение v3.4 в ней сохраняется.
export const RULES_V35 = 'lite-3.5';
export const RULES = Object.freeze([RULES_V33, RULES_V34, RULES_V35]);
/** Правила v3.4 и новее (v3.5 включает всё поведение v3.4). */
export const isV34 = state => state?.rules === RULES_V34 || state?.rules === RULES_V35;
export const isV35 = state => state?.rules === RULES_V35;
/**
 * Версия правил для НОВЫХ вселенных без явного rules: v3.4. SOCIAL_LITE_RULES=lite-3.3 — прежняя (так прогоняется
 * регрессионный набор тестов v3.3: существующие сохранения живут по ней, пока владелец их не переведёт).
 */
export function defaultLiteRules() {
  const v = process.env.SOCIAL_LITE_RULES;
  if (v && !RULES.includes(v)) throw new Error(`SOCIAL_LITE_RULES: неизвестная версия правил ${v}`);
  return v ?? RULES_V34;
}

import {parseStart} from './calendar.js';
const HOUR = 3_600_000;
/** Абсолютный игровой момент в мс от полуночи дня начала календаря (то же, что nowMs в time.js; без циклического импорта). */
export function absMs(state) {
  const d = new Date(parseStart(state.calendar?.start ?? '2000-01-01T00:00'));
  return (d.getUTCHours() * 60 + d.getUTCMinutes()) * 60_000 + (state.clock.social_ms ?? Math.round(state.clock.social_hours * HOUR));
}
