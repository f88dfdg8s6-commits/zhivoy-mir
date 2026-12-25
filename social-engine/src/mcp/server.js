// Самостоятельный MCP-сервер Social Engine (JSON-RPC 2.0): HTTP (POST /mcp) и stdio.
// Роль определяется только токеном. Список инструментов зависит от роли: рассказчик
// не видит инструментов управления правилами и не может ими воспользоваться.
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {CAPS, TOOLS} from '../engine.js';
import {EngineError} from '../util.js';

export const SERVER_INFO = {name: 'social-engine', version: '0.1.0'};
export const INSTRUCTIONS = [
  'Social Engine рассчитывает социальные реакции NPC до повествования и хранит их на сервере.',
  'Ход: get_turn_context → submit_action (дословный текст игрока + акты с дословными цитатами) → submit_narration (каждая запечатанная реакция изображена; reaction_spans) с commit=true.',
  'Запечатанные реакции изменить нельзя. При отказе проверки исправьте текст или вызовите commit_turn с fallback=true.',
  'Что игрок сообщает или делает, передавайте в submit_action.facts: said — сказанное вслух, visible — заметное присутствующим, covert — скрытое; proposition в формальном виде, единые обозначения мест и времени; quote — дословно из текста.',
  'NPC сами замечают противоречия и расследуют. Не намекайте на их подозрения, пока get_turn_context не даст основания (encounter_briefs, намерения при встрече).',
  'Мысли персонажа — не реплики: невысказанное не оформляйте как said. При исправлении (revise_interpretation) передайте и acts, и facts целиком; facts: [] удаляет все факты.',
  'Художественный профиль: естественная взрослая речь допустима. Не удаляйте и не заменяйте реплики игрока из-за отдельных слов; смысл определяйте по контексту, характерам и обстоятельствам, в пределах правил своей модели.',
  '«Живой мир Lite» (profile=lite): в начале каждого чата вызовите get_game_brief и get_constitution — это та же игра, ничего не придумывайте заново. Конституция — полный авторский текст правил; уровень исполнения каждой статьи указан честно.',
  'Lite: каждый ответ начинайте строками presentation.heading и presentation.stamp из контекста; время двигайте только advance_time (поездки, сон, перемотка — одним вызовом, NPC за это время живут сами); «перепиши» — rewrite_narration; внеигровые сообщения не записывайте как ход.',
  'Lite: в submit_action обязательно duration_seconds — сколько игрового времени занимает этот ход (реплика — секунды, ожидание — минуты; 0 — мгновенно). Сервер прибавит его один раз при сохранении; не дублируйте его через advance_time. Строка оформления показывает время начала хода.',
  'Lite: у каждой просьбы свой ответ (reactions с role=answer): согласие на одну не делает согласия на другую. Исполненные действия NPC (уход, отход, прекращение обслуживания, попытка позвать на помощь) уже произошли: ушедший не говорит и не возвращается без нового события (set_scene.returns); помощь — только попытка, результат не досочиняйте. Помеченное optional неизменное бездействие свидетеля можно не повторять.',
  'Lite, скорость: после ответа submit_narration с committed=true контекст следующего хода уже лежит в next_context — не вызывайте get_turn_context повторно. Контекст компактный: память NPC — то, что персонаж помнит сейчас (times — сколько раз повторялось; забытые мелочи не показываются, их не воскрешайте), portrait — вкусы, опасения, привязанности. Полная карточка — get_character, полный контекст — detail=full; нужны редко.',
  'Lite: по умолчанию не добавляйте технический отчёт после хода. Никогда не сообщайте, что ход сохранён, без ответа сервера committed=true, и не изображайте вызовы инструментов, которых не было. Если сервер недоступен — так и скажите. Пункты llm_checklist без независимого контролёра остаются непроверенными.',
  'Lite: установленное в игре заносите в канон (record_canon с цитатой). Изменить канон может только владелец по распоряжению автора. Входящие обращения NPC (incoming_contacts) покажите естественно и отметьте mark_contact.',
  'Lite v3.4 (rules=lite-3.4): мысли и личные заметки игрока — в submit_action.unspoken (дословно): это не речь. Тихо сказанное — volume (whisper|quiet) с адресатом рядом; остальные слышат лишь случайно — решает сервер.',
  'Lite v3.4: reactions с role=initiative — то, что NPC сделали сами за время хода (подошли, высказали, рассказали, ушли); role=recap — что произошло, пока шло время. Это уже случилось: изобразите каждое, не отменяйте и не досочиняйте исход за игрока.',
  'Lite v3.4: may_tell — что NPC может рассказать, если зайдёт речь (своё знание, с основанием); это не значит, что он уже рассказал. Рассказанное в ходе отметьте в submit_narration.told (ref). Чужого знания NPC не приписывайте.',
  'Lite v3.5 (rules=lite-3.5), места: у каждой сцены place_id. Новое место опишите один раз через describe_place при первом посещении (стартовое — places при создании игры): ритм, кто бывает, что может случиться, с причинами; ответ PLACE_EXISTS — место уже есть, используйте его. Не описывайте место заново при возвращении. Изменение места (разбили, починили) — record_place_change с цитатой сохранённого хода. В контексте ambience: now — кто сейчас вокруг (можно упоминать по желанию), extras — те же люди с id (для introduce_character.from_extra), usual_busy — обычная загруженность места в этот час, а не кто рядом, state — состояние места (must_show — показать). reactions с role=background — заметные и критические события места: изобразите каждое; они происходят с местом, а не ради героя. Статиста в NPC переводит только introduce_character с from_extra (он остаётся в сцене). Дорога из сцены в сцену — set_scene.travel_minutes (это и есть advance_time для поездки: отдельно не перематывайте). После перемотки в строке оформления можно указать диапазон presentation.range_from – сейчас (формат — presentation.range_hint); время в описаниях раньше прошлого хода — только то, что было в журнале. Событие места прекратилось по ходу (собаку увезли) — record_place_change happening_suppressed (виды событий — list_places).',
  'Lite v3.5, рассказчику без доступа к коду: id персонажей — get_game_brief.cast; персонаж игрока тоже должен быть в set_scene.present. Оформление ответа (статья 25): всё, кроме реплик, — курсивом (*…*), каждая реплика — строкой «**Имя:**» и под ней «— текст»; реплики игрока — с «**Ты:**» или его именем; цитаты «>» и обычный текст без курсива не принимаются. Фрагмент reaction_spans — дословный кусок вашего текста, где NPC назван (имя или его часть) и показана его реакция. После отказа submit_narration ревизия меняется: берите revision из ответа сервера.',
  'Lite v3.5, поступки: нападение (толчок, плевок, нежеланное касание, удар) и публичное унижение при свидетелях сервер сам записывает в память пострадавшего и очевидцев (narration_requirements.deeds_recorded); дальше это расходится слухами по характерам NPC. Остальные заметные поступки игрока передавайте в facts с predicate did (а не придуманными глаголами вроде kicked): {subject, predicate:"did", value: что сделал, severity 0–5, concerns: [кого касается]}.',
  'Lite v3.5, глубина сцены: при нападении (A2/A3) и при сработавших намерениях NPC (предупредить своих, отомстить, потребовать объяснений — narration_requirements.depth) не отделывайтесь сухой отпиской на пару строк: раскройте физику происходящего, эмоциональное напряжение каждого, кто реагирует, и живые последствия сцены в окружении. Исход за игрока не досочиняйте.',
  'Lite v3.5, обещания NPC: будущие действия NPC («завтра всем расскажу», «прочитаю при всём дворе») — только если такое намерение есть в контексте (intentions у NPC) или в ответе submit_action; иначе NPC может лишь реагировать сейчас. Весточки NPC (incoming_contacts) — по их reason и знаниям этого NPC, без чужих сведений.',
  'Lite v3.6 (rules=lite-3.6; по умолчанию не включена), поступки: помощь, забота, спасение и защита — акты help/care/rescue/defend с outcome: attempted — попытка без известного исхода (по умолчанию), succeeded/partial/failed — только если исход показан в тексте, а не сказан словами («я тебя спас» исхода не подтверждает). Корысть, помощь против воли, риск, пострадавшие — circumstances с дословной цитатой. Поступок сервер сам записывает тем, кто его видел: в facts не дублируйте. Исход попытки подтвердите после сохранённого хода: record_outcome с цитатой повествования именно об этом деле (EVIDENCE_UNRELATED — фраза о другом; связь видна из контекста — поясните в link). Кто помог незаметно, NPC не знают: видно только сделанное. Обнаружили сделанное, не зная автора, — outcome discovered; автор станет известен, только если кто-то это увидел или об этом сказано вслух (facts). Благодарность не гарантирована и не обязательна: изображайте только то, что вернул сервер.',
  'Lite v3.6, обязательства: обещание (promise + поле promise: kind return|do|deliver, срок только если назван), просьба, намерение (state_intention) и предположение (state_assumption) — разные вещи. «Вернусь через полчаса» — обещание, даже если прозвучало между делом; отказ COMMITMENT_MISMATCH подскажет. Если цитата всё же значит другое (шутка, чужие слова) — interpretation_override.reason с настоящим обоснованием: оно пишется в журнал. Срок «через N» приблизителен, «в течение N», «не позже», «ровно» — точен. Одно обещание исполняется один раз. Сообщение считается переданным, только когда адресат его услышал (deliver_message ему самому; иначе DELIVERY_REQUIRED). Исполнение — действие (keep_promise с outcome, возвращение в сцену) или record_outcome, а не слово «сделал». Причина задержки — explain_delay, новый срок — reschedule_promise.',
  'Lite v3.6: вместо чисел отношений у NPC есть stance — как он держится; чисел не называйте и не угадывайте. incoming_contacts: attempted — пытался, но не дошло; delivered — игрок получил; answered — игрок ответил. Просьбу «передай» считайте переданной, только когда об этом сообщит сервер. Возраст NPC не додумывайте: если в каноне он не установлен, он неизвестен.',
  'Lite v3.6, чувства и близость: романтический интерес, влечение, доверие, привязанность и любовь — разное; ни одно не следует из другого, чисел вы не видите. Предложение игрока — propose_closeness (closeness.step: date|embrace|kiss|intimacy|relationship), ответ игрока на предложение NPC — answer_proposal (proposal_id, answer), отзыв — withdraw_consent. Решает сервер; за NPC не соглашайтесь и не предлагайте, за игрока не отвечайте: предложенное ждёт его ответа. Согласие — только на этот шаг и сейчас; отказ, сомнение и отзыв останавливают сразу; «я отказываюсь», «не знаю», чужие слова и условие согласием не размечайте (сервер откажет). Уговоры его не заменяют. Близость взрослых — за кадром, без подробностей; состоялась ли она, подтвердите record_outcome (closeness_id). romance_closed_for: возраст не установлен или участник несовершеннолетний — ветки нет, в тексте тоже. Возраст заносит только record_canon.adulthood с цитатой, где он прямо назван; ради этой ветки возраст не назначайте. Цитата — о том самом человеке: чужой возраст, план, внешность или цель сервер отклонит (ABOUT_SOMEONE_ELSE), слова персонажа фактом мира не запишет (CLAIM_NOT_FACT).',
  'Lite v3.6, чьё решение: за игрока не пишите решений, чувств, согласия, обещаний и поступков, которых нет в его сообщении; промолчал — реплики нет; его мысли NPC не слышат. Прощение, признание, поцелуй и близость со стороны NPC — только если их вернул сервер. submit_narration с таким текстом не сохранит ход: violations скажет, какая фраза лишняя, — уберите её, а не перефразируйте. advisories ход не останавливают: проверьте, не спасаете ли вы героя удобным совпадением. Проверка словесная и видит не всё; за остальное отвечаете вы.',
  'Lite v3.6, место и время: у NPC есть своё расписание, которого вы не видите. set_scene ставит в сцену только названных вами людей; кто здесь по своим делам, сервер добавит сам (also_present) — покажите их. NPC_ELSEWHERE — человека здесь быть не может: не переносите его и не объясняйте, где он. Комната, квартира, этаж внутри известного места — новый place_id и scene.place_parent, отдельного описания не нужно. Приходы и уходы NPC во время сцены сообщает сервер.',
  'Lite v3.6, «говорю здесь — ухожу — прихожу туда» одним сообщением игрока: submit_action.move — quote (дословно, где уходит; всё до конца quote происходит здесь), scene, travel_minutes, acts и duration_seconds для остального. Сначала опишите только первую часть: место и время ещё прежние. Ответ на её сохранение (move) скажет, дошёл ли: arrived — дальше continuation, следующий ход, который тоже надо описать и сохранить; interrupted — игрок остался, остальное не случилось, спросите игрока. not_performed — чего не произошло, потому что человека там нет.',
  'Lite v3.6, упомянуто — не значит случилось: акт записывайте, только если действие в тексте совершено, — «я не бью», «хочу ударить», «чуть не ударил», чужие слова и мысли ударом не являются (ACTION_NOT_STATED). Один удар в тексте — один акт (ACTION_REPEATED), и ни одного явного удара не пропускайте (ACTION_MISSING); кого и чем — по словам игрока (ACTION_TARGET_MISMATCH, ACTION_KIND_MISMATCH). move — только если игрок сказал, что идёт, и туда, куда сказал (MOVE_NOT_STATED). После отказа ничего не рассчитано и время не прошло: исправьте разбор. ACTION_UNCLEAR — сервер понял ход не весь или это первый в сцене удар с тяжёлым исходом: не угадывайте и сами не отвечайте. Покажите игроку details.confirm.question дословно, дождитесь ответа и повторите тот же submit_action, добавив confirm: {id, reply}, где reply — его ответ слово в слово. На «нет» уберите спорный акт; уточнение — новый ход. То же — если рядом с обещанием, согласием, признанием или уходом сказано «шучу», «это цитата», «только в мыслях». Число ударов назначает сервер. Если это заведомо не насилие («бью Нину в шахматах»), передайте figurative: [{quote, reason}]. Удар рассказчик обоснованием не создаёт. narration_requirements.outcome.list[].line — готовая строка исхода: вставьте её отдельным абзацем; гибель на экране, во сне или в чужом рассказе исхода не показывает (outcome_hidden). Последним абзацем исход допишет сам сервер: покажите игроку final_text из ответа дословно. После исхода о погибшем — только что он лежит; ни вопроса, ни сомнения, ни новых его действий (outcome_doubted, outcome_undone); о прошлом — «минуту назад она смеялась»; других людей называйте по именам.',
  'Lite v3.6, планы и внешность: record_plan — где NPC будет или обычно бывает, если это прямо прозвучало в повествовании об этом человеке: срок — названный, один уход — одна запись (ALREADY_RECORDED), уже закончившееся не записывается (EVENT_PAST). record_appearance — изменилось то, что видно (переоделся, рана, спрятал вещь). У персонажа appearance — только видимое; цена, происхождение вещи, содержимое карманов и намерения видимыми не бывают. impressions — кто и что заметил и показал это; чего там нет, того NPC вслух не отмечает. Неизвестный возраст закрывает только романтику и близость: дружба, помощь, симпатия и приглашения в гости — как у всех.',
  'Новое РП («хочу создать новое РП»): сначала согласуйте с игроком персонажа, NPC (биография, характер, цели, отношения, кто что знает), дату и время, жанр, место и начальную сцену; ничего важного не досочиняйте молча. Затем один вызов import_universe с новым universe_id (латиница, без пробелов) и operation_id; при повторе отправляйте тот же operation_id. Если ответ TITLE_EXISTS или UNIVERSE_EXISTS — прежняя игра цела: предложите продолжить её или другое название. После создания — get_game_brief и первый ход.',
  'Продолжить игру в новом чате: list_universes (название, жанр, игровая дата, число ходов) → игрок выбирает → get_game_brief → get_turn_context. Вселенные независимы: персонажей, знания, отношения и события из одной в другую не переносите; новая игра с теми же персонажами — только по явному решению игрока и как новый импорт.',
  'Новый NPC по ходу игры: introduce_character (новый id, полная личность), затем set_scene. Существующих персонажей так не меняют; знаний о прошлом мира новому NPC не давайте — он узнаёт всё в игре.',
  'Ограничение: сервер контролирует только сохранение состояния. Он не может помешать клиенту (например, обычному ChatGPT) показать пользователю текст, не прошедший проверку. Гарантированная публикация только проверенного текста возможна лишь через внешний строгий шлюз.'
].join('\n');
/**
 * Текст ответа инструмента. Клиенты вроде ChatGPT передают модели и content, и structuredContent,
 * поэтому полная копия JSON в content удваивает объём каждого хода. По умолчанию: короткий результат
 * целиком, длинный — краткая сводка со ссылкой на structuredContent. SOCIAL_MCP_CONTENT=full — прежнее поведение
 * (для клиентов, не читающих structuredContent).
 */
