import {uuid, groups, statuses, validateWorld, diffWorld, searchWorld, makePack, backup, entityLabel} from './model.js';
import {importSave} from './import.js';
import {icon} from './icons.js';

const $ = id => document.getElementById(id);
const e = input => String(input ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ico = name => icon(name);
const pages = {overview:['Обзор','overview'],canon:['Канон','book'],npcs:['Персонажи','users'],scene:['Сцена и ходы','scene'],history:['Изменения','history'],archives:['Архив исходников','archive']};
const changesLabels = {add:['Добавлено','green'],edit:['Изменено','amber'],remove:['Удалено','red']};
const sectionIcons = {scene:'scene',canon:'book',npcs:'users',archives:'file'};
const button = (label, symbol, action, styles='', attrs='') => '<button type="button" class="button '+styles+'" data-action="'+action+'" '+attrs+'>'+ (symbol ? ico(symbol) : '')+e(label)+'</button>';
const chip = (label,color='', symbol='')=>'<span class="chip '+color+'">'+(symbol?ico(symbol):'')+e(label)+'</span>';
const listEmpty = text=>'<p class="empty">'+e(text)+'</p>';
const timeFmt = new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Moscow'});
const at = value=>value ? timeFmt.format(new Date(value)) : '—';
const dlg = $('dialog');
const main = $('main');
let worlds = [], base, world, page='overview', query='', filter='', working=false, toastTimer, loadToken=0;
let importCandidate, importId, createId;
let previousQuery = '', previousWorld, hits=[];
let packText = '';
const pending = () => world && base ? diffWorld(base,world) : [];
document.querySelectorAll('[data-icon]').forEach(node=>node.innerHTML=ico(node.dataset.icon));
$('key-hint').textContent = /Mac|iPad|iPhone/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';

async function request(path, options) {
  const response = await fetch('/api/worlds'+path,{cache:'no-store',...options});
  const payload = await response.json().catch(()=>({}));
  if (!response.ok) {
    const err = Error(payload.error || 'Не удалось подключиться к архиву ('+response.status+').');
    err.status = response.status;
    throw err;
  }
  return payload;
}
const send = (path,method,data)=>request(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});

function announce(message,bad=false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  toast.classList.toggle('bad',bad);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>toast.hidden=true,bad ? 6500 : 3300);
}
function setMenu(open) {
  document.body.classList.toggle('menu-open',open);
  document.querySelector('.mobile-menu').setAttribute('aria-expanded',String(open));
}
function choosePage(to,focus=true) {
  page = to;
  filter = '';
  $('quick').hidden = true;
  setMenu(false);
  render();
  if (focus) { main.focus({preventScroll:true}); window.scrollTo(0,0); }
}

async function start() {
  main.setAttribute('aria-busy','true');
  try {
    ({worlds}=await request(''));
    await openWorld(worlds[0]?.id);
  } catch(error) { main.innerHTML='<div class="note problem">'+e(error.message)+'</div><p class="line-sep">'+button('Повторить','history','retry')+'</p>'; }
  finally { main.setAttribute('aria-busy','false'); }
}
async function openWorld(id) {
  const token=++loadToken;
  const result=await request('/'+encodeURIComponent(id));
  if (token !== loadToken) return;
  activate(result.world);
}
function activate(saved) {
  base=saved;
  world=structuredClone(saved);
  page='overview';
  filter='';
  query='';
  $('search').value='';
  $('quick').hidden=true;
  updateWorldIndex();
  render();
}
function updateWorldIndex() {
  const row={id:base.id,title:base.title,revision:base.revision,updated_at:base.updatedAt};
  worlds=[row,...worlds.filter(w=>w.id!==row.id)].sort((a,b)=>b.updated_at.localeCompare(a.updated_at));
  const select=$('world-select');
  select.innerHTML=worlds.map(w=>'<option value="'+e(w.id)+'">'+e(w.title)+'</option>').join('');
  select.value=base.id;
  select.disabled=false;
}
function keepWorking() {
  if (working) return false;
  return !pending().length || window.confirm('Есть несохранённые правки. Переключить вселенную и отбросить их?');
}

function pageHeader(title, section, sub='', extra='') {
  const changes=pending();
  return '<div class="page-head"><div><div class="eyebrow"><span>'+ico(pages[section]?.[1] ?? 'search')+'</span>'+e(pages[section]?.[0] ?? 'Поиск')+'</div><h1>'+e(title)+'</h1>'
    +(sub?'<p class="page-sub">'+e(sub)+'</p>':'')+'</div><div class="save-cluster">'
    +button('Сохранить','save','save','primary',!changes.length || working ? 'disabled' : '')
    +'<span class="save-state '+(changes.length?'pending':'')+'">'+ico(changes.length?'pen':'check')+e(changes.length ? 'Есть правки' : 'Версия '+world.revision+' сохранена')+'</span></div></div>'+extra;
}
function panel(title,symbol,body,action='') {
  return '<section class="panel"><header class="panel-head"><h2>'+ico(symbol)+e(title)+'</h2>'+action+'</header><div class="panel-body">'+body+'</div></section>';
}
function navAttrs(to) { return 'data-to="'+to+'"'; }
function editAttrs(section,id='') { return 'data-section="'+section+'" data-id="'+e(id)+'"'; }
function render() {
  $('nav').innerHTML=Object.entries(pages).map(([id,[label,symbol]])=>'<button type="button" class="nav-item" data-action="nav" '+navAttrs(id)+(page===id?' aria-current="page"':'')+'>'+ico(symbol)+e(label)+(id==='history' && pending().length ? '<span class="badge">'+pending().length+'</span>':'')+'</button>').join('');
  if (!world) return;
  const views={overview,canon:()=>records('canon'),npcs:()=>records('npcs'),scene:scenePage,history,archives,search:searchPage};
  main.innerHTML=views[page]();
}

