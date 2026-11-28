import {definePlace,defineVehicle} from './place-index.js';
import {ensureHistoryIndex} from './legacy-index.js';
import {nextVersion,stored} from './api.js';
import {controlAudit} from './controls.js';
import {continuityStateWrite,boundedText,perceptionTags,intentChannels,realContinuity,readContinuityWorld,activeNpc,npcAvailability,worldEventGenres} from './continuity.js';
import {validateWorld} from '../web/model.js';
import {elapsedSeconds,advanceClock} from './mcp.js';

const correctableTags=new Set(['headphones','no_sight','no_hearing','phone_off','do_not_disturb','unavailable','noisy','closed_door','on_call','distracted']);
const permittedAccess=new Set(['open','closed','blocked','restricted']);
const ownerActions=new Set(['time','repair_preview','repair','route','tag','draft','discard_draft','retry','backup_v6','intention','waiting_limit','backup_v621','clock_preview','clock_repair','history_review','history_annotate','place','vehicle','world_events','literary_style']);
export const continuityOwnerAction=name=>ownerActions.has(name);

export function cleanIntention(raw,world,state,now,sourceEvidence) {
  const actor=world.npcs.find(n=>n.id===raw.actor);
  const target=raw.target==='player'||world.npcs.some(n=>n.id===raw.target);
  if (!activeNpc(actor)||!target||raw.actor===raw.target||!intentChannels.includes(raw.channel)) throw Error('Проверьте участников и способ контакта.');
  const id=boundedText(raw.id,100),text=boundedText(raw.text,1000),source=boundedText(raw.source,400);
  if (!/^[\p{L}\p{N}_.:-]+$/u.test(id)||!text||!source||!Number.isSafeInteger(raw.earliest)||raw.earliest<=now||raw.earliest>599999999||
      raw.expires!==undefined&&(!Number.isSafeInteger(raw.expires)||raw.expires<raw.earliest||raw.expires>599999999)) throw Error('Уточните источник, текст и будущий срок намерения.');
  if (Object.hasOwn(state.intents??{},id)) throw Error('Такое намерение уже существует.');
  if (sourceEvidence&&!sourceEvidence.includes(source)) throw Error('Основание намерения должно быть явно установлено в текущей сцене.');
  if (sourceEvidence&&['alarm','hazard'].includes(raw.channel)) throw Error('Опасность должна происходить из установленного механизма мира или авторской настройки.');
  const location=boundedText(raw.location,180);
  if (['in_person','alarm','hazard'].includes(raw.channel)&&!location) throw Error('Для очного события укажите место.');
  return {id,actor:actor.id,target:raw.target,channel:raw.channel,text,source,location,created:now,earliest:raw.earliest,expires:raw.expires,
    priority:Math.max(0,Math.min(5,Number(raw.priority)||0)),urgent:raw.urgent===true,requires_reply:raw.requires_reply===true,
    volume:['whisper','normal','loud'].includes(raw.volume)?raw.volume:'normal',door:raw.door===true,
    distance:Math.max(1,Math.min(100,Number(raw.distance)||1)),status:'pending',category:boundedText(raw.category,80)};
}

export function validateNewIntentions(args,world,state,commitAt) {
  const intentions={...state.intents};
  for (const raw of args.intentions??[]) {
    if (!world.scene.present.includes(raw.actor)||!args.speakers?.includes(raw.actor)) throw Error('Инициатор должен быть доступен в подтверждённом эпизоде.');
    const entry=cleanIntention(raw,world,{intents:intentions},commitAt,args.narration);
    Object.defineProperty(intentions,entry.id,{value:entry,enumerable:true,configurable:true});
  }
  if (Object.keys(intentions).length>200) {
    for (const item of Object.values(intentions).sort((a,b)=>a.earliest-b.earliest)) {
      if (!['pending','deferred'].includes(item.status)) delete intentions[item.id];
      if (Object.keys(intentions).length<=200) break;
    }
  }
  if (Object.keys(intentions).length>200) throw Error('Очередь намерений этой вселенной заполнена.');
  return intentions;
}

