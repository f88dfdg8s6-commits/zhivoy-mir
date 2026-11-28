import {continuityEventWrite,continuityStateWrite,continuityScene,worldLookup,resolveContinuity,dueContinuityRisks,activeNpc,perceptionTags} from './continuity.js';
import {validateNewIntentions} from './continuity-owner.js';
import {canonical,elapsedSeconds} from './mcp.js';

export function safeNpcCard(world,npc,state,records=[]) {
  const known=state.known?.[npc.id]??(world.scene.present.includes(npc.id)&&!npc.life?.withhold_identity?{name:npc.name}:null);
  const name=npc.life?.withhold_identity?known?.name??'Имя не известно':npc.name;
  const internal=npc.life??{};
  const style=internal.behavior_style?.slice(0,500);
  const observations=world.simulation?.[npc.id]?.physical;
  const visible=Object.fromEntries(['appearance','clothing','voice','expression','gait','behavior','hair','build'].filter(k=>typeof observations?.[k]==='string').map(k=>[k,observations[k].slice(0,230)]));
  if (style) visible.speech_style=style;
  return {id:npc.id,name,...(!npc.life?.withhold_identity||known?{role:npc.role}:{}),status:npc.status,visible,
    events:records,filter:{identity:known?'observed':'unconfirmed',location:'observed_only',memory:records.length?'public_records':'no_public_records',private:'withheld'}};
}
export function draftCode(error) {
  if (error.code) return error.code;
  if (/Версия|номер хода|состояние изменил/i.test(error.message)) return 'revision_conflict';
  if (/Этот turn_id/i.test(error.message)) return 'duplicate_conflict';
  if (/судь|брос|исход|решени/i.test(error.message)) return 'judge_mismatch';
  if (/тип действия|пункт назначения|местополож|отсутствующ|перемещ|появление|сопровождение/i.test(error.message)) return 'technical';
  if (/Параметры|формат|поле|Заполните/i.test(error.message)) return 'structure';
  return 'rule';
}
export async function rememberDraft(db,owner,world,request,error,judge) {
  if (!request||typeof request.world_id!=='string'||typeof request.turn_id!=='string'||typeof request.player_text!=='string'||request.turn_id.length>100||request.player_text.length>20000) return;
  if (draftCode(error)==='duplicate_conflict') return;
  const code=draftCode(error);
  // One active draft per world. Later unrelated attempts cannot silently replace it.
  await db.prepare(`INSERT INTO continuity_drafts(owner,world_id,turn_id,revision,expires_at,code,reason,action_id,request)
    SELECT ?,?,?,?,?,?,?,?,? FROM universes WHERE owner=? AND id=?
    ON CONFLICT(owner,world_id) DO UPDATE SET revision=excluded.revision,expires_at=excluded.expires_at,code=excluded.code,
    reason=excluded.reason,action_id=excluded.action_id,request=excluded.request
    WHERE continuity_drafts.turn_id=excluded.turn_id OR continuity_drafts.expires_at<=?`)
    .bind(owner,request.world_id,request.turn_id,world?.revision??(Number(request.expected_revision)||0),Date.now()+7*86400000,code,error.message.slice(0,350),
      judge??null,JSON.stringify({world_id:request.world_id,turn_id:request.turn_id,player_text:request.player_text,expected_turn:request.expected_turn}),
      owner,request.world_id,Date.now()).run();
}

export function applyCurrentFacts(state,args,turnId,at) {
  const facts={...state.facts};
  const event=[];
  for (const item of args.current_facts??[]) {
    if (!/^[\p{L}\p{N}_.:-]{1,80}$/u.test(item.id)||!item.value.trim()||!item.evidence.trim()||!args.narration.includes(item.evidence)) throw Error('Актуальный факт требует идентификатора и дословного основания из сцены.');
    if (facts[item.id]&&facts[item.id].value!==item.value&&!item.supersedes) throw Error('Замена актуального значения требует указать предыдущий факт.');
    if (item.supersedes!==undefined&&!Object.hasOwn(facts,item.supersedes)) throw Error('Устаревший факт не найден.');
    if (item.supersedes!==undefined&&item.supersedes!==item.id) delete facts[item.supersedes];
    const current={id:item.id,value:item.value,evidence:item.evidence,turn_id:turnId,at_seconds:at};
    event.push({id:'fact:'+turnId+':'+item.id,kind:'fact',at_seconds:at,body:{current,previous:facts[item.id]??state.facts?.[item.supersedes]??null}});
    Object.defineProperty(facts,item.id,{value:current,enumerable:true,configurable:true});
  }
  if (Object.keys(facts).length>100) throw Error('Слишком много активных структурированных фактов.');
  return {facts,event};
}