function stat(label, number, context, symbol,to) {
  return '<button type="button" class="stat" data-action="nav" '+navAttrs(to)+'><span class="stat-label">'+ico(symbol)+e(label)+'</span><strong>'+e(number)+'</strong><small>'+e(context)+'</small></button>';
}
const avatar = (n,color)=>'<span class="avatar" data-color="'+color%3+'">'+e(n.name.split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase())+'</span>';
function overview() {
  const latest=world.history.at(-1);
  const recentNpcs=[...world.npcs].sort((a,b)=>Number(world.scene.present.includes(b.id))-Number(world.scene.present.includes(a.id))).slice(0,4);
  const recentCanon=[...world.canon].sort((a,b)=>Number(b.priority)-Number(a.priority)).slice(0,4);
  return pageHeader(world.title,'overview','Сохранение № '+world.revision+' · '+at(world.updatedAt)+' МСК')
    +'<section class="stats" aria-label="Состояние вселенной">'
    +stat('Ходы',world.turn,'Следующий · '+(world.turn+1),'flag','scene')+stat('Канон',world.canon.length,'Записи мира','book','canon')+stat('Персонажи',world.npcs.length,'Карточки NPC','users','npcs')+'</section>'
    +'<div class="columns"><div class="stack">'+scenePanel(true)
    +panel('Опорные записи','book',recentCanon.length ? recentCanon.map(f=>'<button class="list-row" data-action="edit" '+editAttrs('canon',f.id)+'><span class="content-icon">'+ico(f.priority?'star':'book')+'</span><div><b>'+e(f.title)+'</b><small>'+e(f.group)+'</small></div>'+ico('chevron')+'</button>').join('') : listEmpty('Здесь появятся записи канона.'),button('Весь канон',null,'nav','ghost small',navAttrs('canon')))
    +'</div><div class="stack">'+panel('Изменения','history',changePreview(latest),button('Весь журнал',null,'nav','ghost small',navAttrs('history')))
    +panel('Персонажи','users',recentNpcs.length ? recentNpcs.map((n,i)=>'<button class="list-row" data-action="edit" '+editAttrs('npcs',n.id)+'>'+avatar(n,i)+'<div><b>'+e(n.name)+'</b><small>'+e([n.role,n.status].filter(Boolean).join(' · '))+'</small></div>'+ico('chevron')+'</button>').join('') : listEmpty('В этой вселенной пока нет карточек NPC.'),button('Список',null,'nav','ghost small',navAttrs('npcs')))
    +'</div></div>';
}
function scenePanel(brief=false) {
  const s=world.scene;
  const present=s.present.map(id=>world.npcs.find(n=>n.id===id)).filter(Boolean);
  const text = brief && s.text.length>640 ? s.text.slice(0,639)+'…' : s.text;
  return '<section class="panel scene-card"><header class="panel-head"><h2>'+ico('scene')+'Текущая сцена</h2>'+button('Править','pen','edit','small ghost',editAttrs('scene'))+'</header><div class="scene-hero"><div class="rings" aria-hidden="true"></div><div class="scene-meta">'
    +(s.location ? '<span>'+ico('pin')+e(s.location)+'</span>':'')+(s.time?'<span>'+ico('clock')+e(s.time)+'</span>':'')+'</div><h3>'+e(s.title || 'Сцена без названия')+'</h3></div><div class="scene-body">'
    +(text ? '<p class="body-text">'+e(text)+'</p>' : '<p class="hint">Запишите, где остановилась игра и что происходит сейчас.</p>')
    +(brief && text!==s.text ? '<p class="line-sep">'+button('Открыть сцену',null,'nav','small ghost',navAttrs('scene'))+'</p>':'')
    +'<div class="participants"><span class="muted">В сцене</span>'+(present.length ? present.map(n=>chip(n.name)).join('') : '<span class="hint">участники не отмечены</span>')+'</div></div></section>';
}
function scenePage() {
  return pageHeader('Сцена и ходы','scene','Следующая точка входа в игру')
    +'<div class="stack">'+scenePanel()
    +panel('Счётчик ходов','flag','<div class="turn-grid"><label class="field"><span>Ходов завершено</span><input id="turn" type="number" inputmode="numeric" min="0" max="9999999" value="'+world.turn+'"></label><div class="buttons">'
      +button('Применить',null,'set-turn','', 'aria-label="Применить номер хода"')+button('−1',null,'step','', 'data-step="-1" aria-label="Уменьшить на один ход"'+(world.turn===0?' disabled':''))
      +button('+1 ход','plus','step','', 'data-step="1"'+(world.turn===9999999?' disabled':''))
      +'</div></div><p class="hint line-sep">Следующий ход · '+(world.turn+1)+'</p>')+'</div>';
}
function statusChip(status) {
  return chip(status,status==='Погиб'?'red':status==='Пропал'?'amber':status==='Активен'?'green':'');
}
function records(section) {
  const isCanon=section==='canon';
  const list=world[section];
  const values = Array.from(new Set(list.map(n=>isCanon?n.group:n.status))).sort((a,b)=>a.localeCompare(b,'ru'));
  const visible=filter ? list.filter(n=>(isCanon?n.group:n.status)===filter) : list;
  const title=isCanon?'Канон':'Персонажи';
  const body=visible.map((n,i)=>'<button class="content-row" data-action="edit" '+editAttrs(section,n.id)+'>'
    +(isCanon?'<span class="content-icon">'+ico(n.priority?'star':'book')+'</span>':avatar(n,i))
    +'<span class="row-main"><b>'+e(n.title || n.name)+'</b><small>'+e((isCanon?n.text:n.role || n.text).replace(/\s+/g,' ').slice(0,145))+'</small></span>'
    +(isCanon?chip(n.group):statusChip(n.status))+ico('chevron')+'</button>').join('');
  return pageHeader(title,section,(isCanon?'Записей · ':'Карточек · ')+list.length)
    +'<div class="page-tools">'+button(isCanon?'Добавить запись':'Добавить NPC','plus','edit','primary',editAttrs(section))
    +'<select id="record-filter" aria-label="'+(isCanon?'Раздел канона':'Статус NPC')+'"><option value="">'+(isCanon?'Все разделы':'Все статусы')+'</option>'+values.map(value=>'<option '+(value===filter?'selected ':'')+'value="'+e(value)+'">'+e(value)+'</option>').join('')+'</select></div>'
    +(body?'<div class="content-list">'+body+'</div>':listEmpty('Здесь пока нет записей.'));
}
function changeEntry(change) {
  const [label,color]=changesLabels[change.kind];
  return '<details class="change"><summary>'+chip(label,color)+'<span class="change-label"><b>'+e(entityLabel[change.section])+'</b> · '+e(change.label)+'</span><span class="caret">'+ico('down')+'</span></summary>'
    +'<div class="change-fields">'+(change.fields.length ? change.fields.map(f=>'<div><p>'+e(f.field)+'</p><div class="diff-values"><div><small>Было</small><p>'+e(f.before||'—')+'</p></div><div><small>Стало</small><p>'+e(f.after||'—')+'</p></div></div></div>').join('') : '<p>'+e(change.kind==='add'?'Новая запись добавлена в эту версию.':'Запись убрана в этой версии.')+'</p>')+'</div></details>';
}
function changeStats(list) {
  return '<div class="change-summary">'+Object.entries(changesLabels).map(([kind,[label,color]])=>{
    const count=list.filter(c=>c.kind===kind).length;
    return count ? chip(label+' · '+count,color) : '';
  }).join('')+'</div>';
}
function changePreview(latest) {
  const diff=pending(), list=diff.length?diff:(latest?.changes??[]);
  return '<p class="hint">'+e(diff.length ? 'После сохранения № '+base.revision : latest?.revision>1 ? 'В сохранении № '+latest.revision : latest?.note || 'Нет предыдущих версий')+'</p>'
    +(list.length ? '<div class="line-sep">'+changeStats(list)+'<div class="changes">'+list.slice(0,4).map(changeEntry).join('')+'</div></div>' : '<p class="hint line-sep">После сохранения здесь появится список добавлений, правок и удалений.</p>');
}
function history() {
  const diff=pending();
  return pageHeader('Изменения','history','Сравнение с последним сохранением и журнал версий')
    +'<div class="stack">'+panel('Текущие правки','pen',diff.length ? changeStats(diff)+'<div class="changes">'+diff.map(changeEntry).join('')+'</div>' : listEmpty('Все правки сохранены.'))
    +'<div class="content-list">'+[...world.history].reverse().map((rev,i)=>'<details class="panel history-row" '+(i===0?'open':'')+'><summary>Сохранение № '+rev.revision+' <small>· '+e(at(rev.at))+' МСК</small></summary>'
    +(rev.note?'<p class="hint">'+e(rev.note)+'</p>':'')+(rev.changes.length?changeStats(rev.changes)+'<div class="changes">'+rev.changes.map(changeEntry).join('')+'</div>':'')+'</details>').join('')+'</div></div>';
}
function archives() {
  return pageHeader('Архив исходников','archives','Полные тексты из импортированных сохранений')
    +(world.archives.length ? '<div class="content-list">'+world.archives.map(a=>'<button class="content-row" data-action="archive" data-id="'+e(a.id)+'"><span class="content-icon">'+ico('file')+'</span><span class="row-main"><b>'+e(a.name)+'</b><small>'+a.text.length.toLocaleString('ru')+' знаков</small></span>'+ico('chevron')+'</button>').join('')+'</div>' : listEmpty('Импортированные тома и исходные файлы появятся здесь.'));
}
function lookup(text) {
  if (world!==previousWorld || text!==previousQuery) {hits=searchWorld(world,text); previousWorld=world; previousQuery=text;}
  return hits;
}
function resultRow(hit, brief=false) {
  return '<button class="result" type="button" data-action="hit" '+editAttrs(hit.section,hit.id)+'>'+ico(sectionIcons[hit.section])+'<span><b>'+e(hit.title)+'</b><small>'+e(entityLabel[hit.section]+' · '+hit.info)+'</small>'
    +(brief?'':'<small>'+e(hit.snippet)+'</small>')+'</span></button>';
}
function searchPage() {
  const list=lookup(query);
  return pageHeader('Результаты поиска','search','«'+query+'» · '+list.length)
    +(list.length ? '<div class="panel">'+list.map(hit=>resultRow(hit)).join('')+'</div>':listEmpty('Совпадений не найдено.'));
}
function quick() {
  const value=$('search').value.trim();
  const el=$('quick');
  if (!world || !value) { el.hidden=true; return; }
  const list=lookup(value);
  el.innerHTML=list.length ? list.slice(0,5).map(hit=>resultRow(hit,true)).join('')+'<button type="button" class="result" data-action="results">'+ico('search')+'<span>Все результаты · '+list.length+'</span></button>'
    : '<div class="hint loading">Совпадений не найдено.</div>';
  el.hidden=false;
}

