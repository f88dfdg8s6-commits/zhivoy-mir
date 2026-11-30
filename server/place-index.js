const placeWords=value=>String(value??'').normalize('NFC').trim().toLocaleLowerCase('ru').replaceAll('ё','е').replace(/\s+/g,' ');
const nameOfRoom=label=>placeWords(label.split(',').at(-1));
const placeScope=world=>{
  const label=placeWords(world.scene.location);
  const city=label.split(',')[0]?.trim();
  return label.includes(',')?city:null;
};
const doorwayCache=new WeakMap();
export function namedDoorways(world,state) {
  let worlds=doorwayCache.get(state);
  if (!worlds) {worlds=new WeakMap();doorwayCache.set(state,worlds);}
  if (!worlds.has(world)) worlds.set(world,deriveNamedDoorways(world,state));
  return worlds.get(world);
}

// A named doorway establishes an adjacent room. Occupancy uses the NPC's own state.
function deriveNamedDoorways(world,state) {
  const known=[world.scene.location,...(state.history_index?.locations??[]),...(state.learned_locations??[])];
  const result=new Map();
  for (const label of known) {
    const parts=label.split(',').map(part=>part.trim());
    const name=parts.at(-1)?.match(/^.+?\s+у кабинета (.+)$/iu)?.[1];
    if (!name||parts.length<2) continue;
    const room='Кабинет '+name;
    const full=[...parts.slice(0,-1),room].join(', ');
    const owner=world.npcs.filter(npc=>{
      const seen=state.known?.[npc.id];
      if (!seen||!/^свой кабинет$/u.test(placeWords(seen.last_location))) return false;
      const given=placeWords(seen.name??'').split(' ');
      const named=placeWords(name).split(' ');
      return given.length>=2&&named.length===given.length&&given.every((word,i)=>
        named[i]===word||named[i]===word.replace(/ий$/u,'ия')||named[i]===word+'а'||named[i]===word+'я');
    });
    const aliases=[room];
    if (owner.length===1) aliases.push('Свой кабинет');
    result.set(placeWords(full),{id:'doorway:'+placeWords(full),from:label,label:full,aliases,owner:owner.length===1?owner[0].id:null});
  }
  return [...result.values()];
}

function doorwayRoom(world,state,label,npc) {
  const raw=placeWords(label);
  const doors=namedDoorways(world,state).filter(door=>
    door.id===raw||placeWords(door.label)===raw||door.aliases.some(alias=>placeWords(alias)===raw)&&
    (raw!=='свой кабинет'||!npc||door.owner===npc.id));
  return doors.length===1?doors[0]:null;
}

export function resolvedPlaceLabel(world,state,label,from=world.scene.location) {
  const registered=registeredPlace(state,label);
  if (registered&&registered.known!==false) return geographicLabel(state,registered);
  const room=doorwayRoom(world,state,label);
  if (room&&(placeWords(label)!=='свой кабинет'||placeWords(room.from)===placeWords(from))) return room.label;
  const raw=placeWords(label);
  if (!raw) return label;
  const candidates=[world.scene.location,...(state.history_index?.locations??[]),...(state.learned_locations??[]),...(state.places??[]).map(room=>room.label)];
  return candidates.find(candidate=>placeRef(world,state,candidate)===raw)??label;
}

