import {sameIndexedPlace,placeRef,inferredOfficeRoute,proposedOfficePlace,namedDoorways,resolvedPlaceLabel,registeredPlace,proposeLocalSpace,placeAccess,vehicleAt,buildingOf} from './place-index.js';
import {ensureHistoryIndex} from './legacy-index.js';
import {stored,nextVersion} from './api.js';
import {controlAudit} from './controls.js';
import {advanceNpcPlans,advanceClock,repairedClock,elapsedSeconds} from './mcp.js';
import {validateWorld} from '../web/model.js';
import {riskResult,settledRisks} from './risk.js';
import {applySimulation} from '../web/life.js';

export const continuityColumns="coalesce(z.state,'{}') AS continuity";
export const continuityJoin="LEFT JOIN continuity_state z ON z.owner=u.owner AND z.world_id=u.id";
export const activeNpc=npc=>npc&&!['Погиб','Пропал','Без сознания'].includes(npc.status);
const isObject=x=>x&&typeof x==='object'&&!Array.isArray(x);
const property=(map,id)=>map&&Object.hasOwn(map,id)?map[id]:undefined;
const clockMaximum=599999999;
const placeKey=value=>value?.normalize('NFC').trim().toLocaleLowerCase('ru').replaceAll('ё','е');
const errorCode=(code,message)=>Object.assign(Error(message),{code});
export const boundedText=(value,length)=>typeof value==='string'?value.trim().slice(0,length):'';

export function worldLookup(world,state) {
  const before=elapsedSeconds(world.scene);
  const known={...state.known};
  if (state.history_index) {
    for (const id of world.scene.present) {
      const npc=world.npcs.find(n=>n.id===id);
      if(npc&&!npc.life?.withhold_identity&&!Object.hasOwn(known,id))
        known[id]={id,name:npc.name,role:npc.role,last_location:null,seen_at:null,source:{type:'current_scene'}};
    }
    return known;
  }
  const byName=new Map();
  for (const npc of world.npcs) {
    if (!byName.has(npc.name)) byName.set(npc.name,npc); else byName.set(npc.name,null);
  }
  let place=world.scene.location;
  for (const revision of [...(world.history??[])].reverse()) {
    const fields=revision.changes?.filter(c=>c.section==='scene').flatMap(c=>c.fields??[])??[];
    const location=fields.find(f=>f.field==='Место');
    const participants=fields.find(f=>f.field==='Участники');
    const secondsField=fields.find(f=>f.field==='Секунд с начала учёта');
    for (const name of (participants?.after??'').split(', ')) {
      const npc=byName.get(name);
      if (!npc||npc.life?.withhold_identity||Object.hasOwn(known,npc.id)) continue;
      const when=secondsField?.after!==undefined?Number(secondsField.after):null;
      known[npc.id]={id:npc.id,name:npc.name,role:npc.role,last_location:location?.after||place,seen_at:Number.isSafeInteger(when)?when:null};
    }
    if (location?.before!==undefined) place=location.before;
  }
  for (const id of world.scene.present) {
    const n=world.npcs.find(person=>person.id===id);
    if (n&&n.life?.withhold_identity!==true) known[id]={id,name:n.name,role:n.role,last_location:world.scene.location,seen_at:before};
  }
  return known;
}

function npcPlace(world,npc) {
  return npc.life?.location|| (world.scene.present.includes(npc.id)?world.scene.location:undefined);
}
function officeFloor(place) {
  const normalized=placeKey(place)??'';
  const segments=normalized.split(',').map(x=>x.trim());
  const office=segments.find(x=>/(?:^|\s)офис(?:а|е|у|ом)?(?:\s|$)/u.test(x));
  if (!office||segments.length<2) return null;
  const name=office.match(/^(?:общий |рабочий )?офис\s+(.+)$/u)?.[1]??null;
  return {city:segments[0],name};
}
function equalRoom(actual,scope,state) {
  if (!actual||!scope) return false;
  if (overlaps(actual,scope)) return true;
  const target=placeKey(scope),source=placeKey(actual);
  const officeOnly=target.split(',').length===2&&/^(?:(?:общий|рабочий) )?офис(?: |$)/u.test(target.split(',')[1].trim());
  if (!officeOnly) return false;
  if (!source.startsWith(target+',')) return false;
  if (/(?:кабинет|закрыт|архив|коридор)/u.test(source.slice(target.length))) return false;
  return !lanes(state).some(r=>r.access!=='open'&&(overlaps(r.from,actual)||overlaps(r.to,actual)));
}
const overlaps=(a,b)=>placeKey(a)===placeKey(b);
export function npcAvailability(world,npc,place,at,state) {
  if (!npc) return 'unlocated';
  if (!activeNpc(npc)) return npc.status==='Пропал'?'unlocated':'unavailable';
  const actual=npcPlace(world,npc);
  if (!actual||/^(?:неизвестно|не установлено|нет данных|[?—-]+)$/iu.test(actual.trim())) return 'unlocated';
  if (!sameIndexedPlace(world,state,actual,place,npc)&&!equalRoom(actual,place,state)) {
    if(placeRef(world,state,actual,npc)?.startsWith('label:')&&/^(?:свой кабинет|рабочее место|офис|кабинет)$/iu.test(actual.trim())) return 'unlocated';
    return 'elsewhere';
  }
  const tags=property(state.tags,npc.id);
  if (tags?.unavailable||tags?.asleep||npc.life?.activity_until>at&&npc.life?.availability) return 'busy';
  return 'available';
}
export function availableNpc(world,npc,place,at,state) {
  return npcAvailability(world,npc,place,at,state)==='available';
}
export const perceptionTags=['headphones','no_sight','no_hearing','phone_off','do_not_disturb','asleep','unavailable','noisy','closed_door','on_call','distracted'];
export function perception(tags={},channel,{volume='normal',distance=1,door=false,persistent=false,fatigue=0}={}) {
  if (tags.asleep) {
    const strong=volume==='alarm'||persistent&&volume==='loud';
    if (!strong||distance>8-(fatigue>70000?3:0)||door&&volume!=='alarm') return 'unavailable';
  }
  if (channel==='phone'||channel==='message') return tags.phone_off?'unavailable':tags.do_not_disturb||tags.on_call?'conditional':'available';
  if (channel==='visual') return tags.no_sight||door||tags.closed_door?'unavailable':distance>15?'conditional':'available';
  if (tags.no_hearing||volume==='whisper'&&(distance>2||door||tags.closed_door)) return 'unavailable';
  if (volume!=='alarm'&&(tags.headphones||tags.noisy||tags.distracted||tags.on_call||door||tags.closed_door||distance>8))
    return volume==='loud'?'conditional':'unavailable';
  return 'available';
}

