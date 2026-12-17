import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {mainMcp} from '../server/mcp.js';
import {api} from '../server/api.js';
import {worldFromSpec} from '../server/world-factory.js';
import {backup,importJSON} from '../web/model.js';

function environment() {
  const db=new DatabaseSync(':memory:');
  for (const file of readdirSync('drizzle').filter(s=>s.endsWith('.sql')).sort()) db.exec(readFileSync('drizzle/'+file,'utf8'));
  const DB={prepare(query) { return {bind(...args) {
    const s=db.prepare(query);
    return {first:async()=>s.get(...args),all:async()=>({results:s.all(...args)}),
      run:async()=>s.columns().length?{results:s.all(...args)}:{meta:s.run(...args)}};
  }};}, async batch(statements) {
    db.exec('BEGIN');
    try {const results=[];for (const s of statements) results.push(await s.run());db.exec('COMMIT');return results;}
    catch (err) {db.exec('ROLLBACK');throw err;}
  }};
  async function rpc(method,params,owner='owner') {
    const req=new Request('https://example.test/mcp',{method:'POST',headers:{'oai-authenticated-user-id':owner},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
    return (await (await mainMcp(req,{DB})).json()).result;
  }
  const tool=(name,args,owner)=>rpc('tools/call',{name,arguments:args},owner);
  return {db,DB,rpc,tool};
}
const apocalypse=()=>JSON.parse(readFileSync('worlds/den-apokalipsisa.create.json','utf8'));

test('create_world is listed as a non-destructive write tool',async()=>{
  const {rpc}=environment();
  const tool=(await rpc('tools/list',{})).tools.find(t=>t.name==='create_world');
  assert.ok(tool);
  assert.equal(tool.annotations.readOnlyHint,false);
  assert.equal(tool.annotations.destructiveHint,false);
  assert.deepEqual(tool.inputSchema.required,['world_id','title','scene']);
});

test('a large world is created through MCP and is playable at once',async()=>{
  const {tool,db}=environment();
  const spec=apocalypse();
  const created=await tool('create_world',spec);
  assert.ok(!created.isError,JSON.stringify(created));
  assert.equal(created.structuredContent.created,true);
  assert.equal(created.structuredContent.world.npcs,spec.npcs.length);
  assert.ok(spec.npcs.length>=15);
  assert.deepEqual(created.structuredContent.settings,{density:'active',romance:'opposite_sex'});
  assert.equal(db.prepare('SELECT density FROM world_controls WHERE world_id=?').get('den-apokalipsisa').density,'active');

  const listed=(await tool('list_worlds',{})).structuredContent.worlds;
  assert.deepEqual(listed.map(w=>w.id),['den-apokalipsisa']);

  const ctx=await tool('get_turn_context',{world_id:'den-apokalipsisa'});
  assert.ok(!ctx.isError,JSON.stringify(ctx));
  assert.match(ctx.structuredContent.scene.time,/День 1 · 06:40/);
  assert.equal(ctx.structuredContent.scene.location,spec.scene.location);

  const stored=JSON.parse(db.prepare('SELECT payload FROM universes WHERE id=?').get('den-apokalipsisa').payload);
  assert.deepEqual(stored.scene.clock_origin,{label:'День 1 · 06:40',at:0});
  assert.equal(stored.simulation.zhenya.assets.fuel_ai92_liters,6000);
  assert.equal(stored.simulation.timur.relationships.ruslan.business,'Должен 180 000 рублей');
  assert.equal(stored.history[0].note,'Вселенная создана через MCP');

  const other=(await tool('list_worlds',{},'someone-else')).structuredContent.worlds;
  assert.deepEqual(other,[]);
});

test('create_world is idempotent by world_id and refuses a different world under the same id',async()=>{
  const {tool}=environment();
  const spec=apocalypse();
  assert.equal((await tool('create_world',spec)).structuredContent.created,true);
  const repeat=(await tool('create_world',spec)).structuredContent;
  assert.equal(repeat.created,false);
  assert.equal(repeat.replayed,true);
  const conflict=await tool('create_world',{...spec,title:'Другой мир'});
  assert.equal(conflict.isError,true);
  assert.equal(conflict.structuredContent.code,'duplicate_conflict');
  assert.equal((await tool('list_worlds',{})).structuredContent.worlds[0].title,'День апокалипсиса');
});

test('any small world can be created from a few lines, with checked references',async()=>{
  const {tool}=environment();
  const minimal={world_id:'klinika',title:'Тихая клиника',scene:{location:'Кабинет психотерапевта',time:'День 1 · 18:00',text:'Доктор ждёт ответа игрока.',present:['doc']},
    npcs:[{id:'doc',name:'Доктор Р.',role:'Психотерапевт',status:'Активен',life:{secrets:'Ведёт записи о пациенте, которые не показывает.'}}],
    canon:[{id:'tone',title:'Тон',group:'Правила мира',text:'Психологическая драма без мистики.'}]};
  const ok=await tool('create_world',minimal);
  assert.ok(!ok.isError,JSON.stringify(ok));
  assert.match((await tool('get_turn_context',{world_id:'klinika'})).structuredContent.scene.time,/18:00/);

  const missing=await tool('create_world',{...minimal,world_id:'k2',scene:{...minimal.scene,present:['ghost']}});
  assert.equal(missing.isError,true);
  assert.match(missing.content[0].text,/отсутствует/);
  const badState=await tool('create_world',{...minimal,world_id:'k3',starting_state:[{actor:'ghost',wallet:[{key:'cash',amount:1}]}]});
  assert.match(badState.content[0].text,/нет среди NPC/);
  const badId=await tool('create_world',{...minimal,world_id:'клиника'});
  assert.match(badId.content[0].text,/латиница/);
  const unknown=await tool('create_world',{...minimal,world_id:'k4',genre:'драма'});
  assert.match(unknown.content[0].text,/Неизвестное поле/);
});

test('the example world exports to a site import file and the site creates worlds as before',async()=>{
  const world=worldFromSpec(apocalypse());
  const text=await backup(world);
  assert.deepEqual(await importJSON(text),world);

  const {DB}=environment();
  const site=async body=>{
    const req=new Request('https://example.test/api/worlds',{method:'POST',headers:{'oai-authenticated-user-id':'owner','Content-Type':'application/json',Origin:'https://example.test'},body:JSON.stringify(body)});
    const response=await api(req,{DB},'/api/worlds');
    return {status:response.status,...await response.json()};
  };
  const imported=await site({id:'imported',world:JSON.parse(text).world});
  assert.equal(imported.status,201);
  assert.equal(imported.world.npcs.length,world.npcs.length);
  assert.equal(imported.world.history[0].note,'Сохранение импортировано');
  const empty=await site({id:'empty',title:'Пустая',density:'quiet'});
  assert.equal(empty.status,201);
  assert.equal(empty.world.scene.clock_origin,undefined);
  assert.equal((await site({id:'bad',title:'x',density:'loud'})).status,400);
});

test('time passes in the example world: schedules, repeats and paired talks run offstage',async()=>{
  const {tool,db}=environment();
  await tool('create_world',apocalypse());
  const scope={world_id:'den-apokalipsisa'};
  const plan={id:'wait-six-hours',kind:'skip',seconds:21600,activity:'wait'};
  const forecast=(await tool('get_turn_context',{...scope,plan})).structuredContent;
  assert.ok(forecast.plan_result,JSON.stringify(forecast).slice(0,400));
  const saved=await tool('save_game_turn',{...scope,turn_id:plan.id,plan,resolution_key:forecast.plan_result.key,
    expected_turn:forecast.turn,expected_revision:forecast.revision,player_text:'Сижу с соседями и жду до полудня.',
    narration:'Утро тянется в холодном подъезде.',player_segments:[{kind:'action',source:'Сижу с соседями и жду до полудня.',rendered:'Утро тянется в холодном подъезде.'}]});
  assert.ok(!saved.isError,saved.content?.[0]?.text);
  assert.equal(saved.structuredContent.turn,1);
  const after=(await tool('get_turn_context',scope)).structuredContent;
  assert.match(after.scene.time,/12:40/);
  const memories=db.prepare("SELECT npc_id,body FROM npc_memory_events WHERE world_id='den-apokalipsisa'").all();
  const talk=memories.filter(m=>m.body.includes('они не болеют'));
  assert.deepEqual(talk.map(m=>m.npc_id).sort(),['lavrov','vera']);
  const debt=memories.filter(m=>m.body.includes('долг никто не отменял'));
  assert.deepEqual(debt.map(m=>m.npc_id).sort(),['ruslan','timur']);
  assert.ok(memories.some(m=>m.npc_id==='nina'&&m.body.includes('в больницу №2')));
});
