// Таблицы и истории из результатов tools/social-sim.mjs (docs/AUDIT_V36.md, «Симуляции»). Ничего не считает заново и не досочиняет.
//   node tools/sim-table.mjs --dir <каталог> --days 45 [--only new-ordinary,ac1-ordinary]   сводка: медиана (от–до) по мирам
//   node tools/sim-table.mjs --file <прогон.jsonl> --pair vera,timur                       все записи журнала о двоих, по порядку
// Имя файла: <сборка>-<профиль>-<зерно>.jsonl.
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
export const ROWS = [
  ['Возможности знакомства / знакомства', x => x.funnel['meet:chance_new'], x => x.events.npc_met ?? 0],
  ['Возможности встреч знакомых / разговоры', x => x.funnel['meet:chance'], x => x.funnel['meet:happened']],
  ['Поводы помочь: заметил', x => sum(x.funnel, /^need:/)],
  ['— прошёл мимо / не мог / решил помочь', x => x.funnel['help:unwilling'], x => x.funnel['help:unable_or_hostile'], x => x.funnel['help:decided']],
  ['— помощь отклонена / отложена', x => x.events.npc_help_refused ?? 0, x => x.funnel['help:postponed']],
  ['Добрые дела NPC: удались / частично / нет', x => x.deeds.succeeded, x => x.deeds.partial, x => x.deeds.failed],
  ['— первое доброе дело, день', x => x.deeds.first_day],
  ['— сколько человек хоть раз помогли', x => x.deeds.actors],
  ['— незаметно для получателя', x => x.events['helped:hidden'] ?? 0],
  ['— мотив: отзывчивость / долг / симпатия / понравиться / расчёт', ...['kindness', 'duty', 'sympathy', 'impress', 'gain'].map(m => x => x.events[`motive:${m}`] ?? 0)],
  ['Благодарность / предложение помощи / ответная услуга', x => x.events.npc_thanked ?? 0, x => x.events.npc_offered_help ?? 0, x => x.events.npc_repaid ?? 0],
  ['Помощь с делом: удалась / частично / нет', ...['succeeded', 'partial', 'failed'].map(m => x => x.events[`goal_help:${m}`] ?? 0)],
  ['Дела: достигнуты / заброшены или сорваны', x => x.goals.achieved, x => x.goals.abandoned + x.goals.failed],
  ['Провели время вместе / отказ / занят', x => x.events.npc_outing ?? 0, x => x.events['outing_declined:own_wish'] ?? 0, x => x.events['outing_declined:busy'] ?? 0],
  ['Сближения', x => x.events.npc_bonding ?? 0],
  ['Ссоры: старая вражда / из-за нового повода', x => x.of.feud, x => x.of.ground],
  ['— разных ссорившихся пар / помирились', x => x.of.pairs, x => x.of.made_up],
  ['Навестили больного', x => x.events.npc_visited ?? 0],
  ['Пар друзей (взаимная симпатия от 60) из 45', x => x.ties.friends],
  ['Неприязнь или обида от 40 (направлений)', x => x.ties.foes],
  ['Романтический интерес от 15 / от 45 (направлений)', x => x.romance.ge15, x => x.romance.ge45],
  ['Взаимный интерес от 15 (пар)', x => x.romance.mutual15],
  ['Флирт: с ответом / без', x => (x.events['flirt:interested'] ?? 0), x => (x.events.npc_flirt ?? 0) - (x.events['flirt:interested'] ?? 0)],
  ['Предложение свидания: согласие / отказ', x => x.events['npc_closeness:date:yes'] ?? x.events['npc_closeness:date:accepted'] ?? 0, x => sumOf(x.events, /^npc_closeness:date:(no|declined|refused|not_now)/)],
  ['Свидания состоялись', x => x.events.npc_date ?? 0],
  ['Пары сложились / расстались', x => x.events.npc_couple ?? 0, x => x.events.npc_breakup ?? 0],
  ['Рассказы и пересказы / мнения', x => (x.events.npc_told ?? 0) + (x.events.npc_rumor ?? 0), x => x.events.npc_opinion ?? 0],
  ['Память: увидели сами / услышали', x => x.memory.own, x => x.memory.told],
  ['Неподтверждённые убеждения', x => x.memory.beliefs],
  ['Событий между NPC / обращений к игроку', x => x.events.among_npcs ?? 0, x => x.events.npc_contacts_player ?? 0],
  ['Нарушения изоляции и целостности', x => x.violations]
];
const sumOf = (o, re) => Object.entries(o).filter(([k]) => re.test(k)).reduce((n, [, v]) => n + v, 0), sum = (o, re) => (Object.keys(o).length ? sumOf(o, re) : undefined);
const cell = v => { const a = v.filter(x => x !== undefined && x !== null).sort((x, y) => x - y); if (!a.length) return '—'; const m = a[Math.floor((a.length - 1) / 2)]; return a[0] === a.at(-1) ? `${m}` : `${m} (${a[0]}–${a.at(-1)})`; };
/** Из журнала: то, чего нет в срезах (до дня day включительно). */
function fromLog(log, day) {
  const L = (log ?? []).filter(e => (e.period ?? Math.floor(e.at_ms / 28_800_000)) < day * 3), q = L.filter(e => e.kind === 'npc_quarrel');
  return {feud: q.filter(e => !e.over || e.over === 'hostility').length, ground: q.filter(e => e.over && e.over !== 'hostility').length, pairs: new Set(q.map(e => [e.from, e.to].sort().join())).size, made_up: L.filter(e => e.kind === 'npc_apologized' && e.accepted).length};
}
export function load(dir, only) {
  const g = {};
  for (const f of readdirSync(dir).filter(x => x.endsWith('.jsonl')).sort()) {
    const [, build, profile] = f.match(/^(\w+)-(\w+)-\d+\.jsonl$/) ?? [], k = `${build}-${profile}`;
    if (!build || (only && !only.includes(k))) continue;
    const {log, ...r} = JSON.parse(readFileSync(join(dir, f), 'utf8').split('\n')[0]); for (const s of r.snapshots) s.of = fromLog(log, s.day); (g[k] ??= []).push(r);
  }
  return g;
}
export function table(groups, days, names = {}) {
  const cols = Object.entries(groups).map(([k, rs]) => [k, rs.map(r => r.snapshots.find(s => s.day === days)).filter(Boolean)]).filter(([, s]) => s.length);
  return [`| ${days} сут., медиана (от–до) | ${cols.map(([k, s]) => `${names[k] ?? k}, миров: ${s.length}`).join(' | ')} |`, `|---|${cols.map(() => '---').join('|')}|`,
    ...ROWS.map(([name, ...fs]) => `| ${name} | ${cols.map(([, s]) => fs.map(f => cell(s.map(f))).join(' / ')).join(' | ')} |`)].join('\n');
}
if (arg('file')) {
  const r = JSON.parse(readFileSync(arg('file'), 'utf8').split('\n')[0]), pair = arg('pair')?.split(',');
  for (const e of r.log.filter(e => !pair || (pair.includes(e.from) && pair.includes(e.to)))) { const {id, tick, period, kind, from, to, at_ms, ...x} = e; console.log(`день ${Math.floor((at_ms ?? period * 28_800_000) / 86_400_000) + 1}  ${id}  ${kind}  ${from} → ${to}  ${JSON.stringify(x)}`); }
} else if (arg('dir')) console.log(table(load(arg('dir'), arg('only')?.split(',')), +arg('days', 45)));