const lanes=state=>Array.isArray(state.routes)?state.routes:[];
function knownLocations(world,state) {
  const places=[world.scene.location,...(state.history_index?.locations??[]),...(state.learned_locations??[]),...(state.places??[]).filter(room=>room.known!==false).map(room=>room.id),...namedDoorways(world,state).map(room=>room.label),...Object.values(worldLookup(world,state)).map(n=>n.last_location)];
  if (state.history_index) return [...new Set(places.filter(Boolean))];
  for (const entry of world.history??[]) for (const change of entry.changes??[]) for (const field of change.section==='scene'?change.fields:[])
    if (field.field==='Место') places.push(field.before,field.after);
  return [...new Set(places.filter(Boolean))];
}
const knownArea=place=>(placeKey(place)??'').split(',').map(x=>x.trim()).slice(0,2).join(',');
function adjacentLegacy(world,state,from,to) {
  const group=knownArea(from);
  if (group.includes(',')&&group===knownArea(to)) return true;
  const a=officeFloor(from),b=officeFloor(to);
  if (!a||!b||a.city!==b.city||a.name&&b.name&&a.name!==b.name) return false;
  const knownNames=new Set(knownLocations(world,state).map(officeFloor).filter(x=>x?.city===a.city&&x.name).map(x=>x.name));
  return knownNames.size<=1;
}
function confirmedRoute(state,world,from,to,mode) {
  const same=(a,b)=>sameIndexedPlace(world,state,a,b);
  const explicit=lanes(state).filter(r=>(r.travel_mode===mode||mode==='vehicle'&&!r.travel_mode&&r.access!=='open')&&
    (same(r.from,from)&&same(r.to,to)||r.both&&same(r.from,to)&&same(r.to,from)))
    .sort((a,b)=>Number(a.access==='open')-Number(b.access==='open'))[0];

  const access=placeAccess(state,from,to);
  if (access==='unverified') return null;
  if (explicit&&explicit.access!=='open') return explicit;
  if (access!=='open') return {from,to,access};
  if (mode==='vehicle') return explicit??null;
  const inside=vehicleAt(state,from),destination=vehicleAt(state,to);
  if (inside?.id!==destination?.id) {
    const boarding=destination&&same(destination.anchor,from);
    const leaving=inside&&same(inside.anchor,to);
    if (inside&&destination||!boarding&&!leaving) return null;
    return {from,to,seconds:5,access:'open',inferred:true};
  }
  if (explicit) return explicit;
  const added=(state.places??[]).find(room=>room.from&&(
    same(room.from,from)&&placeRef(world,state,to)===room.id||same(room.from,to)&&placeRef(world,state,from)===room.id));
  if(added) return {from,to,seconds:added.seconds,access:'open',inferred:true};
  if (registeredPlace(state,from)?.category&&registeredPlace(state,to)?.category) return null;
  const doorway=namedDoorways(world,state).find(room=>same(room.from,from)&&same(room.label,to)||same(room.from,to)&&same(room.label,from));
  if(doorway) return {from,to,seconds:10,access:'open',inferred:true};
  const indexed=inferredOfficeRoute(world,state,from,to);
  if(indexed) return indexed;
  const atDoor=(a,b)=>{
    const left=placeKey(a).split(',').map(x=>x.trim());
    const right=placeKey(b).split(',').map(x=>x.trim());
    const office=right.at(-1)?.match(/^кабинет (.+)$/u)?.[1];
    return office&&left[0]===right[0]&&left.at(-1).endsWith('у кабинета '+office)&&knownLocations(world,state).some(place=>overlaps(place,a));
  };
  if (atDoor(from,to)||atDoor(to,from)) return {from,to,seconds:10,access:'open',inferred:true};
  if (!adjacentLegacy(world,state,from,to)) return null;
  const observed=knownLocations(world,state).some(location=>overlaps(location,to));
  const sourced=world.canon.some(entry=>!['секреты','приватный канон','правила судьи'].includes(placeKey(entry.group))&&
    (overlaps(entry.title,to)||placeKey(entry.text)?.includes(placeKey(to))));
  return observed||sourced?{from,to,seconds:45,access:'open',inferred:true}:null;
}
function routeNetwork(world,state) {
  const label=place=>resolvedPlaceLabel(world,state,place);
  const locations=new Map();
  const neighbors=new Map();
  const connect=(from,to)=>{
    if (!from||!to||from===to) return;
    if (!neighbors.has(from)) neighbors.set(from,new Set());
    neighbors.get(from).add(to);
  };
  const add=(from,to,both)=>{
    if (!from||!to) return;
    const a=label(from),b=label(to);
    if (placeAccess(state,a,a)==='unverified'||placeAccess(state,b,b)==='unverified') return;
    const left=placeRef(world,state,a),right=placeRef(world,state,b);
    locations.set(left,a); locations.set(right,b);
    connect(left,right);
    if (both) connect(right,left);
  };
  for (const edge of lanes(state)) add(edge.from,edge.to,edge.both);
  for (const place of state.places??[]) if (place.from) add(place.from,place.id,true);
  return {locations,neighbors};
}

function outdoorPlace(state,label) {
  return ['street','outdoors'].includes(registeredPlace(state,label)?.category)&&!buildingOf(state,label);
}

