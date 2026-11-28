import {cleanPlayer,cleanSimulation,npcTraits} from './life.js';
export const FORMAT = 'zhivoy-mir';
export const VER = 1;
export const MAX_BYTES = 1_500_000;
export const timestamp = () => new Date().toISOString();
export const uuid = () => crypto.randomUUID();
export const bytes = value => new TextEncoder().encode(value).length;
export const sceneLabels = {title:'Название', location:'Место', time:'Время', elapsed_minutes:'Минут с начала учёта', elapsed_seconds:'Секунд с начала учёта', text:'Точка продолжения', present:'Участники'};
export const fieldLabels = {title:'Название', text:'Текст', group:'Раздел', priority:'Важность', name:'Имя', role:'Роль', status:'Статус', known:'Что знает',memory:'Личные воспоминания',life:'Жизнь NPC', location:'Место', time:'Время', present:'Участники', source:'Источник', turn:'Счётчик ходов'};
export const groups = ['Правила мира', 'Игровой канон', 'Отношения', 'События', 'Запасы', 'Другое'];
export const statuses = ['Активен','Вне сцены','Пропал','Погиб','Не установлено'];

export function createWorld(title = 'Новая вселенная') {
  return {id:uuid(), title, turn:0, scene:{title:'',location:'',time:'',text:'',present:[]}, canon:[], npcs:[], archives:[], history:[]};
}

export function demoWorld() {
  const world = createWorld('Станция в тумане');
  return {...world, turn:24,
    scene:{title:'Последний сигнал', location:'Северный причал', time:'День 4 · 21:40', text:'Маяк замолчал семь минут назад. Мира слышит в радиоприёмнике обрывок чужого разговора. За открытой дверью станции кто-то оставил мокрый рюкзак. Мира ждёт у входа. Решение о следующем шаге за игроком.', present:['mira','lev']},
    canon:[
      {id:'fog',title:'Туман у побережья',group:'Правила мира',priority:true,text:'Туман сгущается после заката. Ночью с причала не видно даже соседнего волнореза.'},
      {id:'agency',title:'Границы знания персонажей',group:'Правила мира',priority:true,text:'Наблюдения, слухи и выводы хранятся отдельно. Каждый NPC действует в рамках лично доступной ему информации.'},
      {id:'generator',title:'Запас топлива станции',group:'Запасы',priority:false,text:'В подсобке стоят две канистры. Одну Мира уже начала использовать. Точный остаток неизвестен.'},
      {id:'boat',title:'Лодка на сухом доке',group:'Игровой канон',priority:false,text:'Лев осмотрел корпус утром. Спуск ещё не проверяли.'}],
    npcs:[
      {id:'mira',name:'Мира Ветрова',role:'Радистка',status:'Активен',priority:true,text:'Говорит быстро, называет частоты по памяти. У двери станции, держит фонарь.',known:'Слышала обрывок радиопереговоров. Чей это голос, пока неизвестно.'},
      {id:'lev',name:'Лев Орлов',role:'Механик',status:'Активен',priority:false,text:'Сух в разговоре, проверяет работу дважды. Сейчас на причале.',known:'Лично осмотрел корпус лодки утром. О радиопереговорах ему пока не сказали.'},
      {id:'denis',name:'Денис Серов',role:'Смотритель маяка',status:'Пропал',priority:false,text:'Днём ушёл к маяку и не вернулся к назначенному времени.',known:''}]};
}

