import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createWorld,demoWorld,diffWorld,searchWorld,makePack,backup,importJSON,validateWorld} from '../web/model.js';
import {importSave,unzipText} from '../web/import.js';
import {api} from '../server/api.js';

test('diff shows before and after for individual edits, additions and deletions',()=>{
  const original=validateWorld(demoWorld());
  const edited=structuredClone(original);
  edited.canon[0].text='Туман рассеялся.';
  edited.npcs.pop();
  edited.npcs.push({id:'new',name:'Новый персонаж'});
  edited.turn++;
  edited.scene.location='Гараж';
  const diff=diffWorld(original,edited);
  assert.deepEqual(diff.map(c=>c.section+':'+c.kind),['turn:edit','scene:edit','canon:edit','npcs:remove','npcs:add']);
  assert.match(diff[2].fields[0].before,/сгущается/);
  assert.equal(diff[2].fields[0].after,'Туман рассеялся.');
  assert.deepEqual(diffWorld(original,structuredClone(original)),[]);
});
test('search finds text, archive, NPC knowledge, and ignores case and ё',()=>{
  const world=demoWorld();
  world.archives.push({id:'note',name:'Том первый',text:'Сохранённая запись.'});
  assert.ok(searchWorld(world,'СГущается после').some(x=>x.id==='fog'));
  assert.ok(searchWorld(world,'межпланетный').length===0);
  assert.ok(searchWorld(world,'СОХРАНЕННАЯ').some(x=>x.id==='note'));
  assert.ok(searchWorld(world,'Обрывок радиопереговоров').some(x=>x.id==='mira'));
});
test('portable package prioritizes on-scene characters and adheres to its budget',()=>{
  const world=demoWorld();
  world.scene.text+=' '.repeat(24_000);
  world.canon.push({id:'f',title:'Тяжёлый факт',priority:true,group:'События',text:'Длинная запись '.repeat(2200)});
  const pack=makePack(world,{budget:3500, include:new Set(['npcs:mira','canon:agency'])});
  assert.ok(pack.text.length<=3500);
  assert.match(pack.text,/Следующий ход: 25/);
  assert.match(pack.text,/Мира Ветрова/);
  assert.match(pack.text,/Границы знания/);
  assert.ok(!pack.text.includes('Денис Серов'));
  assert.ok(pack.sceneClipped);
  assert.ok(pack.skipped>=1);
});
test('full backup restores all data and detects tampering',async()=>{
  const world=demoWorld();
  world.archives.push({id:'chapter',name:'Том 1.txt',text:'— Реплика.\r\n\r\nВторая строка.\n'});
  const text=await backup(world);
  assert.deepEqual(await importJSON(text),validateWorld(world));
  assert.deepEqual(await importSave(new File([text],'backup-without-extension')),validateWorld(world));
  await assert.rejects(()=>importJSON(text.replace('"turn":24','"turn":25')),/Контрольная сумма/);
  await assert.rejects(()=>importJSON('{'),/JSON/);
});
const legacy='ТЕСТ — АКТУАЛЬНЫЙ КАНОН\nВерсия 001 | Ходы RE-0001—RE-0021\nСрез: День 1\n\n01. ПАСПОРТ\nМесто действия — порт.\n\n03. ПЕРСОНАЖИ\nN001 Мира, радистка. N002 Лев, механик.\n\n09. ТОЧКА ПРОДОЛЖЕНИЯ\nУ входа. Следующий игровой ход RE-0022.';
test('compatibility parser separates scene, stable NPC IDs and canon',async()=>{
  const world=await importSave(new File([legacy],'Актуальный канон.txt'));
  assert.equal(world.title,'ТЕСТ');
  assert.equal(world.turn,21);
  assert.deepEqual(world.npcs.map(n=>[n.id,n.name]),[['N001','Мира'],['N002','Лев']]);
  assert.match(world.scene.text,/У входа/);
  assert.equal(world.archives[0].text,legacy);
  await assert.rejects(()=>unzipText(new ArrayBuffer(7)),/ZIP/);
});
test('server persists versions and prevents cross-account access and lost updates',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  for (const migration of ['0000_universes','0001_game_turns','0002_npc_memory_events','0003_npc_recall','0004_life','0005_v5_snapshot','0006_independence','0007_v6_snapshot','0008_continuity','0010_continuity_forecasts']) sqlite.exec(readFileSync('drizzle/'+migration+'.sql','utf8'));
  const DB={prepare(query){return{bind(...args){const st=sqlite.prepare(query);return{
    first:async()=>st.get(...args), all:async()=>({results:st.all(...args)}), run:()=>({meta:st.run(...args)})
  };}};},async batch(statements){return statements.map(s=>s.run());}};
  const request=(path, method='GET',owner='alice',data)=>api(new Request('https://site.example'+path,{
    method, headers:{...(owner?{'oai-authenticated-user-id':owner}:{}),...(data?{'content-type':'application/json'}:{})},
    ...(data?{body:JSON.stringify(data)}:{})
  }),{DB},path);
  assert.equal((await request('/api/worlds','GET','')).status,401);
  assert.equal((await request('/api/worlds')).status,200);
  const demo=(await (await request('/api/worlds/demo')).json()).world;
  sqlite.exec("INSERT INTO world_controls(owner,world_id,mode) VALUES ('alice','demo','creative')");
  const updated=structuredClone(demo);
  updated.turn=25;
  updated.scene.location='Сухой док';
  updated.npcs[0].known='Видела рюкзак.';
  const ok=await request('/api/worlds/demo','PUT','alice',{revision:1,world:updated,note:'После сцены'});
  assert.equal(ok.status,200);
  const refetch=(await (await request('/api/worlds/demo')).json()).world;
  assert.equal(refetch.revision,2);
  assert.equal(refetch.history.at(-1).note,'После сцены');
  assert.equal(refetch.history.at(-1).changes.length,3);
  assert.equal(refetch.npcs[0].known,'Видела рюкзак.');
  assert.deepEqual(refetch.canon,demo.canon);
  assert.equal((await request('/api/worlds/demo','PUT','alice',{revision:1,world:updated})).status,409);
  assert.equal((await request('/api/worlds/demo','GET','bob')).status,404);
  const state=createWorld('Вторая игра');
  assert.equal((await request('/api/worlds','POST','alice',{id:state.id,world:state})).status,201);
  assert.equal((await request('/api/worlds/'+state.id,'GET','bob')).status,404);
  assert.equal((await request('/api/worlds','POST','alice',{id:state.id,world:state})).status,201);
  assert.equal((await (await request('/api/worlds')).json()).worlds.length,2);
});

