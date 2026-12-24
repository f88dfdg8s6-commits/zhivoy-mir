// Забывание и значимость памяти NPC (v3.3).
//
// Журнал знаний не изменяется: это чистая функция от состояния, поэтому старые журналы
// воспроизводятся без расхождений. Что персонаж «помнит сейчас», вычисляется так:
//   сила записи   = тяжесть × (2, если касалось его самого) × (1 + 0,5·(повторы − 1), не больше 3),
//                   повторы — сколько раз это лицо совершало тот же акт (по самому частому акту записи);
//   вытеснение    = 0,5 ^ (более поздних записей этого NPC / (6 × сила));
//   давность      = 0,5 ^ (игровых часов с момента записи / (24 × сила)) — если время записи известно;
//   удержание     = вытеснение × давность.
// Запись забыта (в деталях), если удержание < 0,25.
// Яркое, обидное и повторённое держится долго; мелочи, увиденные со стороны, стираются.

export const MEMORY = Object.freeze({KEEP: 0.25, INTERFERENCE: 6, HOURS: 24, SHOWN: 8});

const HOUR = 3_600_000;
const nowMs = state => state.clock?.social_ms ?? Math.round((state.clock?.social_hours ?? 0) * HOUR);

/** Момент записи в игровом времени, если он известен (ходы v3.2+ хранят started_ms). */
function entryMs(state, k) {
  const t = state.turns?.[k.origin];
  return t?.started_ms !== undefined ? t.started_ms + (t.duration_ms ?? 0) : null;
}

/** Сила следа: тяжесть, личная задетость, повторы того же поведения того же лица. */
export function memoryStrength(npcId, k, counts) {
  const severity = Math.max(1, k.severity ?? 1, k.weight ?? 0); // v3.6: weight — значимость доброго поступка
  const personal = (k.targets ?? []).includes(npcId) || k.source === 'direct' ? 2 : 1;
  // Повторы: сколько раз за всё время это лицо вело себя так же (по самому частому из актов записи).
  const repeats = Math.max(1, ...(k.acts ?? []).map(a => counts.get(`${k.about}\u0000${a}`) ?? 1));
  return severity * personal * Math.min(3, 1 + 0.5 * (repeats - 1));
}
const actCounts = all => {
  const m = new Map();
  for (const x of all) for (const a of new Set(x.acts ?? [])) { const key = `${x.about}\u0000${a}`; m.set(key, (m.get(key) ?? 0) + 1); }
  return m;
};

/** Удержание каждой записи NPC: [{entry, strength, retention, remembered}] в порядке журнала. */
export function recall(state, npcId) {
  const all = state.knowledge?.[npcId] ?? [];
  const now = nowMs(state), counts = actCounts(all);
  return all.map((k, i) => {
    const strength = memoryStrength(npcId, k, counts);
    const later = all.length - 1 - i;
    const at = entryMs(state, k);
    const hours = at === null ? 0 : Math.max(0, now - at) / HOUR;
    const retention = 0.5 ** (later / (MEMORY.INTERFERENCE * strength)) * 0.5 ** (hours / (MEMORY.HOURS * strength));
    return {entry: k, strength, retention, remembered: retention >= MEMORY.KEEP};
  });
}

/**
 * Что показать рассказчику: помнящиеся записи, одинаковые схлопнуты в одну с числом повторов (times) —
 * «просит уже в восьмой раз» живее и короче восьми одинаковых строк; самые значимые и свежие первыми,
 * не больше SHOWN. Сколько всего записей и сколько стёрлось — отдельными числами. Полный журнал — get_character.
 */
export function memoryView(state, npcId) {
  const r = recall(state, npcId);
  const kept = r.filter(x => x.remembered);
  const groups = new Map();
  kept.forEach((x, i) => {
    const {id, npc, origin, ...rest} = x.entry;
    const key = JSON.stringify(rest);
    const g = groups.get(key);
    if (g) Object.assign(g, {last: i, times: g.times + 1, weight: Math.max(g.weight, x.strength * x.retention), entry: x.entry});
    else groups.set(key, {first: x.entry, entry: x.entry, last: i, times: 1, weight: x.strength * x.retention});
  });
  const shown = [...groups.values()].sort((a, b) => b.weight - a.weight || b.last - a.last).slice(0, MEMORY.SHOWN).sort((a, b) => a.last - b.last)
    .map(g => {
      const {npc, ...e} = g.entry;
      return g.times > 1 ? {...e, times: g.times, first_origin: g.first.origin} : e;
    });
  return {memory: shown, memory_total: r.length, memory_faded: r.length - kept.length};
}