function req(value, label, max = 100_000) {
  if (typeof value !== 'string' || value.length > max) throw Error('Проверьте поле «' + label + '» (до ' + max.toLocaleString('ru') + ' знаков).');
  return value;
}
function required(value, label, max) {
  const text = req(value, label, max).trim();
  if (!text) throw Error('Заполните поле «' + label + '».');
  return text;
}
function key(value) {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_.:-]{1,100}$/u.test(value)) throw Error('Некорректный идентификатор записи.');
  return value;
}
function array(value, label, max) {
  if (!Array.isArray(value) || value.length > max) throw Error('Проверьте список «' + label + '» (до ' + max + ' записей).');
  return value;
}
function unique(list) {
  if (new Set(list.map(x => x.id)).size !== list.length) throw Error('В сохранении повторяются идентификаторы.');
  return list;
}
function counter(turn) {
  if (!Number.isSafeInteger(turn) || turn < 0 || turn > 9_999_999) throw Error('Номер хода должен быть целым числом от 0 до 9 999 999.');
  return turn;
}
function seconds(value) {
  if (!Number.isSafeInteger(value)||value<0||value>599999999) throw Error('Некорректное игровое время в секундах.');
  return value;
}
const validatedRepeat=plan=>{
  const secondsPerCycle=seconds(plan.repeat_seconds);
  if (secondsPerCycle<3600||secondsPerCycle<=(plan.duration_seconds??0)||plan.partner||plan.significant) throw Error('Повтор возможен для одиночного занятия с периодом от часа и длиннее занятия.');
  return secondsPerCycle;
};
function validateNpcLife(value) {
  const life=Object.fromEntries(npcTraits.filter(field=>value[field]!==undefined).map(field=>[field,req(value[field],field,1200)]));
  if (value.behavior_style!==undefined) life.behavior_style=req(value.behavior_style,'Наблюдаемая манера общения',500);
  if (value.withhold_identity===true) life.withhold_identity=true;
  if (value.activity_until!==undefined) life.activity_until=seconds(value.activity_until);
  if (value.availability==='busy') life.availability='busy';
  if (['work','travel','sleep','rest','personal'].includes(value.task_type)) life.task_type=value.task_type;
  if (value.duration_seconds!==undefined) life.duration_seconds=seconds(value.duration_seconds);
  if (value.activity_at!==undefined) life.activity_at=seconds(value.activity_at);
  if (value.plans!==undefined) life.plans=unique(array(value.plans,'Планы NPC',12).map(plan=>({
    id:key(plan.id),due_seconds:seconds(plan.due_seconds),
    activity:required(plan.activity,'Действие NPC',350), ...(plan.partner?{partner:key(plan.partner),social_id:key(plan.social_id),dialogue:required(plan.dialogue,'Реплика вне сцены',1600)}:{}), ...(plan.optional===true?{optional:true}:{}),
    ...(['work','travel','sleep','rest','personal'].includes(plan.task_type)?{task_type:plan.task_type}:{}),
    ...(plan.duration_seconds===undefined?{}:{duration_seconds:Math.min(864000,seconds(plan.duration_seconds))}),
    ...(plan.busy===true?{busy:true}:{}),
    ...(plan.repeat_seconds===undefined?{}:{repeat_seconds:validatedRepeat(plan)}),
    ...(plan.significant===true?{significant:true}:{}),
    location:req(plan.location??'','Место действия NPC',180)
  })));
  return life;
}
function validation(data) {
  if (!data || typeof data !== 'object' || !data.scene || typeof data.scene !== 'object') throw Error('В сохранении отсутствует состояние вселенной или сцена.');
  const npcs = unique(array(data.npcs,'NPC',1000).map(n => ({
    id:key(n?.id), name:required(n.name,'Имя',160), role:req(n.role ?? '','Роль',180), status:req(n.status ?? 'Не установлено','Статус',80),
    priority:n.priority === true, text:req(n.text ?? '','Карточка NPC'), known:req(n.known ?? '','Знания NPC'), ...(n.memory ? {memory:req(n.memory,'Личные воспоминания NPC')} : {}), ...(n.life ? {life:validateNpcLife(n.life)} : {})
  })));
  const ids = new Set(npcs.map(n=>n.id));
  const present = [...new Set(array(data.scene.present ?? [],'Участники',1000).map(key))];
  if (present.some(id => !ids.has(id))) throw Error('В сцене указан NPC, карточка которого отсутствует.');
  return {
    ...(data.player ? {player:cleanPlayer(data.player)} : {}), ...(data.simulation ? {simulation:cleanSimulation(data.simulation)} : {}),
    id:key(data.id), title:required(data.title,'Название вселенной',180), turn:counter(data.turn),
    scene:{...(data.scene.away_stale===true?{away_stale:true}:{}),title:req(data.scene.title ?? '','Название сцены',180),location:req(data.scene.location ?? '','Место',180),time:req(data.scene.time ?? '','Время',180),text:req(data.scene.text ?? '','Описание сцены'),present,...(data.scene.elapsed_minutes===undefined?{}:{elapsed_minutes:counter(data.scene.elapsed_minutes)}),...(data.scene.elapsed_seconds===undefined?{}:{elapsed_seconds:seconds(data.scene.elapsed_seconds)}),...(data.scene.clock_origin?{clock_origin:{label:req(data.scene.clock_origin.label,'Начало отсчёта',180),at:seconds(data.scene.clock_origin.at)}}:{})},
    canon:unique(array(data.canon,'Канон',1000).map(f => ({
      id:key(f?.id),title:required(f.title,'Название',180),group:req(f.group ?? 'Другое','Раздел',90),priority:f.priority === true,text:required(f.text,'Текст',100_000)
    }))),
    npcs, archives:unique(array(data.archives ?? [],'Архив',120).map(a => ({
      id:key(a?.id),name:required(a.name,'Имя файла',250), text:req(a.text,'Текст архива',650_000)
    })))
  };
}
export function validateWorld(data) {
  const world = validation(data);
  if (bytes(JSON.stringify(world)) > MAX_BYTES) throw Error('Сохранение превышает 1,5 МБ. Импортируйте актуальный канон и храните крупные тома отдельными файлами.');
  return world;
}