const placeCache=new WeakMap();
export function placeRef(world,state,label,npc) {
  let byState=placeCache.get(world);
  if(!byState) {byState=new WeakMap();placeCache.set(world,byState);}
  let entries=byState.get(state);
  if(!entries) {entries=new Map();byState.set(state,entries);}
  const key=JSON.stringify([label,npc?.id]);
  if(!entries.has(key)) entries.set(key,resolvePlaceRef(world,state,label,npc));
  return entries.get(key);
}
function resolvePlaceRef(world,state,label,npc) {
  const raw=placeWords(label);
  if(!raw) return null;
  const added=registeredPlace(state,label);
  if(added) return added.id;
  const values=[world.scene.location,...(state.history_index?.locations??[]),...(state.learned_locations??[])];
  const city=placeScope(world)??values.map(v=>placeWords(v)).find(v=>v.includes(',')&&/офис[а-я]*/u.test(v))?.split(',')[0]?.trim();
  const officeNames=[...new Set(values.flatMap(v=>{
    const found=placeWords(v).split(',').map(x=>x.trim()).find(x=>/^(?:общий )?офис [а-я]/u.test(x));
    return found?[found.replace(/^(?:общий )?офис /u,'')]:[];
  }))];
  if(!city||officeNames.length!==1||raw.includes(',')&&raw.split(',')[0].trim()!==city) return 'label:'+raw;
  const building='office:'+city+':'+officeNames[0];
  if(/коридор/u.test(raw)&&/офис/u.test(raw)) return building+'/hall';
  if(/бухгалтер(?:ия|ию|ии)$/u.test(raw)) return building+'/accounts';
  if(/кухн(?:я|ю|е|и)(?:\s+офиса.*)?$/u.test(raw)) return building+'/kitchen';
  if(/(?:^|,\s*)(?:свой кабинет|кабинет начальника|кабинет [а-я]+ [а-я]+)$/u.test(raw)) {
    const boss=world.npcs.filter(n=>/начальник|руководител/u.test(placeWords(n.role)));
    if(boss.length===1&&(npc?.id===boss[0].id||!npc)) return building+'/room:'+boss[0].id;
  }
  if(/^(?:общий офис|рабочее место [а-я]+|(?:общий )?офис .+)$/u.test(raw)||
     raw.includes('офис')&&/(?:рабочее место|стол [а-я]+|офис(?: морской логистики)?)$/u.test(raw.replace(/(?:рабочее место|стол) [а-я]+$/u,'рабочее место'))) return building+'/floor';
  return 'label:'+raw;
}
export function sameIndexedPlace(world,state,a,b,npc) {
  if(!a||!b) return false;
  return placeRef(world,state,a,npc)===placeRef(world,state,b);
}
export function inferredOfficeRoute(world,state,from,to) {
  const source=placeRef(world,state,from),target=placeRef(world,state,to);
  if(!source?.startsWith('office:')||!target?.startsWith('office:')||source.split('/')[0]!==target.split('/')[0]) return null;
  const registered=[...(state.history_index?.locations??[]),...(state.learned_locations??[])].some(label=>sameIndexedPlace(world,state,label,to));
  if(!registered) return null;
  const rooms=[source.split('/')[1],target.split('/')[1]];
  if(!rooms.every(room=>!room.startsWith('room:')||rooms.includes('hall'))) return null;
  if(rooms[0]===rooms[1]) return {from,to,seconds:5,access:'open',inferred:true};
  return {from,to,seconds:rooms.includes('hall')?30:45,access:'open',inferred:true};
}
export function proposedOfficePlace(world,state,from,to,draft) {
  if(!draft?.parent||!draft.evidence?.trim()||!to.trim()||to.includes(',')||to.length>60||
      /ворота|улиц|город|здан|замок|закрыт|служебн|охраня|проход|туннел|обход|запасн|кабинет|архив|склад/u.test(placeWords(to))) return null;
  if((state.routes??[]).some(r=>r.access!=='open'&&[r.from,r.to].some(end=>nameOfRoom(end)===nameOfRoom(to)))) return null;
  const base=placeRef(world,state,from);
  if(!base?.startsWith('office:')||!base.endsWith('/hall')&&!base.endsWith('/floor')||!sameIndexedPlace(world,state,draft.parent,from)) return null;
  const id=base.split('/')[0]+'/local:'+nameOfRoom(to);
  return {id,label:to,aliases:[],parent:base,from,seconds:45,source:draft.evidence.trim()};
}

export const spaceCategories=['territory','country','region','city','district','street','building','floor','room','zone','outdoors','vehicle'];

const spatialIndexCache=new WeakMap();
function spatialIndex(places) {
  let index=spatialIndexCache.get(places);
  if (index) return index;
  const byId=new Map(places.map(node=>[node.id,node]));
  const names=new Map(),fullLabels=new Map();
  for (const node of places) {
    const labels=[node.label],seen=new Set([node.id]);
    for (let parent=byId.get(node.parent);parent&&!seen.has(parent.id);parent=byId.get(parent.parent)) {
      seen.add(parent.id);
      labels.unshift(parent.label);
    }
    const full=labels.join(', ');
    fullLabels.set(node.id,full);
    for (const name of new Set([full,node.label,...(node.aliases??[])].map(placeWords)))
      names.set(name,names.has(name)?null:node);
  }
  index={byId,names,fullLabels};
  spatialIndexCache.set(places,index);
  return index;
}

export function geographicLabel(state,node) {
  return spatialIndex(state.places).fullLabels.get(node.id)??node.label;
}

export function registeredPlace(state,label) {
  if (!state.places?.length) return null;
  const raw=placeWords(label);
  const index=spatialIndex(state.places);
  return index.byId.get(raw)??index.names.get(raw)??null;
}

export function buildingOf(state,label) {
  if (!state.places?.length) return null;
  const {byId}=spatialIndex(state.places);
  const visited=new Set();
  for (let node=registeredPlace(state,label);node&&!visited.has(node.id);node=byId.get(node.parent)) {
    if (node.category==='building') return node;
    visited.add(node.id);
  }
  return null;
}

export function placeAccess(state,from,to) {
  if (!state.places?.length) return 'open';
  const {byId}=spatialIndex(state.places);
  const existing=new Set();
  for (let node=registeredPlace(state,from);node&&!existing.has(node.id);node=byId.get(node.parent)) existing.add(node.id);
  const seen=new Set();
  for (let node=registeredPlace(state,to);node&&!seen.has(node.id);node=byId.get(node.parent)) {
    if (node.known===false) return 'unverified';
    if (node.access&&node.access!=='open'&&!existing.has(node.id)) return node.access;
    seen.add(node.id);
  }
  return 'open';
}

