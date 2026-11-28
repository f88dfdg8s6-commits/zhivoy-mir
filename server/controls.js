import {nextVersion,stored} from './api.js';
import {validateWorld} from '../web/model.js';

const modeValues=['survival','creative','editor'];
const densities=['quiet','normal','active'];
const compatibility=['opposite_sex','author_defined'];
export const defaultControl={mode:'survival',locked:0,density:'normal',romance:'opposite_sex'};
export const controlView=row=>({mode:row?.mode??'survival',locked:!!row?.locked,density:row?.density??'normal',romance:row?.romance??'opposite_sex'});

export function authorPatch(current,next,mode,reason) {
  if (mode==='survival') throw Error('В выживании веб-редактор доступен после явного переключения режима.');
  if (typeof reason!=='string'||!reason.trim()) throw Error('Укажите причину и затронутые записи.');
  if (mode==='editor') {
    if (next.turn!==current.turn) throw Error('Редактор не изменяет счётчик сыгранных ходов.');
    if (JSON.stringify(next.simulation)!==JSON.stringify(current.simulation)) throw Error('Редактор не отменяет сохранённые последствия в состоянии персонажей.');
  }
}
export async function controlOperation(db,owner,input) {
  if (!input||typeof input.world_id!=='string') throw Error('Выберите вселенную.');
  const row=await db.prepare("SELECT u.*,c.mode,c.locked,c.density,c.romance,coalesce(z.state,'{}') AS continuity FROM universes u LEFT JOIN world_controls c ON c.owner=u.owner AND c.world_id=u.id LEFT JOIN continuity_state z ON z.owner=u.owner AND z.world_id=u.id WHERE u.owner=? AND u.id=?").bind(owner,input.world_id).first();
  if (!row) throw Error('Вселенная не найдена.');
  const world=stored(row);
  const current=controlView(row);
  if (input.action==='get') {
    const state=JSON.parse(row.continuity);
    return {control:current,clock:state.clock??{mode:'ordinary'},world_events:state.world_events??null,literary_style:state.literary_style??{style:'standard'},revision:world.revision};
  }
  if (input.action==='backup') {
    const tables=['v5_backup_universes','v5_backup_turns','v5_backup_memories','v5_backup_templates'];
    const results=await db.batch(tables.map(t=>db.prepare('SELECT * FROM '+t+' WHERE owner=?').bind(owner)));
    return {format:'zhivoy-mir-v5-snapshot',tables:Object.fromEntries(tables.map((t,i)=>[t,results[i].results]))};
  }
  if (['journal','diagnostics','private_history'].includes(input.action)) {
    const limit=Math.min(50,Math.max(1,Number(input.limit)||20));
    const query=input.action==='private_history'?'SELECT event_id,turn_id,occurred_at,body FROM private_world_events WHERE owner=? AND world_id=? ORDER BY occurred_at DESC,event_id LIMIT ?':input.action==='journal'
      ? 'SELECT revision,action,reason,changes,at FROM world_control_log WHERE owner=? AND world_id=? ORDER BY revision DESC LIMIT ?'
      : 'SELECT action_id,base_turn,base_revision,rules_version,action,inputs,probability,roll,outcome,at FROM adjudications WHERE owner=? AND world_id=? ORDER BY base_turn DESC LIMIT ?';
    return {rows:(await db.prepare(query).bind(owner,world.id,limit).all()).results};
  }
  if ((!input.owner_click&&input.confirm!=='ПОДТВЕРЖДАЮ')||input.expected_revision!==world.revision) throw Error('Нужны подтверждение на сайте и актуальная версия мира.');
  const reason=(typeof input.reason==='string'?input.reason.trim().slice(0,400):'')||(input.owner_click?'Изменено владельцем на сайте.':'');
  if (!reason) throw Error('Укажите причину управления режимом.');
  const next={...current};
  let additional;
  if (input.action==='risk') {
    const clock=world.scene.elapsed_seconds??(world.scene.elapsed_minutes??0)*60;
    if (current.mode!=='creative'||!['player',...world.npcs.map(n=>n.id)].includes(input.actor)||!Number.isSafeInteger(input.window_seconds)||input.window_seconds<60||input.window_seconds>864000||![1,2,3,4,5].includes(input.severity)) throw Error('Для эпизода риска нужны творческий режим, участник, тяжесть и игровой интервал.');
    additional=db.prepare(`INSERT INTO risk_episodes(owner,world_id,id,actor,starts_at,check_at,severity,seed,source)
      SELECT ?,?,?,?,?,?,?,abs(random()%100)+1,? FROM universes WHERE owner=? AND id=? AND revision=?`)
      .bind(owner,world.id,crypto.randomUUID(),input.actor,clock,clock+input.window_seconds,input.severity,reason,owner,world.id,world.revision);
  } else if (input.action==='mode') {
    if (!modeValues.includes(input.mode)||input.mode==='creative'&&current.locked) throw Error('Режим недоступен или творческий режим заблокирован.');
    next.mode=input.mode;
  } else if (input.action==='lock') {
    if (typeof input.locked!=='boolean'||!input.locked&&!input.owner_click&&input.unlock!=='РАЗБЛОКИРОВАТЬ') throw Error('Для разблокировки введите отдельное подтверждение.');
    next.locked=input.locked;
    if (next.locked&&next.mode==='creative') next.mode='survival';
  } else if (input.action==='settings') {
    if (current.mode!=='creative'||!densities.includes(input.density)||!compatibility.includes(input.romance)) throw Error('Настройки событийности доступны в творческом режиме.');
    next.density=input.density;
    next.romance=input.romance;
  } else if (input.action!=='recover') throw Error('Команда управления неизвестна.');
  if (JSON.stringify(next)===JSON.stringify(current)&&!['recover','risk'].includes(input.action)) return {control:current,revision:world.revision};
  const saved=nextVersion(world,validateWorld(world),'Управление режимом: '+input.action,[{section:'player',kind:'edit',label:'Режим мира',fields:[{field:'Причина',before:'',after:reason}]}]);
  const {revision,updatedAt,...payload}=saved;
  const control=db.prepare(`INSERT INTO world_controls(owner,world_id,mode,locked,density,romance)
    SELECT ?,?,?,?,?,? FROM universes WHERE owner=? AND id=? AND revision=?
    ON CONFLICT(owner,world_id) DO UPDATE SET mode=excluded.mode,locked=excluded.locked,density=excluded.density,romance=excluded.romance`)
    .bind(owner,world.id,next.mode,Number(next.locked),next.density,next.romance,owner,world.id,world.revision);
  const audit=controlAudit(db,owner,world,revision,input.action,reason,JSON.stringify({before:current,after:next}),updatedAt);
  const write=db.prepare('UPDATE universes SET revision=?,updated_at=?,payload=? WHERE owner=? AND id=? AND revision=?').bind(revision,updatedAt,JSON.stringify(payload),owner,world.id,world.revision);
  const results=await db.batch([control,audit,...(additional?[additional]:[]),write]);
  if (!results.at(-1).meta.changes) throw Error('Версия состояния изменилась.');
  return {control:next,revision};
}
export function controlAudit(db,owner,world,revision,action,reason,changes,at,turnId) {
  const guard=turnId?' AND EXISTS(SELECT 1 FROM game_turns WHERE owner=? AND world_id=? AND turn_id=? AND revision=?)':'';
  return db.prepare(`INSERT INTO world_control_log (owner,world_id,revision,action,reason,changes,at)
    SELECT ?,?,?,?,?,?,? FROM universes WHERE owner=? AND id=? AND revision=?${guard}`)
    .bind(owner,world.id,revision,action,reason,changes,at,owner,world.id,world.revision,...(turnId?[owner,world.id,turnId,revision]:[]));
}
