// v3.6, группа C: флирт, предложения близости, согласие, пары — в ходе, в сцене и между ходами.
//
// Запись о шаге (state.closeness) — минимальная: кто, кому, какой шаг, чем кончилось, когда. Подробностей движок не хранит и
// не спрашивает. Согласие — статус одной записи: на другой шаг, на другой раз и на другого человека оно не переносится.
//   proposed → accepted | declined | unsure | lapsed;  accepted → happened | withdrawn | cancelled
// Отзыв возможен, пока шаг не состоялся; состоявшееся не даёт права на следующее. За игрока движок не отвечает никогда.
// Основания решений (why, wish, чувства) — только в diagnostics и событиях: рассказчик их не получает.
import {ACTS} from '../model/acts.js';
import {adulthood} from '../model/character.js';
import {addDelta, isAlive, isNpc, pairHistory, relation} from '../social/state.js';
import {Mind} from '../cognition/mind.js';
import {clamp, fail, hashOf, normalizeText, round, seededRandom} from '../util.js';
import {consentContradiction, spokenContradiction} from './meaning.js';
import {absMs} from './rules.js';
import {whereabouts} from './whereabouts.js';
import {COMPANY, agrees, impression, invites} from './company.js';
import {trace} from './trace.js';
import {knowsFate} from './peril.js';
import {GOOD_TALK, agreementOf, closed, cooling, decide, feelings, fidelity, flirtLabel, flirtOutcome, heartKey, lastRefusal, milestones, ownWish, partnerOf, pull, quality, seenCount} from './hearts.js';

const PERIOD_MS = 8 * 3_600_000;
/** Свиданию нужно хотя бы два общих часа из восьми. */
const DATE_SHARE = 0.25;
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
export const CLOSENESS_ACTS = Object.freeze(new Set(['propose_closeness', 'answer_proposal', 'withdraw_consent', 'break_up']));
/** Акты, чьё влияние в 3.6 зависит от того, кто и кому: считаются здесь, а не таблицей ACTS. */
export const HEART_ACTS = Object.freeze(new Set(['flirt', 'compliment', 'gift', 'confess_feelings', ...CLOSENESS_ACTS]));
export const STEP_TEXT = Object.freeze({date: 'провести время вдвоём', embrace: 'объятие', kiss: 'поцелуй', intimacy: 'близость', relationship: 'быть вместе'});
const OPEN = new Set(['proposed', 'accepted']);
/** Объятие и поцелуй по согласию происходят сразу; «быть вместе» — договорённость; свидание и близость — позже, их подтверждает ход. */
const AT_ONCE = new Set(['embrace', 'kiss', 'relationship']);
export const OFFER_LABEL = {date: 'зовёт игрока провести время вдвоём', embrace: 'тянется обнять игрока и ждёт ответа', kiss: 'тянется поцеловать игрока и ждёт ответа', intimacy: 'предлагает игроку близость и ждёт ответа',
  relationship: 'признаётся игроку в чувствах и предлагает быть вместе', flirt: 'заигрывает с игроком'};

const INTIMATE = /(поцелу|целова|переспа|заняться любовью|в постель|обними меня|обнимемся)/;
/** Структурные расхождения разбора: интимное предложение под видом просьбы, «согласие» без согласия, признание, которого вслух не было. */
export function closenessProblems(a, text = a.quote) {
  const q = normalizeText(a.quote).toLowerCase(), out = [];
  if (['request', 'ask_personal'].includes(a.kind) && INTIMATE.test(q)) out.push({detected: 'closeness', message: 'предложение близости — не бытовая просьба: передайте propose_closeness с closeness.step'});
  const no = a.kind === 'answer_proposal' && a.closeness?.answer === 'accept' ? consentContradiction(text, a.quote) : null;
  if (no) out.push({detected: 'no_consent', firm: true, message: `это не согласие (${no}): closeness.answer не может быть accept. Молчание, сомнение и условие согласием не считаются`});
  const unsaid = ['propose_closeness', 'confess_feelings', 'flirt', 'break_up'].includes(a.kind) ? spokenContradiction(text, a.quote) : null;
  if (unsaid) out.push({detected: 'not_said', message: `вслух этого не было (${unsaid})`});
  return out;
}
const openOf = (state, a, b) => (state.closeness ?? []).filter(c => OPEN.has(c.status) && [c.from, c.to].includes(a) && [c.from, c.to].includes(b));