function findRoutePath(world,state,network,from,to,mode,exiting=false) {
  if (!network.locations.size) return null;
  const start=placeRef(world,state,from),goal=placeRef(world,state,to);
  const building=exiting?buildingOf(state,from):null;
  const isGoal=(id,label)=>exiting?id!==start&&outdoorPlace(state,label):id===goal;
  // Start and destination can be an observed legacy room with no exact edge of its own.
  const nodes=new Map([...network.locations,[start,from],...(to?[[goal,to]]:[])]);
  const itineraries=new Map([[start,{seconds:0,hops:[]}]]);
  const unvisited=new Set(nodes.keys());
  while (unvisited.size) {
    let nearest;
    for (const id of unvisited) if (itineraries.has(id)&&
      (nearest===undefined||itineraries.get(id).seconds<itineraries.get(nearest).seconds)) nearest=id;
    if (nearest===undefined) return null;
    const route=itineraries.get(nearest),current=nodes.get(nearest);
    if (isGoal(nearest,current)) return route.hops;
    unvisited.delete(nearest);
    const candidates=new Set(network.neighbors.get(nearest));
    if (!mode&&nearest===start) for (const id of network.locations.keys()) candidates.add(id);
    if (!mode&&goal) candidates.add(goal);
    for (const id of candidates) {
      if (!unvisited.has(id)) continue;
      const next=nodes.get(id);
      if (exiting&&building&&buildingOf(state,next)&&buildingOf(state,next).id!==building.id) continue;
      const edge=confirmedRoute(state,world,current,next,mode);
      if (edge?.access!=='open'||!Number.isSafeInteger(edge.seconds)||edge.seconds<=0) continue;
      const seconds=route.seconds+edge.seconds;
      if (seconds>travelMax||seconds>=(itineraries.get(id)?.seconds??Infinity)) continue;
      itineraries.set(id,{seconds,hops:[...route.hops,{to:next,seconds:edge.seconds,...(edge.estimated?{estimated:true}:{})}]});
    }
  }
  return null;
}

function routeDiagnostic(world,state,from,to,route,kind) {
  if (route&&route.access!=='open') return 'access_denied';
  if (kind==='exit') return 'exit_not_mapped';
  const target=placeRef(world,state,to);
  const recorded=registeredPlace(state,to)||knownLocations(world,state).some(value=>placeRef(world,state,value)===target)||
    lanes(state).some(edge=>[edge.from,edge.to].some(value=>placeRef(world,state,value)===target));
  if (placeAccess(state,from,to)==='unverified') return 'location_unrecorded';
  return recorded?'no_verified_route':'location_unrecorded';
}

export function nearbyRoutes(state,world) {
  const place=world.scene.location;
  const same=(a,b)=>sameIndexedPlace(world,state,a,b);
  const doors=namedDoorways(world,state);
  const view=(to,seconds,access,inferred=false)=>{
    const place_id=placeRef(world,state,to);
    const aliases=doors.find(room=>room.id===place_id)?.aliases;
    return {to,seconds,access,place_id,...(inferred?{inferred}:{}),...(aliases?.length?{aliases}:{})};
  };
  const explicit=[];
  const seen=new Set();
  for (const route of lanes(state).filter(item=>!item.travel_mode).sort((a,b)=>Number(a.access==='open')-Number(b.access==='open'))) {
    const to=same(route.from,place)?route.to:route.both&&same(route.to,place)?route.from:null;
    if (!to||registeredPlace(state,to)?.known===false) continue;
    const confirmed=confirmedRoute(state,world,place,to);
    if (!confirmed) continue;
    const projected=view(resolvedPlaceLabel(world,state,to),confirmed.seconds??route.seconds,confirmed.access);
    if (seen.has(projected.place_id)) continue;
    seen.add(projected.place_id);
    explicit.push(projected);
  }
  const known=knownLocations(world,state).flatMap(to=>{
    const id=placeRef(world,state,to);
    if(same(to,place)||seen.has(id)) return [];
    const route=confirmedRoute(state,world,place,to);
    if(!route) return [];
    seen.add(id);
    return [view(resolvedPlaceLabel(world,state,to),route.seconds,route.access,route.inferred===true)];
  });
  return [...explicit,...known].slice(0,12);
}

const travelMax=24*3600;
export const newContinuityClock=world=>repairedClock(world.scene,world.history);
export function continuityScene(world,at) {
  const origin=newContinuityClock(world);
  return {...world.scene,elapsed_seconds:at,elapsed_minutes:Math.floor(at/60),clock_origin:origin,time:advanceClock(origin.label,at-origin.at,world.scene.time)};
}
function projectPlans(world,at,density) {
  return advanceNpcPlans(world,continuityScene(world,at),world.npcs,at-elapsedSeconds(world.scene),{density,offstage:true});
}

const civicAddress=/(?:^|[ ,])\d{1,6}[\p{L}]?(?:[/-]\d{1,6}[\p{L}]?)?$/u;
const travelWords=value=>placeKey(value)?.match(/[\p{L}\p{N}]+/gu)?.join(' ')??'';
function confirmsPlace(evidence,label) {
  const words=travelWords(label);
  return words&&(' '+travelWords(evidence)+' ').includes(' '+words+' ');
}

function confirmsAddress(world,evidence,label) {
  if (confirmsPlace(evidence,label)) return true;
  const parts=label.split(',').map(value=>value.trim());
  const currentCity=world.scene.location.split(',')[0];
  if (parts.length>1&&placeKey(parts[0])===placeKey(currentCity)) parts.shift();
  const address=parts.join(' ').replace(/^улица\s+/iu,'');
  return civicAddress.test(address)&&confirmsPlace(evidence,address);
}

function canInferExit(world,state,from,to) {
  const building=buildingOf(state,from);
  const room=registeredPlace(state,from);
  if (vehicleAt(state,from)||!civicAddress.test(to)||room&&!building&&!['room','zone'].includes(room.category)||
      placeAccess(state,'',from)!=='open'||placeAccess(state,'',to)!=='open') return false;
  const sameBuilding=value=>{
    if (sameIndexedPlace(world,state,from,value)) return true;
    if (building) return buildingOf(state,value)?.id===building.id;
    const here=placeRef(world,state,from),there=placeRef(world,state,value);
    return here?.startsWith('office:')&&there?.split('/')[0]===here.split('/')[0];
  };
  return !lanes(state).some(edge=>[edge.from,edge.to].some(sameBuilding)&&
    (edge.access!=='open'||[edge.from,edge.to].some(end=>outdoorPlace(state,end)||registeredPlace(state,end)?.known===false)))&&
    !(state.places??[]).some(place=>place.from&&sameBuilding(place.from)&&
      (place.known===false||place.access!=='open'||outdoorPlace(state,place.id)));
}

