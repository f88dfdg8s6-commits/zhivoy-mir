import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.js';
import {mainMcp} from '../server/mcp.js';
import {assessAction,chooseOutcome} from '../server/judge.js';
import {riskResult} from '../server/risk.js';
import {demoWorld} from '../web/model.js';

function environment() {
  const db=new DatabaseSync(':memory:');
  const migrations=readdirSync('drizzle').filter(s=>s.endsWith('.sql')).sort();
  for (const file of migrations.slice(0,5)) db.exec(readFileSync('drizzle/'+file,'utf8'));
  const demo=demoWorld();
  demo.scene.time='День 1 · 08:42';
  demo.scene.elapsed_seconds=65;
  demo.history=[{revision:1,at:'2026-11-27',note:'',changes:[{section:'scene',fields:[{field:'Секунд с начала учёта',before:'0',after:'65'}]}]}];
  demo.canon.push({id:'hidden',title:'Частная запись',group:'Секреты',text:'hidden-lighthouse-991',priority:true});
  demo.npcs[0].life={secrets:'hidden-npc-522',location:demo.scene.location};
  demo.player={description:'hidden-character-765',identity:{first_name:'Тест'}};
  const v5=JSON.stringify({...demo,id:'demo'});
  db.prepare('INSERT INTO universes VALUES (?,?,?,?,?,?)').run('owner','demo',demo.title,1,v5,'2026-11-27');
  for (const file of migrations.slice(5)) db.exec(readFileSync('drizzle/'+file,'utf8'));
  let injected=false;
  const DB={prepare(query) { return {bind(...args) {
    const s=db.prepare(query);
    return {
      first:async()=>s.get(...args),
      all:async()=>({results:s.all(...args)}),
      run:()=>{
        if (injected&&query.startsWith('UPDATE universes SET title=')) {injected=false;throw Error('injected transaction failure');}
        return s.columns().length?{results:s.all(...args)}:{meta:s.run(...args)};
      }
    };
  }};}, async batch(statements) {
    db.exec('BEGIN');
    try {const results=statements.map(s=>s.run());db.exec('COMMIT');return results;}
    catch (err) {db.exec('ROLLBACK');throw err;}
  }};
  async function tool(name,args,owner='owner') {
    if(name==='save_game_turn'&&args.player_text&&args.narration&&!Object.hasOwn(args,'player_segments'))
      args={...args,player_segments:[{kind:'action',source:args.player_text,rendered:args.narration}]};
    const req=new Request('https://example.test/mcp',{method:'POST',headers:{'oai-authenticated-user-id':owner},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    return (await (await mainMcp(req,{DB})).json()).result;
  }
  async function site(path,body,method='POST',origin=true) {
    const req=new Request('https://example.test'+path,{method,headers:{'oai-authenticated-user-id':'owner','Content-Type':'application/json',...(origin?{Origin:'https://example.test'}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const response=await api(req,{DB},path);
    return {status:response.status,...await response.json()};
  }
  const control=(params,origin)=>site('/api/worlds/manage/controls',{world_id:'demo',confirm:'ПОДТВЕРЖДАЮ',reason:'Проверка V6',...params},'POST',origin);
  return {db,DB,tool,site,control,v5,failNextWrite:()=>{injected=true;}};
}

test('V5 snapshot, old clock repair, and three enabled modes with separate unlock',async()=>{
  const {tool,control,site,v5}=environment();
  assert.equal((await control({action:'backup'})).tables.v5_backup_universes[0].payload,v5);
  const ctx=(await tool('get_turn_context',{world_id:'demo'})).structuredContent;
  assert.equal(ctx.scene.time,'День 1 · 08:43:05');
  assert.equal(ctx.scene.elapsed_seconds,65);
  assert.equal(ctx.control.mode,'survival');
  const initial=(await site('/api/worlds/demo',undefined,'GET')).world;
  const patch={...initial,turn:99};
  assert.equal((await site('/api/worlds/demo',{world:patch,revision:1,note:'Я автор'},'PUT')).status,403);
  assert.equal((await control({action:'mode',mode:'creative',expected_revision:1},false)).status,403);
  assert.equal((await control({action:'mode',mode:'creative',expected_revision:1,confirm:''})).status,400);
  const creative=await control({action:'mode',mode:'creative',expected_revision:1});
  assert.equal(creative.control.mode,'creative');
  const altered=await site('/api/worlds/demo',{world:{...initial,title:'Проверка'},revision:creative.revision,note:'Явная авторская правка'},'PUT');
  assert.equal(altered.status,200);
  const editor=await control({action:'mode',mode:'editor',expected_revision:altered.world.revision});
  assert.equal(editor.control.mode,'editor');
  assert.equal((await site('/api/worlds/demo',{world:patch,revision:editor.revision,note:'Меняю исход'},'PUT')).status,403);
  const locked=await control({action:'lock',locked:true,expected_revision:editor.revision});
  assert.equal((await control({action:'mode',mode:'creative',expected_revision:locked.revision})).status,400);
  assert.equal((await control({action:'lock',locked:false,expected_revision:locked.revision})).status,400);
  const unlocked=await control({action:'lock',locked:false,expected_revision:locked.revision,unlock:'РАЗБЛОКИРОВАТЬ'});
  assert.equal(unlocked.control.locked,false);
  assert.ok((await control({action:'journal'})).rows.some(r=>r.reason==='Явная авторская правка'));
});

test('single immutable server outcome, retry recovery, and atomic save with no duplicate effects',async()=>{
  const {tool,db,control,failNextWrite}=environment();
  const scope={world_id:'demo'};
  const input={...scope,action_id:'repair-1',kind:'repair',actor:'player',intent:'Пробую починить станцию.',expected_revision:1,expected_turn:24};
  const [a,b]=await Promise.all([tool('judge_action',input),tool('judge_action',input)]);
  const decision=a.structuredContent;
  assert.ok(decision,a.content?.[0]?.text);
  assert.equal(b.structuredContent.outcome,decision.outcome);
  assert.equal(decision.probability,undefined);
  assert.equal((await tool('judge_action',{...input,kind:'navigate'})).isError,true);
  assert.equal((await tool('judge_action',{...input,action_id:'alternate'})).isError,true);
  assert.equal((await control({action:'diagnostics'})).rows.length,1);
  const audit=(await control({action:'diagnostics'})).rows[0];
  assert.equal(audit.outcome,chooseOutcome(audit.probability,audit.roll));
  const packet={...scope,turn_id:'canonical-1',action_type:'contested',action_id:decision.action_id,outcome:decision.outcome,expected_turn:24,expected_revision:1,player_text:input.intent,narration:'Мира наблюдает за попыткой.',elapsed_seconds:3,speakers:[]};
  failNextWrite();
  const oldError=console.error;
  try {console.error=()=>{};assert.equal((await tool('save_game_turn',packet)).isError,true);}
  finally {console.error=oldError;}
  assert.equal(db.prepare('SELECT count(*) AS count FROM game_turns').get().count,0);
  assert.equal((await tool('judge_action',input)).structuredContent.outcome,decision.outcome);
  assert.equal((await tool('save_game_turn',{...packet,action_type:'routine'})).isError,true);
  const [first,retry]=await Promise.all([tool('save_game_turn',packet),tool('save_game_turn',packet)]);
  assert.deepEqual([first.structuredContent?.duplicate,retry.structuredContent?.duplicate].sort(),[false,true]);
  assert.equal(db.prepare('SELECT count(*) AS count FROM game_turns').get().count,1);
  assert.equal((await tool('judge_action',input)).structuredContent.outcome,decision.outcome);
  assert.equal((await tool('judge_action',input,'another-owner')).isError,true);
  const next={...input,action_id:'impossible-1',kind:'repair',resource:'unset',expected_revision:2,expected_turn:25};
  assert.equal((await tool('judge_action',next)).structuredContent.outcome,'impossible');
  assert.equal((await control({action:'diagnostics'})).rows[0].roll,null);
});

test('survival filters closed records and verifies sources, presence and retry limits',async()=>{
  const {tool,control}=environment();
  const scope={world_id:'demo'};
  const call=async()=> (await tool('get_turn_context',scope)).structuredContent;
  const before=await call();
  assert.doesNotMatch(JSON.stringify(before),/hidden-(?:lighthouse|npc|character)/);
  assert.equal((await tool('search_canon',{...scope,canon_id:'hidden'})).isError,true);
  const packet={...scope,turn_id:'valid-1',action_type:'routine',expected_turn:24,expected_revision:1,player_text:'Жду.',narration:'Лев говорит: «Крышка открыта!»',elapsed_seconds:2,speakers:['lev']};
  const unavailable=await tool('save_game_turn',{...packet,speakers:['denis']});
  assert.equal(unavailable.isError,true);
  assert.equal(unavailable.structuredContent.code,'technical');
  assert.equal((await tool('save_game_turn',{...packet,memory_events:[{npc_id:'mira',kind:'knowledge',text:'Закрыто.',source:'Неизвестно.'}]})).isError,true);
  assert.equal((await tool('save_game_turn',{...packet,canon:[{id:'hidden',text:'Подмена'}]})).isError,true);
  assert.equal((await tool('save_game_turn',packet)).isError,true);
  assert.equal((await call()).revision,before.revision);
  const repaired=await control({action:'recover',expected_revision:1});
  const evidence='Лев говорит: «Крышка открыта!»';
  const documented={npc_id:'mira',kind:'observation',channel:'witness',subject:'lev',text:'Крышка открыта.',source:'Реплика Льва.',quote:'Крышка открыта!',evidence,visibility:'public'};
  const accepted=await tool('save_game_turn',{...packet,expected_revision:repaired.revision,memory_events:[documented],
    life_events:[{actor:'mira',kind:'emotion',target:'player',key:'trust',amount:-5,source:'Перебила разговор.'},{actor:'mira',kind:'emotion',target:'player',key:'attraction',amount:5,source:'Прежняя симпатия.'}]});
  assert.ok(accepted.structuredContent,accepted.content?.[0]?.text);
  assert.equal((await call()).participants.find(n=>n.id==='mira').events[0].quote,documented.quote);
  assert.equal((await call()).canon.find(f=>f.id==='hidden'),undefined);
});

test('offscreen matched plans execute once in chronological order and remain private',async()=>{
  const {tool,site,control,db}=environment();
  const mode=await control({action:'mode',mode:'creative',expected_revision:1});
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  world.scene.present=[];
  world.npcs[0].life={location:'Склад',plans:[{id:'mira-talk',due_seconds:70,activity:'Поговорила.',partner:'lev',social_id:'meeting',dialogue:'Проверим запас.'}]};
  world.npcs[1].life={location:'Склад',plans:[{id:'lev-talk',due_seconds:70,activity:'Поговорил.',partner:'mira',social_id:'meeting',dialogue:'После ужина.'}]};
  const updated=await site('/api/worlds/demo',{world,revision:mode.revision,note:'Подготовка планов'},'PUT');
  const survival=await control({action:'mode',mode:'survival',expected_revision:updated.world.revision});
  const next={world_id:'demo',turn_id:'clock-tick',action_type:'routine',expected_turn:24,expected_revision:survival.revision,player_text:'Жду.',narration:'В комнате тихо.',speakers:[],elapsed_seconds:10};
  assert.equal((await tool('save_game_turn',next)).structuredContent.offscreen_actions,2);
  const privateRows=(await control({action:'private_history'})).rows;
  assert.equal(privateRows.length,1);
  assert.match(privateRows[0].body,/После ужина/);
  assert.doesNotMatch(JSON.stringify((await tool('get_turn_context',{world_id:'demo',npc_ids:['mira']})).structuredContent),/После ужина/);
  assert.equal((await tool('save_game_turn',next)).structuredContent.duplicate,true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM npc_memory_events').get().n,2);
});

test('1,000 survival turns use two calls, no judge for routine, no extra risk from turn splitting',async()=>{
  const {tool,control,db}=environment();
  const mode=await control({action:'mode',mode:'creative',expected_revision:1});
  const risk=await control({action:'risk',actor:'player',window_seconds:300,severity:3,expected_revision:mode.revision});
  await control({action:'mode',mode:'survival',expected_revision:risk.revision});
  const scope={world_id:'demo'};
  const profile={style:'book',genre:'Камерная драма',presentation:'Редкие заголовки, неторопливый разговор.',example:'ОБРАЗЕЦ-Б. Дверь скрипнула. Никто не повернулся.'};
  const ready=(await tool('get_turn_context',scope)).structuredContent;
  assert.equal((await control({action:'literary_style',...profile,literary_genre:profile.genre,expected_revision:ready.revision})).status,200);
  const read=[],write=[],sizes=[];
  const old=console.info;
  try {
    console.info=()=>{};
    for (let i=1;i<=1000;i++) {
      const state=(await tool('get_turn_context',scope)).structuredContent;
      const saved=await tool('save_game_turn',{...scope,turn_id:'v6-'+i,action_type:'routine',expected_turn:state.turn,expected_revision:state.revision,player_text:'Жду.',narration:'Тихо.',speakers:[],elapsed_seconds:1});
      const result=saved.structuredContent;
      assert.ok(result,saved.content?.[0]?.text);
      if (i<=30) { read.push(state.server_ms);write.push(result.server_ms);sizes.push(state.context_bytes); }
      if ([100,500,1000].includes(i)) {
        assert.equal(result.turn,24+i);
        assert.deepEqual(state.literary_style,profile);
      }
    }
  } finally {console.info=old;}
  assert.equal(db.prepare('SELECT count(*) AS n FROM adjudications').get().n,0);
  const episode=db.prepare('SELECT * FROM risk_episodes').get();
  assert.equal(episode.status,riskResult(episode,episode.check_at,{}));
  assert.equal(riskResult(episode,episode.check_at-1,{}),null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM game_turns WHERE life_events LIKE '%Контроль игрового состояния%'").get().n,1);
  const median=x=>x.sort((a,b)=>a-b)[Math.floor(x.length/2)];
  console.log(JSON.stringify({v6_turns:1000,context_median_ms:median(read),write_median_ms:median(write),context_median_bytes:median(sizes)}));
});

test('matched mechanical actors have the same probability and four-outcome distribution',()=>{
  const world=demoWorld();
  world.simulation={player:{skills:{mechanics:{points:12}}},mira:{skills:{mechanics:{points:12}}}};
  const player=assessAction(world,{kind:'repair',actor:'player'});
  const npc=assessAction(world,{kind:'repair',actor:'mira'});
  assert.equal(player.probability,npc.probability);
  const outcomes=Array.from({length:100},(_,index)=>chooseOutcome(player.probability,index+1));
  assert.equal(new Set(outcomes).size,4);
  for (let i=0;i<100;i++) assert.equal(outcomes[i],chooseOutcome(npc.probability,i+1));
});

test('role-swap audit reports favorable and punitive directions and omitted evidence',async()=>{
  const {pairedAudit}=await import('./role-bias.mjs');
  const pairs=Array.from({length:100},(_,i)=>({id:String(i),player:{trust:i<70,survival:i<20},npc:{trust:i<40,survival:i<90}}));
  const audit=pairedAudit(pairs);
  assert.equal(audit.trust.delta,0.3);
  assert.equal(audit.survival.delta,-0.7);
  assert.ok(audit.trust.rawP<0.01&&audit.survival.rawP<0.01);
  assert.equal(audit.romantic_interest.rawP,null);
});

test('V6.2 reproduction: office, boss, computer and Colleague in one committed turn, memory filters in three modes',async()=>{
  const {db,tool,control,site}=environment();
  const scope={world_id:'demo'};
  const office='Примерск, офис испытательной службы, компьютер';
  const boss='Примерск, офис испытательной службы, кабинет начальника';
  const desk='Примерск, офис испытательной службы, стол Миры';
  const locked='Примерск, офис испытательной службы, закрытый архив';
  const mode=await control({action:'mode',mode:'creative',expected_revision:1});
  const seeded=(await site('/api/worlds/demo',undefined,'GET')).world;
  seeded.scene.location=office; seeded.scene.present=[];
  seeded.npcs[0].name='Мира'; seeded.npcs[0].life={location:desk,behavior_style:'Говорит короткими фразами.',secrets:'private-Colleague-route'};
  seeded.npcs[1].name='Руководитель'; seeded.npcs[1].life={location:boss,behavior_style:'Спокойный деловой тон.',secrets:'private-Boss-route'};
  seeded.npcs[1].known='private-legacy-knowledge';
  assert.equal((await site('/api/worlds/demo',{world:seeded,revision:mode.revision,note:'Изолированный сценарий Test'},'PUT')).status,200);
  const owner=async params=>control({...params,expected_revision:(await control({action:'get'})).revision});
  for (const [from,to,access] of [[office,boss,'open'],[office,desk,'open'],[office,locked,'closed']])
    assert.equal((await owner({action:'route',from,to,seconds:30,access})).status,200);
  const creative=(await tool('get_npc_memory',{...scope,npc_id:'lev'})).structuredContent;
  assert.equal(creative.npc.known,'private-legacy-knowledge');
  await owner({action:'mode',mode:'editor'});
  assert.equal((await tool('get_npc_memory',{...scope,npc_id:'lev'})).structuredContent.npc.known,'private-legacy-knowledge');
  await owner({action:'mode',mode:'survival'});
  assert.equal((await tool('get_npc_memory',{...scope,npc_id:'lev'})).isError,true);
  const plan={id:'office-sequence',kind:'journey',episodes:[
    {kind:'move',to:boss},{kind:'visit',npc_ids:['lev','mira'],seconds:50},{kind:'move',to:office},{kind:'move',to:desk},{kind:'visit',npc_ids:['mira'],seconds:20}
  ]};
  const context=(await tool('get_turn_context',{...scope,plan})).structuredContent;
  assert.deepEqual(context.plan_result.episodes[1].found,['lev']);
  assert.deepEqual(context.plan_result.episodes[1].absent,['mira']);
  assert.deepEqual(context.plan_result.episodes[4].found,['mira']);
  assert.equal(context.plan_result.ended_at-context.scene.elapsed_seconds,160);
  assert.doesNotMatch(JSON.stringify(context),/private-legacy|private-Colleague|private-Boss/);
  assert.equal(context.participants.find(n=>n.id==='lev').visible.speech_style,'Спокойный деловой тон.');
  const packet={...scope,turn_id:plan.id,plan,resolution_key:context.plan_result.key,expected_revision:context.revision,expected_turn:context.turn,
    player_text:'Передаю документы начальнику, возвращаюсь к компьютеру и иду к Мире.',narration:'Начальник сказал: «Документы получил». Мира сказала: «Отлично».',
    speakers:['lev','mira'],memory_events:[{npc_id:'lev',kind:'observation',channel:'witness',subject:'player',visibility:'public',text:'Документы получены.',evidence:'Начальник сказал: «Документы получил».',source:'Передача документов.',episode:1}]};
  const saved=await tool('save_game_turn',packet);
  assert.ok(saved.structuredContent?.narration_sha256,saved.content?.[0]?.text);
  assert.equal((await tool('save_game_turn',packet)).structuredContent.narration_sha256,saved.structuredContent.narration_sha256);
  const now=(await tool('get_turn_context',scope)).structuredContent;
  assert.equal(now.scene.location,desk);
  assert.deepEqual(now.scene.present,['mira']);
  assert.equal(now.known_people.find(n=>n.id==='lev').last_location,boss);
  for (const [target,expected] of [[locked,'closed'],['Другая страна','unverified']]) {
    const out=await tool('get_turn_context',{...scope,plan:{id:'blocked',kind:'journey',episodes:[{kind:'move',to:office},{kind:'move',to:target}]}});
    assert.equal(out.structuredContent.plan_result.episodes.at(-1).result,expected);
  }
  const again={id:'again',kind:'journey',episodes:[{kind:'move',to:office},{kind:'move',to:boss},{kind:'visit',npc_ids:['lev']}]};
  const returned=(await tool('get_turn_context',{...scope,plan:again})).structuredContent;
  assert.equal(returned.participants.find(n=>n.id==='lev').events[0].text,'Документы получены.');
  assert.equal(db.prepare('SELECT count(*) AS n FROM game_turns').get().n,1);
});

test('V6.2 work interruption, resumable progress, unread message and empty month',async()=>{
  const {db,tool}=environment();
  const scope={world_id:'demo'};
  const original=(await tool('get_turn_context',scope)).structuredContent;
  const place=original.scene.location;
  const intents={
    msg:{id:'msg',actor:'mira',target:'player',channel:'message',text:'Обычное письмо',source:'Уточнение',earliest:100,created:65,status:'pending'},
    meeting:{id:'meeting',actor:'mira',target:'player',channel:'in_person',location:place,text:'Фотография пришла?',source:'Ранее согласованный вопрос',earliest:4085,created:65,status:'pending',requires_reply:true},
    private:{id:'private',actor:'mira',target:'lev',channel:'message',text:'Отдельная частная встреча',source:'Собственное дело',earliest:200,created:65,status:'pending'}
  };
  db.prepare("UPDATE continuity_state SET state=json_set(state,'$.intents',json(?)) WHERE owner=? AND world_id=?").run(JSON.stringify(intents),'owner','demo');
  const act=async(plan,narration,speakers=[])=>{
    const context=(await tool('get_turn_context',{...scope,plan})).structuredContent;
    const input={...scope,turn_id:plan.id,expected_turn:context.turn,expected_revision:context.revision,player_text:'Применяю согласованное занятие.',narration,speakers,plan,resolution_key:context.plan_result.key};
    const saved=await tool('save_game_turn',input);
    assert.ok(saved.structuredContent?.revision,saved.content?.[0]?.text);
    return {plan:context.plan_result,receipt:saved.structuredContent,input};
  };
  const work=await act({id:'work',kind:'skip',activity:'work',seconds:7200},'Мира спрашивает: «Фотография пришла?»',['mira']);
  assert.equal(work.plan.seconds,4020);
  assert.equal(work.plan.stop.reason,'reply');
  assert.equal(work.receipt.activity.remaining,3180);
  assert.equal(work.plan.notifications[0].text,'Обычное письмо');
  assert.doesNotMatch(JSON.stringify(work.plan),/Отдельная частная встреча/);
  const repeat=(await tool('save_game_turn',work.input)).structuredContent;
  assert.equal(repeat.duplicate,true);
  assert.equal(repeat.activity.remaining,3180);
  const resumed=await act({id:'continue-work',kind:'resume'},'Работа закончена.');
  assert.equal(resumed.plan.seconds,3180);
  assert.equal(resumed.receipt.activity.worked,7200);
  assert.equal(resumed.receipt.activity.status,'completed');
  const wait=await act({id:'wait-no-call',kind:'skip',activity:'wait',condition:{channel:'phone',actor:'mira'}},'Звонка не было.');
  assert.equal(wait.plan.seconds,21600);
  assert.equal(wait.plan.session.reason,'limit_reached');
  for (const days of [1,7,30]) {
    const idle=await act({id:'empty-'+days,kind:'skip',activity:'wait',seconds:days*86400},'Прошло согласованное время.');
    assert.equal(idle.plan.seconds,days*86400);
    assert.equal(idle.plan.stop,null);
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM continuity_events WHERE kind='inbox'").get().n,2);
});

test('V6.2 technical draft persists privately without burning valid retries; repair checks evidence',async()=>{
  const {db,tool,control}=environment();
  const scope={world_id:'demo'};
  const start=(await tool('get_turn_context',scope)).structuredContent;
  const packet={...scope,turn_id:'temporary',expected_revision:start.revision,expected_turn:start.turn,player_text:'Действие черновика.',narration:'Выполнено.',speakers:['denis']};
  assert.equal((await tool('save_game_turn',packet)).structuredContent.code,'technical');
  assert.equal((await tool('save_game_turn',packet)).structuredContent.code,'technical');
  assert.equal(db.prepare('SELECT count(*) AS n FROM rejected_turns').get().n,0);
  assert.equal((await tool('get_turn_context',scope)).structuredContent.draft,undefined);
  assert.equal((await tool('get_turn_context',{...scope,recover_draft:true})).structuredContent.draft.request.player_text,packet.player_text);
  const repaired=await control({action:'repair_preview',expected_revision:start.revision,actor:'mira',field:'presence',value:true});
  assert.equal(repaired.status,200);
  assert.equal((await control({action:'repair',expected_revision:start.revision,actor:'mira',field:'status',value:'Погиб',apply:true})).status,400);
  const done=await tool('save_game_turn',{...packet,speakers:[]});
  assert.ok(done.structuredContent?.revision);
  assert.equal(db.prepare('SELECT count(*) AS n FROM continuity_drafts').get().n,0);
});

test('V6.1 opt-in real clock settles once, pauses and protects the player, and restricts manual skip',async t=>{
  const {db,tool,control,site}=environment();
  const scope={world_id:'demo'};
  let at=1_800_000_000_000;
  t.mock.method(Date,'now',()=>at);
  const start=(await tool('get_turn_context',scope)).structuredContent;
  at+=28800000;
  assert.equal((await tool('get_turn_context',scope)).structuredContent.scene.elapsed_seconds,start.scene.elapsed_seconds);
  const on=await control({action:'time',expected_revision:start.revision,time_mode:'real',player_policy:'protected',agreement:'Игрок остаётся на станции.',clock_consent:true});
  assert.equal(on.status,200);
  at+=28800000;
  const [left,right]=await Promise.all([tool('get_turn_context',scope),tool('get_turn_context',scope)]);
  assert.equal(left.structuredContent.scene.elapsed_seconds,start.scene.elapsed_seconds+28800);
  assert.equal(left.structuredContent.revision,right.structuredContent.revision);
  assert.equal(db.prepare("SELECT count(*) AS n FROM continuity_events WHERE kind='interval'").get().n,1);
  const manual=await tool('get_turn_context',{...scope,plan:{id:'forbidden',kind:'skip',activity:'sleep',seconds:60}});
  assert.equal(manual.structuredContent.code,'rule');
  const paused=await control({action:'time',expected_revision:left.structuredContent.revision,time_mode:'paused'});
  assert.equal(paused.status,200);
  at+=86400000;
  const scene=(await site('/api/worlds/demo',undefined,'GET')).world.scene;
  assert.equal(scene.elapsed_seconds,start.scene.elapsed_seconds+28800);
});

test('V6.2 sound, sleep and perception use the same actor-neutral rules',async()=>{
  const {perception,scheduleContinuity}=await import('../server/continuity.js');
  assert.equal(perception({headphones:true},'sound'),'unavailable');
  assert.equal(perception({},'sound',{volume:'whisper',distance:4}),'unavailable');
  assert.equal(perception({},'visual',{door:true}),'unavailable');
  assert.equal(perception({phone_off:true},'phone'),'unavailable');
  assert.equal(perception({asleep:true},'message'),'unavailable');
  assert.equal(perception({asleep:true},'sound',{volume:'alarm',distance:2}),'available');
  assert.equal(perception({asleep:true},'sound',{volume:'alarm',distance:6,fatigue:80000}),'unavailable');
  const {site}=environment();
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  const danger={id:'alarm',actor:'mira',target:'player',status:'pending',source:'Противопожарная система',location:world.scene.location,earliest:606,channel:'alarm',text:'Сработала сигнализация.'};
  const result=scheduleContinuity(world,{intents:{alarm:danger}},7200,'sleep',null,'normal');
  assert.equal(result.ended,606);
  assert.equal(result.stop.reason,'danger');
});

test('V6.1 first contact persists a refusal and filters identities',async()=>{
  const {tool,site,control}=environment();
  const scope={world_id:'demo'};
  const creative=await control({action:'mode',mode:'creative',expected_revision:1});
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  world.npcs.find(n=>n.id==='mira').life.withhold_identity=true;
  const put=await site('/api/worlds/demo',{world,note:'Проверка неизвестной личности',revision:creative.revision},'PUT');
  await control({action:'mode',mode:'survival',expected_revision:put.world.revision});
  const context=async()=>(await tool('get_turn_context',scope)).structuredContent;
  assert.equal((await context()).participants.find(n=>n.id==='mira').name,'Имя не известно');
  const save=async(id,narration,contact)=>{
    const c=await context();
    return tool('save_game_turn',{...scope,turn_id:id,expected_revision:c.revision,expected_turn:c.turn,player_text:'Добрый вечер.',narration,
      action_type:'routine',speakers:['mira'],elapsed_seconds:2,first_contacts:[{npc_id:'mira',...contact}]});
  };
  assert.ok((await save('no','Я не знакомлюсь.',{response:'decline',terminal:true,evidence:'Я не знакомлюсь.'})).structuredContent.revision);
  assert.equal((await context()).first_contacts[0].closed,true);
  assert.equal((await save('yes','Давайте познакомимся.',{response:'accept',evidence:'Давайте познакомимся.'})).isError,true);
  const line='В общей комнате началась рабочая встреча. Зовите меня Мира.';
  assert.ok((await save('initiative',line,{response:'initiate',known_name:'Мира',evidence:'Зовите меня Мира.',reopen_evidence:'В общей комнате началась рабочая встреча.'})).structuredContent.revision);
  assert.equal((await context()).participants.find(n=>n.id==='mira').name,'Мира');
});

test('V6.2 repair requires bound preview and leaves source history unchanged',async()=>{
  const {tool,control,db}=environment();
  const scope={world_id:'demo'};
  const before=(await tool('get_turn_context',scope)).structuredContent;
  const fix={expected_revision:before.revision,actor:'mira',field:'known_location',value:before.scene.location};
  const noPreview=await control({...fix,action:'repair',apply:true});
  assert.equal(noPreview.status,400);
  const preview=await control({...fix,action:'repair_preview'});
  assert.equal(preview.status,200);
  const done=await control({...fix,action:'repair',apply:true,preview_key:preview.preview_key});
  assert.equal(done.status,200);
  assert.equal((await tool('get_turn_context',scope)).structuredContent.turn,before.turn);
  assert.equal(db.prepare("SELECT count(*) AS n FROM world_control_log WHERE action='repair'").get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM adjudications').get().n,0);
});

test('V6.2 fixed world events are invariant under two equivalent time intervals',async()=>{
  const {site}=environment();
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  const {scheduleContinuity,continuityScene}=await import('../server/continuity.js');
  const make=(id,earliest)=>({id,actor:'mira',target:'lev',channel:'message',text:'Собственное дело.',source:'Установленное основание.',status:'pending',earliest});
  const state={intents:{a:make('a',2000),b:make('b',5500)}};
  const full=scheduleContinuity(world,state,7265,'wait',null,'normal');
  const first=scheduleContinuity(world,state,3665,'wait',null,'normal');
  const second=scheduleContinuity({...world,scene:continuityScene(world,3665)},{intents:{...state.intents,...first.updates}},7265,'wait',null,'normal');
  assert.deepEqual(full.occurred,[...first.occurred,...second.occurred]);
  assert.deepEqual(full.updates,{...first.updates,...second.updates});
  assert.equal(full.stop,null);
});

test('V6.2 risky sleep stops at the fixed checkpoint and credits only time slept',async()=>{
  const {tool,db}=environment();
  const scope={world_id:'demo'};
  db.prepare("INSERT INTO risk_episodes(owner,world_id,id,actor,starts_at,check_at,severity,seed,source) VALUES ('owner','demo','fixed-episode','player',65,665,5,1,'Установленный риск')").run();
  const c=await tool('get_turn_context',{...scope,plan:{id:'sleep',kind:'skip',activity:'sleep',seconds:7200}});
  assert.equal(c.structuredContent.plan_result.seconds,600);
  assert.equal(c.structuredContent.plan_result.stop.reason,'condition');
  const p={...scope,turn_id:'sleep',expected_turn:c.structuredContent.turn,expected_revision:c.structuredContent.revision,player_text:'Ложусь спать.',narration:'Прошло десять минут сна.',speakers:[],
    plan:{id:'sleep',kind:'skip',activity:'sleep',seconds:7200},resolution_key:c.structuredContent.plan_result.key};
  const save=await tool('save_game_turn',p);
  assert.ok(save.structuredContent?.revision,save.content?.[0]?.text);
  assert.equal(JSON.parse(db.prepare("SELECT payload FROM universes WHERE id='demo'").get().payload).simulation.player.physical.sleep_seconds,600);
  assert.equal(db.prepare("SELECT status FROM risk_episodes WHERE id='fixed-episode'").get().status,'complication');
  assert.equal((await tool('save_game_turn',p)).structuredContent.duplicate,true);
});

test('V6.2 legacy office corridor is reachable while the open floor includes desks and excludes closed rooms',async()=>{
  const {resolveContinuity}=await import('../server/continuity.js');
  const {site}=environment();
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  const office='Примерск, общий офис испытательной службы';
  const corridor='Примерск, коридор офиса у кабинета директора';
  world.scene.location=office+', рабочее место стажёра';
  world.scene.present=[];
  world.npcs[0].life={location:office+', стол Миры'};
  world.npcs[1].life={location:office+', закрытый кабинет'};
  world.history=[{changes:[{section:'scene',fields:[{field:'Место',before:corridor,after:office}]}]}];
  const travel={id:'legacy-office',kind:'journey',episodes:[{kind:'move',to:corridor},{kind:'visit',npc_ids:['lev']},{kind:'move',to:office},{kind:'visit',npc_ids:['mira','lev']}]};
  const result=await resolveContinuity(world,{},travel,{density:'normal'},[]);
  assert.equal(result.episodes[0].kind,'arrival');
  assert.deepEqual(result.episodes[1].found,[]);
  assert.deepEqual(result.episodes[3].found,['mira']);
  assert.deepEqual(result.episodes[3].absent,['lev']);
});

test('V6.2.1 distinguishes available, busy, elsewhere and technically unlocated',async()=>{
  const {npcAvailability}=await import('../server/continuity.js');
  const {site}=environment();
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  const actor=structuredClone(world.npcs[0]);
  const state={};
  assert.equal(npcAvailability(world,actor,world.scene.location,65,state),'available');
  actor.life={...actor.life,activity_until:200,availability:'busy'};
  assert.equal(npcAvailability(world,actor,world.scene.location,65,state),'busy');
  actor.life={location:'Маяк'};
  assert.equal(npcAvailability(world,actor,world.scene.location,65,state),'elsewhere');
  actor.life={location:'Неизвестно'};
  assert.equal(npcAvailability(world,actor,world.scene.location,65,state),'unlocated');
});

test('V6.2.1 a technical unknown cannot be saved as an absence',async()=>{
  const {tool,db}=environment();
  const plan={id:'legacy-unknown',kind:'journey',episodes:[{kind:'visit',npc_ids:['denis']}]};
  const get=await tool('get_turn_context',{world_id:'demo',plan});
  assert.deepEqual(get.structuredContent.plan_result.episodes[0].unlocated,['denis']);
  assert.deepEqual(get.structuredContent.plan_result.episodes[0].absent,[]);
  const before=db.prepare("SELECT revision FROM universes WHERE id='demo'").get().revision;
  const out=await tool('save_game_turn',{world_id:'demo',turn_id:plan.id,plan,resolution_key:get.structuredContent.plan_result.key,
    expected_turn:get.structuredContent.turn,expected_revision:before,player_text:'Ищу Дениса.',narration:'Денис ушёл.',speakers:[]});
  assert.equal(out.structuredContent.code,'technical');
  assert.equal(db.prepare("SELECT revision FROM universes WHERE id='demo'").get().revision,before);
});

test('V6.2.1 local discovery requires evidence and respects a closed route alias',async()=>{
  const {resolveContinuity}=await import('../server/continuity.js');
  const {site}=environment();
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  const from='Примерск, общий офис испытательной службы, рабочее место стажёра';
  world.scene.location=from;
  world.scene.present=[];
  const state={history_index:{locations:[from]},routes:[{from,to:'Кухня',seconds:10,access:'closed',both:true}]};
  const move=(to)=>({id:'discovery',kind:'journey',episodes:[{kind:'move',to,propose_place:{parent:from,evidence:'Иду в '+to}}]});
  const closed=await resolveContinuity(world,state,move('Примерск, кухня офиса испытательной службы'),{},[]);
  assert.equal(closed.episodes[0].result,'closed');
  const room=await resolveContinuity(world,state,move('Переговорная'),{},[]);
  assert.equal(room.discovered[0].label,'Переговорная');
  assert.equal(room.ended_at-(world.scene.elapsed_seconds??0),45);
  const outside=await resolveContinuity(world,state,move('Другая улица'),{},[]);
  assert.equal(outside.episodes[0].result,'unverified');
});

test('prepared forecasts use a stable key for default visit duration and commit by key alone',async()=>{
  const {tool,db}=environment();
  const scope={world_id:'demo'};
  const plan={id:'prepared-visit',kind:'journey',episodes:[{kind:'visit',npc_ids:['mira']}]};
  const implicit=(await tool('get_turn_context',{...scope,plan})).structuredContent;
  const explicit=(await tool('get_turn_context',{...scope,plan:{...plan,episodes:[{kind:'visit',npc_ids:['mira'],seconds:10}]}})).structuredContent;
  assert.equal(implicit.plan_result.key,explicit.plan_result.key);
  assert.equal(db.prepare('SELECT count(*) AS count FROM continuity_forecasts').get().count,1);
  const payload={...scope,expected_turn:implicit.turn,expected_revision:implicit.revision,turn_id:'prepared-visit',
    player_text:'Обращаюсь к Мире.',narration:'Мира кивает.',speakers:['mira'],resolution_key:implicit.plan_result.key};
  const changed={...plan,episodes:[{kind:'visit',npc_ids:['mira'],seconds:11}]};
  const changedSave=await tool('save_game_turn',{...payload,plan:changed});
  assert.equal(changedSave.structuredContent.code,'technical');
  assert.match(changedSave.structuredContent.message,/план отличается/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM game_turns').get().count,0);
  const saved=(await tool('save_game_turn',payload)).structuredContent;
  assert.equal(saved.turn,implicit.turn+1);
  assert.equal((await tool('save_game_turn',payload)).structuredContent.duplicate,true);
  assert.equal(db.prepare('SELECT count(*) AS count FROM game_turns').get().count,1);
  const stale=await tool('save_game_turn',{...payload,turn_id:'different-turn',expected_turn:saved.turn,expected_revision:saved.revision});
  assert.equal(stale.structuredContent.code,'technical');
  assert.match(stale.structuredContent.message,/Ключ не найден для текущей ревизии/);
});

test('exact legacy forecast key still checks the full plan on save',async()=>{
  const {tool,site}=environment();
  const {resolveContinuity}=await import('../server/continuity.js');
  const current=(await tool('get_turn_context',{world_id:'demo'})).structuredContent;
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  const plan={episodes:[{kind:'visit',npc_ids:['mira']}],id:'legacy-forecast',kind:'journey'};
  const old=await resolveContinuity(world,{},plan,{density:'normal'},[]);
  const rec=await tool('save_game_turn',{world_id:'demo',plan,resolution_key:old.key,expected_turn:current.turn,expected_revision:current.revision,
    turn_id:'legacy-forecast',player_text:'Обращаюсь к Мире.',narration:'Мира кивает.',speakers:['mira']});
  assert.equal(rec.structuredContent.turn,current.turn+1,JSON.stringify(rec.structuredContent));
});

test('V6.3 space index resolves scoped IDs, persists explored interiors and honors hidden and closed edges',async()=>{
  const {tool,control,site}=environment();
  const scope={world_id:'demo'};
  const owner=async params=>control({...params,expected_revision:(await control({action:'get'})).revision});
  assert.equal((await owner({action:'mode',mode:'creative'})).status,200);
  const define=(id,label,category,parent,options={})=>owner({action:'place',place:{id,label,category,...(parent?{parent}:{}),known:true,...options}});
  assert.equal((await define('place:city','Портовый','city')).status,200);
  assert.equal((await define('place:north','Северный','district','place:city')).status,200);
  assert.equal((await define('place:south','Южный','district','place:city')).status,200);
  assert.equal((await define('place:hall-a','Дом','building','place:north',{aliases:['Северный дом']})).status,200);
  assert.equal((await define('place:hall-b','Дом','building','place:south',{aliases:['Южный дом']})).status,200);
  assert.equal((await define('place:duplicate','Северный дом','room','place:north')).status,400);
  assert.equal((await define('place:secret','Тайная дверь','room','place:hall-a',{known:false})).status,200);
  assert.equal((await define('place:locked','Закрытая комната','room','place:hall-a')).status,200);
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  world.scene.location='Портовый, Северный, Дом';
  world.scene.present=[];
  assert.equal((await site('/api/worlds/demo',{world,revision:world.revision,note:'Проверка карты'},'PUT')).status,200);
  for(const [to,access] of [['place:hall-b','open'],['place:secret','open'],['place:locked','closed']])
    assert.equal((await owner({action:'route',from:'place:hall-a',to,access,seconds:30})).status,200);
  assert.equal((await owner({action:'mode',mode:'survival'})).status,200);
  const get=async(plan)=> (await tool('get_turn_context',{...scope,...(plan?{plan}:{})})).structuredContent;
  const moving=(id,to,propose_place)=>({id,kind:'journey',episodes:[{kind:'move',to,...(propose_place?{propose_place}:{})}]});
  const initial=await get();
  assert.equal(initial.places.find(p=>p.id==='place:hall-a').parent,'place:north');
  assert.equal(initial.nearby.find(p=>p.place_id==='place:hall-b').seconds,30);
  assert.doesNotMatch(JSON.stringify(initial),/Тайная дверь|place:secret/u);
  assert.equal((await get(moving('closed','place:locked'))).plan_result.episodes[0].result,'closed');
  assert.equal((await get(moving('hidden','place:secret'))).plan_result.episodes[0].result,'unverified');
  const source='Захожу в гостиную';
  const plan=moving('explore','Гостиная',{parent:'place:hall-a',category:'room',evidence:source});
  const explored=await get(plan);
  const established=explored.plan_result.discovered[0];
  assert.match(established.id,/^place:[a-f0-9]{24}$/u);
  assert.equal((await get(plan)).plan_result.key,explored.plan_result.key);
  const result=await tool('save_game_turn',{...scope,expected_revision:explored.revision,expected_turn:explored.turn,turn_id:'explore',resolution_key:explored.plan_result.key,
    player_text:source+'.',narration:'Вхожу в гостиную.'});
  assert.equal(result.structuredContent.turn,explored.turn+1,JSON.stringify(result.structuredContent));
  const after=await get();
  assert.equal(after.places.find(p=>p.id===established.id).label,after.scene.location);
  assert.equal(after.nearby.find(p=>p.place_id==='place:hall-a').seconds,30);
  const journey=await get({id:'cross-town',kind:'journey',episodes:[{kind:'move',to:'place:hall-a'},{kind:'move',to:'place:hall-b'},{kind:'move',to:'place:hall-a'},{kind:'move',to:established.id}]});
  assert.equal(journey.plan_result.ended_at-after.scene.elapsed_seconds,120);
  assert.equal(journey.plan_result.location,after.scene.location);
});

test('V6.3 transport carries occupants by moving its anchor once, via a registered vehicle route',async()=>{
  const {tool,control,site,db}=environment();
  const scope={world_id:'demo'};
  const owner=async params=>control({...params,expected_revision:(await control({action:'get'})).revision});
  assert.equal((await owner({action:'mode',mode:'creative'})).status,200);
  for (const [id,label,category] of [['quay','Причал','outdoors'],['depot','Депо','building'],['van','Фургон','vehicle']]) {
    assert.equal((await owner({action:'place',place:{id:'place:'+id,label,category,known:true}})).status,200);
  }
  await owner({action:'vehicle',vehicle:{id:'place:van',anchor:'place:quay',driver:'player',owner:'player'}});
  await owner({action:'route',from:'place:quay',to:'place:depot',seconds:90,access:'open',travel_mode:'vehicle'});
  const w=(await site('/api/worlds/demo',undefined,'GET')).world;
  w.scene.location='Причал';
  w.scene.present=[];
  w.npcs[0].life={...w.npcs[0].life,location:'Фургон'};
  assert.equal((await site('/api/worlds/demo',{world:w,revision:w.revision,note:'Испытание транспорта'},'PUT')).status,200);
  assert.equal((await owner({action:'mode',mode:'survival'})).status,200);
  const plan={id:'transport',kind:'journey',episodes:[
    {kind:'move',to:'place:van'},{kind:'drive',to:'place:depot'},{kind:'visit',npc_ids:['mira']}
  ]};
  const get=async p=>(await tool('get_turn_context',{...scope,plan:p})).structuredContent;
  const forecast=await get(plan);
  assert.deepEqual(forecast.plan_result.episodes.at(-1).found,['mira']);
  assert.equal(forecast.plan_result.episodes[1].location,'Депо');
  assert.equal(forecast.plan_result.location,'Фургон');
  assert.equal(forecast.plan_result.ended_at-forecast.scene.elapsed_seconds,105);
  const anchor=()=>JSON.parse(db.prepare("SELECT state FROM continuity_state WHERE world_id='demo'").get().state).vehicles['place:van'].anchor;
  assert.equal(anchor(),'place:quay');
  const packet={...scope,turn_id:plan.id,resolution_key:forecast.plan_result.key,expected_revision:forecast.revision,expected_turn:forecast.turn,
    player_text:'Сажусь в фургон и еду в депо.',narration:'Фургон въезжает на территорию депо.'};
  const saved=(await tool('save_game_turn',packet)).structuredContent;
  assert.equal(saved.turn,forecast.turn+1,JSON.stringify(saved));
  assert.equal(anchor(),'place:depot');
  assert.equal((await tool('save_game_turn',packet)).structuredContent.duplicate,true);
  assert.equal(db.prepare("SELECT count(*) AS n FROM continuity_events WHERE kind='vehicle_move'").get().n,1);
  assert.deepEqual((await get({id:'return',kind:'journey',episodes:[{kind:'move',to:'place:depot'},{kind:'visit',npc_ids:['mira']}]})).plan_result.episodes.at(-1).absent,['mira']);
  assert.equal((await get({id:'no-teleport',kind:'journey',episodes:[{kind:'move',to:'place:quay'}]})).plan_result.episodes[0].result,'unverified');
});

test('V6.5.1 departure and intercity travel use known connected edges, including return and retry',async()=>{
  const {tool,control,site,db}=environment();
  const scope={world_id:'demo'};
  const owner=async params=>control({...params,expected_revision:(await control({action:'get'})).revision});
  assert.equal((await owner({action:'mode',mode:'creative'})).status,200);
  const definition=[
    ['country','Страна','country'],['west','Западный порт','city','country'],['east','Восточный порт','city','country'],
    ['work','Мастерская','building','west'],['hall','Вестибюль','room','work'],['workroom','Рабочий зал','room','work'],
    ['street','Набережная','street','west'],['road','Дорога','outdoors','country'],['home','Жилой дом','building','east'],
    ['closed','Прямой мост','outdoors','country'],['remote','Дальний остров','outdoors','country'],
    ['secret','Скрытая пересадка','outdoors','country',false]
  ];
  for (const [id,label,category,parent,known=true] of definition)
    assert.equal((await owner({action:'place',place:{id:'place:'+id,label,category,known,...(parent?{parent:'place:'+parent}:{})}})).status,200);
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  world.scene.location='Страна, Западный порт, Мастерская, Рабочий зал';
  world.scene.present=[];
  assert.equal((await site('/api/worlds/demo',{world,revision:world.revision,note:'Испытание маршрута'},'PUT')).status,200);
  for (const [from,to,seconds,access='open',both=true] of [
    ['workroom','hall',12],['hall','street',18],['street','road',500],['road','home',300],
    ['street','closed',2,'closed'],['closed','home',2],['street','secret',1],['secret','home',1]
  ]) assert.equal((await owner({action:'route',from:'place:'+from,to:'place:'+to,seconds,access,both})).status,200);
  assert.equal((await owner({action:'mode',mode:'survival'})).status,200);
  const get=async (id,episodes)=>{
    const response=await tool('get_turn_context',{...scope,plan:{id,kind:'journey',episodes}});
    assert.ok(!response.isError,response.structuredContent?.message);
    return response.structuredContent;
  };
  const move=to=>({kind:'move',to:'place:'+to});
  const exit=await get('exit',[{kind:'exit'}]);
  assert.deepEqual(exit.plan_result.episodes.map(s=>s.location.split(', ').at(-1)),['Вестибюль','Набережная']);
  assert.equal(exit.plan_result.ended_at-exit.scene.elapsed_seconds,30);
  const outside=await get('already-out',[{kind:'exit'},{kind:'exit'}]);
  assert.equal(outside.plan_result.episodes.at(-1).result,'already_outside');
  assert.equal(outside.plan_result.ended_at,exit.plan_result.ended_at);
  const home=await get('travel',[move('home')]);
  assert.deepEqual(home.plan_result.episodes.map(s=>s.location.split(', ').at(-1)),['Вестибюль','Набережная','Дорога','Жилой дом']);
  assert.equal(home.plan_result.ended_at-home.scene.elapsed_seconds,830);
  assert.equal((await get('travel',[move('home')])).plan_result.key,home.plan_result.key);
  assert.equal((await get('remote',[move('remote')])).plan_result.episodes[0].diagnosis,'no_verified_route');
  assert.equal((await get('unseen',[move('secret')])).plan_result.episodes[0].diagnosis,'location_unrecorded');
  const obstruction=(await get('bridge',[{kind:'exit'},move('closed')])).plan_result.episodes.at(-1);
  assert.equal(obstruction.result,'closed');
  assert.equal(obstruction.diagnosis,'access_denied');
  const packet={...scope,turn_id:'travel',resolution_key:home.plan_result.key,expected_revision:home.revision,expected_turn:home.turn,
    player_text:'Покидаю мастерскую и иду домой.',narration:'Покидаю мастерскую и добираюсь до жилого дома.',time_authorized:true};
  const committed=(await tool('save_game_turn',packet)).structuredContent;
  assert.equal(committed.turn,home.turn+1,JSON.stringify(committed));
  assert.equal((await tool('save_game_turn',packet)).structuredContent.duplicate,true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM game_turns').get().n,1);
  const back=await get('back',[move('workroom')]);
  assert.equal(back.plan_result.location,world.scene.location);
  assert.equal(back.plan_result.ended_at-back.scene.elapsed_seconds,830);
});

test('save rejects missing segments and quoted speech classified as an action',async()=>{
  const {tool,db}=environment();
  const scope={world_id:'demo'};
  const c=(await tool('get_turn_context',scope)).structuredContent;
  const player_text='— Я согласен.';
  const narration='Он говорит: «Я согласен.»';
  const packet={...scope,turn_id:'required-segments',expected_turn:c.turn,expected_revision:c.revision,player_text,narration};
  const missing=await tool('save_game_turn',{...packet,player_segments:undefined});
  assert.equal(missing.structuredContent.code,'technical');
  const wrong=await tool('save_game_turn',{...packet,player_segments:[{kind:'action',source:player_text,rendered:narration}]});
  assert.equal(wrong.structuredContent.code,'technical');
  assert.equal(db.prepare('SELECT count(*) AS n FROM game_turns').get().n,0);
  const valid=await tool('save_game_turn',{...packet,player_segments:[{kind:'speech',source:player_text,rendered:'Я согласен.'}]});
  assert.equal(valid.structuredContent.turn,c.turn+1);
});

test('unmarked player exchanges support ordered literary expansion and private input',async()=>{
  const {tool,db,control}=environment();
  const scope={world_id:'demo'};
  const setup=await control({action:'literary_style',style:'standard',quote_mode:'literary',expected_revision:1});
  assert.equal(setup.status,200);
  const c=(await tool('get_turn_context',scope)).structuredContent;
  assert.equal(c.quote_mode,'literary');
  const player_text='Открываю дверь. Ладно. Подожди. Думаю о письме. (без перемотки)';
  const narration='Ты открываешь дверь. «Хорошо. Погоди, пожалуйста».';
  const player_segments=[
    {kind:'action',source:'Открываю дверь.',rendered:'Ты открываешь дверь.'},
    {kind:'speech',source:'Ладно.',rendered:'Хорошо.'},
    {kind:'speech',source:'Подожди.',rendered:'Погоди, пожалуйста'},
    {kind:'thought',source:'Думаю о письме.'},
    {kind:'ooc',source:'(без перемотки)'}
  ];
  const packet={...scope,turn_id:'unmarked-player',expected_turn:c.turn,expected_revision:c.revision,player_text,narration};
  for (const invalid of [player_segments.filter((_,i)=>i!==2),player_segments.map((s,i)=>i===4?{...s,rendered:'Хорошо'}:s)]) {
    const out=await tool('save_game_turn',{...packet,player_segments:invalid});
    assert.equal(out.structuredContent.code,'technical');
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM game_turns').get().n,0);
  const valid={...packet,player_segments};
  assert.equal((await tool('save_game_turn',valid)).structuredContent.turn,c.turn+1);
  assert.equal((await tool('save_game_turn',valid)).structuredContent.duplicate,true);
  const stored=db.prepare('SELECT player_text,audit FROM game_turns WHERE turn_id=?').get(packet.turn_id);
  assert.equal(stored.player_text,player_text);
  assert.deepEqual(JSON.parse(stored.audit).player_segments,player_segments);
});

test('coverage rejects explicit type mismatches; unmarked paraphrase still needs semantic review',async()=>{
  const {validateNarrationCoverage}=await import('../server/validate-turn.js');
  for (const [source,kind] of [
    ['Вне игры: без перемотки','speech'],
    ['Думаю про себя: здесь опасно','speech'],
    ['*закрываю дверь*','thought'],
    ['— Не согласен','action']
  ]) {
    assert.throws(()=>validateNarrationCoverage(source,'В сцене.',[{source,kind,rendered:'В сцене.'}]),/противоречит/);
  }
  const source='Я не согласен.';
  const rendered='Я согласен.';
  assert.throws(()=>validateNarrationCoverage(source,rendered,[{source,kind:'speech',rendered}]),/отрицание/);
  // A broader rewrite still requires semantic review.
  const paraphrase='Можете рассчитывать на моё согласие.';
  assert.doesNotThrow(()=>validateNarrationCoverage(source,paraphrase,[{source,kind:'speech',rendered:paraphrase}]));
});

test('money and property transfers debit the sender and credit the recipient without creating resources',async()=>{
  const {applySimulation}=await import('../web/life.js');
  const world={npcs:[{id:'mira'}],simulation:{player:{wallet:{rub:20},assets:{tea:3}},mira:{wallet:{rub:4}}}};
  const events=[
    {actor:'player',target:'mira',kind:'money_transfer',key:'rub',amount:12,source:'Передаю деньги.'},
    {actor:'player',target:'mira',kind:'asset_transfer',key:'tea',amount:3,source:'Передаю чай.'}
  ];
  const run=(input,options)=>applySimulation(world,input,0,0,new Set(['player','mira']),options).simulation;
  const result=run(events);
  assert.equal(result.player.wallet.rub,8);
  assert.equal(result.mira.wallet.rub,16);
  assert.equal(result.player.assets.tea,undefined);
  assert.equal(result.mira.assets.tea,3);
  assert.throws(()=>run([...events,events[0]]),/Недостаточный остаток/);
  assert.equal(world.simulation.player.wallet.rub,20);
  assert.equal(run([{...events[0],actor:'mira',target:'player'}],{protectPlayer:true}).mira.wallet.rub,4);
});

test('settling an obligation updates the wallet and due date together',async()=>{
  const {applySimulation}=await import('../web/life.js');
  const world={npcs:[{id:'mira'}],simulation:{player:{wallet:{rub:20}}}};
  const present=new Set(['player','mira']);
  const debt={actor:'player',target:'mira',account:'rub',kind:'obligation',key:'rent',amount:12,
    due_seconds:10,repeat_seconds:10,text:'Аренда',source:'Договорились об аренде.'};
  const signed=applySimulation(world,[debt],0,0,present).simulation;
  const payment={actor:'player',target:'mira',account:'rub',kind:'settle_obligation',key:'rent',source:'Плачу за аренду.'};
  const pay=(event,now,simulation=signed)=>applySimulation({...world,simulation},[event],0,now,present);
  assert.throws(()=>pay(payment,9),/Срок платежа/);
  assert.throws(()=>pay({...payment,account:'usd'},10),/не совпадает/);
  assert.throws(()=>pay({...debt,amount:0},10),/settle_obligation/);
  const paid=pay(payment,10);
  assert.equal(paid.events.at(-1).amount,12);
  assert.equal(paid.simulation.player.wallet.rub,8);
  assert.equal(paid.simulation.mira.wallet.rub,12);
  assert.equal(paid.simulation.player.obligations.rent.due_seconds,20);
  assert.throws(()=>pay(payment,10,paid.simulation),/Срок платежа/);
  assert.throws(()=>pay(payment,20,paid.simulation),/Недостаточный остаток/);
  assert.equal(paid.simulation.player.obligations.rent.due_seconds,20);
});

test('a busy NPC records why a conflicting scheduled action was missed',async()=>{
  const {advanceNpcPlans}=await import('../server/mcp.js');
  const npc={id:'mira',name:'Мира',life:{plans:[
    {id:'work',activity:'Смена',busy:true,duration_seconds:100,due_seconds:20},
    {id:'visit',activity:'Визит',due_seconds:30}
  ]}};
  const world={scene:{present:[]},npcs:[npc]};
  const scene={present:[],elapsed_seconds:45};
  const result=advanceNpcPlans(world,scene,world.npcs,45,{offstage:true});
  assert.equal(result.npcs[0].life.activity,'Смена');
  assert.equal(result.npcs[0].life.plans.length,0);
  assert.equal(result.events[0].npc_id,'mira');
  assert.equal(result.events[0].source,'План visit.');
  assert.equal(result.events[0].offscreen,true);
});

test('a long rewind accounts for every scheduled rest in chronological order',async()=>{
  const {advanceNpcPlans}=await import('../server/mcp.js');
  const npc={id:'mira',name:'Мира',life:{plans:[
    {id:'rest',task_type:'rest',activity:'Перерыв',duration_seconds:300,due_seconds:3600,repeat_seconds:3600}
  ]}};
  const world={scene:{present:[],elapsed_seconds:0},npcs:[npc]};
  const fast=advanceNpcPlans(world,{present:[],elapsed_seconds:11100},world.npcs,11100,{offstage:true});
  assert.deepEqual(fast.effects.map(event=>event.at_seconds),[3900,7500,11100]);
  assert.equal(fast.npcs[0].life.plans[0].due_seconds,14400);
  let stepped=world;
  const effects=[];
  for (const elapsed_seconds of [3900,7500,11100]) {
    const scene={present:[],elapsed_seconds};
    const part=advanceNpcPlans(stepped,scene,stepped.npcs,elapsed_seconds-stepped.scene.elapsed_seconds,{offstage:true});
    effects.push(...part.effects);
    stepped={...stepped,scene,npcs:part.npcs};
  }
  assert.deepEqual(fast.effects,effects);
  assert.deepEqual(fast.npcs,stepped.npcs);
  const {applySimulation}=await import('../web/life.js');
  const starting={...world,simulation:{mira:{physical:{fatigue:99000}}}};
  const apply=(state,batch,from,to)=>applySimulation(state,batch,from,to,new Set(),{scheduled:true}).simulation;
  const rewound=apply(starting,fast.effects,0,11100);
  let simulation=starting.simulation;
  let previous=0;
  for (const effect of effects) {
    simulation=apply({...world,simulation},[effect],previous,effect.at_seconds);
    previous=effect.at_seconds;
  }
  assert.deepEqual(rewound,simulation);
});

test('genre events are generated without NPC plans, deterministically across time slices',async()=>{
  const {generateWorldEvents,scheduleContinuity}=await import('../server/continuity.js');
  const world={id:'fictional',scene:{elapsed_seconds:0,location:'Док',present:[]},npcs:[]};
  const state={world_events:{genre:'apocalypse',location:'Док',since:0}};
  const all=generateWorldEvents(world,state,0,7*86400,'active');
  assert.deepEqual(new Set(all.map(e=>e.category)),new Set(['everyday','extreme','horror','global']));
  const split=[...generateWorldEvents(world,state,0,86400,'active'),...generateWorldEvents(world,state,86400,7*86400,'active')];
  assert.deepEqual(all,split);
  assert.deepEqual(generateWorldEvents(world,{},0,86400,'active'),[]);
  const urgent=all.find(e=>e.category==='extreme');
  const paused=scheduleContinuity(world,state,7*86400,'rest',null,'active');
  assert.equal(paused.ended,urgent.at_seconds);
  assert.ok(paused.occurred.every(e=>e.at_seconds<=paused.ended));
  const away=scheduleContinuity({...world,scene:{...world.scene,location:'Другое место'}},state,7*86400,'rest',null,'active');
  assert.equal(away.stop,null);
  assert.ok(away.occurred.filter(e=>e.body.scope==='local').every(e=>!e.body.public));
});

test('ordinary saves and rewind commits persist generated world events exactly once',async()=>{
  const {tool,db,control}=environment();
  const scope={world_id:'demo'};
  const get=async args=>(await tool('get_turn_context',{...scope,...args})).structuredContent;
  const setup=await control({action:'mode',mode:'creative',expected_revision:1});
  assert.equal(setup.status,200);
  const configured=await control({action:'world_events',genre:'apocalypse',expected_revision:setup.revision});
  assert.equal(configured.status,200);
  assert.equal((await control({action:'mode',mode:'survival',expected_revision:configured.revision})).status,200);
  const context=await get();
  const packet={...scope,turn_id:'world-events-normal',expected_turn:context.turn,expected_revision:context.revision,
    player_text:'Занимаюсь обычными делами в течение дня.',narration:'День проходит за повседневными делами.',
    time_authorized:true,elapsed_seconds:86400};
  const count=()=>db.prepare("SELECT COUNT(*) AS n FROM continuity_events WHERE kind='generated_world'").get().n;
  const saved=await tool('save_game_turn',packet);
  assert.equal(saved.structuredContent.turn,context.turn+1,saved.structuredContent.message);
  const first=count();
  assert.ok(first>0);
  assert.ok((await get()).world_news.length>0);
  assert.equal((await tool('save_game_turn',packet)).structuredContent.duplicate,true);
  assert.equal(count(),first);
  const plan={id:'world-events-rewind',kind:'skip',seconds:86400,activity:'wait'};
  const forecast=await get({plan});
  assert.equal(count(),first);
  const result=await tool('save_game_turn',{...scope,turn_id:plan.id,plan,resolution_key:forecast.plan_result.key,
    expected_turn:forecast.turn,expected_revision:forecast.revision,player_text:'Жду согласованное время.',
    narration:'Идёт согласованное ожидание.'});
  assert.equal(result.structuredContent.turn,forecast.turn+1,result.structuredContent.message);
  assert.ok(count()>first);
});

test('the owner can persist a literary style without changing the scene or turn',async()=>{
  const {control,tool}=environment();
  const scope={world_id:'demo'};
  const before=(await tool('get_turn_context',scope)).structuredContent;
  assert.deepEqual(before.literary_style,{style:'standard'});
  const invalid=await control({action:'literary_style',style:'custom',direction:' ',expected_revision:before.revision});
  assert.equal(invalid.status,400);
  const profile={style:'book',presentation:'ОБРАЗЕЦ-А',genre:'Драма',quote_mode:'literary',direction:'Сдержанный нуар с короткими диалогами.',narrative_scale:'event',viewpoint:'public_cutaways',example:'ОБРАЗЕЦ-Б. Дверь скрипнула. Никто не повернулся.'};
  const saved=await control({action:'literary_style',...profile,literary_genre:profile.genre,expected_revision:before.revision});
  assert.equal(saved.status,200);
  const after=(await tool('get_turn_context',scope)).structuredContent;
  assert.deepEqual(after.literary_style,profile);
  assert.deepEqual(after.scene,before.scene);
  assert.equal(after.turn,before.turn);
  assert.deepEqual((await control({action:'get'})).literary_style,profile);
  const reconnect=(await tool('get_turn_context',{...scope,query:'дверь'})).structuredContent;
  assert.deepEqual(reconnect.literary_style,profile);
  assert.doesNotMatch(JSON.stringify(reconnect.canon),/Никто не повернулся/);
  const reset=await control({action:'literary_style',style:'standard',viewpoint:'strict',example:'',expected_revision:reconnect.revision});
  assert.equal(reset.status,200);
  const cleared=(await tool('get_turn_context',scope)).structuredContent.literary_style;
  assert.equal(cleared.example,undefined);
  assert.equal(cleared.viewpoint,undefined);
});

test('an absent NPC cannot become the subject of a relationship change without a source of knowledge',async()=>{
  const {tool,db,site}=environment();
  const scope={world_id:'demo'};
  const world=(await site('/api/worlds/demo',undefined,'GET')).world;
  const actor=world.scene.present[0];
  const absent=world.npcs.find(npc=>!world.scene.present.includes(npc.id)).id;
  const ctx=(await tool('get_turn_context',scope)).structuredContent;
  const result=await tool('save_game_turn',{...scope,turn_id:'unknown-relationship',expected_turn:ctx.turn,
    expected_revision:ctx.revision,player_text:'Жду.',narration:'Ничего не меняется.',speakers:[],
    life_events:[{actor,target:absent,kind:'emotion',key:'trust',amount:5,source:'Неизвестная причина.'}]});
  assert.match(result.structuredContent.message,/требует наблюдения или сообщения/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM game_turns').get().n,0);
});

test('release acceptance: resources, debt, forecast and world journal commit without partial writes',async()=>{
  const {tool,db,control,failNextWrite}=environment();
  const scope={world_id:'demo'};
  const get=async args=>(await tool('get_turn_context',{...scope,...args})).structuredContent;
  const read=()=>JSON.parse(db.prepare("SELECT payload FROM universes WHERE id='demo'").get().payload);
  const world=read();
  const target=world.scene.present[0];
  world.simulation={player:{wallet:{rub:40},assets:{tea:2},obligations:{
    rent:{amount:15,due_seconds:65,repeat_seconds:3600,description:'Аренда',account:'rub',creditor:target}
  }}};
  db.prepare("UPDATE universes SET payload=? WHERE id='demo'").run(JSON.stringify(world));
  const mode=await control({action:'mode',mode:'creative',expected_revision:1});
  const config=await control({action:'world_events',genre:'apocalypse',expected_revision:mode.revision});
  assert.equal(config.status,200);
  const style=await control({action:'literary_style',style:'book',expected_revision:config.revision});
  assert.equal(style.status,200);
  assert.equal((await control({action:'mode',mode:'survival',expected_revision:style.revision})).status,200);
  const ctx=await get();
  const before=read();
  const journal=()=>db.prepare("SELECT COUNT(*) AS n FROM continuity_events WHERE kind='generated_world'").get().n;
  const player_text='Передаю чай. Плачу аренду.';
  const packet={...scope,turn_id:'combined-economy',expected_turn:ctx.turn,expected_revision:ctx.revision,
    player_text,narration:player_text,player_segments:[
      {source:'Передаю чай.',rendered:'Передаю чай.',kind:'action'},
      {source:'Плачу аренду.',rendered:'Плачу аренду.',kind:'action'}
    ],elapsed_seconds:86400,time_authorized:true,life_events:[
      {actor:'player',target,kind:'asset_transfer',key:'tea',amount:2,source:'Передаю чай.'},
      {actor:'player',target,account:'rub',kind:'settle_obligation',key:'rent',source:'Плачу аренду.'}
    ]};
  failNextWrite();
  const failed=await tool('save_game_turn',packet);
  assert.ok(failed.isError);
  assert.deepEqual(read(),before);
  assert.equal(journal(),0);
  const receipt=(await tool('save_game_turn',packet)).structuredContent;
  assert.equal(receipt.turn,ctx.turn+1,receipt.message);
  assert.ok(journal()>0);
  const after=read();
  assert.equal(after.simulation.player.wallet.rub,25);
  assert.equal(after.simulation[target].wallet.rub,15);
  assert.equal(after.simulation[target].assets.tea,2);
  assert.equal(after.simulation.player.obligations.rent.due_seconds,3665);
  const existing=journal();
  assert.equal((await tool('save_game_turn',packet)).structuredContent.duplicate,true);
  assert.equal(journal(),existing);
  const plan={id:'combined-rewind',kind:'skip',activity:'wait',seconds:86400};
  const prediction=await get({plan});
  assert.equal(prediction.literary_style.style,'book');
  assert.equal(journal(),existing);
  const skipped=(await tool('save_game_turn',{...scope,turn_id:plan.id,expected_turn:prediction.turn,
    expected_revision:prediction.revision,resolution_key:prediction.plan_result.key,
    player_text:'Жду.',narration:'Идёт согласованное ожидание.'})).structuredContent;
  assert.equal(skipped.turn,prediction.turn+1,skipped.message);
  assert.ok(journal()>existing);
  assert.deepEqual(read().simulation.player.wallet,after.simulation.player.wallet);
  const latest=await get();
  const creative=await control({action:'mode',mode:'creative',expected_revision:latest.revision});
  assert.equal(creative.status,200);
  assert.equal((await control({action:'world_events',genre:null,expected_revision:creative.revision})).status,200);
  assert.deepEqual((await get()).world_news,latest.world_news);
});

test('address travel in a new unmapped world persists return access and respects barriers',async()=>{
  const {tool,site,db}=environment();
  const world={...demoWorld(),title:'Город без карты',turn:0,npcs:[]};
  world.scene={...world.scene,location:'Мастерская',present:[],elapsed_seconds:0};
  const scope={world_id:'sparse-travel'};
  assert.equal((await site('/api/worlds',{id:scope.world_id,world})).status,201);
  const evidence='Первомайская 22. Микроавтобус доступен у мастерской. Адрес назначения: Садовая 11.';
  const steps=[{kind:'exit',to:'Первомайская 22',evidence},{kind:'move',to:'Микроавтобус',vehicle:true,evidence},
    {kind:'drive',to:'Садовая 11',seconds:300,evidence},{kind:'move',to:'Садовая 11'},
    {kind:'move',to:'Вход на Садовая 11',entrance:true,evidence}];
  const read=async(id,episodes)=>(await tool('get_turn_context',{...scope,plan:{id,kind:'journey',episodes}})).structuredContent;
  const state=()=>JSON.parse(db.prepare('SELECT state FROM continuity_state WHERE world_id=?').get(scope.world_id).state);
  const set=value=>db.prepare('UPDATE continuity_state SET state=? WHERE world_id=?').run(JSON.stringify(value),scope.world_id);
  assert.equal((await read('no-address',[{kind:'exit'}])).plan_result.episodes[0].diagnosis,'exit_not_mapped');
  const pristine=state();
  set({...pristine,routes:[{from:'Мастерская',to:'Дверь мастерской',both:true,access:'closed',seconds:15}]});
  assert.equal((await read('closed-exit',steps)).plan_result.episodes[0].result,'unverified');
  set({...pristine,routes:[{from:'Первомайская 22',to:'Садовая 11',both:true,access:'blocked',seconds:300,travel_mode:'vehicle'}]});
  assert.equal((await read('blocked-road',steps)).plan_result.episodes.at(-1).result,'blocked');
  set(pristine);
  const out=await read('go',steps);
  assert.equal(out.plan_result.location,'Вход на Садовая 11',JSON.stringify(out.plan_result));
  const save=(id,view,action,narration,source)=>tool('save_game_turn',{...scope,turn_id:id,expected_turn:view.turn,
    expected_revision:view.revision,resolution_key:view.plan_result.key,player_text:source?action+'\n'+source:action,narration,
    player_segments:[{kind:'action',source:action,rendered:narration},...(source?[{kind:'ooc',source}]:[])]});
  const action='Выхожу и еду на Садовую.';
  const narration='Ты выходишь, едешь на Садовую и входишь в подъезд.';
  assert.equal((await save('go',out,action,narration)).isError,true);
  assert.equal((await save('go',out,action,narration,evidence)).structuredContent.turn,1);
  const back=await read('back',[{kind:'exit'},{kind:'move',to:'Микроавтобус'},{kind:'drive',to:'Первомайская 22'},
    {kind:'move',to:'Первомайская 22'},{kind:'move',to:'Мастерская'}]);
  assert.equal(back.plan_result.location,'Мастерская');
  const returnText='Возвращаюсь в мастерскую.';
  assert.equal((await save('back',back,returnText,returnText)).structuredContent.turn,2);
  assert.equal(state().places.length,4);
  assert.equal(Object.keys(state().vehicles).length,1);
});


test('MCP persists nested interiors and routes out and back through the known entrance',async()=>{
  const {tool,site}=environment();
  const scope={world_id:'nested-space'};
  const world={...demoWorld(),title:'Учебный мир',turn:0,npcs:[]};
  world.scene={...world.scene,location:'Мастерская',present:[],elapsed_seconds:0};
  assert.equal((await site('/api/worlds',{id:scope.world_id,world})).status,201);
  const evidence='Мастерская на Полевая 16. Вход на Полевая 16, подъезд 2, этаж 6, квартира 42, кухня.';
  const entry='Вход на Полевая 16';
  const floor=entry+', подъезд 2, этаж 6';
  const apartment=floor+', квартира 42';
  const child=(parent,to,category)=>({kind:'move',to,propose_place:{parent,category,evidence}});
  const read=async(id,episodes)=>(await tool('get_turn_context',{...scope,plan:{id,kind:'journey',episodes}})).structuredContent;
  const view=await read('enter',[
    {kind:'exit',to:'Полевая 16',evidence},{kind:'move',to:entry,entrance:true,evidence},
    child(entry,'подъезд 2','zone'),child(entry+', подъезд 2','этаж 6','floor'),
    child(floor,apartment,'room'),child(apartment,'кухня','room')
  ]);
  const kitchen=apartment+', кухня';
  assert.equal(view.plan_result?.location,kitchen,JSON.stringify(view.plan_result));
  const action='Захожу на кухню.';
  const save={...scope,turn_id:'enter',expected_turn:view.turn,expected_revision:view.revision,
    resolution_key:view.plan_result.key,player_text:action+'\n'+evidence,narration:action,
    player_segments:[{kind:'action',source:action,rendered:action},{kind:'ooc',source:evidence}]};
  assert.equal((await tool('save_game_turn',save)).structuredContent.turn,1);
  assert.equal((await tool('save_game_turn',save)).structuredContent.duplicate,true);
  const back=await read('return',[{kind:'exit'},{kind:'move',to:kitchen}]);
  assert.ok(back.plan_result.episodes.some(step=>step.kind==='arrival'&&step.location==='Полевая 16'));
  assert.equal(back.plan_result.location,kitchen);
  assert.equal(back.plan_result.discovered,undefined);
});