export function finishContinuity(world,next,state,args,computed,due,settings) {
  const end=elapsedSeconds(next.scene),from=elapsedSeconds(world.scene);
  const schedule=computed?.run??settings.schedule;
  const known=worldLookup(world,state);
  for (const item of computed?.observed??[]) {
    const n=world.npcs.find(npc=>npc.id===item.id);
    if (n&&!n.life?.withhold_identity) known[item.id]={id:item.id,name:n.name,role:n.role,last_location:item.location,seen_at:item.at_seconds,source:{type:'committed_journey',id:args.turn_id}};
  }
  const contact=applyContacts(world,state,args,computed,known,end);
  const sightings=worldLookup(next,{...state,known});
  const fact=applyCurrentFacts(state,args,args.turn_id,end);
  const intents=validateNewIntentions(args,world,{...state,intents:{...state.intents,...schedule?.updates}},end);
  const tags={...state.tags};
  for (const p of args.perception_changes??[]) {
    const present=p.actor==='player'||world.scene.present.includes(p.actor)||computed?.observed?.some(x=>x.id===p.actor);
    if (!present||!perceptionTags.includes(p.tag)||!p.evidence.trim()||!(p.actor==='player'?args.player_text:args.narration).includes(p.evidence))
      throw Error('Изменение восприятия требует наблюдаемого основания и присутствия персонажа.');
    tags[p.actor]={...tags[p.actor],[p.tag]:p.enabled};
  }
  const placesSeen=computed?.episodes?.filter(e=>e.kind==='arrival').map(e=>e.location)??[];
  const learned=[...new Set([...(state.learned_locations??[]),...placesSeen,next.scene.location].filter(Boolean))].slice(-200);
  const result={...state,known:sightings,intents,facts:fact.facts,contacts:contact.contacts,tags,learned_locations:learned};
  if (computed?.discovered?.length) {
    const rooms=new Map([...(state.places??[]),...computed.discovered].map(room=>[room.id,room]));
    if(rooms.size>100) throw Error('Достигнут предел автоматически добавленных комнат.');
    result.places=[...rooms.values()];
  }
  if (computed?.added_routes?.length) result.routes=[...(state.routes??[]),...computed.added_routes];
  if (computed?.vehicle_moves?.length||computed?.added_vehicles?.length) {
    result.vehicles={...state.vehicles};
    for (const vehicle of computed.added_vehicles??[]) result.vehicles[vehicle.id]=vehicle;
    for (const move of computed.vehicle_moves??[])
      result.vehicles[move.id]={...result.vehicles[move.id],anchor:move.to};
  }
  if (computed?.session) result.skip=computed.session;
  if (schedule?.recent_calls) result.recent_calls=schedule.recent_calls;
  if (state.clock?.mode==='real') result.clock={...state.clock,anchor:Math.max(state.clock.anchor,Math.min(Date.now(),state.clock.anchor+(end-from)*1000))};
  const changes=[...(schedule?.occurred??[]),...fact.event,...contact.events];
  for (const [index,move] of (computed?.vehicle_moves??[]).entries())
    changes.push({id:'vehicle:'+args.turn_id+':'+index,kind:'vehicle_move',at_seconds:move.at_seconds,body:move});
  for(const [index,transfer] of (args.handovers??[]).entries()) {
    const visit=computed?.episodes?.[transfer.episode];
    if(!visit?.found?.includes(transfer.npc_id)||!transfer.item.trim()||!transfer.evidence.trim()||!args.narration.includes(transfer.evidence))
      throw Error('Передача требует подтверждённого контакта и свидетельства в этом эпизоде.');
    changes.push({id:'handover:'+args.turn_id+':'+index,kind:'handover',at_seconds:visit.until_seconds,body:{...transfer,location:visit.location,turn_id:args.turn_id}});
  }
  if (computed?.session) changes.push({id:'skip:'+args.turn_id,kind:'skip',at_seconds:end,body:{...computed.session,stop:computed.stop??null}});
  return {state:result,changes};
}

export function continuitySaveStatements(db,owner,world,revision,turnId,result) {
  const key=[owner,world.id,turnId,revision,world.revision];
  const guard=`EXISTS (SELECT 1 FROM game_turns g JOIN universes u ON u.owner=g.owner AND u.id=g.world_id WHERE g.owner=? AND g.world_id=? AND g.turn_id=? AND g.revision=? AND u.revision=?)`;
  const statements=[continuityStateWrite(db,owner,world.id,result.state,guard,key)];
  if (result.changes.length) statements.push(continuityEventWrite(db,owner,world.id,result.changes,guard,key));
  statements.push(db.prepare('DELETE FROM continuity_drafts WHERE owner=? AND world_id=? AND '+guard).bind(owner,world.id,...key));
  return statements;
}

async function forecastMcp(db,owner,world,state,plan,settings) {
  if (settings.action_id) throw Error('Сначала сохраните исход хода с решением судьи.');
  if (settings.mode==='editor') throw Error('Редактор не исполняет игровые действия.');
  const forecastUntil=elapsedSeconds(world.scene)+31*86400;
  const risks=plan.kind==='journey'?[]:await dueContinuityRisks(db,owner,world.id,forecastUntil);
  return resolveContinuity(world,state,plan,settings,risks);
}

