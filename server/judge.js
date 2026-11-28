import {stored} from './api.js';

export const ruleVersion='v6.1';
const rules={
  routine:{seconds:3},
  impossible:{seconds:0},
  repair:{base:58,seconds:60,skill:'mechanics'},
  endurance:{base:64,seconds:20,skill:'endurance'},
  persuade:{base:49,seconds:12,skill:'negotiation'},
  oppose:{base:51,seconds:8,skill:'coordination'},
  navigate:{base:64,seconds:30,skill:'navigation'}
};
export const judgeKinds=Object.keys(rules);
const clamp=(v,min,max)=>Math.max(min,Math.min(v,max));
const ruleValue=(object,key)=>object&&Object.hasOwn(object,key)?object[key]:undefined;
const skillScore=(state,skill)=>clamp(ruleValue(state?.skills,skill)?.points??0,0,50);
const weak=(state)=>state?.physical??{};
export const judgeState=(world,id)=>ruleValue(world.simulation,id);
const unavailable=n=>['Погиб','Пропал','Без сознания'].includes(n?.status);

export function assessAction(world,action) {
  const rule=ruleValue(rules,action.kind);
  if (!rule) throw Error('Проверка этого класса действий не поддерживается.');
  const people=new Map(world.npcs.map(n=>[n.id,n]));
  const actor=people.get(action.actor);
  const target=people.get(action.target);
  if ((action.actor!=='player'&&!actor)||(action.target&&action.target!=='player'&&!target)||action.actor===action.target) throw Error('Недопустимый участник действия.');
  const state=judgeState(world,action.actor);
  const opponent=judgeState(world,action.target);
  const here=id=>id==='player'||world.scene.present.includes(id);
  if (!here(action.actor)||action.target&&!here(action.target)||unavailable(actor)||unavailable(target)||['persuade','oppose'].includes(action.kind)&&!action.target) {
    return {outcome:'impossible',seconds:0,reason:'Участник недоступен или для действия не указан присутствующий адресат.'};
  }
  const resources=state?.assets??{};
  if (action.resource&&!ruleValue(resources,action.resource)) return {outcome:'impossible',seconds:0,reason:'У участника нет указанного ресурса.'};
  if (action.kind==='impossible') return {outcome:'impossible',seconds:0,reason:'Намерение классифицировано как физически невозможное.'};
  if (action.kind==='routine') return {outcome:'certain',seconds:rule.seconds,reason:'Обыденное действие.'};
  const actorSkill=skillScore(state,rule.skill);
  const opposed=['persuade','oppose'].includes(action.kind);
  const opponentSkill=opposed?skillScore(opponent,rule.skill):0;
  const physical=weak(state);
  const fatigue=Math.floor(clamp(physical.fatigue??0,0,100000)/5000);
  const intoxication=Math.floor(clamp(physical.intoxication??0,0,100000)/7500);
  const impairment=physical.injury?8:0;
  const relation=ruleValue(opponent?.emotions,action.actor);
  const trust=action.kind==='persuade'?Math.trunc(clamp(relation?.axes?.trust??0,-100,100)/10):0;
  const terrain=['жара','холод','скользко','темно','туман'].includes(physical.environment)?6:0;
  const requirement=world.canon.find(f=>f.group==='Правила судьи'&&f.id==='judge-'+action.kind+'-resource')?.text.trim();
  if (requirement&&!ruleValue(resources,requirement)) return {outcome:'impossible',seconds:0,reason:'Не выполнено требование правил к ресурсу.'};
  const resource=requirement?4:0;
  // Optional machine-readable world rule set by the author as a canon entry.
  const configured=world.canon.find(f=>f.group==='Правила судьи'&&f.id==='judge-'+action.kind);
  const penalty=/^-?\d+$/.test(configured?.text??'')?clamp(Number(configured.text),-25,25):0;
  const probability=clamp(rule.base+actorSkill-opponentSkill-fatigue-intoxication-impairment+trust-terrain+resource+penalty,5,95);
  return {probability,seconds:rule.seconds,inputs:{actorSkill,opponentSkill,fatigue,intoxication,impairment,trust,terrain,resource,penalty}};
}
export function chooseOutcome(probability,roll) {
  if (roll<=probability-15) return 'success';
  if (roll<=probability) return 'partial_success';
  if (roll<=probability+15) return 'partial_failure';
  return 'failure';
}
export function judgeConditions(world,action) {
  const state=id=>judgeState(world,id)??null;
  const person=id=>world.npcs.find(n=>n.id===id)?.status??null;
  return JSON.stringify([world.turn,world.scene.time,world.scene.elapsed_seconds??null,world.scene.location,[...world.scene.present].sort(),state(action.actor),state(action.target),person(action.actor),person(action.target),
    world.canon.filter(f=>f.group==='Правила судьи').map(f=>[f.id,f.text])]);
}
const publicDecision=row=>({action_id:row.action_id,outcome:row.outcome,base_turn:row.base_turn,revision:row.base_revision,seconds:JSON.parse(row.inputs).seconds,rules_version:row.rules_version});
export async function adjudicate(db,owner,args) {
  if (!args.intent.trim()) throw Error('Опишите намерение до определения результата.');
  const proposed=JSON.stringify({kind:args.kind,actor:args.actor,target:args.target,resource:args.resource,intent:args.intent.trim()});
  const existing=await db.prepare('SELECT * FROM adjudications WHERE owner=? AND world_id=? AND action_id=?').bind(owner,args.world_id,args.action_id).first();
  if (existing) {
    if (existing.action!==proposed) throw Error('Этот идентификатор уже связан с другим действием.');
    return publicDecision(existing);
  }
  const row=await db.prepare('SELECT * FROM universes WHERE owner=? AND id=?').bind(owner,args.world_id).first();
  if (!row) throw Error('Вселенная не найдена.');
  const world=stored(row);
  if (args.expected_revision!==world.revision||args.expected_turn!==world.turn) throw Error('Обновите контекст перед проверкой.');
  const result=assessAction(world,args);
  // The write lock and the materialized CTE give each turn exactly one persisted draw.
  await db.prepare(`WITH slot AS MATERIALIZED (
      SELECT CASE WHEN ? IS NULL THEN NULL ELSE (abs(random() % 100)+1) END AS roll
      FROM universes WHERE owner=? AND id=? AND revision=?
        AND NOT EXISTS (SELECT 1 FROM adjudications WHERE owner=? AND world_id=? AND base_turn=?)
    )
    INSERT OR IGNORE INTO adjudications (owner,world_id,action_id,base_turn,base_revision,action,rules_version,inputs,probability,roll,outcome,at)
    SELECT ?,?,?,?,?,?,?,?,?,roll,coalesce(?,CASE WHEN roll<=?-15 THEN 'success' WHEN roll<=? THEN 'partial_success' WHEN roll<=?+15 THEN 'partial_failure' ELSE 'failure' END),?
    FROM slot`)
    .bind(result.probability??null,owner,world.id,world.revision,owner,world.id,world.turn,
      owner,world.id,args.action_id,world.turn,world.revision,proposed,ruleVersion,
      JSON.stringify({...result.inputs,conditions:judgeConditions(world,args),seconds:result.seconds,reason:result.reason,time:world.scene.time,location:world.scene.location}),
      result.probability??null,result.outcome??null,result.probability??null,result.probability??null,result.probability??null,new Date().toISOString()).run();
  const saved=await db.prepare('SELECT * FROM adjudications WHERE owner=? AND world_id=? AND base_turn=?').bind(owner,world.id,world.turn).first();
  if (!saved) throw Error('Версия изменилась, решение не записано.');
  if (saved.action_id!==args.action_id||saved.action!==proposed) throw Error('На этот ход уже есть другое решение. Восстановите сохранённый исход из контекста.');
  return publicDecision(saved);
}