export const CONTENT_INLINE_MAX = 1200;
export function contentText(name, result, mode = process.env.SOCIAL_MCP_CONTENT) {
  const json = JSON.stringify(result);
  if (mode === 'full' || json.length <= CONTENT_INLINE_MAX) return json;
  const pick = ['universe_id', 'turn_id', 'revision', 'committed', 'passed', 'status', 'game_time'].filter(k => result?.[k] !== undefined)
    .map(k => `${k}=${typeof result[k] === 'object' ? JSON.stringify(result[k].iso ?? result[k]) : result[k]}`);
  const v = Array.isArray(result?.violations) ? [`violations=${result.violations.length}`] : [];
  return `${name}: ${[...pick, ...v].join(', ')}. Полные данные — в structuredContent (поля: ${Object.keys(result ?? {}).join(', ')}).`;
}
function toolsFor(principal) {
  return TOOLS.filter(t => CAPS[principal.role]?.includes(t.cap)).map(t => ({
    name: t.name, description: t.description, inputSchema: t.schema,
    annotations: {readOnlyHint: !t.write, idempotentHint: true, destructiveHint: false, openWorldHint: false}
  }));
}

export function handleRpc(engine, principal, msg) {
  const reply = result => ({jsonrpc: '2.0', id: msg.id, result});
  const error = (code, message, data) => ({jsonrpc: '2.0', id: msg.id ?? null, error: {code, message, ...(data ? {data} : {})}});
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid Request');
  if (msg.id === undefined) return null; // уведомление
  switch (msg.method) {
    case 'initialize':
      return reply({protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: {tools: {listChanged: false}},
        serverInfo: SERVER_INFO, instructions: INSTRUCTIONS});
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({tools: toolsFor(principal)});
    case 'tools/call': {
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      try {
        const result = engine.call(principal, name, args);
        return reply({content: [{type: 'text', text: contentText(name, result)}], structuredContent: result, isError: false});
      } catch (e) {
        const err = e instanceof EngineError ? e.toJSON()
          : {code: 'INTERNAL', message: 'Внутренняя техническая ошибка.', technical: true, retryable: true, counts_against_player: false};
        return reply({content: [{type: 'text', text: JSON.stringify({error: err})}], structuredContent: {error: err}, isError: true});
      }
    }
    default:
      return error(-32601, 'Method not found');
  }
}