const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const clip = (text, max = 350) => text.length <= max ? text : text.slice(0,max - 1).trimEnd() + '…';
const valueText = v => Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Да' : 'Нет') : v && typeof v==='object' ? JSON.stringify(v) : String(v ?? '');
export const entityLabel = {player:'Карточка игрока',scene:'Сцена',turn:'Ходы',title:'Вселенная',canon:'Канон',npcs:'NPC',archives:'Архив'};
const names = (value, people, field) => field === 'present' ? value.map(id => people.find(n => n.id === id)?.name ?? id) : value;
const detail = (before, after) => ({before:clip(valueText(before)),after:clip(valueText(after))});
export function diffWorld(previous, next) {
  const out = [];
  for (const field of ['title','turn']) {
    if (previous[field] !== next[field]) out.push({section:field,kind:'edit',label:fieldLabels[field],fields:[{field:fieldLabels[field],...detail(previous[field],next[field])}]});
  }
  if (!equal(previous.player,next.player)) out.push({section:'player',kind:'edit',label:'Карточка игрока',fields:[]});
  const sceneFields = Object.keys(sceneLabels).filter(f => !equal(previous.scene[f],next.scene[f])).map(f=>({
    field:sceneLabels[f],...detail(names(previous.scene[f],previous.npcs,f),names(next.scene[f],next.npcs,f))
  }));
  if (sceneFields.length) out.push({section:'scene',kind:'edit',label:next.scene.title || previous.scene.title || 'Текущая сцена',fields:sceneFields});
  for (const section of ['canon','npcs','archives']) {
    const old = new Map(previous[section].map(record=>[record.id,record]));
    const current = new Map(next[section].map(record=>[record.id,record]));
    for (const id of new Set([...old.keys(),...current.keys()])) {
      const before = old.get(id), after = current.get(id);
      if (equal(before,after)) continue;
      const record = after || before;
      const fields = [...new Set([...Object.keys(before??{}),...Object.keys(after??{})])].filter(f=>f !== 'id' && !equal(before?.[f],after?.[f])).map(f=>({field:fieldLabels[f] ?? f,...detail(before?.[f],after?.[f])}));
      out.push({section,kind:before ? (after ? 'edit' : 'remove') : 'add',id,label:record.title || record.name,fields});
    }
  }
  return out;
}