/** Полнота и допустимость актов близости. Закрытая ветка (возраст, недееспособность) не рассчитывается вовсе. */
export function validateCloseness(state, actorId, acts) {
  const bad = m => fail('INVALID_INPUT', m);
  for (const a of acts) {
    const c = a.closeness;
    if (c && !CLOSENESS_ACTS.has(a.kind)) bad(`closeness не относится к акту ${a.kind}.`);
    if (!CLOSENESS_ACTS.has(a.kind)) continue;
    const actor = state.characters[actorId], target = state.characters[a.target];
    if (actor.kind !== 'player') bad(`Акт ${a.kind}: о близости и парах NPC решают сами (движок), рассказчик за них не предлагает и не соглашается.`);
    if (!isNpc(target)) bad(`Акт ${a.kind} обращён к NPC.`);
    if (a.kind === 'break_up') { if (partnerOf(state, actorId)?.id !== a.target) bad('break_up — только для действующей пары.'); continue; }
    if (a.kind === 'withdraw_consent') { if (c?.proposal_id && !(state.closeness ?? []).some(x => x.id === c.proposal_id && [x.from, x.to].includes(actorId) && [x.from, x.to].includes(a.target))) bad(`Предложения ${c.proposal_id} между этими людьми нет: чтобы отозвать всё, передайте withdraw_consent без closeness.`); continue; } // «стоп» принимается всегда
    const p = a.kind === 'answer_proposal' ? (state.closeness ?? []).find(x => x.id === c?.proposal_id) : null;
    if (a.kind === 'answer_proposal') {
      if (!c?.answer || !c.proposal_id) bad('answer_proposal: нужны closeness.proposal_id и closeness.answer (accept, decline, unsure).');
      if (!p || p.status !== 'proposed' || p.to !== actorId || p.from !== a.target) bad(`Предложение ${c.proposal_id} не ждёт ответа этого персонажа.`);
      if (['embrace', 'kiss', 'intimacy'].includes(p.step) && p.scene_seq !== state.clock.scene_seq) bad('Предложение относилось к прошлой сцене: согласие должно быть актуальным.');
      if (c.answer !== 'accept') continue; // отказаться можно всегда
    } else if (!c?.step) bad('propose_closeness: нужен closeness.step (date, embrace, kiss, intimacy, relationship).');
    const why = closed(actor, target);
    if (why === 'age') fail('AGE_UNCONFIRMED', `Возраст не установлен: ${[actor, target].filter(x => adulthood(x) === 'unknown').map(x => x.name).join(', ')}. Романтическая и интимная ветка закрыта, пока совершеннолетие обоих не установлено в карточке или каноне (record_canon.adulthood). Не додумывайте возраст. Обычное общение, дружбу и симпатию это не ограничивает.`);
    if (why === 'minor') fail('INTIMACY_CLOSED', 'Участник несовершеннолетний: эта ветка закрыта. Не развивайте её и в повествовании.');
    if (why || c.unable) fail('CANNOT_CONSENT', 'Участник не в состоянии свободно решать (сон, опьянение, беспамятство): согласия быть не может, предложение не рассчитывается.');
  }
}

/** Отказ запоминает, сколько независимых событий было к этому моменту: новый контекст — только то, что случится позже. */
const refusalMark = (state, refuser, other) => ({mark: milestones(state, refuser, other), mark_from: milestones(state, other, refuser)});
const coupleBond = (state, a, b, extra) => ({kind: 'couple', a: a < b ? a : b, b: a < b ? b : a, status: 'active', agreement: agreementOf(state.characters[a], state.characters[b]), ...extra});
const endBond = (b, by, reason) => ({kind: 'couple', a: b.a, b: b.b, status: 'ended', ended_by: by, reason});

/** Накопитель последствий одного хода, сцены или периода. */
function ledger({state, seed, prefix, at_ms, turn_id = null}) {
  const L = {created: [], updates: [], bonds: [], marks: [], deltas: {}, diagnostics: []};
  let n = 0;
  const add = (x, y, delta) => { for (const [dim, v] of Object.entries(delta)) addDelta(L.deltas, x, y, dim, v); };
  /** Событие для x о y: чувства меняются один раз, повтор того же вида в этом же ходе или периоде не считается. */
  const feel = (x, y, kind, q = 1) => {
    if (!isNpc(state.characters[x]) || !state.characters[x].personality || L.marks.some(m => m.npc === x && m.subject === y && m.kind === kind)) return;
    add(x, y, pull({state, seed, x, y, kind, quality: q}));
    L.marks.push({npc: x, subject: y, kind});
  };
  const cool = (x, y, force) => { if (isNpc(state.characters[x])) add(x, y, cooling({state, x, y, force})); };
  const create = r => { const c = {id: `${prefix}:c${++n}`, turn_id, at_ms, scene_seq: state.clock.scene_seq, ...r}; L.created.push(c); return c; };
  /** Шаг состоялся: каждый участник переживает его сам — оценки независимы и могут разойтись. */
  const happen = (from, to, step, key) => {
    for (const [x, y] of [[from, to], [to, from]]) {
      if (step === 'relationship') { feel(x, y, 'couple'); continue; }
      if (!isNpc(state.characters[x])) continue;
      const q = quality({state, seed, x, y, key});
      feel(x, y, step, q);
      L.diagnostics.push({npc: x, subject: y, step, quality: q});
    }
  };
  /** Отказ: тому, кто предлагал, больно в меру характера; любовь от отказа не исчезает, и мстить он не обязан. */
  const rejected = (x, y) => {
    const c = state.characters[x];
    if (!isNpc(c)) return;
    const p = c.personality, f = feelings(state, x, y);
    add(x, y, {romance: -Math.min(f.romance, round(4 + 6 * (1 - p.temperament.warmth))), resentment: round(4 * p.grudge.holds * (1 - p.grudge.forgiveness))});
  };
  return {L, add, feel, cool, create, happen, rejected};
}
const pack = L => ({created: L.created, updates: L.updates, bonds: L.bonds, marks: L.marks});
const filled = L => L.created.length || L.updates.length || L.bonds.length || L.marks.length;

// ---------- Ход ----------
const TALK = new Set(['small_talk', 'joke', 'tease']);
export const PRESSURE = new Set(['persuade', 'threaten', 'block_path', 'invade_space', 'touch_unwanted']);
/**
 * Чувства и решения адресатов хода. Возвращает реакции для изображения, изменения отношений, записи и то, что могли увидеть
 * очевидцы (observed). results — рассчитанные реакции адресатов, witnessed(акт) — кто его воспринял.
 */
