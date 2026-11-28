export const identityFields=['first_name','last_name','age','gender','height_cm','weight_kg','build','appearance','biography','profession','education','personality','worldview','habits','family','marital_status','residence','connections','baseline_abilities','medical_background'];
export const npcTraits=['goals','habits','fears','relationships','activity','location','attitude','values','preferences','antipathies','attraction','boundaries','secrets','family','connections','interests','ambitions','contradictions'];
const physicalMeasures=['hunger','thirst','fatigue','hygiene','intoxication','urgency'];
export const physicalText=['odor','perfume','clothing','build','appearance','hair','facial_hair','illness','injury','recovery','fitness','voice','expression','gait','possessions','vehicle','behavior','environment','activity'];
const visibleFields=['build','appearance','clothing','odor','perfume','hair','facial_hair','voice','expression','gait','possessions','vehicle','behavior','visible_health'];
export const emotionalAxes=['liking','romance','attraction','attachment','trust','respect','gratitude','resentment','jealousy','irritation','fear','satisfaction','continuation','distance'];
export const moodAxes=['stress','tension','anxiety','irritation','energy'];
const relationFields=['trust','respect','attachment','attraction','fear','resentment','gratitude','disappointment','business','boundaries','disagreement','shared_history','subjective_view'];
const recordObject=(v)=>v && typeof v==='object' && !Array.isArray(v);
const lifeError=message=>{throw Error(message);};
const smallText=(value,max=1200)=>typeof value==='string'&&value.length<=max?value:lifeError('Недопустимый текст в карточке или событии.');
const filled=(value,max)=>smallText(value,max).trim()||lifeError('Укажите содержимое и причину изменения.');
const piece=(data,fields,validate)=>Object.fromEntries(fields.filter(k=>Object.hasOwn(data,k)).map(k=>[k,validate(data[k],k)]));
const integerLife=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max?v:lifeError('Число вне допустимого диапазона.');
const slugLife=v=>typeof v==='string'&&/^[\p{L}\p{N}_.:-]{1,100}$/u.test(v)?v:lifeError('Некорректный идентификатор.');
export function cleanIdentity(data={}) {
  if (!recordObject(data)) return lifeError('Карточка игрока должна быть объектом.');
  return piece(data,identityFields,(v,k)=>['age','height_cm','weight_kg'].includes(k)?integerLife(v,0,k==='age'?150:600):smallText(v,2400));
}
export function cleanPlayer(card) {
  if (!recordObject(card)) return lifeError('Некорректная карточка игрока.');
  return {description:smallText(card.description??'',12000),identity:cleanIdentity(card.identity),
    ...(card.template_id?{template_id:slugLife(card.template_id)}:{})};
}

