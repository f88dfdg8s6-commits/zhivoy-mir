// Проекция свёртки журнала для сравнения «до правок / после правок» (тест 35-64).
// Берутся только смысловые части состояния: новые служебные поля, которые правки могут добавить, сравнение не ломают.
export function projection(s) {
  const places = Object.fromEntries(Object.entries(s.places ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([id, p]) => [id, {
    version: p.version, conditions: p.conditions, absent: p.absent, cooldown: p.cooldown, last_present_ms: p.last_present_ms}]));
  return {
    rules: s.rules, clock: s.clock, turn_seq: s.turn_seq,
    relations: s.relations,
    memories: (s.cognition?.memories ?? []).map(m => ({npc: m.npc, kind: m.kind, claim: m.claim, source: m.source, happening: m.happening ?? null})),
    places,
    turns: Object.fromEntries(Object.entries(s.turns ?? {}).map(([id, t]) => [id, t.status]))
  };
}
