// Создание отдельной тестовой вселенной lite-3.5 токеном рассказчика шлюза — тем же путём, каким игра создаётся из чата:
// вселенная сразу видна этому токену во всех чатах. Существующие вселенные не затрагиваются: занятые id и название
// отклоняются (UNIVERSE_EXISTS / TITLE_EXISTS). Повторный запуск безопасен: тот же operation_id → replayed.
// Запуск: node create-test-universe.mjs [файл]   (SE_NARRATOR_TOKEN, необязательно SE_URL)
import {readFileSync} from 'node:fs';
import {tool} from './mcp-call.mjs';
const file = process.argv[2] ?? new URL('../test-universe/dvor-krepost-test-35.json', import.meta.url);
const sc = JSON.parse(readFileSync(file, 'utf8'));
if (sc.universe.rules !== 'lite-3.5' || sc.universe.mode !== 'standard') { console.error('Ожидались rules=lite-3.5 и mode=standard.'); process.exit(1); }
const r = await tool('import_universe', {operation_id: `create-${sc.universe.universe_id}`, ...sc});
console.log('import_universe:', JSON.stringify(r));
const brief = await tool('get_game_brief', {universe_id: sc.universe.universe_id});
console.log('get_game_brief: режим', brief.mode, '| профиль', brief.profile, '| персонажи:', (brief.cast ?? []).map(c => c.name).join(', '));
const places = await tool('list_places', {universe_id: sc.universe.universe_id});
console.log('list_places:', (places.places ?? []).map(p => `${p.id} — ${p.title}`).join('; '));