export function turnHearts({state, seed, turnId, actorId, acts, results, witnessed, gratitude}) {
  const {L, add, feel, cool, create, happen, rejected} = ledger({state, seed, prefix: turnId, at_ms: absMs(state), turn_id: turnId});
  const C = state.characters, reactions = [], observed = [];
  const present = state.scene.present.filter(p => !p.concealed || p.id === actorId).map(p => p.id);
  for (const t of [...new Set(acts.map(a => a.target))]) {
    const npc = C[t];
    if (!isNpc(npc) || !npc.personality || !isAlive(npc) || !results.some(r => r.npc === t)) continue;
    const own = acts.filter(a => a.target === t), hist = state.history[t]?.[actorId]?.interactions ?? [], here = hist.filter(i => i.scene_seq === state.clock.scene_seq);
    const force = Math.max(0, ...own.map(a => ACTS[a.kind].severity)), hostile = own.some(a => ACTS[a.kind].severity >= 2);
    const pressure = hostile || own.some(a => PRESSURE.has(a.kind)) || here.some(i => (i.acts ?? []).some(k => PRESSURE.has(k) || (ACTS[k]?.severity ?? 0) >= 2));
    const alone = state.scene.publicness === 'private' && present.every(p => p === t || p === actorId);
    const say = (act, reaction, label, extra = {}) => reactions.push({npc: t, npc_name: npc.name, role: 'answer', subject: actorId, reaction, act: act.kind, act_index: acts.indexOf(act), quote: act.quote, label, ...extra});
    const once = kind => own.find(a => a.kind === kind);

    if (hostile) cool(t, actorId, force);
    // Первое впечатление — от незнакомого: у тех, кто уже знаком, оно позади.
    else if (!hist.length && !state.relations[t]?.[actorId] && !npc.initial_relations?.[actorId] && own.some(a => !['leave', 'ignore'].includes(a.kind))) feel(t, actorId, 'met');
    // Разговор удался — не чаще раза за сцену и только если он удался самому NPC.
    if (!hostile && own.some(a => TALK.has(a.kind)) && !here.some(i => (i.acts ?? []).some(k => TALK.has(k))) && quality({state, seed, x: t, y: actorId, key: `talk:${turnId}`}) > GOOD_TALK) feel(t, actorId, 'talk');
    if ((gratitude[t] ?? 0) >= 0.5) feel(t, actorId, 'cared');
    // Комплимент и подарок: приятно, но каждый следующий — меньше; интерес возможен, только если этот человек вообще отзывается.
    const r = relation(state, t, actorId);
    if (once('compliment')) { add(t, actorId, {sympathy: round(3 / (1 + seenCount(state, t, actorId, 'compliment')) * clamp(1 - r.resentment / 100, 0.1, 1))}); if (!hostile) feel(t, actorId, 'compliment'); }
    if (once('gift') && r.resentment < 40 && !npc.personality.preferences.dislikes.includes('gifts_as_bribes')) { add(t, actorId, {sympathy: round(5 / (1 + seenCount(state, t, actorId, 'gift')))}); if (!hostile) feel(t, actorId, 'gift'); }

    const court = once('flirt') ?? once('confess_feelings');
    if (court) {
      const res = results.find(x => x.npc === t), outcome = res.flirt;
      const seen = flirtLabel(npc, outcome);
      if (outcome === 'interested') feel(t, actorId, court.kind === 'flirt' ? 'flirt' : 'confessed');
      if (outcome === 'embarrassed') add(t, actorId, {irritation: 1});
      if (outcome === 'wary') { add(t, actorId, {safety: -4, trust: -2}); cool(t, actorId, 1); }
      if (outcome === 'repelled') { add(t, actorId, {irritation: 6, safety: -4}); cool(t, actorId, 2); }
      say(court, `flirt_${seen.outcome}`, seen.label);
      L.diagnostics.push({npc: t, subject: actorId, flirt: outcome});
      const eyes = witnessed(court);
      observed.push({npcs: [t, ...eyes], claim: {subject: actorId, predicate: 'flirted', value: t}});
      if (seen.outcome === 'interested') observed.push({npcs: eyes, claim: {subject: t, predicate: 'flirted', value: actorId}});
    }

    // Прежнее согласие держится, только пока держится само решение: враждебность или давление его отзывают.
    if (hostile || pressure && own.some(a => PRESSURE.has(a.kind))) for (const c of openOf(state, t, actorId)) {
      L.updates.push({id: c.id, status: 'withdrawn', by: t, at_ms: absMs(state), ...refusalMark(state, t, actorId)});
      if (c.status === 'accepted') say(own.find(a => ACTS[a.kind].severity >= 2 || PRESSURE.has(a.kind)), 'withdraws', `передумывает: ${STEP_TEXT[c.step]} — больше нет`);
    }
    // Слова хода действуют в том порядке, в каком сказаны, а шаг происходит, только когда сообщение дочитано до конца:
    // «поцелуй меня… нет, стоп» — это «стоп». Согласие, отозванное хотя бы раз, в этом же сообщении не возвращается:
    // новое предложение после «стоп» — отдельная запись со своим решением.
    const drafts = [], held = new Map(); // drafts — предложения этого хода; held — решённое в этом ходе о прежних записях
    const asked = new Set(), answers = {}, decided = new Map();
    const settle = (c, patch) => { L.updates = L.updates.filter(u => u.id !== c.id); L.updates.push({id: c.id, at_ms: absMs(state), ...patch}); held.set(c.id, patch.status); };
    for (const u of L.updates) held.set(u.id, u.status);
    const statusOf = c => held.get(c.id) ?? c.status;
    for (const a of own.filter(x => CLOSENESS_ACTS.has(x.kind))) {
      if (a.kind === 'withdraw_consent') {
        const {proposal_id, step} = a.closeness ?? {}, hit = c => (!proposal_id || c.id === proposal_id) && (!step || c.step === step);
        for (const c of (state.closeness ?? []).filter(c => OPEN.has(statusOf(c)) && [c.from, c.to].includes(t) && [c.from, c.to].includes(actorId) && hit(c)))
          settle(c, {status: 'withdrawn', by: actorId, ...refusalMark(state, actorId, t)});
        // Принятое и начатое этим же сообщением ещё не произошло — оно тоже остановлено.
        for (const d of drafts) if (!proposal_id && (!step || d.step === step) && d.status !== 'declined') Object.assign(d, {status: 'withdrawn', by: actorId, ...refusalMark(state, actorId, t)});
        if (a === once('withdraw_consent')) say(a, 'accepts_stop', 'сразу останавливается и принимает это');
      } else if (a.kind === 'break_up') {
        if (a !== once('break_up')) continue;
        const p = partnerOf(state, actorId);
        L.bonds.push(p.bond ? endBond(p.bond, actorId, 'решение игрока') : endBond({a: actorId < t ? actorId : t, b: actorId < t ? t : actorId}, actorId, 'решение игрока'));
        add(t, actorId, {resentment: round(12 * npc.personality.grudge.holds), romance: -round(Math.min(feelings(state, t, actorId).romance, 8))});
        for (const c of openOf(state, t, actorId)) if (OPEN.has(statusOf(c))) settle(c, {status: 'cancelled'});
        for (const d of drafts) if (OPEN.has(d.status)) d.status = 'cancelled';
        say(a, 'hears_end', (npc.personality.cognition?.discretion ?? 0.5) >= 0.65 ? 'выслушивает и держит лицо' : 'тяжело принимает услышанное');
      } else if (a.kind === 'answer_proposal') {
        const c = state.closeness.find(x => x.id === a.closeness.proposal_id), answer = {accept: 'accepted', decline: 'declined', unsure: 'unsure'}[a.closeness.answer];
        // Передумать в сторону отказа можно до конца сообщения; обратно — только новым ответом в другой раз.
        if (held.has(c.id) && !(answer !== 'accepted' && held.get(c.id) === 'accepted')) continue;
        if (answer === 'accepted') settle(c, {status: 'accepted', scene_seq: state.clock.scene_seq, turn_id: turnId});
        else settle(c, {status: answer, ...(a.closeness.final ? {final: true} : {}), ...refusalMark(state, actorId, t)});
        answers[c.id] = a;
      } else {
        // Каждое предложение хода решается отдельно; решение NPC предшествует действию: без согласия шаг не происходит.
        const step = a.closeness.step;
        if (asked.has(step)) continue;
        asked.add(step);
        const d = decide({state, seed, npc, from: actorId, step, pressure, alone});
        for (const c of openOf(state, t, actorId)) if (c.step === step && OPEN.has(statusOf(c))) settle(c, {status: 'cancelled'});
        const c = create({from: actorId, to: t, step, status: d.answer, ...(d.answer === 'accepted' ? {} : {...refusalMark(state, t, actorId), ...(d.final ? {final: true} : {})})});
        drafts.push(c); decided.set(c, {a, d});
        if (d.why === 'repeated' || d.why === 'final' || d.why === 'pressure') { add(t, actorId, {irritation: 5, safety: -4}); cool(t, actorId, 1); }
        L.diagnostics.push({npc: t, subject: actorId, step, ...d});
      }
    }
    // Сообщение дочитано: что осталось в силе, то и происходит.
    for (const [id, a] of Object.entries(answers)) {
      const c = state.closeness.find(x => x.id === id), status = held.get(id);
      if (status === 'accepted') {
        if (AT_ONCE.has(c.step)) { settle(c, {status: 'happened', scene_seq: state.clock.scene_seq, turn_id: turnId}); happen(c.from, c.to, c.step, c.id); if (c.step === 'relationship') L.bonds.push(coupleBond(state, t, actorId)); }
        say(a, 'answer_heard', `принимает согласие: ${STEP_TEXT[c.step]}`);
      } else if (['declined', 'unsure'].includes(status)) {
        if (status === 'declined') rejected(t, actorId);
        say(a, 'answer_heard', status === 'declined' ? 'принимает отказ и не настаивает' : 'не торопит с ответом');
      }
    }
    for (const c of drafts) {
      if (['withdrawn', 'cancelled'].includes(c.status)) continue; // предложение снято самим говорящим: отвечать не на что
      const {a, d} = decided.get(c), step = c.step, now = d.answer === 'accepted' && AT_ONCE.has(step), couple = step === 'relationship' && partnerOf(state, t)?.id === actorId;
      if (now) { c.status = 'happened'; happen(actorId, t, step, c.id); if (step === 'relationship' && !couple) L.bonds.push(coupleBond(state, t, actorId)); }
      const label = d.answer === 'accepted' ? `соглашается: ${STEP_TEXT[step]}` : d.answer === 'unsure' ? `не уверен(а) и пока не соглашается: ${STEP_TEXT[step]}`
        : d.final ? `отказывает окончательно: ${STEP_TEXT[step]}` : ['repeated', 'pressure'].includes(d.why) ? `отказывает и просит не настаивать: ${STEP_TEXT[step]}` : `отказывает: ${STEP_TEXT[step]}`;
      say(a, `closeness_${d.answer}`, label, {closeness_id: c.id});
      if (now && step !== 'relationship') observed.push({npcs: witnessed(a), claim: {subject: t, predicate: 'flirted', value: actorId}}, {npcs: witnessed(a), claim: {subject: actorId, predicate: 'flirted', value: t}});
    }
  }
  return {reactions, observed, deltas: Object.values(L.deltas), diagnostics: L.diagnostics, closeness: filled(L) ? pack(L) : null};
}
/** Исход флирта нужен до оценки реакции: приятное внимание — не давление, неприятное — нарушение. */
export function flirtOf({state, seed, npc, actorId, acts, turnId}) {
  if (!acts.some(a => a.kind === 'flirt' || a.kind === 'confess_feelings')) return null;
  const tries = (state.history[npc.id]?.[actorId]?.interactions ?? []).filter(i => i.scene_seq === state.clock.scene_seq && (i.acts ?? []).some(k => k === 'flirt' || k === 'confess_feelings')).length;
  return flirtOutcome({state, seed, npc, from: actorId, key: turnId, tries, pressure: acts.some(a => PRESSURE.has(a.kind) || ACTS[a.kind].severity >= 2)});
}

