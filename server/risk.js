import {judgeState} from './judge.js';

// Game rules for a configured fictional condition, evaluated once at its deadline.
export function riskResult(episode,at,state) {
  if (episode.check_at>at) return null;
  const physical=state?.physical??{};
  const minutes=Math.max(1,(episode.check_at-episode.starts_at)/60);
  const care=physical.rested_at>=episode.starts_at&&physical.rested_at<=episode.check_at?8:0;
  const nutrition=physical.eaten_at>=episode.starts_at&&physical.eaten_at<=episode.check_at?4:0;
  const odds=Math.min(75,Math.max(4,episode.severity*8+Math.min(19,Math.floor(Math.log2(minutes)))-care-nutrition));
  return episode.seed<=odds?'complication':episode.seed>85?'recovery':'stable';
}
export function settledRisks(world,episodes,at) {
  const memo={complication:'Возникло осложнение наблюдаемого состояния.',stable:'На контрольной отметке состояние стабильно.',recovery:'На контрольной отметке есть признаки восстановления.'};
  return episodes.flatMap(episode=>{
    if (episode.actor!=='player'&&!world.npcs.some(n=>n.id===episode.actor&&!['Погиб','Пропал'].includes(n.status))) return [{id:episode.id,status:'cancelled'}];
    const status=riskResult(episode,at,judgeState(world,episode.actor));
    if (!status) return [];
    const event={actor:episode.actor,kind:'physical',key:'recovery',text:memo[status],source:'Контроль игрового состояния · '+episode.id};
    return [{id:episode.id,status,event}];
  });
}