const norm = s => String(s ?? '').normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё','е');
const words = s => [...norm(s).matchAll(/[\p{L}\p{N}]+/gu)];
// Match common Russian inflections without a dictionary or an external service.
function russianStem(word) {
  if (!/^[а-я]+$/.test(word) || word.length<4) return word;
  const vowel=word.search(/[аеиоуыэюя]/);
  if (vowel<0) return word;
  const prefix=word.slice(0,vowel+1);
  let tail=word.slice(vowel+1);
  const strip=pattern=>{const shortened=tail.replace(pattern,'');if(shortened!==tail){tail=shortened;return true;}return false;};
  if (!strip(/(?:ившись|ывшись|ивши|ывши|ив|ыв|(?<=[ая])(?:вшись|вши|в))$/)) {
    strip(/с[яь]$/);
    if (strip(/(?:ими|ыми|его|ого|ему|ому|ее|ие|ые|ое|ей|ий|ый|ой|ем|им|ым|ом|их|ых|ую|юю|ая|яя|ою|ею)$/)) {
      strip(/(?:ивш|ывш|ующ|(?<=[ая])(?:ем|нн|вш|ющ|щ))$/);
    } else if (!strip(/(?:ила|ыла|ена|ейте|уйте|ите|или|ыли|ей|уй|ил|ыл|им|ым|ен|ило|ыло|ено|ят|ует|уют|ит|ыт|ены|ить|ыть|ишь|ую|ю|(?<=[ая])(?:ла|на|ете|йте|ли|й|л|ем|н|ло|но|ет|ны|ть|ешь))$/)) {
      strip(/(?:иями|ями|ами|ией|иям|ием|иях|ия|ья|ье|ию|ью|ий|ям|ем|ам|ом|ах|ях|ев|ов|ие|ей|а|е|и|й|о|у|ы|ь|ю|я)$/);
    }
  }
  strip(/и$/);
  const stem=prefix+tail;
  return stem.length>=3?stem:word;
}
export const forms = s=>words(s).map(m=>({word:m[0],stem:russianStem(m[0]),index:m.index}));
const matchesTerm = (term,part)=>part.word===term.word || part.stem===term.stem || (term.word.length>=4 && part.word.startsWith(term.word));

export function searchWorld(world, query) {
  const terms = forms(query);
  if (!terms.length) return [];
  const hits = [];
  const check = (section,id,title,info,body) => {
    const heading=forms(title);
    const metadata=forms(info);
    const content=forms(body);
    const all=[...heading,...metadata,...content];
    if (!terms.every(term=>all.some(part=>matchesTerm(term,part)))) return;
    const first=content.find(part=>terms.some(term=>matchesTerm(term,part)))?.index ?? 0;
    const start = Math.max(0,first-34);
    const rank=terms.reduce((sum,t)=>sum+(heading.some(p=>p.word===t.word)?3:heading.some(p=>matchesTerm(t,p))?2:content.some(p=>p.word===t.word)?1:0),0);
    hits.push({section,id,title,info,snippet:(start ? '…' : '')+clip(body.slice(start),150),rank});
  };
  check('scene','',world.scene.title || 'Текущая сцена',[world.scene.location,world.scene.time,...names(world.scene.present,world.npcs,'present')].join(' '),world.scene.text);
  world.canon.forEach(f=>check('canon',f.id,f.title,f.group,f.text));
  world.npcs.forEach(n=>check('npcs',n.id,n.name,[n.role,n.status].join(' · '),[n.text,n.known,n.memory].filter(Boolean).join(' ')));
  world.archives.forEach(a=>check('archives',a.id,a.name,'Исходный файл',a.text));
  return hits.sort((a,b)=>b.rank-a.rank);
}