// ---------- Подтверждение состоявшегося ----------
/** Искренняя помощь, результат которой стал известен позже: чувство то же, что возникло бы сразу. */
export function caredFor({state, seed, id, pairs}) {
  const {L, feel} = ledger({state, seed, prefix: id, at_ms: absMs(state)});
  for (const [x, y] of pairs) feel(x, y, 'cared');
  return {relation_deltas: Object.values(L.deltas), ...(filled(L) ? {closeness: pack(L)} : {})};
}
export function confirmCloseness({state, seed, c, outcome}) {
  const {L, happen} = ledger({state, seed, prefix: c.id, at_ms: absMs(state)});
  L.updates.push({id: c.id, status: outcome, at_ms: absMs(state)});
  if (outcome === 'happened') happen(c.from, c.to, c.step, c.id);
  return {relation_deltas: Object.values(L.deltas), closeness: pack(L)};
}

// ---------- Инициатива в сцене с игроком ----------
/** Чего NPC хочет от игрока в этой сцене — те же правила и числа, что между NPC. */
export function sceneWishes({state, x, player, present}) {
  const alone = state.scene.publicness === 'private' && present.size === 2;
  return ownWish({state, x, y: player, alone}) ?? [];
}
/** Предложение NPC игроку: только предложение; ответ — за игроком. */
export const offer = ({state, id, from, to, step, at_ms}) => ({id, turn_id: null, at_ms, scene_seq: state.clock.scene_seq, from, to, step, status: 'proposed'});
export const CONTACT_STEP = Object.freeze({date: 'date', confess: 'relationship'});