const receiptGuard='EXISTS(SELECT 1 FROM universes WHERE owner=? AND id=? AND revision=?)';
export async function continuityOwner(db,owner,input) {
  if (['backup_v6','backup_v621'].includes(input.action)) {
    const offset=Number.isSafeInteger(input.after)?input.after:0;
    const table=input.action==='backup_v621'?'v621_snapshot':'v6_snapshot';
    const {results}=await db.prepare('SELECT rowid AS cursor,source_table,owner,record FROM '+table+' WHERE owner=? AND rowid>? ORDER BY rowid LIMIT 8').bind(owner,offset).all();
    return {rows:results,next:results.length===8?results.at(-1).cursor:null};
  }
  let row=await ensureHistoryIndex(db,owner,await readContinuityWorld(db,owner,input.world_id));
  if (!row) throw Error('Вселенная не найдена.');
  let world=stored(row);
  let state=JSON.parse(row.continuity);
  if (input.action==='draft') {
    await db.prepare('DELETE FROM continuity_drafts WHERE owner=? AND world_id=? AND expires_at<=?').bind(owner,world.id,Date.now()).run();
    const draft=await db.prepare('SELECT turn_id,code,reason,action_id,expires_at,request FROM continuity_drafts WHERE owner=? AND world_id=? AND expires_at>?').bind(owner,world.id,Date.now()).first();
    return {draft:draft?{...draft,request:JSON.parse(draft.request)}:null,revision:world.revision};
  }
  let reviewedTurn;
  if (['history_review','history_annotate'].includes(input.action)) {
    const id=boundedText(input.actor,100);
    const picked=input.turn_number??null;
    if(picked!==null&&(!Number.isSafeInteger(picked)||picked<1)) throw Error('Введите номер записанного хода.');
    const turn=await db.prepare('SELECT turn_id,turn_number,revision,narration,version_changes FROM game_turns WHERE owner=? AND world_id=? AND (? IS NULL OR turn_number=?) ORDER BY turn_number DESC LIMIT 1').bind(owner,world.id,picked,picked).first();
    if(!turn) throw Error('Нет записанного игрового хода для сверки.');
    const saved=await db.prepare("SELECT record FROM v6_snapshot WHERE owner=? AND source_table='universes' AND json_extract(record,'$.id')=? AND json_extract(record,'$.revision')=?")
      .bind(owner,world.id,turn.revision-1).first();
    if(!saved) throw Error('Для этого хода нет снимка непосредственно перед записью.');
    const earlier=JSON.parse(JSON.parse(saved.record).payload);
    const npc=earlier.npcs.find(n=>n.id===id);
    if(!npc) throw Error('Персонаж не найден в снимке.');
    const sceneFields=JSON.parse(turn.version_changes).changes?.filter(c=>c.section==='scene').flatMap(c=>c.fields??[])??[];
    const location=sceneFields.find(f=>f.field==='Место')?.after??earlier.scene.location;
    if((npc.life?.plans??[]).some(p=>p.due_seconds<=elapsedSeconds(world.scene))) throw Error('Для этой сверки сначала потребуется проверить план персонажа.');
    const review={turn:turn.turn_number,turn_id:turn.turn_id,npc_id:id,actor:npc.name,location,
      original:turn.narration,technical_result:npcAvailability(earlier,npc,location,elapsedSeconds(earlier.scene),state),
      suggestion:'Отметить проверку присутствия как технически недостоверную. Исходный текст, разговоры и передачи остаются без изменений.'};
    const proof=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([owner,world.id,world.revision,review])));
    const preview_key=Array.from(new Uint8Array(proof),x=>x.toString(16).padStart(2,'0')).join('');
    if(input.action==='history_review') return {review,revision:world.revision,preview_key};
    if(input.apply!==true||input.preview_key!==preview_key||row.action_id||review.technical_result!=='available')
      throw Error('Примените свежий предпросмотр к подтверждённому техническому расхождению.');
    reviewedTurn=review;
  }
  if (input.expected_revision!==world.revision) throw Error('Состояние изменилось. Откройте свежую версию.');
  if (input.action==='discard_draft'||input.action==='retry') {
    const key=[owner,world.id];
    const statement=input.action==='retry'?db.prepare('DELETE FROM rejected_turns WHERE owner=? AND world_id=? AND revision=?').bind(...key,world.revision)
      :db.prepare('DELETE FROM continuity_drafts WHERE owner=? AND world_id=?').bind(...key);
    await statement.run();
    return {revision:world.revision};
  }
  const action=input.action;
  let next=structuredClone(world), details, reason=boundedText(input.reason,400);
  if (action==='history_annotate') {
    const notes=state.history_reviews??[];
    if(notes.some(note=>note.turn_id===reviewedTurn.turn_id&&note.npc_id===reviewedTurn.npc_id)) return {revision:world.revision};
    details={turn:reviewedTurn.turn,turn_id:reviewedTurn.turn_id,npc_id:reviewedTurn.npc_id,technical_result:reviewedTurn.technical_result};
    state.history_reviews=[...notes,details].slice(-40);
    reason='Владелец отметил расхождение проверки присутствия с исходным снимком. Записанный ход не переписан.';
  } else if (['clock_preview','clock_repair'].includes(action)) {
    const clock=state.history_index?.clock;
    if(!clock?.origin||!clock.suspect||state.clock_review) {
      if(action==='clock_preview') return {preview:null,revision:world.revision};
      throw Error('Для этой вселенной нет неподтверждённой поправки часов.');
    }
    const elapsed=elapsedSeconds(world.scene);
    const {label,at}=clock.origin;
    const after=advanceClock(label,elapsed-at,world.scene.time);
    details={before:world.scene.time,after,elapsed_seconds:elapsed,before_origin:world.scene.clock_origin,after_origin:{label,at},source:clock.origin.source};
    const proof=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([owner,world.id,world.revision,details])));
    const preview_key=Array.from(new Uint8Array(proof),x=>x.toString(16).padStart(2,'0')).join('');
    if(action==='clock_preview') return {preview:details,preview_key,revision:world.revision};
    if(input.preview_key!==preview_key||input.apply!==true||row.action_id||state.clock?.mode==='real') throw Error('Примените свежий предпросмотр после сохранения хода и остановки реальных часов.');
    next.scene={...next.scene,time:after,clock_origin:{label,at}};
    state.clock_review={...details,reviewed_revision:world.revision};
    reason='Владелец подтвердил поправку отображаемых часов. Игровые секунды и сроки событий сохранены.';
  } else if (action==='time') {
    const mode=input.time_mode, policy=input.player_policy??state.clock?.policy??'protected';
    if (!['ordinary','paused','real'].includes(mode)||!['protected','passive'].includes(policy)) throw Error('Проверьте режим времени и условия отсутствия.');
    const agreement=boundedText(input.agreement,400);
    if (mode==='real'&&(!agreement||input.clock_consent!==true)) throw Error('Подтвердите условия отсутствия игрока.');
    if (row.action_id) throw Error('Сначала завершите ход с решением судьи.');
    const at=Date.now();
    const synced=await realContinuity(db,owner,row,at);
    if (synced.action_id||synced.revision!==row.revision&&!synced.catchup_seconds) throw Error('Состояние изменилось. Откройте свежую версию.');
    row=synced; world=stored(row); state=JSON.parse(row.continuity); next=structuredClone(world);
    const before=state.clock??{mode:'ordinary'};
    state.clock={mode,policy,agreement:agreement||before.agreement,anchor:mode==='real'?at:null};
    details={before,after:state.clock};
    reason='Настройка течения времени владельцем.';
  } else if (action==='literary_style') {
    if (row.action_id) throw Error('Сначала завершите ход с решением судьи.');
    const style=input.style,direction=boundedText(input.direction??state.literary_style?.direction,400);
    if (!['brief','standard','expanded','book','custom'].includes(style)||style==='custom'&&!direction)
      throw Error('Выберите литературный стиль или опишите пользовательский стиль.');
    const before=state.literary_style??{style:'standard'};
    const quote_mode=input.quote_mode??before.quote_mode??'verbatim';
    if (!['verbatim','literary'].includes(quote_mode)) throw Error('Неизвестный режим цитирования.');
    const narrative_scale=input.narrative_scale??before.narrative_scale??'auto';
    if (!['auto','short','scene','event','climax','chapter'].includes(narrative_scale)) throw Error('Неизвестный масштаб повествования.');
    const viewpoint=input.viewpoint??before.viewpoint??'strict';
    if (!['strict','public_cutaways'].includes(viewpoint)) throw Error('Неизвестная настройка точки наблюдения.');
    const example=boundedText(input.example??before.example,800);
    const genre=boundedText(input.literary_genre??before.genre,100);
    const presentation=boundedText(input.presentation??before.presentation,400);
    state.literary_style={style,...(genre?{genre}:{}),...(presentation?{presentation}:{}),...(direction?{direction}:{}),...(quote_mode==='literary'?{quote_mode}:{}),
      ...(narrative_scale==='auto'?{}:{narrative_scale}),...(viewpoint==='strict'?{}:{viewpoint}),...(example?{example}:{})};
    details={before,after:state.literary_style};
    reason='Настройка литературного стиля владельцем.';
  } else if (action==='world_events') {
    if (row.mode!=='creative'||row.action_id) throw Error('Изменить генерацию может автор в творческом режиме между ходами.');
    const before=state.world_events??null;
    if (input.genre===null) delete state.world_events;
    else {
      if (typeof input.genre!=='string'||!Object.hasOwn(worldEventGenres,input.genre)) throw Error('Неизвестный жанр событий.');
      state.world_events={genre:input.genre,location:world.scene.location,since:elapsedSeconds(world.scene)};
    }
    details={before,after:state.world_events??null};
    reason='Настройка событий мира владельцем.';
  } else if (action==='intention') {
    if (row.mode!=='creative') throw Error('Прямая настройка намерения доступна владельцу в творческом режиме.');
    if (!input.intention||typeof input.intention!=='object') throw Error('Укажите намерение персонажа.');
    const entry=cleanIntention(input.intention,world,state,elapsedSeconds(world.scene));
    if (Object.keys(state.intents??{}).length>=200) throw Error('Очередь намерений заполнена.');
    state.intents={...state.intents,[entry.id]:entry};
    reason=entry.source;
    details={id:entry.id,actor:entry.actor,earliest:entry.earliest};
  } else if (action==='waiting_limit') {
    const seconds=Number(input.seconds);
    if (!Number.isSafeInteger(seconds)||seconds<60||seconds>86400) throw Error('Предел ожидания должен быть от минуты до суток.');
    details={before:state.wait_limit??21600,after:seconds};
    state.wait_limit=seconds;
    reason='Настройка предела условного ожидания.';
  } else if (action==='place') {
    if (row.mode!=='creative') throw Error('Авторская настройка места доступна в творческом режиме.');
    const place=definePlace(state,input.place??{},reason||'Место установлено владельцем.');
    state.places=[...(state.places??[]).filter(item=>item.id!==place.id),place];
    details=place; reason||='Место установлено владельцем.';
  } else if (action==='vehicle') {
    if (row.mode!=='creative') throw Error('Авторская настройка транспорта доступна в творческом режиме.');
    const vehicle=defineVehicle(world,state,input.vehicle??{});
    state.vehicles={...state.vehicles,[vehicle.id]:vehicle};
    details=vehicle; reason||='Транспорт установлен владельцем.';
  } else if (action==='route') {
    const from=boundedText(input.from,180),to=boundedText(input.to,180),seconds=Number(input.seconds),access=input.access;
    if (!from||!to||from===to||!Number.isInteger(seconds)||seconds<1||seconds>172800||!permittedAccess.has(access)) throw Error('Проверьте адреса, длительность и доступность перехода.');
    if (row.mode!=='creative') throw Error('Добавление перехода доступно владельцу в творческом режиме.');
    if(input.travel_mode!==undefined&&input.travel_mode!=='vehicle') throw Error('Неизвестный способ движения.');
    const routes=(state.routes??[]).filter(r=>r.travel_mode!==input.travel_mode||!(r.from===from&&r.to===to)&&!(r.both&&r.from===to&&r.to===from));
    if (routes.length>=200) throw Error('Слишком много переходов в одной вселенной.');
    const route={from,to,seconds,access,both:input.both!==false,...(input.travel_mode?{travel_mode:input.travel_mode}:{})};
    state.routes=[...routes,route]; details=route; reason||='Установлен переход.';
  } else if (action==='tag') {
    if (row.mode!=='creative') throw Error('Добавление состояния доступно владельцу в творческом режиме.');
    if (!['player',...world.npcs.map(n=>n.id)].includes(input.actor)||!perceptionTags.includes(input.tag)||typeof input.enabled!=='boolean') throw Error('Проверьте персонажа и тег восприятия.');
    state.tags={...state.tags,[input.actor]:{...state.tags?.[input.actor],[input.tag]:input.enabled}};
    details={actor:input.actor,tag:input.tag,after:input.enabled}; reason||='Установлено состояние восприятия.';
  } else if (action==='repair_preview'||action==='repair') {
    const npc=world.npcs.find(n=>n.id===input.actor);
    if (!reason||!npc) throw Error('Выберите персонажа и укажите основание ремонта.');
    const field=input.field;
    if (field==='known_location') {
      const location=boundedText(input.value,180);
      const explicit=state.known?.[npc.id]?.last_location;
      if (!location||location!==explicit&&!(world.scene.present.includes(npc.id)&&world.scene.location===location))
        throw Error('Новое местоположение должно совпадать с подтверждённой сценой или записью наблюдения.');
      details={actor:npc.id,field,before:npc.life?.location??'',after:location};
      next.npcs.find(n=>n.id===npc.id).life={...npc.life,location};
    } else if (field==='presence') {
      const requested=input.value===true;
      const grounded=activeNpc(npc)&&!!npc.life?.location&&npc.life.location===world.scene.location&&!state.tags?.[npc.id]?.unavailable&&!state.tags?.[npc.id]?.asleep;
      if (requested!==grounded) throw Error('Состав должен следовать подтверждённому местоположению и доступности NPC.');
      const previous=world.scene.present.includes(npc.id);
      next.scene.present=requested?[...new Set([...next.scene.present,npc.id])]:next.scene.present.filter(id=>id!==npc.id);
      details={actor:npc.id,field,before:previous,after:requested};
    } else if (field==='tag'&&correctableTags.has(input.tag)&&input.value===false) {
      details={actor:npc.id,field,tag:input.tag,before:state.tags?.[npc.id]?.[input.tag]===true,after:false};
      state.tags={...state.tags,[npc.id]:{...state.tags?.[npc.id],[input.tag]:false}};
    } else throw Error('Это поле недоступно для технического ремонта.');
    const proof=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([owner,world.id,world.revision,details,reason])));
    const key=Array.from(new Uint8Array(proof),x=>x.toString(16).padStart(2,'0')).join('');
    if (action==='repair_preview') return {preview:{...details,reason},preview_key:key,revision:world.revision};
    if (input.apply!==true||input.preview_key!==key) throw Error('Примените ремонт после предпросмотра.');
    if (row.action_id) throw Error('Сначала сохраните ход с решением судьи.');
  } else throw Error('Неизвестная команда.');
  const saved=nextVersion(world,validateWorld(next),'Управление вселенной',[
    {section:'scene',kind:'edit',label:action==='repair'?'Технический ремонт':'Настройки вселенной',fields:[{field:'Причина',before:'',after:reason}]}]);
  const {revision,updatedAt,...payload}=saved;
  const key=[owner,world.id,world.revision];
  const write=continuityStateWrite(db,owner,world.id,state,receiptGuard,key);
  const audit=controlAudit(db,owner,world,revision,action,reason,JSON.stringify(details),updatedAt);
  const update=db.prepare('UPDATE universes SET revision=?,updated_at=?,payload=? WHERE owner=? AND id=? AND revision=?').bind(revision,updatedAt,JSON.stringify(payload),...key);
  const results=await db.batch([write,audit,update]);
  if (!results.at(-1).meta.changes) throw Error('Состояние изменилось. Откройте свежую версию.');
  return {revision,...(action==='repair'?{repair:{...details,reason}}:{})};
}
