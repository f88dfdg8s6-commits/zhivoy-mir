// Персонаж и его индивидуальная личность. Значений «по умолчанию» для личности нет:
// NPC без полностью заданной личности не принимается, чтобы не появлялся единый шаблон поведения.
import {ACTS_V36, ACT_KINDS, ALL_REACTIONS, SCENE_REACTIONS, GOAL_TRIGGERS, HEART_DIMS, INTENTION_KINDS, RELATION_DIMS, STEPS} from './acts.js';
import {arr, bool, check, id, int, map, num, obj, oneOf, str} from '../schema.js';
import {appearanceSchema} from './appearance.js';
import {fail} from '../util.js';
import {propositionSchema} from '../cognition/props.js';

/**
 * v3.4: цель-проект (aim). Этапы по порядку; у этапа — требования. Общая схема без экономики и пространства:
 * help (согласие who или одного из any_of), relation (чувство who к самому NPC ≥ at_least по dim), knowledge
 * (узнать сведение about), effort (часы своего труда), confirmed (объективное подтверждение утверждения claim).
 * outcome — что станет известно самому NPC, когда проект завершён.
 */
const requirementSchema = obj({kind: oneOf(['help', 'relation', 'knowledge', 'effort', 'confirmed']), label: str(200, 1), who: id, any_of: arr(id, 10, 1),
  dim: oneOf(RELATION_DIMS), at_least: num(0, 100), about: obj({subject: propositionSchema.properties.subject, predicate: propositionSchema.properties.predicate}, ['subject', 'predicate']),
  hours: num(0.5, 20000), claim: propositionSchema}, ['kind']);
export const aimSchema = obj({stages: arr(obj({id, label: str(200, 1), requires: arr(requirementSchema, 10, 1)}, ['id', 'label', 'requires']), 10, 1),
  outcome: propositionSchema}, ['stages']);
/** Полнота требований по виду; ids — известные персонажи (если переданы). */
export function aimProblems(aim, ids = null) {
  const out = [];
  const known = x => !ids || ids.has(x);
  const stageIds = new Set();
  for (const st of aim.stages) {
    if (stageIds.has(st.id)) out.push(`этап ${st.id} повторяется`);
    stageIds.add(st.id);
    for (const q of st.requires) {
      const need = {help: q.who || q.any_of, relation: q.who && q.dim && q.at_least !== undefined, knowledge: q.about, effort: q.hours, confirmed: q.claim}[q.kind];
      if (!need) out.push(`этап ${st.id}: требование ${q.kind} задано не полностью`);
      for (const x of [...(q.who ? [q.who] : []), ...(q.any_of ?? [])]) if (!known(x)) out.push(`этап ${st.id}: неизвестный персонаж ${x}`);
    }
  }
  return out;
}

const unit = num(0, 1);
const actList = arr(oneOf(ACT_KINDS), 40);
const relationVector = obj(Object.fromEntries([...RELATION_DIMS, ...HEART_DIMS].map(d => [d, num(0, 100)])));
const fullRelationVector = obj(Object.fromEntries(RELATION_DIMS.map(d => [d, num(0, 100)])), RELATION_DIMS);

export const personalitySchema = obj({
  temperament: obj({volatility: unit, patience: unit, assertiveness: unit, warmth: unit, impulsivity: unit},
    ['volatility', 'patience', 'assertiveness', 'warmth', 'impulsivity']),
  values: arr(obj({id, weight: unit, text: str(300), violated_by: actList, upheld_by: actList}, ['id', 'weight', 'violated_by', 'upheld_by']), 20, 1),
  beliefs: arr(obj({id, text: str(500)}, ['id', 'text']), 20),
  boundaries: arr(obj({id, text: str(300), acts: arr(oneOf(ACT_KINDS), 40, 1), severity: int(1, 5),
    warnings_before_action: int(0, 5)}, ['id', 'acts', 'severity', 'warnings_before_action']), 20, 1),
  conflict_tolerance: unit,
  habits: arr(str(200), 20),
  preferences: obj({likes: arr(str(100), 30), dislikes: arr(str(100), 30)}, ['likes', 'dislikes']),
  fears: arr(obj({id, triggers: arr(oneOf(ACT_KINDS), 20, 1), weight: unit, text: str(300)}, ['id', 'triggers', 'weight']), 20),
  attachments: arr(obj({to: id, kind: str(60), strength: unit}, ['to', 'kind', 'strength']), 30),
  goals: arr(obj({id, text: str(300), priority: int(1, 5), aim: aimSchema}, ['id', 'text', 'priority']), 20),
  reaction_tendencies: obj(Object.fromEntries([...ALL_REACTIONS, ...SCENE_REACTIONS].map(r => [r, unit])), ALL_REACTIONS),
  grudge: obj({holds: unit, forgiveness: unit, permanent_on: actList}, ['holds', 'forgiveness', 'permanent_on']),
  plan_flexibility: unit,
  restraint: obj({physical: unit, code: str(300)}, ['physical']),
  // v3.5 (правка Б1): относительная физическая сила 0..1 (нет поля — 0,5). Влияет только на ответ на нападение в lite-3.5.
  physique: unit,
  // v3.5 (правка В4): хранитель порядка двора — увиденное насилие пересказывает своим как предупреждение,
  // даже при низкой болтливости. Нет поля — нет признака. Влияет только на lite-3.5.
  norm_keeper: bool,
  reputation_sensitivity: unit,
  stranger_baseline: fullRelationVector,
  goal_triggers: arr(obj({on: oneOf(GOAL_TRIGGERS), intention: oneOf(INTENTION_KINDS), weight: unit}, ['on', 'intention', 'weight']), 30),
  // Познавательный склад: любопытство, подозрительность, усердие, скрытность, болтливость, доверчивость,
  // и подтверждённые возможности — места, которые персонаж реально может осмотреть.
  cognition: obj({curiosity: unit, suspicion: unit, diligence: unit, discretion: unit, gossip: unit, credulity: unit,
    access: arr(str(120, 1), 30)}, ['curiosity', 'suspicion', 'diligence', 'discretion', 'gossip', 'credulity', 'access']),
  // Необязательный социальный склад для самостоятельной жизни между ходами (профиль «Живой мир Lite»).
  // Без него персонаж не заводит знакомств и романов сам: значения не придумываются.
  social: obj({sociability: unit, romance_openness: unit, interested_in: arr(str(40, 1), 6), circles: arr(str(80, 1), 20),
    // v3.6: заявленное автором, не выводится ни из пола, ни из внешности. Нет attracted_to — физического влечения и интимной
    // инициативы у персонажа нет. interested_in — к кому возможен романтический интерес; это разные вещи.
    attracted_to: arr(str(40, 1), 6), desire: unit, needs_bond: unit, partnership: oneOf(['exclusive', 'open']), closeness_limits: arr(oneOf(STEPS), 5)},
    ['sociability', 'romance_openness', 'interested_in', 'circles'])
}, ['temperament', 'values', 'beliefs', 'boundaries', 'conflict_tolerance', 'habits', 'preferences', 'fears',
  'attachments', 'goals', 'reaction_tendencies', 'grudge', 'plan_flexibility', 'restraint', 'reputation_sensitivity',
  'stranger_baseline', 'goal_triggers', 'cognition']);

