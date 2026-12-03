// Серверное резервное повествование. Используется, когда рассказчик не смог пройти проверку
// или произошла техническая ошибка: игрок не блокируется, а запечатанные последствия
// всё равно вступают в силу. Текст сухой и фактический, зато полностью проверяемый.
export function fallbackNarration({turn, characters}) {
  const actor = characters[turn.actor]?.name ?? turn.actor;
  const parts = [`${actor}: ${turn.player_text.trim()}`];
  const spans = {};
  for (const r of turn.consequences.reactions) {
    const sentence = `${r.npc_name} ${r.label}.`;
    parts.push(sentence);
    spans[r.id] = sentence;
  }
  return {narration: parts.join('\n\n'), reaction_spans: spans};
}
