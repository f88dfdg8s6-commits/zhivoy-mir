import {readContinuityWorld,realContinuity} from './continuity.js';
import {continuityOwnerAction,continuityOwner} from './continuity-owner.js';
import {authorPatch,controlAudit,controlOperation,controlView} from './controls.js';
import {playerOperation} from './player.js';
import {validateWorld,createWorld,demoWorld,diffWorld,timestamp,bytes,MAX_BYTES} from '../web/model.js';

const json = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error = (message,status) => json({error:message},status);
const item = world=>({id:world.id,title:world.title,turn:world.turn});
export const stored = row=>({...JSON.parse(row.payload),revision:row.revision,updatedAt:row.updated_at});

export function nextVersion(previous,next,note,extraChanges=[]) {
  const changes = [...diffWorld(previous,next),...extraChanges];
  if (!changes.length) return null;
  const revision = previous.revision+1;
  const at = timestamp();
  const history = [...previous.history,{revision,at,note,changes}].slice(-36);
  while (history.length > 1 && bytes(JSON.stringify(history)) > 125_000) history.shift();
  if (bytes(JSON.stringify(history)) > 350_000) throw Error('В этом сохранении слишком много правок для журнала. Сохраните их несколькими шагами.');
  return {...next,history,revision,updatedAt:at};
}

export async function api(request,{DB},path) {
  const owner = request.headers.get('oai-authenticated-user-id');
  if (!owner) return error('Войдите в ChatGPT, чтобы открыть свой архив.',401);
  if (!DB) return error('Хранилище вселенных недоступно.',503);
  const allowed = request.method === 'GET' || request.method === 'POST' || request.method === 'PUT';
  if (!allowed) return error('Этот способ запроса недоступен.',405);
  let input;
  if (request.method !== 'GET') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== new URL(request.url).origin) return error('Откройте редактор на его собственной странице.',403);
    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return error('Нужен формат JSON.',415);
    if (Number(request.headers.get('Content-Length')) > MAX_BYTES+1000) return error('Слишком большой запрос.',413);
    const reader = request.body?.getReader();
    if (!reader) return error('Тело запроса отсутствует.',400);
    const decoder = new TextDecoder('utf-8');
    let size = 0, text = '';
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES+1000) {
        await reader.cancel();
        return error('Слишком большой запрос.',413);
      }
      text += decoder.decode(value,{stream:true});
    }
    try { input = JSON.parse(text+decoder.decode()); } catch { return error('Не удалось прочитать запрос.',400); }
  }
  if (path === '/api/worlds/manage/controls') {
    if (request.method !== 'POST') return error('Этот способ запроса недоступен.',405);
    if (request.headers.get('Origin')!==new URL(request.url).origin) return error('Управление режимом подтверждается на сайте.',403);
    try { return json(await (continuityOwnerAction(input?.action)?continuityOwner(DB,owner,input):controlOperation(DB,owner,input))); }
    catch (err) { if (!/^[\p{Script=Cyrillic}]/u.test(err.message)) throw err; return error(err.message,400); }
  }
  if (path === '/api/worlds/manage/player') {
    if (request.method !== 'POST') return error('Этот способ запроса недоступен.',405);
    try { return json(await playerOperation(DB,owner,input??{})); }
    catch (err) { if (!/^[\p{Script=Cyrillic}]/u.test(err.message)) throw err; return error(err.message,err.status??400); }
  }
  const find = id=>DB.prepare('SELECT * FROM universes WHERE owner = ? AND id = ?').bind(owner,id).first();
  const add = async (world,source) => {
    const at = timestamp();
    const data = {...world,history:[{revision:1,at,note:source,changes:[]}]};
    await DB.prepare('INSERT OR IGNORE INTO universes (owner,id,title,revision,payload,updated_at) VALUES (?,?,?,?,?,?)')
      .bind(owner,world.id,world.title,1,JSON.stringify(data),at).run();
    return stored(await find(world.id));
  };
  if (path === '/api/worlds' && request.method === 'GET') {
    const list = async()=> (await DB.prepare('SELECT id,title,revision,updated_at FROM universes WHERE owner = ? ORDER BY updated_at DESC, id').bind(owner).all()).results;
    let worlds = await list();
    if (!worlds.length) {
      await add({...demoWorld(),id:'demo'},'Демо-вселенная создана');
      worlds = await list();
    }
    return json({worlds});
  }
  if (path === '/api/worlds' && request.method === 'POST') {
    let world;
    try {
      world = validateWorld(input?.world ? {...input.world,id:input.id} : {...createWorld(input?.title),id:input?.id});
    } catch(e) { return error(e.message,400); }
    const density=input?.density??'normal',romance=input?.romance??'opposite_sex';
    if (!['quiet','normal','active'].includes(density)||!['opposite_sex','author_defined'].includes(romance)) return error('Проверьте настройки новой вселенной.',400);
    const data = await add(world,input?.world ? 'Сохранение импортировано' : 'Вселенная создана');
    if (density!=='normal'||romance!=='opposite_sex') await DB.prepare('INSERT OR IGNORE INTO world_controls(owner,world_id,mode,density,romance) VALUES (?,?,?,?,?)').bind(owner,data.id,'survival',density,romance).run();
    return json({world:data,summary:item(data)},201);
  }
  const route = path.match(/^\/api\/worlds\/([\w-]+)$/);
  if (!route) return error('Страница не найдена.',404);
  const id = route[1];
  const row = request.method==='GET'?await realContinuity(DB,owner,await readContinuityWorld(DB,owner,id)):await find(id);
  if (!row) return error('Вселенная не найдена.',404);
  const previous = stored(row);
  if (request.method === 'GET') return json({world:previous});
  if (request.method !== 'PUT') return error('Этот способ запроса недоступен.',405);
  if (input?.revision !== previous.revision) return error('В другой вкладке или на другом устройстве уже появилось новое сохранение. Можно сначала скачать копию своих правок.',409);
  let next;
  try { next = validateWorld({...input.world,id}); } catch(e) { return error(e.message,400); }
  const control=controlView(await DB.prepare('SELECT * FROM world_controls WHERE owner=? AND world_id=?').bind(owner,id).first());
  try { authorPatch(previous,next,control.mode,input.note); } catch(e) { return error(e.message,403); }
  if (next.scene.time!==previous.scene.time) delete next.scene.clock_origin;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0,240) : '';
  let saved;
  try { saved = nextVersion(previous,next,note); } catch(e) { return error(e.message,413); }
  if (!saved) return json({world:previous});
  const {revision,updatedAt:at,...payload} = saved;
  const update = DB.prepare('UPDATE universes SET title=?, revision=?, payload=?, updated_at=? WHERE owner=? AND id=? AND revision=?')
    .bind(next.title,revision,JSON.stringify(payload),at,owner,id,previous.revision);
  const audit=controlAudit(DB,owner,previous,revision,control.mode,note,JSON.stringify(payload.history.at(-1).changes),at);
  const [,result]=await DB.batch([audit,update]);
  if (!result.meta.changes) return error('Появилось более новое сохранение. Скачайте копию правок или откройте свежую версию.',409);
  return json({world:saved});
}