export function definePlace(state,input,source) {
  const {id,category,parent,access='open'}=input;
  const label=typeof input.label==='string'?input.label.trim():'';
  const aliases=input.aliases??[];
  if (typeof id!=='string'||!/^place:[a-z0-9_-]{1,60}$/u.test(id)||!label||label.length>70||label.includes(',')||
      !spaceCategories.includes(category)||!['open','closed','blocked','restricted'].includes(access)||
      !Array.isArray(aliases)||aliases.length>8||aliases.some(alias=>typeof alias!=='string'||!alias.trim()||alias.length>70||alias.includes(',')))
    throw Error('Проверьте идентификатор, название, категорию, синонимы и доступность места.');
  const places=state.places??[];
  const nodes=new Map(places.map(node=>[node.id,node]));
  const previous=nodes.get(id),container=nodes.get(parent);
  if (!previous&&places.length>=200) throw Error('Достигнут предел пространственного индекса.');
  if (previous&&(previous.label!==label||previous.parent!==parent||previous.category!==category))
    throw Error('В существующем месте сохраняются название, родитель и категория.');
  if (parent!==undefined&&!container) throw Error('Родительское место не зарегистрировано.');
  if (container&&geographicLabel(state,container).length+label.length+2>180)
    throw Error('Полное название места слишком длинное.');
  const known=input.known===true||previous?.known===true;
  if (known&&container?.known===false) throw Error('Сначала откройте родительское место.');
  const names=new Set([label,...aliases].map(placeWords));
  if (places.some(node=>node.id!==id&&node.parent===parent&&[node.label,...(node.aliases??[])].some(alias=>names.has(placeWords(alias)))))
    throw Error('В этой территории уже есть место с таким названием.');
  return {...previous,id,label,aliases:[...new Set(aliases.map(alias=>alias.trim()))],category,parent,access,known,source:previous?.source??source};
}

export function publicPlaces(state,nearby,location) {
  const current=registeredPlace(state,location);
  const relevant=new Set([current?.id,...nearby.map(route=>route.place_id)]);
  return (state.places??[]).filter(place=>relevant.has(place.id)&&place.known!==false)
    .map(place=>({id:place.id,label:geographicLabel(state,place),aliases:place.aliases,category:place.category??'room',
      ...(place.parent?{parent:place.parent}:{}),access:place.access??'open'}));
}

export async function proposeLocalSpace(world,state,from,to,draft) {
  const room=registeredPlace(state,from);
  if (!room||room.known===false||!['building','floor','room','outdoors','zone'].includes(room.category)||
      !['floor','room','zone'].includes(draft.category)||registeredPlace(state,to)||registeredPlace(state,draft.parent)?.id!==room.id||
      placeAccess(state,'',from)!=='open'||!draft.evidence?.trim()) return null;
  const parts=to.split(',').map(part=>part.trim());
  const label=parts.pop();
  if (parts.length&&placeWords(parts.join(', '))!==placeWords(geographicLabel(state,room))) return null;
  if (!label||label.length>60||
      /(?:замок|закрыт|служебн|охраня|секрет|обход|запасн|туннел|архив|склад)/iu.test(label)) return null;
  if ((state.routes??[]).some(edge=>edge.access!=='open'&&[edge.from,edge.to].some(end=>nameOfRoom(end)===nameOfRoom(label)))) return null;
  if ((state.places??[]).some(node=>node.parent===room.id&&[node.label,...(node.aliases??[])].some(name=>placeWords(name)===placeWords(label)))) return null;
  const key=JSON.stringify([world.id,room.id,draft.category,placeWords(label)]);
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)));
  const id='place:'+Array.from(hash.subarray(0,12),byte=>byte.toString(16).padStart(2,'0')).join('');
  const added=definePlace(state,{id,label,category:draft.category,parent:room.id,known:true},draft.evidence.trim());
  return {...added,seconds:draft.category==='zone'?5:30,from:geographicLabel(state,room)};
}

export function vehicleAt(state,label) {
  const node=registeredPlace(state,label);
  if (!node) return null;
  const {byId}=spatialIndex(state.places);
  const visited=new Set();
  for (let place=node;place&&!visited.has(place.id);place=byId.get(place.parent)) {
    if (place.category==='vehicle') return state.vehicles?.[place.id]??null;
    visited.add(place.id);
  }
  return null;
}

export function defineVehicle(world,state,input) {
  const {id,anchor,driver,owner}=input;
  const node=registeredPlace(state,id),outside=registeredPlace(state,anchor);
  if (node?.category!=='vehicle'||node.id!==id||node.known===false||node.parent||
      !outside||outside.id!==anchor||outside.known===false||vehicleAt(state,anchor)||outside.category==='vehicle')
    throw Error('Выберите открытые пространственные записи машины и её внешнего местоположения.');
  const actors=new Set(['player',...world.npcs.map(n=>n.id)]);
  if (driver!==undefined&&!actors.has(driver)||owner!==undefined&&!actors.has(owner))
    throw Error('Владелец и водитель должны существовать во вселенной.');
  const previous=state.vehicles?.[id];
  if (previous&&previous.anchor!==anchor) throw Error('Перемещение транспорта требует маршрута.');
  return {id,anchor,driver:driver??previous?.driver??null,owner:owner??previous?.owner??null};
}
