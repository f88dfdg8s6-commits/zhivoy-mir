// Утверждения (пропозиции) в формальном виде, чтобы код мог сравнивать сведения и находить противоречия.
// {subject, predicate, value, slot?, negated?, place?, severity?, concerns?}
//   subject  — персонаж или объект; '?' — неизвестный исполнитель (аномалия: «кто-то украл ящик»)
//   predicate — location | visited | did | cargo | status | … (строка), slot — время («day1-evening»)
// Перевод слов игрока в такую форму делает языковая модель; сравнение и выводы — только код.
import {arr, bool, id, int, obj, str} from '../schema.js';

export const propositionSchema = obj({
  subject: {type: 'string', minLength: 1, maxLength: 100, pattern: '^([A-Za-z0-9_.:-]+|\\?)$'},
  predicate: {type: 'string', minLength: 1, maxLength: 40, pattern: '^[a-z_]+$'},
  value: str(120, 1), slot: str(60, 1), negated: bool, place: str(120, 1), severity: int(0, 5), concerns: arr(id, 10),
  // v3.6: доброе дело (помощь, спасение, забота), а не проступок. Без него did с тяжестью ≥ 2 — обвинение.
  good: bool
}, ['subject', 'predicate', 'value']);

// Предикаты, у которых в один момент времени может быть только одно значение.
export const FUNCTIONAL = new Set(['location', 'cargo', 'status', 'owner', 'intent']);

const slotOf = p => p.slot ?? null;
export const slotsMatch = (a, b) => slotOf(a) === null || slotOf(b) === null || slotOf(a) === slotOf(b);

export function sameFact(h, c) {
  return h.subject === c.subject && h.predicate === c.predicate && h.value === c.value
    && !!h.negated === !!c.negated && (slotOf(h) === null || slotOf(h) === slotOf(c));
}

export function contradicts(a, b) {
  if (a.subject !== b.subject || a.predicate !== b.predicate || a.subject === '?') return false;
  if (!!a.negated !== !!b.negated) {
    if (a.value !== b.value) return false;
    const neg = a.negated ? a : b, pos = a.negated ? b : a;
    return slotOf(neg) === null || slotOf(neg) === slotOf(pos);
  }
  if (a.negated) return false;
  return FUNCTIONAL.has(a.predicate) && a.value !== b.value && slotOf(a) !== null && slotOf(a) === slotOf(b);
}

export const propKey = p => [p.subject, p.predicate, p.value, p.slot ?? '', p.negated ? 1 : 0].join('|');

export function render(p, names = {}) {
  const who = p.subject === '?' ? 'кто-то' : names[p.subject] ?? p.subject;
  const when = p.slot ? ` (${p.slot})` : '';
  const not = p.negated ? 'не ' : '';
  switch (p.predicate) {
    case 'location': return `${who} ${not}был(а) в месте «${p.value}»${when}`;
    case 'visited': return `${who} ${not}бывал(а) в месте «${p.value}»${when}`;
    case 'did': return `${who} ${not}совершил(а) «${p.value}»${p.place ? ` в месте «${p.place}»` : ''}${when}`;
    // v3.5: случившееся в месте (фон, следы вне присутствия)
    case 'happened': return `${p.place ? `в месте «${p.place}» ` : ''}${not ? 'не ' : ''}случилось: «${p.value}»${when}`;
    default: return `${who}: ${p.predicate} ${not}= «${p.value}»${when}`;
  }
}
