// Historical evidence is indexed once per universe. An observation is never a placement.
const legacyIndexVersion=2;
const normalizedLegacy=value=>String(value??'').normalize('NFC').trim().toLocaleLowerCase('ru').replaceAll('ё','е');
const russianSentence=(text)=>text.split(/(?<=[.!?])\s+|[\n;]/u).map(s=>s.trim()).filter(Boolean);
const regexName=text=>text.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&');
const currentSeconds=scene=>scene.elapsed_seconds??(scene.elapsed_minutes??0)*60;
const sceneDiff=entry=>entry?.changes?.filter(c=>c.section==='scene').flatMap(c=>c.fields??[])??[];
const secondDiff=fields=>fields.find(x=>x.field==='Секунд с начала учёта');
const publicNPC=n=>n.life?.withhold_identity!==true;
export function historyIndex(world,prior,rows) {
  const known=Object.fromEntries(Object.entries(prior.known??{}).map(([id,value])=>[id,value.source?.type==='committed_journey'?{...value}:{...value,last_location:null,seen_at:null,source:value.source??'previous_index'}]));
  const memories={},locations=new Set([world.scene.location]);
  const clockSamples=[];
  const entries=new Map();
  for (const row of rows) entries.set(row.revision,{row,entry:JSON.parse(row.version_changes??'{}')});
  for (const entry of world.history??[]) {
    const present=entries.get(entry.revision);
    entries.set(entry.revision,{...present,entry:present?.entry?.changes?.length?present.entry:entry});
  }
  const npcByName=new Map();
  for(const npc of world.npcs.filter(publicNPC)) {
    const label=normalizedLegacy(npc.name.split(' (')[0]);
    if(npcByName.has(label)) npcByName.set(label,null); else npcByName.set(label,npc);
  }
  for(const npc of world.npcs.filter(publicNPC)) {
    const full=normalizedLegacy(npc.name);
    if(!npcByName.has(full)) npcByName.set(full,npc);
    const alias=npc.name.match(/\(([^)]+)\)$/u)?.[1];
    if(alias&&!npcByName.has(normalizedLegacy(alias))) npcByName.set(normalizedLegacy(alias),npc);
  }
  const take=(npc,source,loc=null,at=null)=>{
    if(!npc||!publicNPC(npc)) return;
    const previous=Object.hasOwn(known,npc.id)?known[npc.id]:null;
    known[npc.id]={id:npc.id,name:npc.name,role:npc.role,last_location:loc??previous?.last_location??null,
      seen_at:loc?at:previous?.seen_at??null,source:loc||!previous?.last_location?source:previous.source};
  };
  const remember=(npc,row,text,quote)=>{
    const event={kind:'memory',text:text.slice(0,450),...(quote?{quote}:{}),turn:row.turn_number,source_turn_id:row.turn_id};
    const items=memories[npc.id]??=[];
    if(!items.some(e=>e.source_turn_id===event.source_turn_id&&e.text===event.text)) items.push(event);
    memories[npc.id]=items.slice(-8);
  };
  let location=null, elapsed=null, origin=null;
  const ordered=[...entries.values()].sort((a,b)=>a.entry.revision-b.entry.revision);
  for(const {entry,row} of ordered) {
    const fields=sceneDiff(entry);
    const locationChange=fields.find(f=>f.field==='Место');
    if(locationChange) for(const item of [locationChange.before,locationChange.after]) if(item) locations.add(item);
    const seconds=secondDiff(fields);
    const turnSeconds=JSON.parse(row?.audit??'{}').at_seconds;
    if(Number.isSafeInteger(turnSeconds)) elapsed=turnSeconds;
    else if(seconds&&Number.isSafeInteger(Number(seconds.after))) elapsed=Number(seconds.after);
    const stamp=fields.find(f=>f.field==='Время');
    if(stamp) clockSamples.push({revision:entry.revision,turn:row?.turn_number??null,before:stamp.before,after:stamp.after,seconds:elapsed});
    const source=row?{type:'saved_turn',id:row.turn_id,turn:row.turn_number}:{type:'scene_revision',revision:entry.revision};
    const nextLocation=locationChange?.after??location;
    const after=fields.find(f=>f.field==='Участники')?.after;
    // A scene location may describe the player on the other side of a door. No positions are
    // restored from a participant list without direct evidence of the NPC's position.
    for(const name of (after??'').split(', ')) {
      const npc=npcByName.get(normalizedLegacy(name));
      const shared=nextLocation&&/(?:общий офис|кухня)/iu.test(nextLocation)&&!/коридор|кабинет/iu.test(nextLocation);
      take(npc,source,shared?nextLocation:null,elapsed);
    }
    if(row) {
      const audit=JSON.parse(row.audit??'{}');
      for(const id of audit.speakers??[]) take(world.npcs.find(n=>n.id===id),source);
      const header=row.narration.split('\n').find(Boolean)??'';
      if(row.turn_number===1&&(elapsed===0||elapsed===null)&&/(?:^|\s)\d{1,2}:\d{2}(?:\b|$)/u.test(header)) {
        const label=stamp?.after||header.replace(/.*?(\d{1,2} [а-яё]+ \d{4})[^\n]*?(\d{2}:\d{2})(?:.*)/iu,'$1 · $2');
        if(label.length<=180) origin={label,at:0,source};
      }
      for(const [name,npc] of npcByName) {
        if(!npc) continue;
        const exchange=new RegExp(`заказывает у ${regexName(name.replace(/а$/u,''))}(?:а|ы|и|я)?\\s+[^.!?\\n]{1,260}?${regexName(name)}\\s+отвечает \u00ab([^\u00bb]{1,150})\u00bb`,'iu');
        const match=row.narration.match(exchange);
        if(match) { take(npc,source); remember(npc,row,match[0],match[1]); }
      }
      for(const sentence of russianSentence(row.narration)) {
        for(const [name,npc] of npcByName) {
          if(!npc) continue;
          const n=normalizedLegacy(sentence);
          const head=new RegExp(`(?:^|[;,]\\s+)${regexName(name)}\\s+`,'u');
          const speech=new RegExp(`(?:^|[;,]\\s+)${regexName(name)}\\s+(?:говорит|отвечает|спрашивает|предлагает|здоровается|замечает тебя)`,'u');
          if(speech.test(n)) take(npc,source);
          const inRoom=new RegExp(`(?:^|[;,]\\s+)${regexName(name)}\\s+(?:[^.;]{0,100}?\\s+)?(?:уходит|заходит|возвращается|входит)\\s+в\\s+(бухгалтерию|(?:свой )?кабинет|кухню|общий офис)(?=[\\s.,;]|$)`,'u');
          if(inRoom.test(n)) {
            take(npc,source);
            const room=n.match(inRoom)?.[1];
            if(room==='бухгалтерию') locations.add('Бухгалтерия');
            if(room==='свой кабинет') take(npc,source,'Свой кабинет',elapsed);
            if(room==='общий офис') take(npc,source,'Общий офис',elapsed);
          }
          if(head.test(n)&&/уходит в бухгалтерию/u.test(n)) take(npc,source,'Бухгалтерия',elapsed);
          const reply=new RegExp(`${regexName(name)}\\s+отвечает\\s+[«„"]`,'u');
          if(reply.test(n)&&/заказывает у /u.test(n)) {
            take(npc,source);
            const excerpt=sentence.slice(sentence.search(/заказывает у /iu));
            remember(npc,row,excerpt,sentence.match(/[«„"]([^»“"]+)[»“"]/u)?.[1]);
          }
          if(new RegExp(`пересылает тебе рабочие контакты\\s+${regexName(name)}(?:а|я)?(?=[\\s.,;]|$)`,'u').test(n)) take(npc,source);
        }
      }
    }
    location=nextLocation;
  }
  for(const id of world.scene.present) {
    const npc=world.npcs.find(n=>n.id===id);
    take(npc,{type:'current_scene'},null,currentSeconds(world.scene));
  }
  const originalOrigin=world.scene.clock_origin;
  const suspect=!!originalOrigin?.at&&clockSamples.some(s=>s.seconds!==null&&s.seconds<originalOrigin.at&&/\b\d{1,2}:\d{2}\b/u.test(s.after??''));
  return {version:legacyIndexVersion,known,memories,locations:[...locations].filter(Boolean),clock:{origin,suspect,samples:clockSamples.slice(-16)}};
}

export async function ensureHistoryIndex(db,owner,row) {
  if(!row) return row;
  const state=JSON.parse(row.continuity??'{}');
  if(state.history_index?.version===legacyIndexVersion) return row;
  const world={...JSON.parse(row.payload),revision:row.revision};
  const {results}=await db.prepare('SELECT revision,turn_id,turn_number,narration,audit,version_changes FROM game_turns WHERE owner=? AND world_id=? ORDER BY revision').bind(owner,world.id).all();
  const index=historyIndex(world,state,results);
  const next={...state,known:index.known,history_index:{...index,known:undefined}};
  const prev=row.continuity??'{}';
  const written=await db.prepare(`INSERT INTO continuity_state(owner,world_id,state)
    SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM universes WHERE owner=? AND id=? AND revision=?)
    ON CONFLICT(owner,world_id) DO UPDATE SET state=excluded.state WHERE continuity_state.state=?`)
    .bind(owner,world.id,JSON.stringify(next),owner,world.id,world.revision,prev).run();
  if(written.meta.changes) return {...row,continuity:JSON.stringify(next)};
  const saved=await db.prepare('SELECT state FROM continuity_state WHERE owner=? AND world_id=?').bind(owner,world.id).first();
  if(JSON.parse(saved?.state??'{}').history_index?.version===legacyIndexVersion) return {...row,continuity:saved.state};
  throw Object.assign(Error('Состояние изменилось при миграции; повторите запрос.'),{code:'revision_conflict'});
}