async function evaluateJourney(world,state,plan,settings) {
  let at=elapsedSeconds(world.scene),location=world.scene.location;
  const result=[], observed=new Map(), discovered=[], vehicle_moves=[];
  const addedRoutes=[],addedVehicles=[],sources=new Set();
  let map=state, network;
  let present=[...world.scene.present];
  function addRoute(edge,evidence) {
    addedRoutes.push(edge);
    sources.add(evidence);
    map={...map,routes:[...lanes(map),edge]};
    network=undefined;
  }
  async function addPlace(label,category,evidence,from,seconds) {
    const words=travelWords(label);
    if (!words||(map.places??[]).some(node=>[node.label,...(node.aliases??[])].some(name=>travelWords(name)===words))) return null;
    const key=JSON.stringify([world.id,category,words]);
    const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)));
    const id='place:'+Array.from(bytes.subarray(0,12),byte=>byte.toString(16).padStart(2,'0')).join('');
    const node={id,label,category,known:true,access:'open',source:evidence,...(from?{from,seconds}:{})};
    map={...map,places:[...(map.places??[]),node]};
    discovered.push(node);
    sources.add(evidence);
    network=undefined;
    return node;
  }
  for (const episode of plan.episodes??[]) {
    const proposal=episode.propose_place;
    const evidence=boundedText(episode.evidence??proposal?.evidence,600);
    const boarding=episode.vehicle||proposal?.parent==='vehicle';
    const entering=episode.entrance||proposal?.parent==='entrance';
    if (episode.kind==='move'||episode.kind==='exit') {
      const exiting=episode.kind==='exit';
      if (exiting&&outdoorPlace(map,location)) {
        result.push({kind:'exit',result:'already_outside',at_seconds:at});
        continue;
      }
      const requested=boundedText(episode.to,180);
      const to=resolvedPlaceLabel(world,map,requested,location);
      if (!to&&!exiting) throw errorCode('technical','Укажите пункт назначения.');
      if (!exiting&&overlaps(to,location)) continue;
      let route=to&&(!exiting||outdoorPlace(map,to))?confirmedRoute(map,world,location,to):null;
      if(!exiting&&!route&&!boarding&&!entering&&episode.propose_place) {
        const added=episode.propose_place.category
          ?await proposeLocalSpace(world,map,location,to,episode.propose_place)
          :proposedOfficePlace(world,map,location,to,episode.propose_place);
        if(added) {
          map={...map,places:[...(map.places??[]),added]};
          network=undefined;
          discovered.push(added);
          route={from:location,to,seconds:added.seconds,access:'open',inferred:true};
        }
      }
      if (!exiting&&!route&&boarding&&confirmsPlace(evidence,requested)&&
          outdoorPlace(map,location)&&placeAccess(map,'',location)==='open'&&!registeredPlace(map,to)&&!to.includes(',')&&to.length<=70) {
        const parking=registeredPlace(map,location);
        const car=await addPlace(to,'vehicle',evidence);
        if (car) {
          const vehicle={id:car.id,anchor:parking.id,driver:'player',owner:null};
          addedVehicles.push(vehicle);
          map={...map,vehicles:{...map.vehicles,[car.id]:vehicle}};
          route=confirmedRoute(map,world,location,to);
        }
      }
      let path=route?.access==='open'?[{seconds:route.seconds,to:route.inferred?to:
        sameIndexedPlace(world,map,location,route.from)?route.to:route.from}]
        :route||exiting&&to&&!outdoorPlace(map,to)?null:
          findRoutePath(world,map,network??=routeNetwork(world,map),location,to,undefined,exiting&&!to);
      if (!path&&!route&&exiting&&to&&confirmsAddress(world,evidence,requested)&&canInferExit(world,map,location,to)) {
        const outside=registeredPlace(map,to);
        if (outside&&outdoorPlace(map,to)) {
          addRoute({from:location,to:outside.id,seconds:30,access:'open',both:true},evidence);
          path=[{to,seconds:30}];
        } else if (!outside&&await addPlace(to,'outdoors',evidence,location,30)) path=[{to,seconds:30}];
      }
      if (!path&&!route&&!exiting&&entering&&outdoorPlace(map,location)&&
          confirmsPlace(evidence,location.split(', ').at(-1))&&confirmsPlace(to,location.split(', ').at(-1))&&
          placeAccess(map,'',location)==='open'&&/^(?:вход|подъезд|entrance)\s/iu.test(to)&&!registeredPlace(map,to)&&
          !(map.places??[]).some(place=>place.from&&sameIndexedPlace(world,map,place.from,location)&&
            (place.category==='building'||place.known===false||place.access!=='open'))&&
          !lanes(map).some(edge=>[edge.from,edge.to].some(end=>sameIndexedPlace(world,map,end,location))&&
            (edge.access!=='open'||[edge.from,edge.to].some(end=>registeredPlace(map,end)?.known===false)))) {
        const doorway=await addPlace(to,'building',evidence,location,15);
        if (doorway) path=[{to:doorway.id,seconds:15}];
      }
      if (!path?.length) {
        result.push({kind:episode.kind,...(to?{to}:{}),result:route?.access??'unverified',
          diagnosis:routeDiagnostic(world,map,location,to,route,episode.kind),at_seconds:at});
        break;
      }
      for (const step of path) {
        at+=step.seconds;
        location=resolvedPlaceLabel(world,map,step.to,location);
        result.push({kind:'arrival',location,at_seconds:at});
      }
    } else if (episode.kind==='drive') {
      const vehicle=vehicleAt(map,location);
      const to=resolvedPlaceLabel(world,map,boundedText(episode.to,180),vehicle?.anchor);
      let node=registeredPlace(map,to);
      if (!vehicle||vehicle.driver!=='player'||!to||vehicleAt(map,to)||node?.category==='vehicle')
        throw errorCode('technical','Для поездки нужен доступный пункт назначения и водитель в салоне.');
      const route=confirmedRoute(map,world,vehicle.anchor,to,'vehicle');
      let path=route?.access==='open'?[{to,seconds:route.seconds,estimated:route.estimated}]:route?null:
        findRoutePath(world,map,network??=routeNetwork(world,map),vehicle.anchor,to,'vehicle');
      const existingRoad=lanes(map).some(edge=>{
        const endpoints=[edge.from,edge.to];
        return endpoints.some(end=>sameIndexedPlace(world,map,end,vehicle.anchor)||sameIndexedPlace(world,map,end,to))&&
          (edge.travel_mode==='vehicle'||edge.access!=='open'||endpoints.some(end=>registeredPlace(map,end)?.known===false));
      });
      if (!path&&!route&&!existingRoad&&confirmsAddress(world,evidence,episode.to)&&civicAddress.test(to)&&
          outdoorPlace(map,vehicle.anchor)&&(!node||outdoorPlace(map,to))&&placeAccess(map,'',to)==='open'&&
          Number.isSafeInteger(episode.seconds)&&episode.seconds>=60&&episode.seconds<=3600) {
        node??=await addPlace(to,'outdoors',evidence);
        if (node&&node.id!==vehicle.anchor) {
          addRoute({from:vehicle.anchor,to:node.id,seconds:episode.seconds,access:'open',both:true,
            travel_mode:'vehicle',estimated:true,source:evidence},evidence);
          path=[{to:node.id,seconds:episode.seconds,estimated:true}];
        }
      }
      if (!path?.length) {
        result.push({kind:'move',to,result:route?.access??'unverified',
          diagnosis:routeDiagnostic(world,map,vehicle.anchor,to,route,'drive'),at_seconds:at});
        break;
      }
      let anchor=vehicle.anchor;
      for (const step of path) {
        const destination=registeredPlace(map,step.to);
        if (!destination||destination.category==='vehicle'||vehicleAt(map,step.to)||!Number.isSafeInteger(step.seconds)||step.seconds<=0)
          throw errorCode('technical','Участок маршрута транспорта требует подтверждённого места и длительности.');
        at+=step.seconds;
        vehicle_moves.push({id:vehicle.id,from:anchor,to:destination.id,at_seconds:at});
        anchor=destination.id;
        result.push({kind:'vehicle_arrival',vehicle_id:vehicle.id,location:resolvedPlaceLabel(world,map,step.to),at_seconds:at,...(step.estimated?{estimated:true}:{})});
      }
      map={...map,vehicles:{...map.vehicles,[vehicle.id]:{...vehicle,anchor}}};
    } else if (episode.kind==='visit') {
      const seconds=episode.seconds??10;
      if (!Number.isSafeInteger(seconds)||seconds<0||seconds>3600) throw errorCode('technical','Укажите длительность контакта до часа.');
      const npcs=projectPlans(world,at,settings.density).npcs;
      const npcWorld={...world,npcs};
      const found=[],absent=[],busy=[],unlocated=[],unavailable=[];
      for (const id of episode.npc_ids??[]) {
        const npc=npcs.find(n=>n.id===id);
        if (!npc) throw errorCode('technical','Используйте существующий идентификатор NPC.');
        const status=npcAvailability(npcWorld,npc,location,at,map);
        if (status==='available') {
          found.push(id);
          observed.set(id,{id,location,at_seconds:at});
        } else if(status==='elsewhere') absent.push(id);
        else if(status==='busy') busy.push(id);
        else if(status==='unlocated') unlocated.push(id);
        else unavailable.push(id);
      }
      result.push({kind:'visit',location,at_seconds:at,until_seconds:at+seconds,found,absent,...(busy.length?{busy}:{}),...(unlocated.length?{unlocated}:{}),...(unavailable.length?{unavailable}:{})});
      at+=seconds;
    }
    if (at-elapsedSeconds(world.scene)>travelMax||at>clockMaximum) throw errorCode('technical','Разбейте длинное перемещение на отдельные части.');
  }
  const endNpcs=projectPlans(world,at,settings.density).npcs;
  const endWorld={...world,npcs:endNpcs};
  present=endNpcs.filter(n=>availableNpc(endWorld,n,location,at,map)).map(n=>n.id);
  for (const id of present) observed.set(id,{id,location,at_seconds:at});
  return {kind:'journey',ended_at:at,location,present,episodes:result,observed:[...observed.values()],discovered,...(sources.size?{travel_evidence:[...sources],added_routes:addedRoutes,added_vehicles:addedVehicles}:{}),...(vehicle_moves.length?{vehicle_moves}:{})};
}

