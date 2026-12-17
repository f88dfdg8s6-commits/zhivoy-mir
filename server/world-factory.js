import {validateWorld,createWorld,timestamp} from '../web/model.js';
import {stored} from './api.js';

export const worldDensities=['quiet','normal','active'];
export const worldRomances=['opposite_sex','author_defined'];

// A new world starts its clock at the moment of its opening scene.
function startClock(world) {
  const scene={...world.scene};
  if (scene.elapsed_seconds===undefined&&scene.elapsed_minutes===undefined) scene.elapsed_seconds=0;
  const at=scene.elapsed_seconds??scene.elapsed_minutes*60;
  if (!scene.clock_origin&&scene.time) scene.clock_origin={label:scene.time,at};
  return {...world,scene};
}

export function buildWorld(input={},{clock=false}={}) {
  const base=input.world?{...input.world,id:input.id}:{...createWorld(input.title),id:input.id};
  return validateWorld(clock?startClock(base):base);
}

export function checkSettings({density='normal',romance='opposite_sex'}={}) {
  if (!worldDensities.includes(density)||!worldRomances.includes(romance)) throw Error('Проверьте настройки новой вселенной.');
  return {density,romance};
}

const comparable=world=>{
  const {history,revision,updatedAt,...rest}=world;
  return JSON.stringify(rest);
};

// Inserts the universe once. A repeat with the same id and content returns the stored copy;
// a repeat with the same id and different content is refused.
export async function insertWorld(DB,owner,world,{density='normal',romance='opposite_sex',note='Вселенная создана',strict=false}={}) {
  const find=()=>DB.prepare('SELECT * FROM universes WHERE owner = ? AND id = ?').bind(owner,world.id).first();
  const at=timestamp();
  const data={...world,history:[{revision:1,at,note,changes:[]}]};
  const result=await DB.prepare('INSERT OR IGNORE INTO universes (owner,id,title,revision,payload,updated_at) VALUES (?,?,?,?,?,?)')
    .bind(owner,world.id,world.title,1,JSON.stringify(data),at).run();
  const changes=result?.meta?.changes??result?.changes;
  const saved=stored(await find());
  const created=changes===undefined?saved.updatedAt===at&&saved.revision===1:changes>0;
  if (!created&&strict&&comparable(saved)!==comparable(world)) {
    const error=Error('Вселенная с таким ID уже существует и отличается от переданной. Выберите другой world_id.');
    error.code='duplicate_conflict';
    throw error;
  }
  if (created&&(density!=='normal'||romance!=='opposite_sex'))
    await DB.prepare('INSERT OR IGNORE INTO world_controls(owner,world_id,mode,density,romance) VALUES (?,?,?,?,?)').bind(owner,world.id,'survival',density,romance).run();
  return {world:saved,created};
}

const pairs=list=>Object.fromEntries((list??[]).map(({key,amount})=>[key,amount]));
export function startingSimulation(world,states=[]) {
  const ids=new Set(['player',...world.npcs.map(n=>n.id)]);
  const simulation={};
  for (const state of states) {
    if (!ids.has(state.actor)) throw Error('В starting_state указан участник, которого нет среди NPC: '+state.actor+'.');
    if (simulation[state.actor]) throw Error('Начальное состояние участника '+state.actor+' указано дважды.');
    const out={};
    if (state.physical) out.physical=state.physical;
    if (state.wallet?.length) out.wallet=pairs(state.wallet);
    if (state.assets?.length) out.assets=pairs(state.assets);
    if (state.relationships?.length) out.relationships=Object.fromEntries(state.relationships.map(({target,...rest})=>{
      if (!ids.has(target)||target===state.actor) throw Error('Отношения в starting_state ссылаются на неизвестного участника: '+target+'.');
      return [target,rest];
    }));
    simulation[state.actor]=out;
  }
  return Object.keys(simulation).length?simulation:undefined;
}

// Builds a validated world from create_world arguments.
export function worldFromSpec(spec) {
  const draft={title:spec.title,turn:0,scene:{present:[],...spec.scene},canon:spec.canon??[],npcs:spec.npcs??[],archives:[],
    ...(spec.player?{player:spec.player}:{})};
  const simulation=startingSimulation(draft,spec.starting_state);
  return buildWorld({world:{...draft,...(simulation?{simulation}:{})},id:spec.world_id},{clock:true});
}