// Life state is world-local. The ledger is in game_turns, so the hot snapshot stays bounded.
function lifeMap(value,max,validate) {
  if (!recordObject(value)||Object.keys(value).length>max) return lifeError('Слишком много записей состояния.');
  return Object.fromEntries(Object.keys(value).map(k=>[slugLife(k),validate(value[k])]));
}
export function cleanSimulation(raw) {
  if (!recordObject(raw)) return lifeError('Некорректное состояние персонажей.');
  return lifeMap(raw,1001,state=>{
    const out={};
    if (!recordObject(state)) return lifeError('Некорректное состояние персонажа.');
    if (state.physical) out.physical=piece(state.physical,[...physicalMeasures,...physicalText,'weight_kg','sleep_seconds','washed_at','eaten_at','drank_at','rested_at'],(v,k)=>
      physicalText.includes(k)?smallText(v,1000):physicalMeasures.includes(k)?integerLife(v,0,100000):integerLife(v,0,700000000));
    if (state.wallet) out.wallet=lifeMap(state.wallet,30,v=>integerLife(v,0,1e12));
    if (state.assets) out.assets=lifeMap(state.assets,300,v=>integerLife(v,1,1e9));
    if (state.obligations) out.obligations=lifeMap(state.obligations,200,v=>({amount:integerLife(v.amount,1,1e12),due_seconds:integerLife(v.due_seconds,0,700000000),repeat_seconds:integerLife(v.repeat_seconds??0,0,700000000),description:smallText(v.description,400),...(v.account!==undefined?{account:slugLife(v.account),creditor:slugLife(v.creditor)}:{})}));
    if (state.skills) out.skills=lifeMap(state.skills,150,v=>({points:integerLife(v.points,0,100000),at:integerLife(v.at,0,700000000),...(v.decay_interval?{decay_interval:integerLife(v.decay_interval,86400,700000000)}:{})}));
    if (state.relationships) out.relationships=lifeMap(state.relationships,250,v=>piece(v,relationFields,x=>smallText(x,600)));
    if (state.emotions) out.emotions=lifeMap(state.emotions,250,v=>({
      axes:piece(v.axes??{},emotionalAxes,x=>integerLife(x,-100,100)),
      previous:piece(v.previous??{},emotionalAxes,x=>integerLife(x,-100,100)),
      ...(v.confidence!==undefined?{confidence:integerLife(v.confidence,0,100)}:{}),
      ...(v.sensitivity!==undefined?{sensitivity:integerLife(v.sensitivity,0,100)}:{}),
      ...(v.recovery_seconds!==undefined?{recovery_seconds:integerLife(v.recovery_seconds,0,700000000)}:{}),
      at:integerLife(v.at??0,0,700000000)
    }));
    if (state.mood) out.mood={axes:piece(state.mood.axes??{},moodAxes,x=>integerLife(x,-100,100)),previous:piece(state.mood.previous??{},moodAxes,x=>integerLife(x,-100,100)),at:integerLife(state.mood.at??0,0,700000000)};
    if (state.observations) out.observations=lifeMap(state.observations,250,v=>({at:integerLife(v.at,0,700000000),visible:piece(v.visible,visibleFields,x=>smallText(x,300)),...(v.seen_at?{seen_at:piece(v.seen_at,visibleFields,x=>integerLife(x,0,700000000))}:{})}));
    return out;
  });
}
const physicalRates={hunger:4,thirst:6,fatigue:5,hygiene:1,intoxication:-10,urgency:4};
function driftPhysical(physical,from,to) {
  for (const [key,rate] of Object.entries(physicalRates)) {
    if (!Object.hasOwn(physical,key)) continue;
    const modifier=key==='thirst'&&physical.environment==='жара'?2:key==='fatigue'&&physical.activity==='тяжёлая нагрузка'?2:1;
    physical[key]=Math.max(0,Math.min(100000,physical[key]+Math.trunc(rate*modifier*to/3.6)-Math.trunc(rate*modifier*from/3.6)));
  }
}
export const transferKinds=['money_transfer','asset_transfer'];

function changeBalance(state,field,id,change) {
  const ledger=state[field]??={};
  const current=Object.hasOwn(ledger,id)?ledger[id]:0;
  const next=current+change;
  if (!change||next<0||next>(field==='wallet'?1e12:1e9)) lifeError('Недостаточный остаток или недопустимая операция.');
  if (field==='assets'&&!next) delete ledger[id];
  else Object.defineProperty(ledger,id,{value:next,enumerable:true,writable:true,configurable:true});
}

