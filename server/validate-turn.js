import {transferKinds} from '../web/life.js';
import {judgeState} from './judge.js';

const protectedKinds=new Set(['physical','money','asset','obligation','skill']);
const privateChange=new Set(['behavior_style','withhold_identity','secrets','goals','values','attraction','fears','contradictions']);
export const intentKinds=['routine','travel','contested'];
export const memorySources=['witness','message','recall','inference'];
const epistemic=new Set(['memory','knowledge','observation','rumor','suspicion','belief','correction']);
const inactive=n=>['Погиб','Без сознания','Пропал'].includes(n?.status);

const speechWords=text=>text.toLocaleLowerCase('ru').match(/[\p{L}\p{N}]+/gu)??[];
const speechNegation=word=>word==='не'||word==='нет'||word==='без';

export function validateNarrationCoverage(playerText,narration,segments,quoteMode="literary") {
  let sourceEnd=0, sceneEnd=0, hasGameplay=false;
  const fail=message=>{throw Object.assign(Error(message),{code:'technical'});};
  if (!Array.isArray(segments)||!segments.length) fail("Перед сохранением передайте player_segments.");
  for (const [index,{kind,source,rendered}] of segments.entries()) {
    const start=playerText.indexOf(source,sourceEnd);
    if (!source.trim()||start<0||playerText.slice(sourceEnd,start).trim())
      fail('Нет точного покрытия исходного текста в смысловом фрагменте '+(index+1)+'.');
    sourceEnd=start+source.length;
    const phrase=source.trim();
    // Explicit signals are checked here. Ambiguous prose is classified by the storyteller.
    const markedSpeech=/^[—–] +/u.test(phrase);
    const markedThought=/^(?:думаю про себя|мысленно говорю себе)\s*:/iu.test(phrase);
    const markedAction=/^\*[^*\n]+\*$/u.test(phrase);
    const markedOoc=/^(?:вне игры|мастеру)\s*:/iu.test(phrase);
    if (markedSpeech&&!['speech','question'].includes(kind)||markedThought&&kind!=='thought'||
        markedAction&&kind!=='action'||markedOoc&&kind!=='ooc')
      fail('Тип смыслового фрагмента '+(index+1)+' противоречит явному указанию игрока.');

    if (kind!=='ooc') hasGameplay=true;
    if (kind==='ooc'||kind==='time_control'||kind==='thought'&&!rendered) {
      if (rendered!==undefined) fail('Служебный фрагмент не переносится в игровую сцену.');
      continue;
    }
    const at=rendered?.trim()?narration.indexOf(rendered,sceneEnd):-1;
    if (at<0) fail('Не найдено отражение фрагмента '+(index+1)+' в порядке исходного текста.');
    if (kind==='speech'||kind==='question') {
      if (quoteMode!=='literary'&&phrase.replace(/^[—–][ \t]+/u,'')!==rendered.trim())
        fail('В дословном режиме реплика '+(index+1)+' должна совпадать со словами игрока.');
      const before=speechWords(source),after=speechWords(rendered);
      if (before.length!==after.length&&before.filter(word=>!speechNegation(word)).join(' ')===
          after.filter(word=>!speechNegation(word)).join(' '))
        fail('В реплике '+(index+1)+' изменилось явное отрицание.');
    }
    sceneEnd=at+rendered.length;
  }
  if (!hasGameplay||playerText.slice(sourceEnd).trim())
    fail('Пакет должен покрывать всё сообщение и содержать игровой фрагмент.');
}