function visibleSignal(world,intent,state,{location,activity},npc) {
  const tags={...property(state.tags,intent.target),...(activity==='sleep'?{asleep:true}:{})};
  const volume=intent.channel==='alarm'?'alarm':intent.volume??'normal';
  const options={volume,distance:intent.distance??1,door:intent.door,persistent:intent.urgent,fatigue:world.simulation?.[intent.target]?.physical?.fatigue};
  if (intent.target!=='player'&&!activeNpc(npc)) return 'unavailable';
  if (['message','phone'].includes(intent.channel)) return perception(tags,intent.channel,options);
  if (!intent.location||!overlaps(intent.location,location)) return 'unavailable';
  return perception(tags,'sound',options);
}

const worldEventCatalog={
  everyday:['Слышен шум короткой бытовой суеты, вскоре снова стихает.','Поблизости кто-то зовёт знакомого, ответа не слышно.'],
  drama:['Поблизости слышен спор. Причина пока не ясна.','Резкий окрик обрывает разговор поблизости.'],
  extreme:['Поблизости сработал аварийный сигнал. Причина ещё не установлена.','Поблизости раздался сигнал тревоги. Причина неизвестна.'],
  horror:['Поблизости раздаётся непонятный звук, затем наступает тишина.','Из темноты доносится повторяющийся стук. Его источник не виден.'],
  global:['Появилось сообщение об экстренном заседании властей. Подробности уточняются.','Опубликовано срочное обращение к населению. Подробностей пока нет.']
};
export const worldEventGenres={
  everyday:['everyday','everyday','everyday','drama'],
  drama:['everyday','drama','drama','global'],
  thriller:['everyday','drama','extreme','global'],
  horror:['everyday','horror','horror','extreme'],
  epic:['drama','extreme','global','global'],
  apocalypse:['everyday','extreme','horror','global']
};