function modal(title,content) {
  const wasOpen=dlg.open;
  dlg.innerHTML='<header class="modal-head"><h2 id="dialog-title">'+e(title)+'</h2>'+button('','close','close','icon-button small ghost','aria-label="Закрыть окно"')+'</header><div class="modal-body">'+content+'</div>';
  if (!wasOpen) dlg.showModal();
}
const inputField = (label,name,value,max=180,required=false) => '<label class="field"><span>'+e(label)+'</span><input name="'+name+'" type="text" maxlength="'+max+'" value="'+e(value)+'" '+(required?'required':'')+'></label>';
const textField = (label,name,value,rows=5,maxLength=100000) => '<label class="field"><span>'+e(label)+'</span><textarea name="'+name+'" rows="'+rows+'" maxlength="'+maxLength+'">'+e(value)+'</textarea></label>';
const selectField = (label,name,value,options) => '<label class="field"><span>'+e(label)+'</span><select name="'+name+'">'+[...new Set([...(value && !options.includes(value)?[value]:[]),...options])].map(v=>'<option '+(v===value?'selected ':'')+'value="'+e(v)+'">'+e(v)+'</option>').join('')+'</select></label>';
const check = (label,name,value,checked=false) => '<label class="check"><input type="checkbox" name="'+name+'" value="'+e(value)+'" '+(checked?'checked':'')+'><span>'+e(label)+'</span></label>';
const submitButton = label => '<button type="submit" class="button primary">'+ico('check')+e(label)+'</button>';
const cancel = () => button('Отмена',null,'close');
const issue = '<div class="note problem" id="modal-error" role="alert" hidden></div>';
const form = (type,body,actions,attrs='',errorBox=issue) => '<form data-form="'+type+'" '+attrs+'>'+body+errorBox+'<div class="modal-actions">'+actions+'</div></form>';
function showError(error) { const el=$('modal-error'); if (!el) { announce(error.message,true); return; } el.textContent=error.message; el.hidden=false; }
function update(next) {
  world={...next,...validateWorld(next)};
  render();
}
const profileLabels={first_name:'Имя',last_name:'Фамилия',age:'Возраст',gender:'Пол',height_cm:'Рост, см',weight_kg:'Вес, кг',build:'Телосложение',appearance:'Внешность',biography:'Биография',profession:'Профессия',education:'Образование',personality:'Характер',worldview:'Мировоззрение',habits:'Привычки',family:'Семья',marital_status:'Семейное положение',residence:'Место проживания',connections:'Друзья и знакомства',baseline_abilities:'Базовые способности',medical_background:'Медицинские особенности'};
const profileFields=(identity={})=>'<details><summary>Уточнить данные</summary><div class="field-grid">'+Object.entries(profileLabels).map(([k,name])=>inputField(name,'identity-'+k,identity[k]??'',2400).replace('<input ','<input placeholder="Не установлено" ')).join('')+'</div></details>';
function profileIdentity(values) {
  return Object.fromEntries([...values].filter(([key,value])=>key.startsWith('identity-')&&value.trim()).map(([field,value])=>{
    const key=field.slice(9);
    if (!['age','height_cm','weight_kg'].includes(key)) return [key,value.trim()];
    if (!/^\d+$/.test(value.trim())) throw Error('Возраст, рост и вес введите целым числом.');
    return [key,Number(value)];
  }));
}
async function playerEditor() {
  const active=world.id;
  const {templates}=await send('/manage/player','POST',{action:'list'});
  if (world.id!==active) return;
  const card=world.player;
  const choices='<label class="field"><span>Шаблон</span><select name="template_id"><option value="">Текущая карточка или свободное описание</option>'+templates.map(t=>'<option value="'+e(t.id)+'">'+e(t.label)+'</option>').join('')+'</select></label>';
  const state=world.simulation?.player;
  const stateView=state?'<details><summary>Состояние в этой вселенной</summary><pre class="archive-text">'+e(JSON.stringify(state,null,2))+'</pre></details>':'';
  const named=card?.template_id?templates.find(t=>t.id===card.template_id)?.label:'';
  modal('Персонаж игрока',form('player', (named?'<p class="hint">Шаблон: '+e(named)+'</p>':'')+
    '<p class="hint">Опиши героя своими словами или выбери шаблон. Описание принадлежит этой вселенной.</p>'+
    textField('Описание персонажа','description',card?.description??'',6)+choices+profileFields(card?.identity)+stateView+
    button('Шаблоны',null,'templates','small ghost'),button(card?'Закрыть':'Пропустить',null,'close')+submitButton('Сохранить карточку')));
}
async function templateEditor(id) {
  const {templates}=await send('/manage/player','POST',{action:'list'});
  const current=id? (await send('/manage/player','POST',{action:'get_template',template_id:id})).template : null;
  const options=templates.map(t=>button(t.label,null,'template-open','small ghost','data-id="'+e(t.id)+'"')).join('');
  modal('Шаблоны персонажей',form('player-template','<div class="buttons">'+options+button('Новый',null,'templates','small ghost')+'</div>'+
    '<p class="hint">Здесь сохраняются базовые сведения. Деньги, предметы, события и опыт конкретной игры остаются в её вселенной.</p>'+
    inputField('Название шаблона','label',current?.label??'',160,true)+
    textField('Биография для повторного использования','biography',current?.identity?.biography??'',4)+profileFields({...current?.identity,biography:''}),
    button('К карточке',null,'player')+submitButton('Сохранить шаблон'),
    'data-id="'+e(current?.id??uuid())+'" data-revision="'+(current?.revision??0)+'"'));
}
async function savePlayerForm(f,values) {
  const identity=profileIdentity(values);
  const template=String(values.get('template_id')||'');
  // The fields shown belong to the current card; selecting a new template copies its own identity.
  await send('/manage/player','POST',{action:'save',world_id:world.id,expected_revision:base.revision,description:String(values.get('description')||''),...(!template?{identity}:{template_id:template})});
  const {world:saved}=await request('/'+encodeURIComponent(world.id));
  world={...world,player:saved.player,revision:saved.revision,history:saved.history,updatedAt:saved.updatedAt};
  base=saved;
  updateWorldIndex();
  render();
  dlg.close();
  announce('Карточка сохранена.');
}
async function saveTemplateForm(f,values) {
  const identity=profileIdentity(values);
  identity.biography=String(values.get('biography')||identity.biography||'');
  await send('/manage/player','POST',{action:'save_template',template_id:f.dataset.id,expected_revision:Number(f.dataset.revision),label:String(values.get('label')||''),identity});
  await playerEditor();
  announce('Шаблон сохранён.');
}
function recordEditor(section,id) {
  if (section==='scene') {
    const s=world.scene;
    modal('Редактировать сцену',form('edit','<div class="field-grid">'+inputField('Название сцены','title',s.title)+inputField('Место','location',s.location)+'</div>'+inputField('Игровое время','time',s.time)
      +textField('Точка продолжения','text',s.text,7)+(world.npcs.length?'<div class="field"><span>NPC в сцене</span><div class="check-list">'+world.npcs.map(n=>check(n.name,'present',n.id,s.present.includes(n.id))).join('')+'</div></div>':''),
    cancel()+submitButton('Применить'),editAttrs(section)));
    return;
  }
  const isCanon=section==='canon';
  const item=world[section].find(n=>n.id===id) ?? {};
  const text=isCanon
    ? inputField('Название записи','title',item.title,180,true)+selectField('Раздел','group',item.group,groups)+textField('Факт или правило','text',item.text,7)
    : inputField('Имя','name',item.name,160,true)+'<div class="field-grid">'+inputField('Роль','role',item.role)+selectField('Статус','status',item.status ?? 'Не установлено',statuses)+'</div>'
      +textField('Карточка NPC','text',item.text)+textField('Что NPC знает и откуда','known',item.known,3)+textField('Личные воспоминания NPC','memory',item.memory,3)+
      '<details><summary>Манера речи и расписание</summary>'+inputField('Наблюдаемая манера речи','behavior_style',item.life?.behavior_style,500)+
      check('Скрывать имя и роль до знакомства','withhold_identity','yes',item.life?.withhold_identity)+
      textField('Запланированные занятия (JSON)','npc_plans',JSON.stringify(item.life?.plans??[],null,2),5)+
      '<p class="hint">Для занятия укажите id, due_seconds, activity. Дополнительно: location, duration_seconds, busy и task_type.</p></details>'+
      (id?'<div class="buttons npc-key"><code>'+e(id)+'</code>'+button('Скопировать ID',null,'copy-npc-id','small ghost','data-id="'+e(id)+'"')+'</div>':'');
  const remove=id ? button('Удалить','trash','remove','danger start',editAttrs(section,id)):'';
  modal(isCanon?(id?'Запись канона':'Новая запись канона'):(id?'Карточка персонажа':'Новый персонаж'),
    form('edit',text+check('Приоритет для пакета продолжения','priority','yes',item.priority),remove+cancel()+submitButton('Применить'),editAttrs(section,id)));
}
function editRecord(f) {
  const {section,id}=f.dataset;
  const values=new FormData(f);
  const get=k=>String(values.get(k) ?? '').trim();
  const next=structuredClone(world);
  if (section==='scene') {
    next.scene={...next.scene,title:get('title'),location:get('location'),time:get('time'),text:get('text'),present:values.getAll('present')};
  } else {
    const shared={id:id || uuid(),priority:values.has('priority'),text:get('text')};
    const item=world[section].find(entry=>entry.id===id);
    let life;
    if (section==='npcs') {
      let plans;
      try { plans=JSON.parse(get('npc_plans')||'[]'); if (!Array.isArray(plans)) throw Error(); }
      catch { throw Error('Планы NPC должны быть списком JSON.'); }
      life={...item?.life};
      if (get('behavior_style')) life.behavior_style=get('behavior_style'); else delete life.behavior_style;
      if (values.has('withhold_identity')) life.withhold_identity=true; else delete life.withhold_identity;
      if (plans.length||life.plans) life.plans=plans;
    }
    const n=section==='canon'?{...shared,title:get('title'),group:get('group')}:{...(Object.keys(life).length?{life}:{}),...shared,name:get('name'),role:get('role'),status:get('status'),known:get('known'),memory:get('memory')};
    const items=next[section];
    const i=items.findIndex(x=>x.id===id);
    if (i<0) items.push(n); else items[i]=n;
  }
  update(next);
  dlg.close();
  announce('Правка внесена. Сохраните новую версию.');
}
function removeRecord(section,id) {
  const next=structuredClone(world);
  const n=next[section].find(n=>n.id===id);
  if (!n || !window.confirm('Убрать «'+(n.title || n.name)+'» из следующего сохранения?')) return;
  next[section]=next[section].filter(item=>item.id!==id);
  if (section==='npcs') next.scene.present=next.scene.present.filter(x=>x!==id);
  update(next);
  dlg.close();
  announce('Удаление учтено в текущих правках.');
}
function setTurn(value) {
  const turn=Number(value);
  if (value==='' || !Number.isInteger(turn) || turn<0 || turn>9999999) { announce('Введите целый номер хода от 0 до 9 999 999.',true); render(); return; }
  if (world.turn===turn) return;
  update({...world,turn});
}
const modeLabels={survival:'Выживание',creative:'Творческий',editor:'Редактор'};
const densityLabels={quiet:'Спокойная',normal:'Обычная',active:'Высокая'};
const romanceLabels={opposite_sex:'Между взрослыми мужчинами и женщинами',author_defined:'По правилам автора'};
const optionsField=(label,name,map,current)=>'<label class="field"><span>'+e(label)+'</span><select name="'+name+'">'+Object.entries(map).map(([key,value])=>'<option value="'+e(key)+'" '+(key===current?'selected':'')+'>'+e(value)+'</option>').join('')+'</select></label>';
const controlRequest=(data)=>send('/manage/controls','POST',{world_id:world.id,...data});
const clockLabels={ordinary:'Обычное время',real:'Реальное время',paused:'Пауза реального времени'};
async function controlsDialog() {
  const {control,revision,clock,world_events,literary_style}=await controlRequest({action:'get'});
  const modeButtons=Object.entries(modeLabels).map(([value,label])=>button(label,null,'switch-mode',value===control.mode?'small primary':'small ghost',
    'data-mode="'+e(value)+'" '+(value===control.mode||value==='creative'&&control.locked?'disabled':''))).join('');
  modal('Режим и диагностика',
    '<div class="buttons">'+modeButtons+'</div>'+
    '<div class="buttons">'+button(control.locked?'Разблокировать творческий':'Заблокировать творческий',null,'switch-lock','small ghost','data-locked="'+Number(!control.locked)+'"')+
    button('Восстановить запись',null,'show-draft','small ghost')+button('Технический ремонт',null,'repair-open','small ghost')+button('Сверка часов',null,'clock-preview','small ghost')+button('Сверка игрового хода',null,'history-review','small ghost')+'</div>'+
    issue+'<details class="literary-settings"><summary>Литературный стиль</summary>'+form('literary-profile',
      optionsField('Стиль','style',{brief:'Краткий',standard:'Обычный',expanded:'Развёрнутый',book:'Интерактивная книга',custom:'Пользовательский'},literary_style?.style??'standard')+
      optionsField('Масштаб повествования','narrative_scale',{auto:'По сцене',short:'Короткий эпизод',scene:'Обычная сцена',event:'Значимое событие',climax:'Кульминация',chapter:'Большая глава'},literary_style?.narrative_scale??'auto')+
      optionsField('Речь игрока','quote_mode',{verbatim:'Дословно',literary:'Литературное расширение'},literary_style?.quote_mode??'verbatim')+
      inputField('Описание пользовательского стиля','direction',literary_style?.direction??'',400)+
      optionsField('Точка наблюдения','viewpoint',{strict:'Восприятие персонажа',public_cutaways:'Допускать публичные ракурсы'},literary_style?.viewpoint??'strict')+
      inputField('Литературный жанр','literary_genre',literary_style?.genre??'',100)+
      inputField('Темп и оформление сцен','presentation',literary_style?.presentation??'',400)+
      textField('Авторский образец подачи','example',literary_style?.example??'',6,800)+
      '<p class="hint">До 800 символов. Образец задаёт манеру письма и хранится в профиле этой вселенной.</p>',
      submitButton('Применить литературный профиль'),'data-revision="'+revision+'"','')+'</details>'+
    form('controls',
      optionsField('Операция','operation',{time:'Настроить время',waiting_limit:'Предел ожидания',world_events:'Жанр событий мира',intention:'Настроить намерение NPC',route:'Установить переход',tag:'Установить тег восприятия',settings:'Настройки мира',risk:'Зарегистрировать эпизод риска'},'time')+
      '<details open><summary>Течение времени</summary>'+
      optionsField('Часы вселенной','time_mode',clockLabels,clock.mode)+
      optionsField('Последствия отсутствия','player_policy',{protected:'Защитить состояние игрока',passive:'Допустить пассивные изменения и уже запущенные риски'},clock.policy??'protected')+
      inputField('Условия отсутствия','agreement',clock.agreement??'',400)+
      check('Согласен с условиями отсутствия','clock_consent','yes',false)+
      '</details>'+
      '<details><summary>События мира</summary>'+
      optionsField('Жанр','genre',{off:'Выключено',everyday:'Бытовой',drama:'Драма',thriller:'Триллер',horror:'Хоррор',epic:'Эпос',apocalypse:'Апокалипсис'},world_events?.genre??'off')+
      '</details>'+
      '<details><summary>Переходы и восприятие</summary>'+
      inputField('Откуда','from',world.scene.location,180)+inputField('Куда','to','',180)+inputField('Длительность в секундах','seconds','45',10)+
      optionsField('Доступ','access',{open:'Открыт',closed:'Закрыт',blocked:'Заблокирован',restricted:'Ограничен'},'open')+
      optionsField('Участник','actor',Object.fromEntries([['player','Игрок'],...world.npcs.map(n=>[n.id,n.name])]),'player')+
      optionsField('Тег восприятия','tag',tagsLabels,'headphones')+check('Тег действует','enabled','yes',true)+'</details>'+
      '<details><summary>Намерение персонажа</summary>'+textField('Запланированное намерение (JSON)','intention_json','',5)+
      '<p class="hint">Укажите id, actor, target, channel, text, source и earliest. Для очного контакта или сигнала укажите location.</p></details>'+
      '<details><summary>Дополнительные настройки</summary>'+
      optionsField('Насыщенность','density',densityLabels,control.density)+optionsField('Романтическая совместимость','romance',romanceLabels,control.romance)+
      inputField('Интервал риска, секунд','window_seconds','600')+inputField('Тяжесть, от 1 до 5','severity','2')+'</details>'+
      inputField('Основание для настройки','reason','',400)+
      '<div class="buttons">'+button('Решения судьи',null,'judge-log','small ghost')+button('Журнал изменений',null,'control-log','small ghost')+
      button('Приватные события',null,'private-log','small ghost')+button('Копия до V6.2.1',null,'v621-backup','small ghost')+button('Копия V6',null,'v6-backup','small ghost')+button('Копия V5',null,'v5-backup','small ghost')+'</div>',
      cancel()+submitButton('Применить'),'data-revision="'+revision+'"',''));
}
const tagsLabels={headphones:'Наушники',no_sight:'Нет прямой видимости',no_hearing:'Ограничение слуха',phone_off:'Телефон выключен',
  do_not_disturb:'Не беспокоить',unavailable:'Недоступен',noisy:'Шум',closed_door:'Закрытая дверь',on_call:'Занят звонком',distracted:'Занято внимание',asleep:'Сон'};