export function validateV6Turn(world,args,decision,mode,computed,quoteMode="verbatim") {
  const witnessed=new Set((computed?.observed??[]).map(record=>record.id));
  const present=new Set(world.scene.present);
  const oldById=new Map(world.npcs.map(n=>[n.id,n]));
  if (mode==='editor') throw Error('В режиме редактора нельзя играть ход.');
  validateNarrationCoverage(args.player_text,args.narration,args.player_segments,quoteMode);
  if (mode==='creative') return;
  const intent=args.action_type;
  if (!intentKinds.includes(intent)) throw Error('Укажите тип действия: routine, travel или contested.');
  if (args.canon?.length) throw Error('Ручное изменение канона требует авторского режима на сайте.');
  if (decision) {
    if (decision.action_id!==args.action_id||intent!=='contested') throw Error('Этот ход связан с сохранённым решением судьи.');
    if (decision.action.actor==='player'&&args.player_text.trim()!==decision.action.intent) throw Error('Исход не относится к переданному действию игрока.');
  } else if (args.action_id||intent==='contested') throw Error('Для спорного действия сначала нужна серверная проверка.');
  const result=decision?.outcome;
  if (result&&args.outcome!==result) throw Error('Укажите точный исход решения судьи.');
  if (!result&&args.outcome) throw Error('Для этого действия нет исхода судьи.');
  const denied=['impossible','failure','partial_failure'].includes(result);
  const elapsed=args.elapsed_seconds??(args.elapsed_minutes??0)*60;
  if (result==='impossible'&&elapsed) throw Error('Невозможное действие не расходует игровое время.');
  if (elapsed>600&&!computed&&!args.time_authorized) throw Error('Для скачка времени отметьте явное разрешение игрока.');
  if (!Array.isArray(args.speakers)) throw Error('Укажите говорящих в speakers, пустой список допустим.');
  for (const speaker of args.speakers) {
    if (speaker!=='player'&&(!present.has(speaker)&&!witnessed.has(speaker)||inactive(oldById.get(speaker)))) throw Error('Отсутствующий персонаж не может говорить в текущей сцене.');
  }
  if (args.scene?.location!==undefined&&args.scene.location!==world.scene.location&&intent!=='travel'&&result!=='success') throw Error('Смена места требует перемещения или успешного решения.');
  for (const id of args.scene?.present??[]) {
    const npc=oldById.get(id);
    const location=args.scene.location??world.scene.location;
    if (computed?.present?.includes(id)&&npc&&!inactive(npc)) continue;
    if (!npc||inactive(npc)||(!present.has(id)&&(!location||npc.life?.location!==location))||(location!==world.scene.location&&!present.has(id)&&npc.life?.location!==location)) throw Error('Появление персонажа не подтверждено его местоположением.');
    if (location!==world.scene.location&&present.has(id)&&npc.life?.location!==location) throw Error('Сопровождение персонажа требует заранее установленного местоположения.');
  }
  for (const patch of args.npcs??[]) {
    const old=oldById.get(patch.id);
    if (!old||['name','role','status','text','memory','known','priority'].some(k=>patch[k]!==undefined&&patch[k]!==old[k])) throw Error('Перезапись карточки NPC требует авторского вмешательства. Сохраняйте события отдельно.');
    if (Object.keys(patch.life??{}).some(k=>privateChange.has(k))) throw Error('Долговременные черты и секреты NPC нельзя произвольно заменить в выживании.');
    if (patch.life?.location!==undefined&&patch.life.location!==old.life?.location) throw Error('Положение NPC меняется запланированным действием или авторской правкой.');
    if ((patch.life?.plans??[]).some(plan=>plan.partner&&(plan.partner===patch.id||!oldById.has(plan.partner)))) throw Error('Встреча требует другого существующего NPC.');
    const prior=new Set((old.life?.plans??[]).map(p=>p.id));
    if ((patch.life?.plans??[]).some(p=>!prior.has(p.id)&&p.due_seconds<=(world.scene.elapsed_seconds??(world.scene.elapsed_minutes??0)*60))) throw Error('Нельзя создать план, который уже произошёл.');
  }
  const accessible=id=>id==='player'||(present.has(id)||witnessed.has(id))&&!inactive(oldById.get(id));
  for (const memory of args.memory_events??[]) {
    if (!epistemic.has(memory.kind)||!memory.channel||!memory.subject) throw Error('Знание требует типа источника и участника, а объективная истина записывается отдельно.');
    if (computed?.kind==='journey'&&memory.npc_id!=='player'&&!present.has(memory.npc_id)) {
      const visit=computed.episodes[memory.episode];
      if (!visit?.found?.includes(memory.npc_id)||memory.subject!=='player'&&['witness','message'].includes(memory.channel)&&!visit.found.includes(memory.subject)) throw Error('Укажите эпизод, в котором свидетель и источник присутствовали вместе.');
    }
    if (!accessible(memory.npc_id)) throw Error('Свидетель отсутствует в сцене.');
    if (['witness','message'].includes(memory.channel)&&!accessible(memory.subject)) throw Error('Источник знания недоступен в сцене.');
    if (!['witness','message'].includes(memory.channel)&&!oldById.has(memory.subject)&&memory.subject!=='player') throw Error('Субъект воспоминания отсутствует в мире.');
    if (memory.channel==='inference'&&!['suspicion','belief'].includes(memory.kind)) throw Error('Вывод персонажа нельзя записать как установленное знание.');
    if (memory.channel==='recall') throw Error('Воспоминание выбирается из существующей истории. Новая запись требует события в текущей сцене.');
    if (['witness','message'].includes(memory.channel)&&(!memory.evidence?.trim()||!args.narration.includes(memory.evidence))) throw Error('Нужна дословная выдержка из сцены, подтверждающая источник.');
    if (memory.visibility==='public'&&(memory.channel!=='witness'||memory.perspective||memory.quote&&!args.narration.includes(memory.quote))) throw Error('Публичная запись должна быть доступна наблюдению без скрытой оценки.');
    if (memory.channel==='message'&&memory.subject===memory.npc_id) throw Error('Нужен отдельный отправитель сообщения.');
  }
  const axes=new Set();
  for (const event of args.life_events??[]) {
    if (event.actor==='player'&&['emotion','mood','relationship'].includes(event.kind)) throw Error('Чувства и намерения игрока определяет сам игрок.');
    if (!accessible(event.actor)) throw Error('Участник изменения недоступен в сцене.');
    if (!event.source?.trim()) throw Error('Нужно указать основание изменения.');
    if (event.kind==='observation'&&event.target&&!accessible(event.target)) throw Error('Объект наблюдения отсутствует.');
    if (['relationship','emotion'].includes(event.kind)&&event.target&&!accessible(event.target)) {
      const learned=(args.memory_events??[]).some(memory=>memory.npc_id===event.actor&&
        memory.subject===event.target&&memory.source===event.source&&['witness','message'].includes(memory.channel));
      if (!learned) throw Error('Изменение отношения к отсутствующему персонажу требует наблюдения или сообщения о нём.');
    }
    if (transferKinds.includes(event.kind)||event.kind==='settle_obligation') {
      if (!accessible(event.target)||event.target===event.actor) throw Error('Получатель передачи недоступен.');
      if (!args.narration.includes(event.source)) throw Error('Передача требует точного фрагмента сцены.');
      if (event.actor==='player'&&!args.player_segments.some(segment=>segment.kind==='action'&&segment.rendered?.includes(event.source)))
        throw Error('Передача имущества игроком требует его явного действия.');
      if (denied) throw Error('Неуспешный исход не разрешает передачу ресурсов.');
    }
    if (denied&&protectedKinds.has(event.kind)) throw Error('Неуспешный исход не разрешает заявленные изменения ресурсов или состояния.');
    if (event.kind==='physical'&&['injury','illness','recovery','weight_kg','fitness'].includes(event.key)&&result!=='success') throw Error('Значимое физическое изменение требует успешного решения или правки редактора.');
    if (intent==='routine'&&protectedKinds.has(event.kind)&&event.kind!=='physical') throw Error('Этот ход требует отдельного подтверждения ресурсов или навыков.');
    if (event.kind==='asset'&&event.amount>0&&result!=='success') throw Error('Нельзя выдать предмет без подтверждённого исхода.');
    if (event.kind==='money'&&event.amount>0&&result!=='success') throw Error('Нельзя создать средства без подтверждённого исхода.');
    if (['emotion','mood'].includes(event.kind)) {
      const axis=JSON.stringify([event.actor,event.target,event.key]);
      if (axes.has(axis)) throw Error('Одна эмоциональная ось меняется один раз за ход.');
      axes.add(axis);
      if (Math.abs(event.amount??0)>8&&!(args.memory_events??[]).some(m=>m.npc_id===event.actor&&m.source===event.source)) throw Error('Сильное изменение эмоции требует связанного воспоминания с тем же источником.');
    }
    if (event.kind==='emotion'&&(!event.target||!oldById.has(event.actor))) throw Error('Для эмоции нужны NPC и направление связи.');
  }
  if (result==='impossible'&&((args.memory_events?.length??0)||(args.life_events?.length??0)||(args.npcs?.length??0))) throw Error('Невозможное действие не создаёт заявленных последствий.');
}