// ---------- NPC к NPC: предлагает один, решает другой ----------
/** Один шаг x к y — между ходами или прямо в сцене: правила одни. Возвращает видимый ответ y и сам шаг. */
function approach({state, seed, led, x, y, step, key, push, noticed, glimpsed = () => {}, bond = {}}) {
  const {L, add, feel, cool, create, happen, rejected} = led, C = state.characters;
  const unfaithful = !!partnerOf(state, x) && partnerOf(state, x).id !== y, aside = unfaithful ? {while_in_couple: true} : {};
  if (step === 'flirt') {
    const outcome = flirtOutcome({state, seed, npc: C[y], from: x, key});
    if (outcome === 'interested') feel(y, x, 'flirt');
    if (outcome === 'wary' || outcome === 'repelled') { add(y, x, {irritation: outcome === 'wary' ? 2 : 6}); cool(y, x, outcome === 'wary' ? 1 : 2); cool(x, y, 2); }
    const seen = flirtLabel(C[y], outcome);
    push({kind: 'npc_flirt', from: x, to: y, response: seen.outcome, ...aside});
    noticed(y, x);
    if (outcome === 'interested') noticed(x, y);
    glimpsed(x, y, outcome === 'interested');
    return seen.label;
  }
  const d = decide({state, seed, npc: C[y], from: x, step, alone: !bond.scene});
  const now = d.answer === 'accepted' && step !== 'date';
  const c = create({from: x, to: y, step, status: now ? 'happened' : d.answer, ...(d.answer === 'accepted' ? {} : {...refusalMark(state, y, x), ...(d.final ? {final: true} : {})})});
  if (step === 'relationship') {
    push({kind: 'npc_confession', from: x, to: y});
    if (now) {
      const {scene, ...since} = bond;
      L.bonds.push(coupleBond(state, x, y, {...since, ...([x, y].some(z => partnerOf(state, z) || (C[z].personality.cognition?.discretion ?? 0.5) >= 0.7) ? {secret: true} : {})}));
      push({kind: 'npc_couple', from: x, to: y});
    }
  }
  push({kind: 'npc_closeness', from: x, to: y, step, answer: d.answer, closeness: c.id, ...(d.final ? {final: true} : {}), ...aside});
  noticed(y, x);
  if (now) { happen(x, y, step, c.id); noticed(x, y); if (step !== 'intimacy') glimpsed(x, y, true); }
  if (d.answer === 'declined') { rejected(x, y); push({kind: 'npc_rejected', from: y, to: x, step}); }
  return {accepted: 'соглашается', unsure: 'не говорит ни да ни нет', declined: 'отказывается'}[d.answer];
}
export const APPROACH_LABEL = {flirt: 'заигрывает с', date: 'зовёт провести время вдвоём:', embrace: 'тянется обнять:', kiss: 'тянется поцеловать:', relationship: 'признаётся в чувствах:'};

/** Тот же шаг прямо в сцене. Кто это видит и слышит, решает сцена. */
export function sceneApproach({state, seed, mind, x, y, step, prefix, at_ms}) {
  const led = ledger({state, seed, prefix, at_ms}), events = [], nameOf = id => state.characters[id].name;
  const response = approach({state, seed, led, x, y, step, key: prefix, bond: {scene: true}, push: e => events.push({...e, at_ms, where: 'scene'}),
    noticed: (o, by) => mind.remember(o, {kind: 'observation', claim: {subject: by, predicate: 'flirted', value: o}, source: 'self', reliability: 0.9, circumstances: `${nameOf(by)} проявил(а) интерес ко мне`})});
  return {events, response, deltas: Object.values(led.L.deltas), closeness: pack(led.L)};
}
/** Чего x хочет от y при других людях: те же желания, что между ходами. Уже подступался(лась) в этом периоде — не теперь. */
export function sceneNpcWishes({state, x, y, at_ms}) {
  const k = Math.floor(at_ms / PERIOD_MS), recent = state.social_log.some(e => ['npc_flirt', 'npc_closeness'].includes(e.kind) && e.from === x && e.to === y && (e.period === k || Math.floor((e.at_ms ?? -1) / PERIOD_MS) === k));
  return recent ? [] : ownWish({state, x, y, alone: false}) ?? [];
}
/** Разговор, который удался обоим, — событие и в сцене: чувства каждого меняются по тем же правилам. */
export function sceneTalk({state, seed, x, y, at_ms}) {
  const {L, feel} = ledger({state, seed, prefix: 'talk', at_ms});
  feel(x, y, 'talk'); feel(y, x, 'talk');
  return {deltas: Object.values(L.deltas), closeness: pack(L)};
}