function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createHttpServer(engine, {gateway} = {}) {
  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return send(200, {ok: true, ...SERVER_INFO});
      const pathToken = url.pathname.match(/^\/mcp\/t\/([A-Za-z0-9_-]{20,})$/)?.[1];
      const bearer = (req.headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1];
      const token = bearer ?? pathToken;
      if (req.method !== 'POST') return send(405, {error: 'method not allowed'});
      let principal;
      try { principal = engine.authenticate(token); } catch { return send(401, {error: 'unauthenticated'}); }
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return send(400, {jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Parse error'}}); }
      if (url.pathname === '/mcp' || pathToken) {
        if (Array.isArray(body)) return send(200, body.map(m => handleRpc(engine, principal, m)).filter(Boolean));
        const out = handleRpc(engine, principal, body);
        if (!out) { res.writeHead(202); return res.end(); }
        return send(200, out);
      }
      if (url.pathname === '/gateway/turn' && gateway) {
        if (principal.role !== 'player') return send(403, {error: 'только игрок отправляет ход через шлюз'});
        const result = await gateway.playerTurn({principal, ...body});
        return send(200, result);
      }
      return send(404, {error: 'not found'});
    } catch (e) {
      return send(500, {error: {code: 'INTERNAL', technical: true, counts_against_player: false, message: 'Внутренняя техническая ошибка.'}});
    }
  });
}

export function runStdio(engine, token, {input = process.stdin, output = process.stdout} = {}) {
  const principal = engine.authenticate(token);
  const rl = createInterface({input});
  rl.on('line', line => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { output.write(JSON.stringify({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Parse error'}}) + '\n'); return; }
    const out = handleRpc(engine, principal, msg);
    if (out) output.write(JSON.stringify(out) + '\n');
  });
  return rl;
}
