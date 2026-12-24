// Калибровка v3.6: node demo/calibration-v36.mjs <корень сборки> <unknown|adult|warm|tense|noplan|active> <мир №> [дней].
// Один прогон через настоящий advance_time, срезы 45/90/180 суток. Варианты чисел сравниваются на копиях сборки: зерно мира одно.
const [R,cond,no,days="180"]=process.argv.slice(2);
const L=await import(R+'/test/lite-helpers.mjs'),T=await import(R+'/test/lite-v36-town.mjs'),V=await import(R+'/test/lite-v36-helpers.mjs'),VI=await import(R+'/src/lite/visibility.js'),HE=await import(R+'/src/lite/hearts.js');
const AGE={vera:34,gleb:36,alla:33,timur:29,nina:41,stas:45,lera:24,pavel:58,zoya:38,kirill:31,player:30};
const adult=Object.fromEntries(Object.entries(AGE).map(([id,age])=>[id,c=>{c.age=age;if(c.personality)Object.assign(c.personality.social,{attracted_to:[...c.personality.social.interested_in],desire:0.5,needs_bond:0.5});}]));
const each=f=>Object.fromEntries(Object.keys(AGE).map(id=>[id,c=>{adult[id](c);if(c.personality)f(c);}]));
const C={ // условия: одни и те же люди, разная обстановка; романтических чувств не задано нигде
 unknown:{}, adult:{patch:adult},
 warm:{patch:each(c=>{c.personality.temperament.warmth=Math.min(1,c.personality.temperament.warmth+0.25);c.personality.social.sociability=Math.min(1,c.personality.social.sociability+0.2);})},
 tense:{patch:each(c=>{c.personality.temperament.volatility=Math.min(1,c.personality.temperament.volatility+0.35);c.personality.temperament.warmth=Math.max(0,c.personality.temperament.warmth-0.3);})},
 noplan:{patch:adult,places:l=>l.map(({associated_npcs,...p})=>p)},
 active:{patch:adult}};
const ctx=L.liteSetup(),u=T.town(ctx,'c-'+no,{patch:C[cond].patch,places:C[cond].places});
T.go(ctx,u,'room',[],{publicness:'private',id:'room'});
const out=[],t0=Date.now(),names=Object.keys(AGE).filter(x=>x!=='player');
const snap=d=>{const s=V.state(ctx,u),k={},acc={},by={};let among=0,to=0;
 for(const e of s.social_log){const n=e.kind+(e.kind==='npc_closeness'?`:${e.step}=${e.answer??'?'}`:e.kind==='npc_helped'?':'+e.need:'');k[n]=(k[n]??0)+1;const a=VI.accessOf(s,e).access;acc[a]=(acc[a]??0)+1;if(e.kind==='npc_helped')by[e.from]=(by[e.from]??0)+1;
  if(e.to==='player')to++;else if(e.from!=='player'&&e.to&&/^npc_/.test(e.kind))among++;}
 const rel=names.flatMap(a=>names.filter(b=>b!==a).map(b=>HE.feelings(s,a,b)));const q=(f)=>rel.filter(f).length;
 out.push({d,k,acc,by,among,to,rel:{n:rel.length,friend:q(r=>r.sympathy>=60),foe:q(r=>r.resentment>=40||r.dislike>=40),sat:q(r=>r.sympathy>=99),romance30:q(r=>r.romance>=30),romance55:q(r=>r.romance>=55),maxRom:Math.round(Math.max(...rel.map(r=>r.romance)))},
  couples:(s.bonds??[]).filter(b=>b.kind==='couple').map(b=>`${b.a}+${b.b}:${b.status}${b.secret?':тайная':''}`),mem:s.cognition.memories.length,log:s.social_log.length,s:Math.round((Date.now()-t0)/1000)});};
for(let d=1;d<=+days;d++){
 // активный игрок: через день полчаса во дворе в 16:35, здоровается с теми, кто там
 if(cond==='active'&&d%2){V.wait(ctx,u,8.5);T.go(ctx,u,'yard',[],{id:'y'+d,travel:5});const who=V.state(ctx,u).scene.present.filter(p=>p.id!=='player').map(p=>p.id);
  V.play(ctx,u,who.map((w,i)=>V.act('small_talk',w,'Добрый день '+i)),who.length?{seconds:1500}:{text:'Сижу на скамейке.',seconds:1500});T.go(ctx,u,'room',[],{publicness:'private',id:'r'+d,travel:5});V.wait(ctx,u,15.5-35/60);}
 else V.wait(ctx,u,24);
 if([45,90,180].includes(d))snap(d);}
const v=ctx.owner('verify_integrity',{universe_id:u});console.log(JSON.stringify({cond,no,ok:v.ok&&v.replay_matches_snapshot,out}));