async function refreshOwnerChange() {
  const {world:saved}=await request('/'+encodeURIComponent(world.id));
  if (!pending().length) world=saved;
  else {
    const {player,simulation,history,revision,updatedAt}=saved;
    world={...world,player,simulation,history,revision,updatedAt};
  }
  base=saved;
  render();
  updateWorldIndex();
}
async function ownerClick(data) {
  const {revision}=await controlRequest({action:'get'});
  await controlRequest({owner_click:true,expected_revision:revision,...data});
  await refreshOwnerChange();
  await controlsDialog();
}
async function submitLiteraryProfile(f,values) {
  await controlRequest({...Object.fromEntries(values),action:'literary_style',owner_click:true,expected_revision:Number(f.dataset.revision)});
  await refreshOwnerChange();
  await controlsDialog();
  announce('Литературный профиль сохранён.');
}
async function submitControl(f,values) {
  const data=Object.fromEntries(values);
  if (data.operation==='intention') {
    try { data.intention=JSON.parse(data.intention_json); } catch { throw Error('Проверьте JSON намерения.'); }
  }
  if (data.operation==='world_events'&&data.genre==='off') data.genre=null;
  await controlRequest({...data,action:data.operation,owner_click:true,expected_revision:Number(f.dataset.revision),
    clock_consent:values.has('clock_consent'),enabled:values.has('enabled'),window_seconds:Number(data.window_seconds),severity:Number(data.severity)});
  await refreshOwnerChange();
  await controlsDialog();
  announce('Настройка сохранена.');
}
async function showDraft() {
  const {draft}=await controlRequest({action:'draft'});
  if (!draft) {
    await ownerClick({action:'retry'});
    announce('Запись можно повторить.');
    return;
  }
  modal('Восстановление записи','<p>'+e(draft.reason)+'</p><p>'+e(draft.request.player_text)+'</p>'+
    '<div class="buttons">'+button('Разрешить повтор из чата',null,'retry-draft','primary')+button('Отменить черновик',null,'discard-draft','ghost')+button('Назад',null,'controls','ghost')+'</div>');
}
function openRepair() {
  modal('Технический ремонт',form('repair',
    optionsField('Персонаж','actor',Object.fromEntries(world.npcs.map(n=>[n.id,n.name])),world.npcs[0]?.id)+
    optionsField('Поле','field',{presence:'Участник сцены',known_location:'Техническое местоположение',tag:'Снять неверный тег'},'presence')+
    optionsField('Присутствие','present',{yes:'В сцене',no:'Вне сцены'},'yes')+
    inputField('Подтверждённое место','location',world.scene.location,180)+optionsField('Тег','tag',tagsLabels,'headphones')+
    inputField('Основание исправления','reason','',400,true),
    cancel()+submitButton('Предпросмотр')));
}
let repairInput;
async function previewRepair(f,values) {
  const data=Object.fromEntries(values);
  const {revision}=await controlRequest({action:'get'});
  repairInput={...data,value:data.field==='presence'?data.present==='yes':data.field==='tag'?false:data.location,expected_revision:revision};
  const {preview,preview_key}=await controlRequest({...repairInput,action:'repair_preview'});
  repairInput.preview_key=preview_key;
  modal('Предпросмотр ремонта','<p><b>Было</b> '+e(String(preview.before))+'</p><p><b>Станет</b> '+e(String(preview.after))+'</p><p>'+e(preview.reason)+'</p>'+
    '<div class="buttons">'+button('Применить',null,'repair-apply','primary')+button('Назад',null,'repair-open','ghost')+'</div>');
}
async function downloadSnapshot(action='backup_v6') {
  const rows=[];
  let cursor=0;
  while (cursor!=null) {
    const page=await controlRequest({action,after:cursor});
    rows.push(...page.rows);
    cursor=page.next;
  }
  const format=action==='backup_v621'?'zhivoy-mir-before-v621':'zhivoy-mir-v6-snapshot';
  download(format+'.json',JSON.stringify({format,rows}),'application/json');
}
let clockReview;
async function showClockReview() {
  const {revision}=await controlRequest({action:'get'});
  const {preview,preview_key}=await controlRequest({action:'clock_preview',expected_revision:revision});
  if (!preview) {
    modal('Сверка часов','<p>Подтверждённого основания для поправки нет.</p>'+button('Назад',null,'controls'));
    return;
  }
  clockReview={expected_revision:revision,preview_key};
  modal('Сверка часов','<p><b>Сейчас</b> '+e(preview.before)+'</p><p><b>После поправки</b> '+e(preview.after)+'</p>'+
    '<p>Игровой ход и '+e(String(preview.elapsed_seconds))+' накопленных секунд сохраняются. Сроки событий остаются на прежних игровых секундах.</p>'+
    '<div class="buttons">'+button('Применить поправку',null,'clock-apply','primary')+button('Назад',null,'controls','ghost')+'</div>');
}
function showHistoryReview() {
  modal('Сверка игрового хода',form('history-turn',
    inputField('Номер хода','turn_number',String(world.turn),10,true)+optionsField('Персонаж','actor',Object.fromEntries(world.npcs.map(n=>[n.id,n.name])),world.npcs[0]?.id),
    button('Назад',null,'controls','ghost')+submitButton('Сверить')));
}
let historyReview;
async function reviewHistoryNpc(form,values) {
  const actor=values.get('actor'),turn_number=Number(values.get('turn_number'));
  const {review,preview_key,revision}=await controlRequest({action:'history_review',actor,turn_number});
  historyReview={actor,turn_number,expected_revision:revision,preview_key};
  const status={available:'Доступен',busy:'Занят',unlocated:'Местоположение не установлено',elsewhere:'В другом месте',unavailable:'Недоступен'};
  modal('Сверка хода '+review.turn,'<p>'+e(review.actor)+' · '+e(status[review.technical_result]??review.technical_result)+'</p>'+
    '<pre class="archive-text">'+e(review.original)+'</pre><p>'+e(review.suggestion)+'</p><div class="buttons">'+
    (review.technical_result==='available'?button('Добавить пометку в журнал',null,'history-apply','primary'):'')+button('Назад',null,'history-review')+'</div>');
}
async function showAudit(action,title) {
  const {rows}=await controlRequest({action});
  modal(title,'<pre class="archive-text">'+e(rows.length?JSON.stringify(rows,null,2):'Записей пока нет.')+'</pre>'+button('К режимам',null,'controls'));
}
function saveDialog() {
  const diff=pending();
  if (!diff.length) return;
  modal('Сохранить версию № '+(world.revision+1),form('save',
    changeStats(diff)+'<div class="changes">'+diff.map(changeEntry).join('')+'</div>'+inputField('Причина сохранения','note','',240,true)+button('Режим и диагностика',null,'controls','small ghost'),
    cancel()+submitButton('Сохранить версию')));
}
async function save(f,values) {
  const note=String(values.get('note') ?? '');
  const result=await send('/'+world.id,'PUT',{revision:base.revision,world:validateWorld(world),note});
  base=result.world;
  world=structuredClone(base);
  updateWorldIndex();
  dlg.close();
  render();
  announce('Сохранение № '+world.revision+' записано.');
}
function createDialog() {
  createId=uuid();
  modal('Новая вселенная',form('new',inputField('Название вселенной','title','',180,true)+optionsField('Насыщенность событий','density',densityLabels,'normal')+optionsField('Романтическая совместимость','romance',romanceLabels,'opposite_sex'),cancel()+submitButton('Создать вселенную')));
}
async function newWorld(f,values) {
  const title=String(values.get('title') ?? '').trim();
  const {world:saved}=await send('','POST',{id:createId,title,density:values.get('density'),romance:values.get('romance')});
  dlg.close();
  activate(saved);
  announce('Вселенная создана.');
  await playerEditor();
}
function importDialog() {
  importCandidate=null;
  importId=uuid();
  modal('Импорт сохранения',form('import',
    '<p class="hint">Выберите полный JSON, ZIP с актуальным каноном и томами или TXT с актуальным каноном. Импорт создаст отдельную вселенную.</p><label class="field"><span>Файл сохранения</span><input id="import-file" class="file-input" type="file" accept=".json,.zip,.txt,.md"></label><div id="import-preview" hidden></div>',
    cancel()+'<button type="submit" id="import-submit" class="button primary" disabled>'+ico('upload')+'Импортировать</button>'));
}
let fileToken=0;
async function previewImport(input) {
  const token=++fileToken;
  const file=input.files[0];
  importCandidate=null;
  $('import-submit').disabled=true;
  $('modal-error').hidden=true;
  const result=$('import-preview');
  result.hidden=!file;
  if (!file) return;
  result.textContent='Читаем сохранение…';
  try {
    const data=await importSave(file);
    if (token!==fileToken || !result.isConnected || !dlg.open) return;
    importCandidate=data;
    result.innerHTML='<div class="note"><b>'+e(data.title)+'</b><br>'+data.turn+' ходов · '+data.canon.length+' записей · '+data.npcs.length+' NPC · '+data.archives.length+' исходных файлов</div>'+inputField('Название новой вселенной','title',data.title,180,true);
    $('import-submit').disabled=false;
  } catch(error) {
    if (token!==fileToken || !result.isConnected || !dlg.open) return;
    result.hidden=true;
    showError(error);
  }
}
async function commitImport(f,values) {
  if (!importCandidate) return;
  const title=String(values.get('title') ?? '').trim();
  const {world:saved}=await send('','POST',{id:importId,world:{...importCandidate,title}});
  dlg.close();
  activate(saved);
  announce('Сохранение импортировано в отдельную вселенную.');
}
function exportDialog() {
  const options=[...world.canon.map(f=>({id:'canon:'+f.id,label:f.title,priority:f.priority})),...world.npcs.map(n=>({id:'npcs:'+n.id,label:n.name,priority:n.priority || world.scene.present.includes(n.id)}))];
  modal('Экспорт для нового чата',
    '<p class="hint">Скопируйте пакет и вставьте его первым сообщением в новый чат. Для повторного импорта скачайте полный JSON.</p>'
    +(pending().length?'<p class="note">Экспорт включает текущие несохранённые правки.</p>':'')
    +'<div class="field-grid">'+selectField('Объём пакета','budget','6500',['3500','6500','12000'])+'<p class="hint" id="pack-stats"></p></div>'
    +(options.length?'<details><summary>Записи для пакета</summary><div class="check-list">'+options.map(o=>check(o.label+(o.priority?' · приоритет':''),'export-card',o.id,true)).join('')+'</div></details>':'')
    +'<label class="field"><span>Готовый текст</span><textarea class="export-text" rows="7" id="pack" readonly></textarea></label>'
    +'<div class="modal-actions">'+button('Полный JSON','download','download-full','start')+button('Скачать текст','download','download-pack')+button('Копировать','copy','copy-pack','primary')+'</div>');
  refreshPack();
}
function refreshPack() {
  const budget=Number(dlg.querySelector('[name=budget]').value);
  const include=new Set([...dlg.querySelectorAll('[name=export-card]:checked')].map(n=>n.value));
  const pack=makePack(world,{budget,include});
  packText=pack.text;
  $('pack').value=packText;
  $('pack-stats').textContent=packText.length.toLocaleString('ru')+' знаков · '+pack.included+' записей'+(pack.skipped?' · вне пакета '+pack.skipped:'')+(pack.shortened?' · сокращено '+pack.shortened:'')+(pack.sceneClipped?' · сцена сокращена':'');
}
function download(name,text,type) {
  const url=URL.createObjectURL(new Blob([text],{type}));
  const a=document.createElement('a');
  a.href=url;
  a.download=name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30_000);
}
function archiveDialog(id) {
  const archive=world.archives.find(a=>a.id===id);
  if (!archive) return;
  modal(archive.name,'<textarea class="archive-text" id="archive-text" rows="13" aria-label="Текст исходника" readonly></textarea><div class="modal-actions">'+button('Скачать файл','download','download-archive','', 'data-id="'+e(id)+'"')+'</div>');
  $('archive-text').value=archive.text;
}
async function copyPack() {
  try {
    await navigator.clipboard.writeText(packText);
    announce('Пакет скопирован.');
  } catch {
    $('pack').focus();
    $('pack').select();
    if (document.execCommand('copy')) announce('Пакет скопирован.');
    else announce('Текст выделен. Используйте команду копирования в браузере.',true);
  }
}