function eventHash(text) {
  let hash=2166136261;
  for (const character of text) hash=Math.imul(hash^character.codePointAt(0),16777619);
  hash=Math.imul(hash^(hash>>>16),0x7feb352d);
  hash=Math.imul(hash^(hash>>>15),0x846ca68b);
  return (hash^(hash>>>16))>>>0;
}

export function generateWorldEvents(world,state,start,end,density) {
  const profile=state.world_events;
  if (!profile||!Object.hasOwn(worldEventGenres,profile.genre)||end<=start) return [];
  const pool=worldEventGenres[profile.genre];
  const probability=density==='quiet'?6:density==='active'?33:16;
  const interval=3600;
  const from=Math.max(start,profile.since??0,end-31*86400);
  const pending=[];
  for (let slot=Math.floor(from/interval);slot<=Math.floor(end/interval);slot++) {
    const seed=JSON.stringify([world.id,profile.genre,slot]);
    const at=slot*interval+1+eventHash(seed+'time')%(interval-1);
    if (at<=from||at>end||eventHash(seed+'chance')%100>=probability) continue;
    const kind=pool[eventHash(seed+'kind')%pool.length];
    const variants=worldEventCatalog[kind];
    const text=variants[eventHash(seed+'variant')%variants.length];
    const scope=kind==='global'?'global':'local';
    pending.push({id:'world-generated:'+(profile.since??0)+':'+slot,at_seconds:at,category:kind,text,scope,
      ...(scope==='local'?{location:profile.location}:{})});
  }
  return pending;
}

const liveIntentStates=new Set(['pending','deferred']);
export const intentChannels=['in_person','message','phone','alarm','hazard'];
export function scheduleContinuity(world,state,end,activity='idle',condition,density,risks=[],allowPlayer=true,traveling=false) {
  const start=elapsedSeconds(world.scene);
  let stop=null,ended=end;
  const occurred=[],updates={},publicEvents=[];
  const items=Object.values(state.intents??{}).filter(i=>liveIntentStates.has(i.status)).map(intent=>({at:Math.max(start,intent.earliest),id:intent.id,intent}));
  for (const generated of generateWorldEvents(world,state,start,end,density))
    items.push({at:generated.at_seconds,id:generated.id,generated});
  for (const episode of risks) if (episode.check_at<=end) items.push({at:Math.max(start,episode.check_at),id:episode.id,episode});
  items.sort((a,b)=>a.at-b.at||Number(!a.episode)-Number(!b.episode)||(b.intent?.priority??0)-(a.intent?.priority??0)||a.id.localeCompare(b.id));
  const interrupted=activity!=='idle';
  const projections=new Map();
  const recurring=new Map(Object.entries(state.recent_calls??{}).filter(([,at])=>start-at<=180));
  for (const item of items) {
    if (item.at>ended) break;
    if (item.episode) {
      const ep=item.episode;
      if (interrupted&&allowPlayer&&ep.actor==='player'&&riskResult(ep,item.at,world.simulation?.player)==='complication'&&!stop) {
        ended=item.at;
        stop={id:ep.id,at_seconds:item.at,reason:'condition',text:'Состояние персонажа требует внимания.'};
      }
      continue;
    }
    if (item.generated) {
      const event=item.generated;
      const local=event.scope==='local';
      const urgent=event.category==='extreme';
      const tags={...property(state.tags,'player'),...(activity==='sleep'?{asleep:true}:{})};
      const publicLocal=local&&allowPlayer&&!traveling&&overlaps(event.location,world.scene.location)&&
        perception(tags,'sound',{volume:urgent?'alarm':'normal'})==='available';
      occurred.push({id:event.id,kind:'generated_world',at_seconds:item.at,
        body:{...event,public:!local||publicLocal,urgent}});
      if (publicLocal) {
        const view={id:event.id,channel:urgent?'alarm':'in_person',at_seconds:item.at,text:event.text,urgent,category:event.category};
        publicEvents.push(view);
        if (urgent&&interrupted&&!stop) {
          ended=item.at;
          stop={...view,reason:'danger'};
        }
      }
      continue;
    }
    const i=item.intent;
    if (i.expires!=null&&item.at>i.expires) {
      updates[i.id]={...i,status:'expired',note:'Истёк срок актуальности.'};
      continue;
    }
    if (!projections.has(item.at)) projections.set(item.at,projectPlans(world,item.at,density).npcs);
    const predicted=projections.get(item.at);
    const actor=predicted.find(n=>n.id===i.actor);
    const target=i.target==='player'?null:predicted.find(n=>n.id===i.target);
    const targetPlace=target?npcPlace(world,target):world.scene.location;
    if (!activeNpc(actor)||i.target!=='player'&&!activeNpc(target)) {
      updates[i.id]={...i,status:'cancelled',note:'Участник недоступен.'};
      continue;
    }
    if ((i.channel==='in_person'&&!overlaps(npcPlace(world,actor),i.location))||actor.life?.activity_until>item.at&&actor.life?.availability==='busy'||property(state.tags,actor.id)?.asleep) {
      const arrival=actor.life?.plans?.find(p=>p.due_seconds>item.at&&overlaps(p.location,i.location))?.due_seconds;
      const ends=actor.life?.activity_until>item.at?actor.life.activity_until:undefined;
      const next=ends??arrival??(i.expires!=null?i.expires+1:item.at+3600);
      if (i.expires!=null&&next>i.expires) updates[i.id]={...i,status:'expired',note:'Занятость вышла за срок актуальности.'};
      else {
        updates[i.id]={...i,status:'deferred',earliest:next,note:'Занятость или местоположение перенесли контакт.'};
        // Revisit the same intention within this interval at its next confirmed opportunity.
        if (next<=ended&&(ends||arrival)) {
          const upcoming={...item,at:next,intent:updates[i.id]};
          const index=items.findIndex(candidate=>candidate.at>next);
          if (index<0) items.push(upcoming); else items.splice(index,0,upcoming);
        }
      }
      continue;
    }
    const availability=visibleSignal(world,i,state,{location:targetPlace,activity:target||!allowPlayer?'idle':activity},target);
    const visible=i.target==='player'&&allowPlayer&&availability==='available';
    const addressed=i.target==='player';
    const recoverable=addressed&&['phone','message'].includes(i.channel);
    const id='intent:'+i.id;
    updates[i.id]={...i,status:'done',note:availability==='available'?'Исполнено.':'Попытка контакта без подтверждённого восприятия.',executed_at:item.at};
    const view={id,channel:i.channel,actor:i.actor,at_seconds:item.at,urgent:i.urgent===true,
      ...(visible?{text:i.text}:recoverable?{text:i.channel==='phone'?'Пропущенный звонок.':i.text}:{})};
    if (addressed&&(visible||recoverable)) publicEvents.push(view);
    occurred.push({id,kind:addressed&&(visible||recoverable)?'inbox':'intent',at_seconds:item.at,body:{...i,...view,public:addressed&&(visible||recoverable),perception:availability}});
    if (!visible||!interrupted||stop) continue;
    const matches=condition&&condition.channel===i.channel&&(!condition.actor||condition.actor===i.actor);
    const caller=JSON.stringify([i.actor,i.source]);
    const repeated=i.channel==='phone'&&i.urgent&&recurring.has(caller)&&item.at-recurring.get(caller)<=180;
    if (i.channel==='phone'&&i.urgent) recurring.set(caller,item.at);
    if (matches||i.channel==='alarm'||i.channel==='hazard'||i.requires_reply&&i.channel==='in_person'||repeated) {
      ended=item.at;
      stop={...view,reason:matches?'condition_met':i.channel==='alarm'||i.channel==='hazard'?'danger':'reply'};
    }
  }
  return {ended,stop,updates,occurred,publicEvents,recent_calls:Object.fromEntries([...recurring].filter(([,at])=>ended-at<=180))};
}

