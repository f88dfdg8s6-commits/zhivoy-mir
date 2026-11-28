import {cleanIdentity,cleanPlayer,identityFields} from '../web/life.js';
import {stored,nextVersion} from './api.js';

const lookupTemplate=(db,owner,id)=>db.prepare('SELECT id,revision,payload FROM player_templates WHERE owner=? AND id=?').bind(owner,id).first();
const templateView=row=>({id:row.id,revision:row.revision,...JSON.parse(row.payload)});
const profileId=(v)=>typeof v==='string'&&/^[\p{L}\p{N}_.:-]{1,100}$/u.test(v)?v:null;
const playerConflict=()=>Object.assign(Error('Версия изменилась. Откройте актуальную карточку.'),{status:409});

export async function playerOperation(db,owner,args) {
  const {action,world_id,template_id,expected_revision}=args;
  if (action==='list') {
    const {results}=await db.prepare('SELECT id, revision, json_extract(payload,\'$.label\') AS label FROM player_templates WHERE owner=? ORDER BY id LIMIT 100').bind(owner).all();
    return {templates:results};
  }
  if (action==='save_template') {
    if (!profileId(template_id)||typeof args.label!=='string'||!args.label.trim()||args.label.length>160) throw Error('Укажите ID и название шаблона.');
    const payload={label:args.label.trim(),identity:cleanIdentity(args.identity??{})};
    const query=expected_revision===0
      ? db.prepare('INSERT OR IGNORE INTO player_templates (owner,id,revision,payload) VALUES (?,?,1,?)').bind(owner,template_id,JSON.stringify(payload))
      : db.prepare('UPDATE player_templates SET revision=revision+1,payload=? WHERE owner=? AND id=? AND revision=?').bind(JSON.stringify(payload),owner,template_id,expected_revision);
    if (!(await query.run()).meta.changes) throw playerConflict();
    return {template:{id:template_id,revision:expected_revision+1,...payload}};
  }
  if (action==='get_template') {
    const row=await lookupTemplate(db,owner,template_id);
    if (!row) throw Error('Шаблон не найден.');
    return {template:templateView(row)};
  }
  if (!profileId(world_id)) throw Error('Укажите ID вселенной.');
  const row=await db.prepare('SELECT * FROM universes WHERE owner=? AND id=?').bind(owner,world_id).first();
  if (!row) throw Error('Вселенная не найдена.');
  const world=stored(row);
  if (action==='get') {
    const identity=world.player?.identity??{};
    const unknown_fields=identityFields.filter(key=>!Object.hasOwn(identity,key)||identity[key]==='');
    return {player:world.player??null,revision:world.revision,state:world.simulation?.player??null,unknown_fields};
  }
  if (action!=='save') throw Error('Действие с карточкой не поддерживается.');
  if (world.revision!==expected_revision) throw playerConflict();
  const previous=world.player;
  if (previous) {
    const controls=await db.prepare('SELECT mode FROM world_controls WHERE owner=? AND world_id=?').bind(owner,world.id).first();
    if ((controls?.mode??'survival')==='survival') throw Error('Изменение сохранённой карточки в выживании требует режима редактора на сайте.');
  }
  let identity={...previous?.identity};
  let template=previous?.template_id;
  if (template_id!==undefined && template_id!==template) {
    if (!profileId(template_id)) throw Error('Некорректный ID шаблона.');
    const selected=await lookupTemplate(db,owner,template_id);
    if (!selected) throw Error('Шаблон не найден.');
    const snapshot=templateView(selected);
    identity=snapshot.identity;
    template=snapshot.id;
  }
  if (args.identity!==undefined) identity={...identity,...cleanIdentity(args.identity)};
  const player=cleanPlayer({description:args.description??previous?.description??'',identity,template_id:template});
  if (!player.description.trim()&&!Object.keys(player.identity).length&&!template) throw Error('Добавьте описание или выберите шаблон.');
  const saved=nextVersion(world,{...world,player},'Карточка игрока');
  if (!saved) return {player,revision:world.revision,state:world.simulation?.player??null};
  const {revision,updatedAt,...payload}=saved;
  const result=await db.prepare('UPDATE universes SET revision=?,updated_at=?,payload=? WHERE owner=? AND id=? AND revision=?')
    .bind(revision,updatedAt,JSON.stringify(payload),owner,world_id,expected_revision).run();
  if (!result.meta.changes) throw playerConflict();
  return {player,revision,state:world.simulation?.player??null};
}