// ---------- Период между ходами ----------
export function courtshipPeriod({state, seed, period, weight = 1, met = [], talks = [], meetings = []}) {
  const C = state.characters, endMs = (period + 1) * PERIOD_MS, tick = state.clock.tick_seq;
  const led = ledger({state, seed, prefix: `p${period}`, at_ms: endMs}), {L, add, feel, cool, happen} = led;
  const rngOf = key => seededRandom(`${seed}:court:${period}:${key}`);
  const epoch = absMs(state) - (state.clock.social_ms ?? 0), DAY = 3 * PERIOD_MS;
  const events = [], intentions = [], mind = new Mind(state, {tick});
  mind.deltas = L.deltas;
  const push = e => events.push({tick, period, ...e});
  const npcOk = id => isNpc(C[id]) && isAlive(C[id]) && !!C[id].personality?.social;
  const W = whereabouts(state, Math.max(period * PERIOD_MS, state.life?.accounted_from ?? 0), endMs);
  const nameOf = id => C[id]?.name ?? id;
  /**
   * Очевидцы вне сцены — только те, кто физически был в том же месте в то же время и не спал (whereabouts.couldSee). Что из
   * возможного замечено, решают общительность очевидца, занятость и осторожность участников. Где это было, неизвестно —
   * очевидцев нет; иной путь узнать — рассказ того, кто знает.
   */
  const glimpsed = (x, y, both, where = null) => {
    if (!where?.place_id) return;
    for (const o of Object.keys(C).filter(npcOk).sort()) {
      if (o === x || o === y) continue;
      const sight = W.couldSee(o, where.place_id, where.from, where.to, [x, y]);
      if (!sight || meetings.some(m => m.place_id !== where.place_id && m.pair.split('|').includes(o) && m.from < where.to && m.to > where.from)) continue;
      const care = Math.max(C[x].personality.cognition?.discretion ?? 0.5, both ? C[y].personality.cognition?.discretion ?? 0.5 : 0);
      if (rngOf(`glimpse:${o}:${x}:${y}`)() >= 0.15 * sight * C[o].personality.social.sociability * (1 - care)) continue;
      for (const [a, b] of both ? [[x, y], [y, x]] : [[x, y]]) mind.remember(o, {kind: 'observation', claim: {subject: a, predicate: 'flirted', value: b}, source: 'self', reliability: 0.55,
        circumstances: `видел(а) ${nameOf(x)} и ${nameOf(y)} вместе: ${state.places?.[where.place_id]?.profile.title ?? where.place_id}`});
    }
  };
  const noticed = (o, by) => mind.remember(o, {kind: 'observation', claim: {subject: by, predicate: 'flirted', value: o}, source: 'self', reliability: 0.9, circumstances: `${nameOf(by)} проявил(а) интерес ко мне`});

  // ---------- 1. Отклик на то, что случилось за период ----------
  const inPeriod = e => e.period === period || e.where === 'scene' && Math.floor(e.at_ms / PERIOD_MS) === period;
  for (const e of state.social_log.filter(inPeriod)) {
    const kind = {npc_met: 'met', npc_bonding: 'bonding'}[e.kind];
    if (kind) for (const [x, y] of [[e.from, e.to], [e.to, e.from]]) feel(x, y, kind);
    if (e.kind === 'npc_quarrel') { cool(e.from, e.to, 2); cool(e.to, e.from, 2); }
    if (e.kind === 'npc_jealousy') cool(e.from, e.to, 2 * e.belief * (partnerOf(state, e.from)?.agreement === 'open' ? 0.3 : 1));
    if (e.kind === 'npc_jealous_scene' && ['admitted', 'minimized'].includes(e.answer)) cool(e.from, e.to, 2);
  }
  for (const k of talks) { const [a, b] = k.split('|'); feel(a, b, 'talk'); feel(b, a, 'talk'); }
  for (const d of (state.deeds ?? []).filter(q => q.period === period)) for (const [who, a] of Object.entries(d.appraisals)) if (a.gratitude >= 0.5 && npcOk(who)) feel(who, d.actor, 'cared');

  // ---------- 1а. Провести время вместе: дружески, без условий о чувствах ----------
  const out = new Set();
  for (const k of [...new Set(met)].sort()) {
    const [a, b] = k.split('|');
    if (!npcOk(a) || !npcOk(b)) continue;
    const r = rngOf(`company:${k}`);
    for (const [x, y] of r() < 0.5 ? [[a, b], [b, a]] : [[b, a], [a, b]]) {
      if (out.has(x) || out.has(y) || r() >= invites(state, x, y, endMs) * weight) continue;
      const yes = agrees(state, y, x, r()), when = W.together(x, y), free = when.share * weight >= COMPANY.SHARE;
      trace('company:invited');
      if (!yes || !free) { trace(yes ? 'company:busy' : 'company:declined'); push({kind: 'npc_outing_declined', from: x, to: y, why: yes ? 'busy' : 'own_wish', at_ms: endMs}); break; }
      out.add(x); out.add(y); trace('company:happened');
      push({kind: 'npc_outing', from: x, to: y, at_ms: endMs, ...(when.place_id ? {place_id: when.place_id} : {})});
      for (const [p, q] of [[x, y], [y, x]]) { const i = impression({state, seed, x: p, y: q, key: `outing:p${period}:${k}`}); add(p, q, i.delta); feel(p, q, 'outing', i.q); }
      break;
    }
  }
  // С игроком — так же: разговор и хотя бы два часа рядом. Решает игрок: за него движок никуда не ходит.
  const spent = state.life?.presence?.period === period ? state.life.presence.ms : {};
  for (const pl of Object.values(C).filter(c => c.kind === 'player')) for (const x of Object.keys(spent).filter(npcOk).sort()) {
    if (Math.min(spent[x], spent[pl.id] ?? 0) < COMPANY.SHARE * PERIOD_MS) continue;
    const at = seq => { const t = state.turns[state.turn_order.find(z => state.turns[z].seq === seq)]; return t ? Math.floor((epoch + (t.started_ms ?? 0)) / PERIOD_MS) : -1; };
    const mine = pairHistory(state, x, pl.id).interactions.slice(-60).filter(i => at(i.turn_seq) === period);
    if (!mine.some(i => (i.acts ?? []).some(q => TALK.has(q))) || mine.some(i => (i.acts ?? []).some(q => ACTS[q]?.severity > 0))) continue;
    const i = impression({state, seed, x, y: pl.id, key: `outing:p${period}:${x}`});
    add(x, pl.id, i.delta); feel(x, pl.id, 'outing', i.q);
  }

  // ---------- 2. Назначенные встречи NPC: состоялись, перенесены, отменены ----------
  for (const c of (state.closeness ?? []).filter(q => q.status === 'accepted' && q.step === 'date' && npcOk(q.from) && npcOk(q.to))) {
    const upset = [[c.from, c.to], [c.to, c.from]].find(([x, y]) => { const f = feelings(state, x, y); return Math.max(f.irritation, f.resentment, f.dislike) >= 45; });
    if (upset || (c.postponed ?? 0) >= 3) {
      L.updates.push(upset ? {id: c.id, status: 'withdrawn', by: upset[0], at_ms: endMs, ...refusalMark(state, ...upset)} : {id: c.id, status: 'cancelled', at_ms: endMs});
      push({kind: 'npc_date_cancelled', from: upset?.[0] ?? c.from, to: upset?.[1] ?? c.to});
    } else if (W.together(c.from, c.to).share * weight < DATE_SHARE) { L.updates.push({id: c.id, status: 'accepted', postponed: (c.postponed ?? 0) + 1, at_ms: endMs}); push({kind: 'npc_date_postponed', from: c.from, to: c.to}); }
    else { L.updates.push({id: c.id, status: 'happened', at_ms: endMs}); happen(c.from, c.to, 'date', c.id); glimpsed(c.from, c.to, true, W.together(c.from, c.to)); push({kind: 'npc_date', from: c.from, to: c.to}); }
  }

  // ---------- 3. Инициатива NPC к NPC: предлагает один, решает другой ----------
  const acted = new Set(state.social_log.filter(e => e.where === 'scene' && ['npc_flirt', 'npc_closeness'].includes(e.kind) && inPeriod(e)).flatMap(e => [e.from, e.to]));
  for (const k of [...new Set(met)].sort()) {
    const [a, b] = k.split('|');
    if (!npcOk(a) || !npcOk(b)) continue;
    for (const [x, y] of rngOf(`order:${k}`)() < 0.5 ? [[a, b], [b, a]] : [[b, a], [a, b]]) {
      if (acted.has(x) || acted.has(y)) continue;
      const w = (ownWish({state, x, y}) ?? []).find(q => rngOf(`wish:${x}:${y}:${q.step}`)() < q.drive * weight);
      if (!w) continue;
      acted.add(x); acted.add(y);
      approach({state, seed, led, x, y, step: w.step, key: `p${period}`, push, noticed, glimpsed: (p, q, both) => glimpsed(p, q, both, meetings.find(m => m.pair === k)), bond: {since_tick: tick, since_period: period}});
      break;
    }
  }

  // ---------- 4. Расставания: каждый решает сам — из-за обид, измены или угасшего чувства ----------
  for (const b of (state.bonds ?? []).filter(q => q.kind === 'couple' && q.status === 'active')) for (const [x, y] of [[b.a, b.b], [b.b, b.a]]) {
    if (!npcOk(x) || !isAlive(C[y]) || (npcOk(y) ? !met.includes(pairKey(x, y)) : C[y].kind !== 'player')) continue;
    // Чувства пересматриваются, только если за период что-то произошло: само по себе время пару не разводит.
    const between = e => e.period === period && [e.from, e.to].includes(x) && [e.from, e.to, e.about].includes(y);
    const news = events.some(between) || state.social_log.some(e => between(e) && ['npc_quarrel', 'npc_jealousy', 'npc_jealous_scene'].includes(e.kind))
      || C[y].kind === 'player' && state.turn_order.map(q => state.turns[q]).some(t => t.status === 'committed' && (t.present ?? []).includes(x) && epoch + (t.ends_ms ?? 0) > period * PERIOD_MS);
    if (!news) continue;
    const f = feelings(state, x, y), T = C[x].personality.temperament;
    const hurt = f.resentment + f.irritation / 2 > 60, faded = f.romance < 20 && f.love < 20;
    if (!(hurt || faded) || rngOf(`part:${x}:${y}`)() >= 0.3 + 0.4 * T.assertiveness) continue;
    L.bonds.push({...endBond(b, x, hurt ? 'накопившиеся обиды' : 'чувство ушло'), ended_tick: tick, ended_period: period});
    push({kind: 'npc_breakup', from: x, to: y});
    if (C[y].kind === 'player') { intentions.push(contact(x, y, 'end_relationship')); push({kind: 'npc_contacts_player', from: x, to: y, mode: 'end_relationship'}); }
    else add(y, x, {resentment: round(10 * C[y].personality.grudge.holds)});
    break;
  }

  // ---------- 5. К игроку, когда его нет рядом: позвать или признаться — через обычную весточку ----------
  function contact(x, y, mode) {
    const r = relation(state, x, y);
    return {npc: x, kind: 'contact_player', about: y, priority: 1, disclosure: 'message', mode, mark: milestones(state, x, y),
      basis: {sympathy: round(r.sympathy, 1), attraction: round(r.attraction, 1), trust: round(r.trust, 1), resentment: round(r.resentment, 1)}};
  }
  const here = new Set(state.scene.present.map(p => p.id));
  for (const pl of Object.values(C).filter(c => c.kind === 'player')) for (const x of Object.keys(C).filter(npcOk).sort()) {
    if (!isAlive(pl) && knowsFate(state, x, pl.id) || here.has(x) && here.has(pl.id) || intentions.some(i => i.npc === x) || state.intentions.some(i => i.status === 'active' && i.npc === x && i.about === pl.id && ['contact_player', 'avoid'].includes(i.kind))) continue;
    // Оставленное без ответа приглашение не повторяется, пока между ними не случится что-то новое.
    const last = state.intentions.filter(i => i.npc === x && i.about === pl.id && CONTACT_STEP[i.mode]).at(-1);
    if (last && last.contact_status !== 'answered' && milestones(state, x, pl.id) <= (last.mark ?? 0) && !(state.closeness ?? []).some(c => c.from === pl.id && c.to === x && c.at_ms > (last.created_ms ?? 0))) continue;
    const w = (ownWish({state, x, y: pl.id, afar: true}) ?? []).filter(q => ['date', 'relationship'].includes(q.step)).find(q => rngOf(`wish:${x}:${pl.id}:${q.step}`)() < q.drive * weight * 0.5 * (C[x].personality.social.sociability + 0.5));
    if (!w) continue;
    const mode = w.step === 'date' ? 'date' : 'confess';
    intentions.push(contact(x, pl.id, mode));
    push({kind: 'npc_contacts_player', from: x, to: pl.id, mode});
  }

  // Молчание — не согласие: предложение без ответа и согласие прошлой сцены теряют силу сами.
  const stale = new Set(staleCloseness(state).map(c => c.id));
  for (const c of (state.closeness ?? []).filter(q => OPEN.has(q.status) && [q.from, q.to].some(z => C[z]?.kind === 'player') && (stale.has(q.id) || endMs - q.at_ms >= 14 * DAY)))
    L.updates.push({id: c.id, at_ms: endMs, ...(c.status === 'proposed' ? {status: 'lapsed', ...refusalMark(state, c.to, c.from)} : {status: 'cancelled'})});

  if (!events.length && !intentions.length && !filled(L) && !Object.keys(L.deltas).length) return null;
  const c = {origin: `court:p${period}`, tick, period, relation_deltas: Object.values(L.deltas), social_events: events, intentions: [...mind.intentions, ...intentions], decisions_created: mind.decisions,
    cognition: mind.patch(), ...(filled(L) ? {closeness: pack(L)} : {}), diagnostics: L.diagnostics};
  c.hash = hashOf(c);
  return c;
}