const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(x=>x.toString(16).padStart(2,'0')).join('');
export async function backup(world) {
  const data = validateWorld(world);
  return JSON.stringify({format:FORMAT,version:VER,integrity:await digest(JSON.stringify(data)),world:data});
}
export async function importJSON(text) {
  let file;
  try { file = JSON.parse(text.replace(/^\uFEFF/,'')); } catch { throw Error('Не удалось прочитать JSON. Проверьте, что это файл полного экспорта «Живого мира».'); }
  if (file?.format !== FORMAT || file.version !== VER) throw Error('Нужен полный JSON-экспорт «Живого мира» версии 1.');
  if (file.integrity && file.integrity !== await digest(JSON.stringify(file.world))) throw Error('Контрольная сумма не совпадает. Проверьте исходный файл.');
  return validateWorld(file.world);
}

export function readLegacy(files) {
  const canonFile = files.find(f=>/актуальн[^/]*канон|(?:^|[_. -])canon(?:[_. -]|$)/i.test(f.name))
    ?? files.find(f=>/АКТУАЛЬНЫЙ КАНОН|ТОЧКА ПРОДОЛЖЕНИЯ/i.test(f.text.slice(0,1300)));
  if (!canonFile) throw Error('В сохранении не найден актуальный канон. Используйте архив с файлом «Актуальный канон» или загрузите этот TXT отдельно.');
  const raw = canonFile.text;
  const title = raw.trim().split(/\r?\n/,1)[0].replace(/\s+[—–-]\s+АКТУАЛЬНЫЙ КАНОН.*$/i,'').trim().slice(0,180);
  const world = createWorld(title || 'Импортированная вселенная');
  const header = raw.split(/\r?\n/).slice(0,8).join('\n');
  const range = header.match(/ходы\s+[\p{L}]*-?\s*\d+\s*\p{Pd}\s*[\p{L}]*-?\s*(\d+)/iu);
  const only = header.match(/^\s*(?:Текущий ход|Ход)\s*[:№]?\s*(\d+)/im);
  const next = raw.match(/Следующий игровой ход\s+[\p{L}]*-?\s*(\d+)/iu);
  if (range || only || next) world.turn = Number((range || only || next)[1]) - (range || only ? 0 : 1);
  const headings = [...raw.matchAll(/^\s*(\d{1,2})\. +([А-ЯЁA-Z][^\r\n]*)$/gm)];
  const sections = headings.map((m,i)=>({title:m[2].trim(),text:raw.slice(m.index+m[0].length,headings[i+1]?.index ?? raw.length).trim()})).filter(s=>s.text);
  for (const section of sections) {
    if (/^персонажи\b|^персонажи(?:\s|$)/i.test(section.title)) {
      const roster = [...section.text.matchAll(/(?:^|\s)([NН]\d{2,5})\s+([^\r\n;,.:]{1,125})/gm)];
      const seen = new Set();
      for (const [i,m] of roster.entries()) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const name = m[2].split(/\s+—\s+/)[0].trim().slice(0,160);
        if (!name) continue;
        const full = section.text.slice(m.index+(m[0].length-m[0].trimStart().length),roster[i+1]?.index ?? section.text.length).trim().replace(/^\S+\s+/,'');
        world.npcs.push({id:m[1],name,role:'',status:'Не установлено',priority:false,text:full,known:''});
      }
      if (roster[0]?.index > 0) world.canon.push({id:'roster-notes',title:'Примечания к персонажам',group:'Игровой канон',priority:false,text:section.text.slice(0,roster[0].index).trim()});
      if (roster.length) continue;
    }
    if (/точка продолжения|текущая сцена/i.test(section.title)) {
      world.scene = {title:'Точка продолжения',location:'',time:header.match(/Срез:\s*([^\r\n]+)/i)?.[1] ?? '',text:section.text,present:[]};
      continue;
    }
    const group = /^паспорт|ограничения/i.test(section.title) ? 'Правила мира' : /^отношения/i.test(section.title) ? 'Отношения' : /^хронология/i.test(section.title) ? 'События' : 'Игровой канон';
    world.canon.push({id:uuid(),title:section.title,group,priority:/^паспорт|^главный герой/i.test(section.title),text:section.text});
  }
  if (!sections.length) world.canon.push({id:uuid(),title:'Актуальный канон',group:'Игровой канон',priority:true,text:raw.trim()});
  world.archives = files.map(f=>({id:uuid(),name:f.name,text:f.text}));
  return validateWorld(world);
}

