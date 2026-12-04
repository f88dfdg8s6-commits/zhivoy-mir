// Персонаж и его индивидуальная личность. Значений «по умолчанию» для личности нет:
// NPC без полностью заданной личности не принимается, чтобы не появлялся единый шаблон поведения.
import {ACT_KINDS, ALL_REACTIONS, SCENE_REACTIONS, GOAL_TRIGGERS, INTENTION_KINDS, RELATION_DIMS} from './acts.js';
import {arr, bool, check, id, int, map, num, obj, oneOf, str} from '../schema.js';
import {fail} from '../util.js';

const unit = num(0, 1);
const actList = arr(oneOf(ACT_KINDS), 40);
const relationVector = obj(Object.fromEntries(RELATION_DIMS.map(d => [d, num(0, 100)])));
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
  goals: arr(obj({id, text: str(300), priority: int(1, 5)}, ['id', 'text', 'priority']), 20),
  reaction_tendencies: obj(Object.fromEntries([...ALL_REACTIONS, ...SCENE_REACTIONS].map(r => [r, unit])), ALL_REACTIONS),
  grudge: obj({holds: unit, forgiveness: unit, permanent_on: actList}, ['holds', 'forgiveness', 'permanent_on']),
  plan_flexibility: unit,
  restraint: obj({physical: unit, code: str(300)}, ['physical']),
  reputation_sensitivity: unit,
  stranger_baseline: fullRelationVector,
  goal_triggers: arr(obj({on: oneOf(GOAL_TRIGGERS), intention: oneOf(INTENTION_KINDS), weight: unit}, ['on', 'intention', 'weight']), 30),
  // Познавательный склад: любопытство, подозрительность, усердие, скрытность, болтливость, доверчивость,
  // и подтверждённые возможности — места, которые персонаж реально может осмотреть.
  cognition: obj({curiosity: unit, suspicion: unit, diligence: unit, discretion: unit, gossip: unit, credulity: unit,
    access: arr(str(120, 1), 30)}, ['curiosity', 'suspicion', 'diligence', 'discretion', 'gossip', 'credulity', 'access']),
  // Необязательный социальный склад для самостоятельной жизни между ходами (профиль «Живой мир Lite»).
  // Без него персонаж не заводит знакомств и романов сам: значения не придумываются.
  social: obj({sociability: unit, romance_openness: unit, interested_in: arr(str(40, 1), 6), circles: arr(str(80, 1), 20)},
    ['sociability', 'romance_openness', 'interested_in', 'circles'])
}, ['temperament', 'values', 'beliefs', 'boundaries', 'conflict_tolerance', 'habits', 'preferences', 'fears',
  'attachments', 'goals', 'reaction_tendencies', 'grudge', 'plan_flexibility', 'restraint', 'reputation_sensitivity',
  'stranger_baseline', 'goal_triggers', 'cognition']);

export const characterSchema = obj({
  id, name: str(160, 1), kind: oneOf(['npc', 'player']), status: oneOf(['alive', 'unconscious', 'dead']), gender: str(40, 1),
  public_description: str(2000), tags: arr(str(60), 20),
  personality: personalitySchema,
  relations: map(relationVector, 200),
  private_notes: str(5000),
  authority: bool
}, ['id', 'name', 'kind']);

export function validateCharacter(input) {
  check(input, characterSchema, 'character');
  if (input.kind === 'npc' && !input.personality) {
    fail('PERSONALITY_REQUIRED', 'NPC должен иметь полностью заданную индивидуальную личность.');
  }
  return {
    id: input.id, name: input.name, kind: input.kind, status: input.status ?? 'alive',
    public_description: input.public_description ?? '', tags: input.tags ?? [], ...(input.gender ? {gender: input.gender} : {}),
    authority: input.authority ?? false,
    personality: input.personality ?? null, private_notes: input.private_notes ?? '',
    initial_relations: input.relations ?? {}
  };
}

export function relationFrom(npc, subjectId) {
  const base = npc.personality?.stranger_baseline ?? Object.fromEntries(RELATION_DIMS.map(d => [d, 0]));
  return {...base, ...(npc.initial_relations?.[subjectId] ?? {})};
}