test('MCP commits exactly one turn, keeps editable fields and isolates worlds and owners',async()=>{
  const {mainMcp}=await import('../server/mcp.js');
  const db=new DatabaseSync(':memory:');
  for (const sql of ['0000_universes','0001_game_turns','0002_npc_memory_events','0003_npc_recall','0004_life','0005_v5_snapshot','0006_independence','0007_v6_snapshot','0008_continuity','0010_continuity_forecasts']) db.exec(readFileSync('drizzle/'+sql+'.sql','utf8'));
  const DB={
    prepare(query){return{bind(...args){
      const statement=db.prepare(query);
      return {
        first:async()=>statement.get(...args),
        all:async()=>({results:statement.all(...args)}),
        run:()=>statement.columns().length ? {results:statement.all(...args)} : {meta:statement.run(...args)}
      };
    }};},
    async batch(statements) {
      db.exec('BEGIN');
      try {const results=statements.map(stmt=>stmt.run());db.exec('COMMIT');return results;}
      catch (error) {db.exec('ROLLBACK');throw error;}
    }
  };
  const site=async (path='/api/worlds',method='GET',data)=>{
    const req=new Request('https://test.site'+path,{
      method,headers:{'oai-authenticated-user-id':'owner','Content-Type':'application/json',Origin:'https://test.site'},
      ...(data?{body:JSON.stringify(data)}:{})
    });
    return (await api(req,{DB},path)).json();
  };
  const tool=async(name,args={},owner='owner')=>{
    if(name==='save_game_turn'&&args.player_text&&args.narration&&!Object.hasOwn(args,'player_segments'))
      args={...args,player_segments:[{kind:'action',source:args.player_text,rendered:args.narration}]};
    const req=new Request('https://test.site/mcp',{method:'POST',headers:owner?{'oai-authenticated-user-id':owner}:{},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    return (await (await mainMcp(req,{DB})).json()).result;
  };
  await site();
  const {world:second}=await site('/api/worlds','POST',{id:'other-demo',title:'Контрольная вселенная'});
  const scope={world_id:'demo'};
  db.exec("INSERT INTO world_controls(owner,world_id,mode) VALUES ('owner','demo','creative'),('owner','other-demo','creative')");
  const initial=(await tool('get_scene',scope)).structuredContent;
  assert.equal(initial.turn,24);
  const canon=(await tool('search_canon',{...scope,query:'границы знания'})).structuredContent;
  assert.equal(canon.records[0].id,'agency');
  const args={...scope,turn_id:'test-flight-001',expected_turn:24,expected_revision:1,player_text:'Прошу Миру прислушаться.',narration:'Мира слышит три щелчка и сверяет частоту.',scene:{title:'Три щелчка'},canon:[{id:'fog',text:'Туман окутал причал.'}],npcs:[{id:'mira',memory:'Лично слышала три щелчка.',known:'Знает частоту из журнала радиостанции.'}]};
  const [first,retry]=await Promise.all([tool('save_game_turn',args),tool('save_game_turn',args)]);
  assert.deepEqual([first,retry].map(r=>r.structuredContent.duplicate).sort(),[false,true]);
  assert.equal(first.structuredContent.turn,25);
  assert.equal((await tool('save_game_turn',{...args,narration:'Другое'})).isError,true);
  assert.equal((await tool('save_game_turn',{...args,turn_id:'new-id'})).isError,true);
  assert.equal((await tool('save_game_turn',{...args,turn_id:'invalid',expected_turn:25,expected_revision:2,scene:{present:['other-world-npc']}})).isError,true);
  assert.equal((await tool('get_scene',scope,'another')).isError,true);
  assert.equal((await tool('get_scene',scope,'')).isError,true);
  assert.equal((await tool('get_scene',{world_id:second.id})).structuredContent.turn,0);
  const mira=(await tool('get_npc_memory',{...scope,name:'мира ветрова'})).structuredContent.npc;
  const lev=(await tool('get_npc_memory',{...scope,npc_id:'lev'})).structuredContent.npc;
  assert.match(mira.memory,/три щелчка/);
  assert.equal(lev.memory,'');
  assert.equal((await tool('get_npc_memory',{...scope,query:'три щелчка'})).structuredContent.npcs[0].id,'mira');
  const history=(await tool('get_version_history',{...scope,include_turns:true})).structuredContent;
  assert.equal(history.revisions[0].changes.length,4);
  assert.equal(history.turns.length,1);
  assert.equal(history.turns[0].narration,args.narration);
  const {world}=await site('/api/worlds/demo');
  assert.equal(world.canon.length,4);
  assert.equal(world.scene.title,'Три щелчка');
  assert.equal(world.scene.location,initial.scene.location);
  assert.equal(world.npcs[0].memory,mira.memory);
  assert.equal((await importJSON(await backup(world))).npcs[0].memory,mira.memory);
  const stale=await site('/api/worlds/demo','PUT',{revision:1,world});
  assert.match(stale.error,/новое сохранение/);
  const loaded=await tool('get_turn_context',{world_title:'Станция в тумане',query:'границами знаний'});
  assert.equal(loaded.structuredContent.revision,2);
  assert.equal(loaded.structuredContent.next_turn,26);
  assert.ok(loaded.structuredContent.participants.some(n=>n.id==='mira' && n.legacy_memory===mira.memory));
  assert.ok(loaded.structuredContent.canon.some(n=>n.id==='agency'));
  assert.ok(loaded.structuredContent.offscreen.some(n=>n.id==='denis'));
  assert.equal(typeof loaded.structuredContent.server_ms,'number');
  assert.equal((await tool('get_turn_context',{world_title:'Станция в тумане'},'other-owner')).isError,true);
  const byForm=(await tool('search_canon',{...scope,query:'радиопереговорами'})).structuredContent;
  assert.equal(byForm.total,0);
  const byCanonForm=(await tool('search_canon',{...scope,query:'границами знаний'})).structuredContent;
  assert.equal(byCanonForm.records[0].id,'agency');
  const event={npc_id:'mira',kind:'memory',text:'Слышала четвёртый щелчок.',source:'Лично, у радиоприёмника.'};
  const saveWithEvents={...scope,turn_id:'events-1',expected_turn:25,expected_revision:2,player_text:'Жду пять минут.',narration:'Мира слышит четвёртый щелчок. На дальнем конце причала Лев закрывает люк.',elapsed_minutes:5,memory_events:[event,{npc_id:'lev',kind:'memory',text:'Закрыл люк.',source:'Собственное действие.'}]};
  const written=await tool('save_game_turn',saveWithEvents);
  assert.equal(written.structuredContent.memory_events_added,2);
  assert.equal(written.structuredContent.time,'День 4 · 21:45');
  assert.equal((await tool('save_game_turn',saveWithEvents)).structuredContent.duplicate,true);
  const later=await tool('get_turn_context',{...scope,npc_ids:['mira']});
  assert.equal(later.structuredContent.scene.elapsed_minutes,5);
  assert.equal(later.structuredContent.participants.find(n=>n.id==='mira').events.length,1);
  assert.equal(later.structuredContent.participants.find(n=>n.id==='mira').events[0].text,event.text);
  assert.equal((await tool('get_npc_memory',{...scope,npc_id:'mira'})).structuredContent.events.length,1);
  assert.equal((await tool('get_npc_memory',{...scope,npc_id:'lev'})).structuredContent.events[0].text,'Закрыл люк.');
  const readTimes=[],writeTimes=[];
  for (let i=0;i<30;i++) {
    const state=(await tool('get_turn_context',{...scope,query:'границами знаний'})).structuredContent;
    readTimes.push(state.server_ms);
    const saved=(await tool('save_game_turn',{...scope,turn_id:'bench-'+i,expected_turn:state.turn,expected_revision:state.revision,player_text:'Смотрю на воду.',narration:'Вода тихо плещется у досок причала.',elapsed_minutes:1,memory_events:[{...event,text:'Слышала плеск у причала.'}]})).structuredContent;
    writeTimes.push(saved.server_ms);
  }
  const median=times=>times.sort((a,b)=>a-b)[Math.floor(times.length/2)];
  console.log(JSON.stringify({local_demo_turns:30,context_median_ms:median(readTimes),write_median_ms:median(writeTimes)}));
  const final=(await tool('get_turn_context',scope)).structuredContent;
  assert.equal(final.turn,56);
  assert.equal(final.scene.time,'День 4 · 22:15');
  assert.equal((await tool('get_npc_memory',{...scope,npc_id:'mira',offset:30})).structuredContent.events[0].text,event.text);
  assert.equal((await tool('get_scene',{world_id:second.id})).structuredContent.turn,0);
  const advanced=await tool('save_game_turn',{...scope,turn_id:'autonomous-1',expected_turn:final.turn,expected_revision:final.revision,
    player_text:'Понижаю голос: «Что это было?»',narration:'Мира замолкает, заметив, как резко стих мой голос.',elapsed_seconds:5,
    npcs:[{id:'denis',status:'Вне сцены',life:{goals:'Проверить фонари.',plans:[
      {id:'light1',due_seconds:final.scene.elapsed_seconds+3,activity:'Проверил запасные лампы.',location:'Склад'},
      {id:'light2',due_seconds:final.scene.elapsed_seconds+20,activity:'Отнёс лампу на чердак.'}
    ]}}],
    memory_events:[{npc_id:'mira',kind:'suspicion',text:'Подумала, что гроза могла повредить антенну.',source:'Её догадка по шуму за окном.',cues:['молния','антенна'],significance:5}]
  });
  assert.equal(advanced.structuredContent.offscreen_actions,1);
  assert.equal(advanced.structuredContent.time,'День 4 · 22:15:05');
  const recall=(await tool('get_turn_context',{...scope,cues:['буря']})).structuredContent;
  assert.equal(recall.recent_dialogue.at(-1).player,'Понижаю голос: «Что это было?»');
  assert.equal(recall.participants.find(n=>n.id==='mira').events[0].kind,'suspicion');
  assert.equal(recall.participants.find(n=>n.id==='lev').events.some(e=>e.kind==='suspicion'),false);
  assert.equal(recall.offscreen.find(n=>n.id==='denis').life.activity,'Проверил запасные лампы.');
  assert.equal(recall.offscreen.find(n=>n.id==='denis').life.plans.length,1);
  const offscreen=await tool('get_npc_memory',{...scope,npc_id:'denis'});
  assert.equal(offscreen.structuredContent.events[0].offscreen,1);
  const position=recall.scene.elapsed_seconds;
  const {world:beforeMidnight}=await site('/api/worlds/demo');
  beforeMidnight.scene.time='День 4 · 23:59:58';
  const edited=await site('/api/worlds/demo','PUT',{revision:beforeMidnight.revision,world:beforeMidnight,note:'Проверка полуночи'});
  assert.equal(edited.world.npcs.find(n=>n.id==='denis').life.plans.length,1);
  const jumped=await tool('save_game_turn',{...scope,turn_id:'autonomous-2',expected_turn:recall.turn,expected_revision:edited.world.revision,
    player_text:'Жду.',narration:'Снаружи гремит гром.',elapsed_seconds:20});
  assert.equal(jumped.structuredContent.time,'День 5 · 00:00:18');
  assert.equal(jumped.structuredContent.elapsed_seconds,position+20);
  assert.equal(jumped.structuredContent.offscreen_actions,1);
  const after=await tool('get_npc_memory',{...scope,npc_id:'denis'});
  assert.equal(after.structuredContent.events.length,2);
  assert.equal(after.structuredContent.npc.life.goals,'Проверить фонари.');
  const distracting=await tool('save_game_turn',{...scope,turn_id:'distracting',expected_turn:jumped.structuredContent.turn,expected_revision:jumped.structuredContent.revision,
    player_text:'Киваю.',narration:'Мира ставит чашку на стол.',elapsed_seconds:2,
    memory_events:[{npc_id:'mira',kind:'memory',text:'Поставила чашку на стол.',source:'Собственное действие.',significance:5,cues:['кофе']}]});
  assert.equal(distracting.structuredContent.duplicate,false);
  const associative=(await tool('get_turn_context',{...scope,cues:['буря']})).structuredContent;
  assert.equal(associative.participants.find(n=>n.id==='mira').events[0].kind,'suspicion');
  const noCue=(await tool('get_turn_context',scope)).structuredContent;
  assert.equal(noCue.participants.find(n=>n.id==='mira').events[0].kind,'memory');


  const free=(await tool('save_player_profile',{...scope,action:'save',expected_revision:associative.revision,description:'Марк. Механик. Возраст не назвал.'})).structuredContent;
  assert.equal(free.player.description,'Марк. Механик. Возраст не назвал.');
  assert.deepEqual(free.player.identity,{});
  const template=(await tool('save_player_profile',{action:'save_template',template_id:'sample',expected_revision:0,label:'Марк',identity:{first_name:'Марк',profession:'Механик'}})).structuredContent.template;
  assert.equal(template.revision,1);
  assert.equal((await tool('get_player_profile',{action:'get_template',template_id:'sample'},'other')).isError,true);
  const attach=(await tool('save_player_profile',{...scope,action:'save',expected_revision:free.revision,template_id:'sample'})).structuredContent;
  assert.equal(attach.player.identity.first_name,'Марк');
  const marker={actor:'player',kind:'routine',key:'eat',source:'Игрок съел тарелку супа на станции.'};
  const stamp='На рассвете я верну твой компас.';
  const essentials={...scope,turn_id:'life-1',expected_turn:associative.turn,expected_revision:attach.revision,elapsed_seconds:62,
    player_text:'Съел суп, выпил воды и переоделся. '+stamp,narration:'Мира слышит обещание и видит красную куртку.',life_events:[
      marker,{actor:'player',kind:'routine',key:'drink',source:'Выпил воды.'},
      {actor:'player',kind:'physical',key:'clothing',text:'Красная куртка',source:'Переоделся.'},
      {actor:'player',kind:'physical',key:'illness',text:'Скрытое заболевание',source:'Установлено личным обследованием.'},
      {actor:'player',kind:'money',key:'cash-RUB',amount:10000,source:'Оплата работы наличными.'},
      {actor:'player',kind:'money',key:'cash-RUB',amount:-1500,source:'Купил еду.'},
      {actor:'player',kind:'asset',key:'compass',amount:1,source:'Получил компас.'},
      {actor:'player',kind:'obligation',key:'repair-payment',amount:2000,text:'Плата за ремонт',due_seconds:9000,repeat_seconds:7200,source:'Договорился об оплате.'},
      {actor:'player',kind:'skill',key:'mechanics',amount:3,source:'Упражнялся под наблюдением механика.'},
      {actor:'mira',kind:'observation',target:'player',key:'clothing',text:'Красная куртка',source:'Видела лично.'},
      {actor:'mira',kind:'relationship',target:'player',key:'trust',text:'Доверяет обещанию о компасе.',source:'Лично слышала обещание.'},
      {actor:'mira',kind:'relationship',target:'player',key:'business',text:'Готова сотрудничать на станции.',source:'Согласовали совместную работу.'}],
    memory_events:[{npc_id:'mira',kind:'memory',category:'open_conversation',text:'Вернуться к обещанию о компасе.',quote:stamp,source:'Слышала лично.',significance:5,cues:['компас','рассвет'],perspective:'Ждёт, сдержит ли он слово.'}]};
  const done=(await tool('save_game_turn',essentials)).structuredContent;
  assert.equal(done.turn,associative.turn+1);
  assert.equal((await tool('save_game_turn',essentials)).structuredContent.duplicate,true);
  const unchanged=(await tool('get_turn_context',scope)).structuredContent;
  assert.equal(unchanged.player_private.state.wallet['cash-RUB'],8500);
  assert.equal(unchanged.player_private.state.assets.compass,1);
  assert.equal(unchanged.player_private.state.skills.mechanics.points,3);
  const miraNow=unchanged.participants.find(n=>n.id==='mira').state;
  assert.equal(miraNow.observations.player.visible.clothing,'Красная куртка');
  assert.equal(miraNow.observations.player.visible.illness,undefined);
  assert.match(miraNow.relationships.player.trust,/Доверяет/);
  assert.match(miraNow.relationships.player.business,/сотрудничать/);
  assert.equal((await tool('get_turn_context',{world_id:second.id})).structuredContent.offer_player_setup!==undefined,true);
  const other=(await tool('save_player_profile',{world_id:second.id,action:'save',expected_revision:1,template_id:'sample'})).structuredContent;
  assert.equal(other.player.identity.first_name,'Марк');
  assert.equal(other.player.description,'');
  assert.equal(other.state,null);
  assert.equal((await tool('get_version_history',{world_id:second.id,include_turns:true})).structuredContent.turns.length,0);

  let state=unchanged;
  const log=console.info;
  try {
    console.info=()=>{};
    for (let i=1;i<=1000;i++) {
      const result=await tool('save_game_turn',{...scope,turn_id:'long-'+i,expected_turn:state.turn,expected_revision:state.revision,elapsed_seconds:5,
        player_text:'Жду.',narration:'Мимо проходит время.',
        memory_events:[{npc_id:'mira',kind:'memory',text:'На станции тихо.',source:'Личное наблюдение.',significance:1}]});
      assert.ok(!result.isError,result.content?.[0]?.text);
      state=result.structuredContent;
      if ([100,500,1000].includes(i)) {
        const recalled=(await tool('get_turn_context',{...scope,cues:['компаса']})).structuredContent;
        const selected=recalled.participants.find(n=>n.id==='mira').events.find(n=>n.quote===stamp);
        assert.equal(selected?.category,'open_conversation');
        assert.equal(selected?.perspective,'Ждёт, сдержит ли он слово.');
      }
    }
  } finally { console.info=log; }
  const older=(await tool('get_version_history',{...scope,before_revision:done.revision+1,limit:1})).structuredContent;
  assert.ok(older.revisions[0].changes.some(change=>change.fields.some(field=>field.after===marker.source)));
  const afterAbsence=(await tool('get_turn_context',scope)).structuredContent;
  assert.ok(afterAbsence.player_private.state.physical.thirst>0);
  assert.equal(afterAbsence.player_private.state.obligations['repair-payment'].amount,2000);
  assert.equal(afterAbsence.participants.find(n=>n.id==='mira').state.observations.player.visible.clothing,'Красная куртка');
  const bad={...scope,turn_id:'bad-obs',expected_turn:state.turn,expected_revision:state.revision,player_text:'Молчу.',narration:'Мира смотрит.',
    life_events:[{actor:'mira',target:'player',kind:'observation',key:'build',text:'Ровно 114 кг',source:'Видела.'}]};
  assert.equal((await tool('save_game_turn',bad)).isError,true);
  assert.equal((await tool('save_game_turn',{...bad,life_events:[{actor:'player',kind:'money',key:'cash-RUB',amount:-9000,source:'Покупка.'}]})).isError,true);
  assert.equal((await tool('get_scene',scope)).structuredContent.revision,state.revision);
  const recovered=await site('/api/worlds/manage/controls','POST',{...scope,action:'recover',confirm:'ПОДТВЕРЖДАЮ',expected_revision:state.revision,reason:'После двух тестовых отказов'});
  assert.ok(recovered.revision>state.revision);
  const remembered=(await tool('save_game_turn',{...bad,turn_id:'after-reunion',expected_revision:recovered.revision,elapsed_seconds:5,narration:'Мира замечает, что красную куртку сменила синяя.',
    life_events:[{actor:'player',kind:'physical',key:'clothing',text:'Синяя куртка',source:'Переоделся.'},{actor:'mira',target:'player',kind:'observation',key:'clothing',text:'Синяя куртка',source:'Замечено при встрече.'}]})).structuredContent;
  const trail=(await tool('get_version_history',{...scope,limit:1,include_turns:true})).structuredContent.turns[0];
  assert.equal(trail.revision,remembered.revision);
  assert.equal(trail.life_events.at(-1).source,'Замечено при встрече.');
  assert.equal((await tool('get_turn_context',scope)).structuredContent.participants.find(n=>n.id==='mira').state.observations.player.visible.clothing,'Синяя куртка');

  const {world:clockDemo}=await site('/api/worlds/'+second.id);
  clockDemo.scene.time='Город, 27.11.2026, 08:42 (местное время)';
  const savedClock=(await site('/api/worlds/'+second.id,'PUT',{world:clockDemo,revision:clockDemo.revision,note:'Проверка часов'})).world;
  const tick=(await tool('save_game_turn',{world_id:second.id,turn_id:'clock-v5',expected_turn:0,expected_revision:savedClock.revision,elapsed_seconds:65,
    scene:{time:clockDemo.scene.time},player_text:'Жду.',narration:'Проходит минута.'})).structuredContent;
  assert.equal(tick.time,'Город, 27.11.2026, 08:43:05 (местное время)');
  assert.equal(tick.elapsed_seconds,65);

});