// ---------- Состояние ----------
export function applyCloseness(state, {created = [], updates = [], bonds = [], marks = []}) {
  state.closeness ??= [];
  for (const c of created) state.closeness.push({...c});
  for (const {id, ...patch} of updates) { const c = state.closeness.find(x => x.id === id); if (c) Object.assign(c, patch); }
  for (const m of marks) { const h = ((state.hearts ??= {})[heartKey(m.npc, m.subject)] ??= {}); h[m.kind] = (h[m.kind] ?? 0) + 1; }
  state.bonds ??= [];
  for (const b of bonds) {
    const cur = state.bonds.find(x => x.kind === b.kind && x.status === 'active' && x.a === b.a && x.b === b.b);
    if (b.status === 'ended') { if (cur) Object.assign(cur, b); else state.bonds.push({...b}); } else if (!cur) state.bonds.push({...b});
  }
}
/** Сцена сменилась: физический шаг, предложенный или обещанный в прошлой, больше не действует — согласие только сейчас. */
export const staleCloseness = state => (state.closeness ?? []).filter(c => OPEN.has(c.status) && ['embrace', 'kiss', 'intimacy'].includes(c.step) && c.scene_seq !== state.clock.scene_seq);

/** Что рассказчик может знать: шаги между NPC и игроком, без причин. О шагах между NPC — ничего. */
export function closenessView(state, at) {
  const player = Object.values(state.characters).find(c => c.kind === 'player')?.id, nameOf = id => state.characters[id]?.name ?? id;
  const mine = (state.closeness ?? []).filter(c => [c.from, c.to].includes(player));
  const stale = new Set(staleCloseness(state).map(c => c.id));
  const open = mine.filter(c => OPEN.has(c.status) && !stale.has(c.id)).slice(-10).map(c => ({id: c.id, from: c.from, from_name: nameOf(c.from), to: c.to, to_name: nameOf(c.to), step: c.step, status: c.status, since: at(c.at_ms)}));
  const unknown = state.scene.present.map(p => state.characters[p.id]).filter(c => c && adulthood(c) !== 'adult').map(c => c.id);
  return {...(open.length ? {closeness: open} : {}), ...(unknown.length ? {romance_closed_for: unknown} : {})};
}