export function makePack(world, {budget = 6500, include = new Set([...world.canon.map(f=>'canon:'+f.id), ...world.npcs.map(n=>'npcs:'+n.id)])} = {}) {
  const {scene} = world;
  const oneLine = text => text.replace(/\s+/g,' ').trim();
  const participants = names(scene.present,world.npcs,'present');
  const header = '# ' + world.title + '\nХодов завершено: ' + world.turn + '. Следующий ход: ' + (world.turn + 1) + '.\n\nПродолжи игру с текущей сцены. Сохраняй факты, границы знаний NPC и решения игрока. Не приписывай игроку новых действий или мыслей. Неизвестное оставляй неизвестным. Если контекста не хватает, запроси запись у игрока.\n\n## Текущая сцена\n'
    + [scene.title,scene.location,scene.time,participants.length ? 'В сцене: '+clip(participants.join(', '),450) : ''].filter(Boolean).join(' · ') + '\n';
  const maxScene = Math.max(500, Math.min(5200,budget - header.length - 420));
  const sceneClipped = scene.text.length > maxScene;
  const opening = header + (scene.text ? clip(scene.text,maxScene) : 'Точка продолжения пока не записана.') + '\n';
  const sorted = (list,rank) => [...list].sort((a,b)=>rank(b)-rank(a));
  const cards = [
    ...world.canon.map(f=>({id:'canon:'+f.id,section:'Канон',rank:(f.priority ? 4 : 0),text:'- '+oneLine(f.title)+': '+oneLine(f.text)})),
    ...world.npcs.map(n=>({id:'npcs:'+n.id,section:'NPC',rank:(n.priority ? 4 : 0)+(scene.present.includes(n.id) ? 8 : 0),text:'- '+oneLine([n.name,n.role,n.status].filter(Boolean).join(' · '))+': '+oneLine(n.text)+(n.known ? ' Что знает: '+oneLine(n.known) : '')+(n.memory ? ' Воспоминания: '+oneLine(n.memory) : '')}))
  ];
  const selected = sorted(cards.filter(card=>include.has(card.id)),card=>card.rank);
  const picked = {Канон:[], NPC:[]};
  let length = opening.length, included = 0, shortened = 0;
  const sectionLimit = budget - 170;
  for (const card of selected) {
    const sectionCost = picked[card.section].length ? 0 : card.section.length + 5;
    const remaining = sectionLimit - length - sectionCost - 1;
    if (card.text.length <= remaining) {
      picked[card.section].push(card.text);
      length += sectionCost + card.text.length + 1;
      included++;
    } else if (remaining > 230 && card.rank >= 4) {
      const excerpt = clip(card.text,Math.min(950,remaining));
      picked[card.section].push(excerpt);
      length += sectionCost + excerpt.length + 1;
      included++;
      shortened++;
    }
  }
  const skipped = cards.length - included;
  const notes = [];
  if (sceneClipped) notes.push('сцена сокращена');
  if (shortened) notes.push('сокращено записей: '+shortened);
  if (skipped) notes.push('вне пакета: '+skipped);
  const text = opening + Object.entries(picked).filter(([,list])=>list.length).map(([section,list])=>'\n## '+section+'\n'+list.join('\n')+'\n').join('') + (notes.length ? '\nПримечание автора: '+notes.join('; ')+'. Полные записи доступны в менеджере.' : '');
  return {text, included, skipped, shortened, sceneClipped};
}