const activities=['wait','work','sleep','rest','personal'];
function evaluateSkip(world,state,plan,settings,risks) {
  if (state.clock?.mode==='real') throw errorCode('rule','В режиме реального времени ручная перемотка недоступна.');
  const now=elapsedSeconds(world.scene),prior=state.skip;
  if (plan.kind==='cancel') {
    if (!prior||prior.status!=='interrupted') throw errorCode('rule','Нет приостановленного занятия.');
    return {kind:'skip',ended_at:now,seconds:0,session:{...prior,status:'cancelled',reason:'Отменено игроком.'}};
  }
  const resume=plan.kind==='resume';
  if (resume&&(!prior||prior.status!=='interrupted'||!overlaps(prior.location,world.scene.location))) throw errorCode('rule','Занятие нельзя продолжить из текущего места или состояния.');
  const activity=resume?prior.activity:plan.activity;
  if (!activities.includes(activity)) throw errorCode('technical','Укажите занятие игрока.');
  const condition=resume?prior.condition:plan.condition;
  const target=resume?prior.target:Math.min(clockMaximum,now+(plan.seconds??(condition?state.wait_limit??21600:0)));
  if (!Number.isSafeInteger(target)||!resume&&target<=now||target-now>31*86400) throw errorCode('technical','Укажите допустимый срок до 31 игрового дня.');
  const run=scheduleContinuity(world,state,Math.max(now,target),activity,condition,settings.density,risks);
  const at=run.ended, seconds=at-now;
  const session={id:resume?prior.id:plan.id,goal:resume?prior.goal:plan.goal||activity,activity,location:world.scene.location,
    start:resume?prior.start:now,target,condition,worked:(resume?prior.worked:0)+seconds,remaining:Math.max(0,target-at),
    status:run.stop&&run.stop.reason!=='condition_met'?'interrupted':'completed',
    reason:run.stop?.reason??(condition?'limit_reached':'target_reached')};
  const npcs=projectPlans(world,at,settings.density).npcs;
  const place=world.scene.location;
  const snapshot={...world,npcs};
  const present=npcs.filter(n=>availableNpc(snapshot,n,place,at,state)).map(n=>n.id);
  return {kind:'skip',ended_at:at,seconds,session,stop:run.stop,run,present,
    observed:present.map(id=>({id,location:place,at_seconds:at})),
    ...(activity==='sleep'||activity==='rest'?{recovery:seconds}:{}),location:world.scene.location};
}

export async function resolveContinuity(world,state,plan,settings,risks) {
  const canonicalPlan=JSON.stringify(plan);
  const result=plan.kind==='journey'?await evaluateJourney(world,state,plan,settings):evaluateSkip(world,state,plan,settings,risks);
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([world.id,world.revision,canonicalPlan,result])));
  return {...result,key:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')};
}
export function publicResolution(result,world,state) {
  const {run,observed,discovered,vehicle_moves,travel_evidence,added_routes,added_vehicles,...output}=result;
  if (result.kind==='journey') {
    const known=worldLookup(world,state);
    return {...output,...(discovered?.length?{discovered:discovered.map(({id,label,parent})=>({id,label,parent}))}:{}),observed:observed.map(({id,location,at_seconds})=>{
      const n=world.npcs.find(x=>x.id===id);
      return {id,location,at_seconds,name:n?.life?.withhold_identity&&!known[id]?'Имя не известно':n?.name};
    })};
  }
  return {...output,observed:(observed??[]).map(({id,location,at_seconds})=>({id,location,at_seconds})),notifications:run?.publicEvents.slice(-12)??[]};
}

export const continuityEventWrite=(db,owner,id,items,guard,bind)=>db.prepare(`INSERT INTO continuity_events(owner,world_id,event_id,at_seconds,kind,body)
  SELECT ?,?,json_extract(value,'$.id'),json_extract(value,'$.at_seconds'),json_extract(value,'$.kind'),json_extract(value,'$.body')
  FROM json_each(?) WHERE ${guard}`).bind(owner,id,JSON.stringify(items),...bind);
export const continuityStateWrite=(db,owner,id,state,guard,bind)=>db.prepare(`INSERT INTO continuity_state(owner,world_id,state)
  SELECT ?,?,? WHERE ${guard} ON CONFLICT(owner,world_id) DO UPDATE SET state=excluded.state`).bind(owner,id,JSON.stringify(state),...bind);