export function applyContacts(world,state,args,computed,known,at) {
  const contacts={...state.contacts},events=[],seen=new Set();
  for (const c of args.first_contacts??[]) {
    const npc=world.npcs.find(n=>n.id===c.npc_id);
    const prior=contacts[c.npc_id];
    const observed=world.scene.present.includes(c.npc_id)||computed?.observed?.some(i=>i.id===c.npc_id);
    const spoken=args.speakers?.includes(c.npc_id);
    if (!activeNpc(npc)||!observed||seen.has(c.npc_id)||!c.evidence.trim()||!args.narration.includes(c.evidence)) throw Error('Нужно подтвердить наблюдаемый ответ персонажа при знакомстве.');
    if (c.terminal&&!['decline','end'].includes(c.response)||c.response==='ignore'&&spoken||['initiate','accept'].includes(c.response)&&!spoken)
      throw Error('Ответ знакомства не совпадает с доступной репликой.');
    const noInterest=['courteous','decline','ignore','end'].includes(c.response);
    if ((c.known_name||c.offered_contact)&&(!spoken||['decline','ignore','end'].includes(c.response)||c.known_name&&!c.evidence.includes(c.known_name)))
      throw Error('Имя и контакты передаются только в подтверждённом обмене.');
    if (prior?.closed&&c.response==='accept') throw Error('Окончательный отказ сохраняется, пока NPC сам не возобновит контакт.');
    if (prior?.closed&&c.response==='initiate'&&(!c.reopen_evidence?.trim()||c.reopen_evidence===c.evidence||!args.narration.includes(c.reopen_evidence)))
      throw Error('Нужна отдельная наблюдаемая причина нового контакта.');
    if (noInterest&&(args.life_events??[]).some(e=>e.actor===c.npc_id&&e.target==='player'&&['attraction','attachment','romance','liking'].includes(e.key)&&(e.kind==='relationship'||e.amount>0)))
      throw Error('Вежливость и отказ сами по себе не создают романтического сближения.');
    seen.add(c.npc_id);
    const record={npc_id:c.npc_id,response:c.response,closed:c.terminal===true||!!prior?.closed&&c.response!=='initiate',known_name:c.known_name??prior?.known_name??null,
      offered_contact:!!c.offered_contact||!!prior?.offered_contact,at_seconds:at};
    Object.defineProperty(contacts,c.npc_id,{value:record,enumerable:true,configurable:true});
    if (record.known_name) known[c.npc_id]={id:c.npc_id,name:record.known_name,last_location:computed?.observed?.find(o=>o.id===c.npc_id)?.location??world.scene.location,seen_at:at};
    events.push({id:'contact:'+args.turn_id+':'+c.npc_id,kind:'contact',at_seconds:at,body:{...record,evidence:c.evidence}});
  }
  return {contacts,events};
}

function normalizedForecastPlan(plan) {
  if(plan.kind!=='journey') return canonical(plan);
  const episodes=plan.episodes?.map(episode=>episode.kind==='visit'
    ?{...episode,seconds:episode.seconds??10,npc_ids:episode.npc_ids??[]}
    :{...episode,...(typeof episode.to==='string'?{to:episode.to.trim()}:{} )});
  return canonical({...plan,...(episodes?{episodes}:{})});
}

const forecastError=message=>Object.assign(Error(message),{code:'technical'});

export async function prepareForecast(db,owner,world,state,plan,settings) {
  const prepared=normalizedForecastPlan(plan);
  const result=await forecastMcp(db,owner,world,state,prepared,settings);
  await db.batch([
    db.prepare('DELETE FROM continuity_forecasts WHERE owner=? AND world_id=? AND revision<?')
      .bind(owner,world.id,world.revision),
    db.prepare(`INSERT OR IGNORE INTO continuity_forecasts(owner,world_id,revision,resolution_key,plan)
      SELECT owner,id,revision,?,? FROM universes WHERE owner=? AND id=? AND revision=?`)
      .bind(result.key,JSON.stringify(prepared),owner,world.id,world.revision)
  ]);
  return result;
}

export async function verifyForecast(db,owner,world,state,args,settings) {
  const key=args.resolution_key;
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/u.test(key))
    throw forecastError('Для сохранения передайте ключ из plan_result.key.');
  const saved=await db.prepare(`SELECT plan FROM continuity_forecasts
    WHERE owner=? AND world_id=? AND revision=? AND resolution_key=?`)
    .bind(owner,world.id,world.revision,key).first();
  if(!saved&&!args.plan)
    throw forecastError('Ключ не найден для текущей ревизии. Получите свежий прогноз.');
  if(saved&&args.plan&&JSON.stringify(normalizedForecastPlan(args.plan))!==saved.plan)
    throw forecastError('Переданный план отличается от плана этого прогноза. Используйте ключ без поля plan или рассчитайте изменённый план заново.');
  // Older clients can still submit the exact plan and key issued before forecasts were stored.
  const plan=saved?JSON.parse(saved.plan):canonical(args.plan);
  const result=await forecastMcp(db,owner,world,state,plan,settings);
  if(result.key!==key)
    throw forecastError(saved?'Условия прогноза изменились. Получите свежий прогноз.':'Ключ не соответствует этому плану и ревизии. Получите свежий прогноз.');
  return result;
}