export const characterSchema = obj({
  id, name: str(160, 1), kind: oneOf(['npc', 'player']), status: oneOf(['alive', 'unconscious', 'dead']), gender: str(40, 1),
  // v3.6: возраст известен, только если он указан. adult — если известна лишь дееспособная взрослость, без числа.
  age: int(0, 150), adult: bool,
  // v3.6: что во внешности видно и чего не видно. Не заданное остаётся не заданным — признаки не придумываются.
  appearance: appearanceSchema,
  public_description: str(2000), tags: arr(str(60), 20),
  personality: personalitySchema,
  relations: map(relationVector, 200),
  private_notes: str(5000),
  authority: bool,
  // v3.6: оружие, которое при человеке. Задаёт владелец или создание вселенной; упомянутое в тексте оружием не становится.
  armed: oneOf(['blade', 'firearm'])
}, ['id', 'name', 'kind']);

export function validateCharacter(input) {
  check(input, characterSchema, 'character');
  if (input.kind === 'npc' && !input.personality) {
    fail('PERSONALITY_REQUIRED', 'NPC должен иметь полностью заданную индивидуальную личность.');
  }
  if (input.age !== undefined && input.adult !== undefined && input.adult !== input.age >= ADULT) fail('INVALID_INPUT', `${input.name}: age и adult противоречат друг другу.`);
  const same = [...(input.appearance?.visible ?? []), ...(input.appearance?.hidden ?? [])].map(f => f.id);
  if (new Set(same).size !== same.length) fail('INVALID_INPUT', `${input.name}: признаки внешности с одинаковым id.`);
  const aimIssues = (input.personality?.goals ?? []).flatMap(g => g.aim ? aimProblems(g.aim).map(x => `цель ${g.id}: ${x}`) : []);
  if (aimIssues.length) fail('INVALID_INPUT', `Цель-проект задана не полностью: ${aimIssues.join('; ')}.`);
  return {
    id: input.id, name: input.name, kind: input.kind, status: input.status ?? 'alive',
    public_description: input.public_description ?? '', tags: input.tags ?? [], ...(input.gender ? {gender: input.gender} : {}),
    ...(input.age !== undefined ? {age: input.age} : {}), ...(input.adult !== undefined ? {adult: input.adult} : {}),
    ...(input.armed ? {armed: input.armed} : {}),
    ...(input.appearance ? {appearance: {hidden: [], ...structuredClone(input.appearance)}} : {}),
    authority: input.authority ?? false,
    personality: input.personality ?? null, private_notes: input.private_notes ?? '',
    initial_relations: input.relations ?? {}
  };
}

export function relationFrom(npc, subjectId) {
  const base = npc.personality?.stranger_baseline ?? Object.fromEntries(RELATION_DIMS.map(d => [d, 0]));
  return {...base, ...(npc.initial_relations?.[subjectId] ?? {})};
}

/** Совершеннолетие персонажа. Неизвестный возраст — неизвестен: он не выводится из описания, работы или поведения. */
export const ADULT = 18;
export const adulthood = c => c?.age !== undefined ? (c.age >= ADULT ? 'adult' : 'minor') : c?.adult === true ? 'adult' : c?.adult === false ? 'minor' : 'unknown';

/** Поля и виды поступков lite-3.6 в карточке: в прежних версиях правил их нет, и персонаж означал бы не то, что написано. */
export function v36Fields(c) {
  const p = c?.personality;
  const own = ['age', 'adult', 'appearance', 'armed'].filter(k => c?.[k] !== undefined);
  const heart = HEART_DIMS.filter(d => Object.values(c?.relations ?? c?.initial_relations ?? {}).some(r => r[d] !== undefined));
  if (!p) return [...own, ...heart];
  const all = [...(p.values ?? []).flatMap(v => [...v.violated_by, ...v.upheld_by]), ...(p.boundaries ?? []).flatMap(b => b.acts), ...(p.fears ?? []).flatMap(x => x.triggers), ...(p.grudge?.permanent_on ?? [])];
  return [...new Set([...own, ...heart, ...['attracted_to', 'desire', 'needs_bond', 'partnership', 'closeness_limits'].filter(k => p.social?.[k] !== undefined), ...all.filter(k => ACTS_V36.has(k))])];
}