export async function dueContinuityRisks(db,owner,id,to,protectedPlayer=false) {
  const {results}=await db.prepare("SELECT * FROM risk_episodes WHERE owner=? AND world_id=? AND status='pending' AND check_at<=? AND (?=0 OR actor<>'player') ORDER BY check_at,id").bind(owner,id,to,Number(protectedPlayer)).all();
  return results;
}

export async function readContinuityWorld(db,owner,id) {
  return db.prepare(`SELECT u.*,c.mode,c.density,${continuityColumns},
    (SELECT action_id FROM adjudications a WHERE a.owner=u.owner AND a.world_id=u.id AND a.base_turn=json_extract(u.payload,'$.turn')) AS action_id
    FROM universes u ${continuityJoin} LEFT JOIN world_controls c ON c.owner=u.owner AND c.world_id=u.id WHERE u.owner=? AND u.id=?`).bind(owner,id).first();
}

export async function realContinuity(db,owner,initial,wall=Date.now()) {
  let row=initial;
  for (let retry=0;row&&retry<4;retry++) {
    const state=JSON.parse(row.continuity??'{}');
    if (state.clock?.mode!=='real'||row.action_id||!Number.isSafeInteger(state.clock?.anchor)) return row;
    const world=stored(row),from=elapsedSeconds(world.scene);
    const delta=Math.min(clockMaximum-from,Math.floor((wall-state.clock.anchor)/1000));
    if (delta<=0) return row;
    const to=from+delta;
    const protectedPlayer=state.clock.policy==='protected';
    const due=await dueContinuityRisks(db,owner,world.id,to,protectedPlayer);
    const schedule=scheduleContinuity(world,state,to,'idle',null,row.density,due,false);
    const planned=projectPlans(world,to,row.density);
    const scene=continuityScene(world,to);
    const nextWorld={...world,npcs:planned.npcs};
    scene.present=planned.npcs.filter(n=>availableNpc(nextWorld,n,scene.location,to,state)).map(n=>n.id);
    if (JSON.stringify(scene.present)!==JSON.stringify(world.scene.present)) scene.away_stale=true;
    const risks=settledRisks(world,due,to);
    const effects=[...(planned.effects??[]),...risks.flatMap(r=>r.event?[r.event]:[])];
    const simulated=applySimulation(nextWorld,effects,from,to,new Set(),{protectPlayer:protectedPlayer,scheduled:true});
    const next=validateWorld({...nextWorld,scene,simulation:simulated.simulation});
    const saved=nextVersion(world,{...next,npcs:world.npcs},'Прошедшее реальное время');
    if (!saved) return row;
    const {revision,updatedAt,...payload}=saved;
    payload.npcs=next.npcs;
    const id='interval:'+crypto.randomUUID();
    const gate='EXISTS(SELECT 1 FROM continuity_events WHERE owner=? AND world_id=? AND event_id=?)';
    const key=[owner,world.id,id];
    const claim=db.prepare(`INSERT INTO continuity_events(owner,world_id,event_id,at_seconds,kind,body)
      SELECT ?,?,?,?,'interval',? FROM universes u WHERE u.owner=? AND u.id=? AND u.revision=?
      AND NOT EXISTS(SELECT 1 FROM adjudications j WHERE j.owner=u.owner AND j.world_id=u.id AND j.base_turn=json_extract(u.payload,'$.turn'))`)
      .bind(...key,to,JSON.stringify({from,to,version:payload.history.at(-1)}),owner,world.id,world.revision);
    const nextState={...state,known:worldLookup(next,state),intents:{...state.intents,...schedule.updates},recent_calls:schedule.recent_calls,clock:{...state.clock,anchor:state.clock.anchor+delta*1000}};
    const writes=[claim,continuityStateWrite(db,owner,world.id,nextState,gate,key)];
    for (let i=0;i<schedule.occurred.length;i+=80) writes.push(continuityEventWrite(db,owner,world.id,schedule.occurred.slice(i,i+80),gate,key));
    for (let i=0;i<planned.social.length;i+=80) writes.push(db.prepare(`INSERT INTO private_world_events(owner,world_id,event_id,turn_id,occurred_at,body)
      SELECT ?,?,json_extract(value,'$.id'),?,json_extract(value,'$.at_seconds'),value FROM json_each(?) WHERE ${gate}`)
      .bind(...key,JSON.stringify(planned.social.slice(i,i+80)),...key));
    for (let i=0;i<planned.events.length;i+=100) writes.push(db.prepare(`INSERT INTO npc_memory_events(owner,world_id,turn_id,revision,turn_number,event_index,npc_id,kind,body,source,recall)
      SELECT ?,?,?,?,?,cast(e.key AS INTEGER)+?,json_extract(e.value,'$.npc_id'),json_extract(e.value,'$.kind'),json_extract(e.value,'$.text'),
      json_extract(e.value,'$.source'),json_object('visibility','private','offscreen',1,'at_seconds',json_extract(e.value,'$.at_seconds'),'significance',json_extract(e.value,'$.significance'))
      FROM json_each(?) e WHERE ${gate}`).bind(...key,revision,world.turn,i,JSON.stringify(planned.events.slice(i,i+100)),...key));
    for (let i=0;i<risks.length;i+=80) {
      const entries=risks.slice(i,i+80).map(({id,status})=>({id,status}));
      writes.push(db.prepare(`UPDATE risk_episodes SET status=json_extract(value,'$.status'),result_turn=? FROM json_each(?)
        WHERE owner=? AND world_id=? AND risk_episodes.id=json_extract(value,'$.id') AND status='pending' AND ${gate}`).bind(id,JSON.stringify(entries),owner,world.id,...key));
    }
    writes.push(db.prepare(`UPDATE universes SET revision=?,updated_at=?,payload=? WHERE owner=? AND id=? AND revision=? AND ${gate}`)
      .bind(revision,updatedAt,JSON.stringify(payload),owner,world.id,world.revision,...key));
    const results=await db.batch(writes);
    if (results.at(-1).meta.changes) return {...row,revision,updated_at:updatedAt,payload:JSON.stringify(payload),continuity:JSON.stringify(nextState),catchup_seconds:delta};
    row=await ensureHistoryIndex(db,owner,await readContinuityWorld(db,owner,world.id));
  }
  return row;
}