export function applySimulation(world,events,previousSeconds,now,present,{protectPlayer=false,scheduled=false}={}) {
  if (!world.simulation&&!events?.length) return {simulation:undefined,events:[]};
  const simulation=structuredClone(world.simulation??{});
  const people=new Set(['player',...world.npcs.map(n=>n.id)]);
  const normalized=[];
  const delta=now-previousSeconds;
  const timedRecovery=new Set((events??[]).filter(event=>scheduled&&event.kind==='routine'&&
    ['sleep','rest'].includes(event.key)&&Number.isSafeInteger(event.at_seconds)).map(event=>event.actor));
  const physicalClock=new Map();
  for (const [actor,state] of Object.entries(simulation)) {
    if (protectPlayer&&actor==='player'||!state.physical||delta<=0) continue;
    if (timedRecovery.has(actor)) physicalClock.set(actor,previousSeconds);
    else driftPhysical(state.physical,previousSeconds,now);
  }
  const advancePhysical=(actor,when)=>{
    const from=physicalClock.get(actor);
    if (from===undefined) return;
    const to=Math.min(now,Math.max(from,when));
    if (to>from) driftPhysical(simulation[actor].physical,from,to);
    physicalClock.set(actor,to);
  };
  for (const [actor,state] of Object.entries(simulation)) {
    if (protectPlayer&&actor==='player') continue;
    for (const [skill,record] of Object.entries(state.skills??{})) {
      if (!record.decay_interval||!record.points||now<record.at+record.decay_interval) continue;
      const intervals=Math.floor((now-record.at)/record.decay_interval);
      const decrement=Math.min(record.points,intervals);
      state.skills[skill]={...record,points:record.points-decrement,at:record.at+intervals*record.decay_interval};
      normalized.push({actor,kind:'skill',key:skill,amount:-decrement,source:'Истёк установленный срок без практики.'});
    }
  }
  if (delta>0 && Object.values(simulation).some(s=>s.physical)) normalized.push({kind:'elapsed',seconds:delta,source:'Прошло игровое время'});
  for (const event of events??[]) {
    const {actor,kind,key,amount,text,target}=event;
    const transfer=transferKinds.includes(kind),settlement=kind==='settle_obligation';
    if (protectPlayer&&(actor==='player'||(transfer||settlement)&&target==='player')) continue;
    if (!people.has(actor)) lifeError('Участник события отсутствует в этой вселенной.');
    const source=filled(event.source,400);
    if (!Object.hasOwn(simulation,actor)) Object.defineProperty(simulation,actor,{value:{},enumerable:true,writable:true,configurable:true});
    const state=simulation[actor];
    advancePhysical(actor,Number.isSafeInteger(event.at_seconds)?event.at_seconds:now);
    const phys=()=>state.physical??={};
    if (kind==='routine') {
      const p=phys();
      if (key==='eat') {p.hunger=0;p.eaten_at=now;}
      else if (key==='drink') {p.thirst=0;p.drank_at=now;}
      else if (key==='sleep'||key==='rest') {
        const duration=integerLife(amount,1,scheduled?2678400:864000);
        if (duration>delta&&!scheduled) lifeError('Сон или отдых дольше прошедшего времени.');
        const recovery=Math.round(duration*(key==='sleep'?2.4:0.45));
        p.fatigue=Math.max(0,(p.fatigue??recovery)-recovery);p.rested_at=event.at_seconds??now;
        if (key==='sleep') p.sleep_seconds=duration;
      } else if (key==='wash') {p.hygiene=0;p.washed_at=now;}
      else if (key==='relieve') p.urgency=0;
      else if (key==='alcohol') p.intoxication=Math.min(100000,(p.intoxication??0)+integerLife(amount,1,100000));
      else lifeError('Неизвестное бытовое действие.');
    } else if (kind==='physical') {
      if (physicalText.includes(key)) phys()[key]=smallText(text,1000);
      else if (physicalMeasures.includes(key)||key==='weight_kg') phys()[key]=integerLife(amount,0,key==='weight_kg'?600:100000);
      else lifeError('Недопустимое физическое поле.');
    } else if (kind==='money'||kind==='asset'||transfer) {
      const field=kind==='money'||kind==='money_transfer'?'wallet':'assets';
      const id=slugLife(key);
      const change=integerLife(amount,transfer?1:-1e9,1e9);
      if (transfer) {
        if (!people.has(target)||target===actor) lifeError('Для передачи нужен другой существующий получатель.');
        if (!Object.hasOwn(simulation,target)) Object.defineProperty(simulation,target,{value:{},enumerable:true,writable:true,configurable:true});
        changeBalance(state,field,id,-change);
        changeBalance(simulation[target],field,id,change);
      } else changeBalance(state,field,id,change);
    } else if (settlement) {
      const id=slugLife(key);
      const debt=Object.hasOwn(state.obligations??{},id)?state.obligations[id]:undefined;
      if (!debt) lifeError('Обязательство отсутствует.');
      if (now<debt.due_seconds) lifeError('Срок платежа ещё не наступил.');
      if (amount!==undefined&&amount!==debt.amount) lifeError('Сумма не совпадает с обязательством.');
      if (!people.has(target)||target===actor) lifeError('Нужен существующий кредитор.');
      const account=slugLife(event.account);
      if (debt.account!==undefined&&(account!==debt.account||target!==debt.creditor))
        lifeError('Счёт или кредитор не совпадает с обязательством.');
      if (!Object.hasOwn(simulation,target)) Object.defineProperty(simulation,target,{value:{},enumerable:true});
      changeBalance(state,'wallet',account,-debt.amount);
      changeBalance(simulation[target],'wallet',account,debt.amount);
      if (debt.repeat_seconds) state.obligations[id]={...debt,due_seconds:debt.due_seconds+debt.repeat_seconds};
      else delete state.obligations[id];
      normalized.push({...event,amount:debt.amount,source});
      continue;
    } else if (kind==='obligation') {
      const obligations=state.obligations??={};
      const id=slugLife(key);
      const due=integerLife(event.due_seconds??now,0,700000000);
      const recurring=integerLife(event.repeat_seconds??0,0,700000000);
      const balance=integerLife(amount,0,1e12);
      if (!balance) {
        if (!Object.hasOwn(obligations,id)) lifeError('Обязательство отсутствует.');
        const previous=obligations[id];
        if (previous.account!==undefined) lifeError('Привязанное обязательство погашается через settle_obligation.');
        if (previous.repeat_seconds) obligations[id]={...previous,due_seconds:previous.due_seconds+previous.repeat_seconds};
        else delete obligations[id];
      } else {
        const binding=event.account===undefined?{}:{account:slugLife(event.account),creditor:slugLife(target)};
        if (binding.account!==undefined&&(!people.has(target)||actor===target)) lifeError('Нужен существующий кредитор.');
        if (Object.hasOwn(obligations,id)&&obligations[id].account!==undefined)
          lifeError('Привязанное обязательство нельзя заменить ходом.');
        Object.defineProperty(obligations,id,{value:{amount:balance,due_seconds:due,repeat_seconds:recurring,description:filled(text,400),...binding},enumerable:true,writable:true,configurable:true});
      }
    } else if (kind==='skill') {
      const skills=state.skills??={};
      const id=slugLife(key),change=integerLife(amount,-100,100);
      const old=Object.hasOwn(skills,id)?skills[id]:undefined;
      const next=(old?.points??0)+change;
      const interval=event.repeat_seconds===undefined?old?.decay_interval:integerLife(event.repeat_seconds,0,700000000);
      if (interval&&interval<86400) lifeError('Срок потери навыка должен быть не меньше игровых суток.');
      Object.defineProperty(skills,id,{value:{points:integerLife(next,0,100000),at:now,...(interval?{decay_interval:interval}:{})},enumerable:true,writable:true,configurable:true});
    } else if (kind==='emotion'||kind==='mood') {
      if (actor==='player') lifeError('Чувства игрока не изменяются автоматически.');
      const social=kind==='emotion';
      if (social&&(!people.has(target)||target===actor)) lifeError('Укажите адресата чувства.');
      if (!(social?emotionalAxes:moodAxes).includes(key)) lifeError('Неизвестная эмоциональная ось.');
      const change=integerLife(amount,-15,15);
      const entries=social?(state.emotions??={}):null;
      const old=(social?(Object.hasOwn(entries,target)?entries[target]:undefined):state.mood)??{};
      const previous=old.axes?.[key]??0;
      const value=Math.max(-100,Math.min(100,previous+change));
      const updated={...old,axes:{...old.axes,[key]:value},previous:{...old.previous,[key]:previous},at:now};
      if (social) {
        if (event.confidence!==undefined) updated.confidence=integerLife(event.confidence,0,100);
        Object.defineProperty(entries,target,{value:updated,enumerable:true,writable:true,configurable:true});
      } else state.mood=updated;
    } else if (kind==='relationship'||kind==='observation') {
      if (!people.has(target)||actor===target) lifeError('Нужен другой существующий персонаж.');
      if (kind==='relationship') {
        if (!relationFields.includes(key)) lifeError('Неизвестный аспект отношений.');
        const relations=state.relationships??={};
        const old=Object.hasOwn(relations,target)?relations[target]:{};
        Object.defineProperty(relations,target,{value:{...old,[key]:smallText(text,600)},enumerable:true,writable:true,configurable:true});
      } else {
        if (!visibleFields.includes(key)||actor==='player') lifeError('Допустимо только личное наблюдение NPC по видимому признаку.');
        if (!present.has(actor)||(target!=='player'&&!present.has(target))) lifeError('Оба участника наблюдения должны быть доступны в сцене.');
        const value=filled(text,300);
        if (/\b\d+(?:[.,]\d+)?\s*(?:кг|см|мм|kg|cm)(?=\s|[.,!?)\-–—]|$)/iu.test(value)) lifeError('Точные измерения нельзя записать как визуальное наблюдение.');
        const observations=state.observations??={};
        const old=Object.hasOwn(observations,target)?observations[target]:undefined;
        Object.defineProperty(observations,target,{value:{at:now,visible:{...old?.visible,[key]:value},seen_at:{...old?.seen_at,[key]:now}},enumerable:true,writable:true,configurable:true});
      }
    } else lifeError('Неизвестный тип события жизни.');
    normalized.push({...event,source});
  }
  for (const actor of physicalClock.keys()) advancePhysical(actor,now);
  return {simulation:cleanSimulation(simulation),events:normalized};
}
export function currentLife(state,visibleOnly=false) {
  if (!state) return undefined;
  if (!visibleOnly) return state;
  return {physical:piece(state.physical??{},visibleFields,v=>v)};
}