const actions={
  controls:controlsDialog,
  'switch-mode':b=>ownerClick({action:'mode',mode:b.dataset.mode}),
  'switch-lock':b=>ownerClick({action:'lock',locked:b.dataset.locked==='1'}),
  'show-draft':showDraft,
  'retry-draft':()=>ownerClick({action:'retry'}),
  'discard-draft':()=>ownerClick({action:'discard_draft'}),
  'repair-open':openRepair,
  'repair-apply':async()=>{ await controlRequest({...repairInput,action:'repair',apply:true}); await refreshOwnerChange(); await controlsDialog(); },
  'v6-backup':()=>downloadSnapshot(),
  'v621-backup':()=>downloadSnapshot('backup_v621'),
  'clock-preview':showClockReview,
  'clock-apply':async()=>{await controlRequest({...clockReview,action:'clock_repair',apply:true});await refreshOwnerChange();await controlsDialog();},
  'history-review':showHistoryReview,
  'history-apply':async()=>{await controlRequest({...historyReview,action:'history_annotate',apply:true});await refreshOwnerChange();await controlsDialog();},
  'copy-npc-id':async b=>{await navigator.clipboard.writeText(b.dataset.id); announce('ID персонажа скопирован.');},
  'judge-log':()=>showAudit('diagnostics','Решения судьи'),
  'private-log':()=>showAudit('private_history','Приватные события'),
  'control-log':()=>showAudit('journal','Журнал вмешательств'),
  'v5-backup':async()=>download('zhivoy-mir-v5-snapshot.json',JSON.stringify(await controlRequest({action:'backup'})),'application/json'),

  player:playerEditor,templates:()=>templateEditor(), 'template-open':b=>templateEditor(b.dataset.id),
  menu:()=>setMenu(!document.body.classList.contains('menu-open')), retry:start,
  nav:b=>choosePage(b.dataset.to),
  results:()=>{ query=$('search').value.trim(); if(query) choosePage('search'); },
  hit:b=>{ $('quick').hidden=true; if (b.dataset.section==='archives') archiveDialog(b.dataset.id); else recordEditor(b.dataset.section,b.dataset.id); },
  edit:b=>recordEditor(b.dataset.section,b.dataset.id),
  remove:b=>removeRecord(b.dataset.section,b.dataset.id),
  close:()=>{ if (!working) dlg.close(); },
  'set-turn':()=>setTurn($('turn').value),
  step:b=>setTurn(world.turn+Number(b.dataset.step)),
  save:saveDialog,
  new:()=>{ if (keepWorking()) createDialog(); },
  import:()=>{ if (keepWorking()) importDialog(); },
  export:exportDialog,
  archive:b=>archiveDialog(b.dataset.id),
  'download-full':async()=>download('zhivoy-mir-v'+world.revision+'.json',await backup(world),'application/json'),
  'download-pack':()=>download('zhivoy-mir-prodolzhenie.md',packText,'text/markdown;charset=utf-8'),
  'copy-pack':copyPack,
  'download-archive':b=>{ const a=world.archives.find(n=>n.id===b.dataset.id); if(a) download(a.name,a.text,'text/plain;charset=utf-8'); }
};
document.addEventListener('click',async event=>{
  if (!event.target.closest('.search-wrap')) $('quick').hidden=true;
  const b=event.target.closest('button[data-action]');
  if (!b || b.disabled || working || (!world && !['retry','menu'].includes(b.dataset.action))) return;
  try { await actions[b.dataset.action]?.(b); } catch(error) { showError(error); }
});
document.addEventListener('submit',async event=>{
  event.preventDefault();
  const f=event.target;
  if (f.id==='search-form') { actions.results(); return; }
  if (working) return;
  const handlers={'literary-profile':submitLiteraryProfile,controls:submitControl,repair:previewRepair,'history-turn':reviewHistoryNpc,save,new:newWorld,import:commitImport,edit:editRecord,player:savePlayerForm,'player-template':saveTemplateForm};
  const handler=handlers[f.dataset.form];
  if (!handler) return;
  if (f.dataset.form==='edit') { try {handler(f);} catch(error) {showError(error);} return; }
  const values=new FormData(f);
  working=true;
  const controls=[...f.querySelectorAll('button, input')].filter(el=>!el.disabled);
  controls.forEach(el=>el.disabled=true);
  try { await handler(f,values); } catch(error) {
    showError(error);
    if (error.status===409 && !$('conflict-actions')) {
      $('modal-error').insertAdjacentHTML('afterend','<div class="buttons" id="conflict-actions">'+button('Скачать мои правки','download','download-full')+'</div>');
    }
  } finally { working=false; controls.forEach(el=>el.disabled=false); }
});
document.addEventListener('change',async event=>{
  const el=event.target;
  if (el.id==='record-filter') { filter=el.value; render(); $('record-filter')?.focus(); }
  if (el.id==='import-file') await previewImport(el);
  if (el.name==='budget' || el.name==='export-card') refreshPack();
  if (el.id==='world-select') {
    const id=el.value;
    if (id===base.id) return;
    if (!keepWorking()) { el.value=base.id; return; }
    el.disabled=true;
    try { await openWorld(id); setMenu(false); } catch(error) { el.disabled=false; el.value=base.id; announce(error.message,true); }
  }
});
$('search').addEventListener('input',quick);
$('search').addEventListener('focus',quick);
document.addEventListener('keydown',event=>{
  if (event.key==='Enter' && event.target.id==='turn') { event.preventDefault(); setTurn(event.target.value); }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k' && !dlg.open) { event.preventDefault(); $('search').focus(); }
  if (event.key==='Escape' && !dlg.open) { $('quick').hidden=true; setMenu(false); }
});
dlg.addEventListener('cancel',event=>{ if(working) event.preventDefault(); });
window.addEventListener('beforeunload',event=>{ if(pending().length) { event.preventDefault(); event.returnValue=''; } });

start();
