// Общие утилиты Social Engine. Без внешних зависимостей.
import {createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

/**
 * Ошибка движка. technical=true означает сбой инфраструктуры или конкуренцию
 * записи: такие ошибки никогда не засчитываются игроку и не попадают в журнал
 * нарушений правил.
 */
export class EngineError extends Error {
  constructor(code, message, {technical = false, retryable = false, details} = {}) {
    super(message);
    this.code = code;
    this.technical = technical;
    this.retryable = retryable;
    this.details = details;
  }
  toJSON() {
    return {code: this.code, message: this.message, technical: this.technical,
      retryable: this.retryable, counts_against_player: false,
      ...(this.details === undefined ? {} : {details: this.details})};
  }
}
export const fail = (code, message, opts) => { throw new EngineError(code, message, opts); };

export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, canonical(value[k])]));
  }
  return value;
}
export const canonicalJson = value => JSON.stringify(canonical(value));
/** Точное структурное равенство без сериализации. true означает и равенство canonicalJson; false ничего не утверждает. */
export function sameShape(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.hasOwn(b, k) || !sameShape(a[k], b[k])) return false;
  return true;
}
/** Копия простых данных состояния (объекты, массивы, числа, строки): то же, что structuredClone, но быстрее. */
export function copyPlain(v) {
  if (!v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(copyPlain);
  const out = {};
  for (const k of Object.keys(v)) out[k] = copyPlain(v[k]);
  return out;
}
export const sameJson = (a, b) => sameShape(a, b) || canonicalJson(a) === canonicalJson(b);
export const sha256 = text => createHash('sha256').update(text).digest('hex');
export const hashOf = value => sha256(canonicalJson(value));
export const hmac = (key, text) => createHmac('sha256', key).update(text).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}
/** Всё, что покидает движок, — отдельная замороженная копия, а не ссылка на внутреннее состояние. */
export const detached = value => deepFreeze(structuredClone(value));

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const round = (v, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;

/** Детерминированный генератор на основе секретного зерна: мастер не может предсказать или перебросить его. */
export function seededRandom(seed) {
  let counter = 0;
  return () => {
    const h = sha256(seed + ':' + counter++);
    return parseInt(h.slice(0, 13), 16) / 2 ** 52;
  };
}

const QUOTES = /[«»“”„‟"'‘’‚‛]/g;
const DASHES = /[‐‑‒–—―]/g;
/** Нормализация для сравнения цитат: кавычки, тире, ё/е, пробелы, регистр не влияют. */
export function normalizeText(text) {
  return String(text).normalize('NFC').replace(QUOTES, '"').replace(DASHES, '-')
    .replace(/ё/g, 'е').replace(/Ё/g, 'Е').replace(/\s+/g, ' ').trim().toLowerCase();
}
export const words = text => String(text).trim().split(/\s+/).filter(Boolean);
export const nowIso = () => new Date().toISOString();
