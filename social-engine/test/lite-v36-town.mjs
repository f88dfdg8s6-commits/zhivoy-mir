// v3.6, группы E+F: общий город тестов и симуляций — дома с квартирами, работы, места, где бывают. Расписание — у каждого своё.
import {op, rev} from './helpers.mjs';
import {liteScenario} from './lite-helpers.mjs';

const P = (id, title, kind, extra = {}) => ({id, title, kind, noise_base: 0.2, rhythm: [{when: '00:00-24:00', busy: 0.1}], figures: [], happenings: [], ...extra});
const flat = (id, title, parent, ...who) => P(id, title, 'квартира', {parent, associated_npcs: who.map(w => (typeof w === 'string' ? {id: w, role: 'lives'} : {role: 'lives', ...w}))});
const WEEK = [1, 2, 3, 4, 5];
const works = (id, when, days = WEEK) => ({id, role: 'works', when: [when], days, activity: 'работает'});
const goes = (id, when, days) => ({id, role: 'frequents', when: [when], ...(days ? {days} : {})});
export const TOWN = () => [
  P('house1', 'Дом на Садовой', 'жилой дом', {links: [{to: 'yard', minutes: 1}, {to: 'house2', minutes: 10}, {to: 'bar', minutes: 8}, {to: 'market', minutes: 12}, {to: 'port', minutes: 25}, {to: 'school', minutes: 10}, {to: 'hospital', minutes: 20}, {to: 'hotel', minutes: 15}]}),
  P('house2', 'Дом у порта', 'жилой дом', {links: [{to: 'port', minutes: 5}, {to: 'bar', minutes: 7}, {to: 'market', minutes: 15}]}),
  P('stairs1', 'Подъезд', 'подъезд', {parent: 'house1'}), P('stairs2', 'Подъезд', 'подъезд', {parent: 'house2'}),
  flat('flat_nina', 'Квартира Нины', 'stairs1', 'nina'), flat('flat_vera', 'Квартира Веры', 'stairs1', 'vera'), flat('flat_zoya', 'Квартира Зои', 'stairs1', 'zoya'), flat('flat_lera', 'Квартира Леры', 'stairs1', 'lera'),
  flat('flat_alla', 'Квартира Аллы', 'stairs2', 'alla'), flat('flat_gleb', 'Квартира Глеба', 'stairs2', {id: 'gleb', rest: '02:00-10:00'}), flat('flat_timur', 'Квартира Тимура', 'stairs2', 'timur'),
  flat('flat_stas', 'Квартира Стаса', 'stairs2', 'stas'), flat('flat_pavel', 'Квартира Павла', 'stairs2', {id: 'pavel', rest: '20:30-04:30'}), flat('flat_kirill', 'Квартира Кирилла', 'stairs2', 'kirill'),
  P('room', 'Комната игрока', 'съёмная комната', {parent: 'stairs1'}),
  P('yard', 'Двор', 'двор жилого дома', {associated_npcs: [goes('nina', '16:30-17:30'), goes('zoya', '18:30-20:00'), goes('lera', '16:00-17:00')]}),
  P('school', 'Школа', 'школа', {associated_npcs: [works('nina', '08:00-15:00')]}),
  P('hospital', 'Больница', 'больница', {associated_npcs: [works('alla', '08:00-17:00')]}),
  P('hotel', 'Гостиница', 'гостиница', {associated_npcs: [works('vera', '09:00-18:00'), works('kirill', '10:00-15:00', [1, 3, 5])]}),
  P('market', 'Рынок', 'рынок', {associated_npcs: [works('zoya', '08:00-17:00', [2, 3, 4, 5, 6, 7]), goes('vera', '10:00-12:00', [6]), goes('nina', '10:30-12:00', [6]), goes('stas', '11:00-12:00', [6])]}),
  P('port', 'Порт', 'порт', {associated_npcs: [works('timur', '08:00-17:00'), works('pavel', '05:00-13:00', [1, 2, 3, 4, 5, 6]), works('stas', '09:00-18:00'), works('kirill', '08:00-17:00', [2, 4])]}),
  P('bar', 'Бар «Якорь»', 'бар', {associated_npcs: [works('gleb', '16:00-01:00', [2, 3, 4, 5, 6]), goes('timur', '19:00-22:00', [5, 6]), goes('lera', '20:00-23:30', [5, 6]), goes('alla', '19:00-21:00', [5]), goes('kirill', '19:00-21:30', [3, 6])]})
];
/** Город: patch — правка карточек; places — правка мест; start — начало (среда, 08:00 по умолчанию). */
export function town(ctx, id, {patch = {}, start = '2026-12-02T08:00', places = x => x, rules = 'lite-3.6'} = {}) {
  const sc = liteScenario(), chars = sc.characters;
  for (const [cid, f] of Object.entries(patch)) f(chars.find(c => c.id === cid));
  ctx.owner('import_universe', {operation_id: op(), universe: {...sc.universe, universe_id: id, title: `Город ${id}`, rules, calendar: {start}}, characters: chars, places: places(TOWN())});
  return id;
}
export function go(ctx, u, place_id, present = [], {travel, publicness = 'public', id = `${place_id}-${op()}`, noise = 0.2, ...extra} = {}) {
  return ctx.narrator('set_scene', {operation_id: op(), universe_id: u, expected_revision: rev(ctx, u), ...(travel ? {travel_minutes: travel} : {}),
    scene: {id, title: place_id, publicness, noise, location: place_id, place_id, present: [{id: 'player', distance: 'near'}, ...present.map(p => (typeof p === 'string' ? {id: p, distance: 'near'} : p))], ...extra}});
}
