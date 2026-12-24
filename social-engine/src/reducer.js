// Редьюсер событий вселенной. Состояние — это свёртка журнала событий, поэтому
// его можно пересчитать с нуля и сверить с сохранённым снимком (verify_integrity).
// Здесь нет обращений ко времени, случайности или сети: только данные событий.
import {emptyUniverse} from './social/state.js';
import {applyConsequences} from './social/resolve.js';
import {emptyCognition} from './social/state.js';
import {reduceLite} from './lite/reduce.js';
import {applyScene} from './lite/scene.js';
import {commitAmbience, enterPlace} from './lite/ambience.js';
import {absMs, isV34, isV36} from './lite/rules.js';

export function reduce(state, {type, payload: p}) {
  switch (type) {
    case 'universe_created': {
      const u = emptyUniverse(p);
      // Профиль «Живой мир Lite» и изолированные тестовые вселенные; прежние вселенные не меняются.
      if (p.profile) Object.assign(u, {profile: p.profile, calendar: p.calendar, genre: p.genre, constitution: p.constitution, canon: [], bonds: []});
      if (p.sandbox) u.sandbox = true;
      if (p.rules) u.rules = p.rules; // v3.4: версия правил Lite (без поля — v3.3)
      return u;
    }
    case 'character_upserted': {
      const prev = state.characters[p.character.id];
      state.characters[p.character.id] = {...p.character, status: p.character.status ?? prev?.status ?? 'alive'};
      return state;
    }
    case 'character_status_set': {
      state.characters[p.character_id].status = p.status;
      if (p.body) (state.bodies ??= {})[p.character_id] = p.body;
      if (p.status === 'alive' && state.bodies) delete state.bodies[p.character_id]; // решение владельца: тело считается здоровым
      if (p.status === 'dead') {
        for (const i of state.intentions) if (i.npc === p.character_id && i.status === 'active') Object.assign(i, {status: 'abandoned', outcome: 'персонаж погиб'});
      }
      return state;
    }
    case 'scene_set': {
      if (p.scene.id !== state.scene.id) {
        state.clock.scene_seq += 1;
        for (const d of state.decisions) if (d.status === 'active' && d.scope === 'scene') Object.assign(d, {status: 'expired', expired_reason: 'сцена сменилась'});
      }
      // v3.4: с какого момента персонаж находится в сцене (для ухода по своим делам при долгом ожидании).
      if (isV34(state)) {
        const at = absMs(state), before = state.scene_entered ?? {};
        state.scene_entered = Object.fromEntries(p.scene.present.map(x => [x.id, p.scene.id === state.scene.id && before[x.id] !== undefined ? before[x.id] : at]));
        // Новая сцена — новый отсчёт инициатив; несказанная сводка прежней сцены к новой не относится.
        if (p.scene.id !== state.scene.id || !state.scene_life) state.scene_life = {scene_seq: state.clock.scene_seq, cursor: Math.floor(at / 60_000), cool: {}, recap: []};
      }
      if (p.ambience !== undefined) enterPlace(state, p); // v3.5: вход в место (или уход из описанного места)
      state.scene = p.scene;
      return state;
    }
    case 'turn_action_recorded':
      state.turns[p.turn_id] = {turn_id: p.turn_id, seq: state.turn_seq, status: 'recorded', actor: p.actor, player_text: p.player_text,
        speech: p.speech, facts: p.facts ?? [], submitted_by: p.submitted_by, ...(p.unspoken ? {unspoken: p.unspoken} : {}), ruleset: p.ruleset, rules: p.rules, scene_id: state.scene.id,
        ...(p.constitution ? {constitution: p.constitution, ooc: p.ooc ?? []} : {}),
        // v3.2 (только новые ходы Lite, прежние журналы воспроизводятся без изменений): длительность, начало хода
        // и кто отсутствует на его начало — такие персонажи не могут говорить в повествовании этого хода.
        ...(p.duration_ms !== undefined ? {duration_ms: p.duration_ms, started_ms: state.clock.social_ms ?? Math.round(state.clock.social_hours * 3_600_000),
          absent: Object.values(state.characters).filter(c => c.kind === 'npc' && !state.scene.present.some(x => x.id === c.id)).map(c => c.id)} : {}),
        // v3.6: кто воспринимал ход — только они узнают о подтверждённом позже исходе.
        ...(isV36(state) ? {present: state.scene.present.filter(x => !x.concealed).map(x => x.id)} : {}),
        // Кто в этот ход был без сознания: очнувшись позже, он всё равно ничего из него не видел.
        ...(isV36(state) && state.scene.present.some(x => state.characters[x.id]?.status === 'unconscious') ? {senseless: state.scene.present.filter(x => state.characters[x.id]?.status === 'unconscious').map(x => x.id)} : {}),
        ...(p.asleep ? {asleep: p.asleep} : {}), // кто спал: записано в самом событии, поэтому прежние журналы воспроизводятся без изменений
        ...(p.move ? {move: p.move} : {}),
        interpretations: [], reviews: [], attempts: [], consequences: null, final: null};
      state.turn_order.push(p.turn_id);
      state.pending_turn = p.turn_id;
      return state;
    case 'turn_interpreted': {
      const t = state.turns[p.turn_id];
      t.interpretations.push({acts: p.acts, ...(p.facts ? {facts: p.facts} : {}), by: p.by});
      t.acts = p.acts;
      if (p.facts) t.facts = p.facts; // исправленная интерпретация целиком заменяет и акты, и факты
      if (p.speech) t.speech = p.speech; // v3.4: исправление объявило часть текста непроизнесённой
      t.status = p.needs_review ? 'awaiting_review' : 'interpreted';
      return state;
    }
    case 'interpretation_reviewed': {
      const t = state.turns[p.turn_id];
      t.reviews.push({approved: p.approved, notes: p.notes, by: p.by, ...(p.interpretation_hash ? {interpretation_hash: p.interpretation_hash} : {})});
      t.status = p.approved ? 'interpretation_approved' : 'interpretation_rejected';
      return state;
    }
    case 'turn_resolved': {
      const t = state.turns[p.turn_id];
      t.consequences = p.consequences;
      t.status = 'resolved';
      return state;
    }
    case 'narration_checked': {
      const t = state.turns[p.turn_id];
      t.attempts.push({attempt: p.attempt, narration: p.narration, reaction_spans: p.reaction_spans, result: p.result, by: p.by, source: p.source, verdicts: [], ...(p.told ? {told: p.told} : {})});
      for (const v of p.result.violations) {
        state.violations.push({id: `v${++state.counters.violation}`, turn_id: p.turn_id, attempt: p.attempt, ...v, attributed_to: 'narration', result: 'rejected'});
      }
      if (p.result.passed) {
        const earlier = state.violations.filter(v => v.turn_id === p.turn_id && v.attempt < p.attempt && v.result === 'rejected');
        for (const v of earlier) state.violations.push({id: `v${++state.counters.violation}`, turn_id: p.turn_id, attempt: p.attempt,
          rule_id: v.rule_id, invariant: v.invariant, rule_version: v.rule_version, fragment: '', reason: `исправлено в попытке ${p.attempt} (исходное нарушение ${v.id})`, attributed_to: 'narration', result: 'corrected'});
      }
      return state;
    }
    case 'controller_verdict': {
      const t = state.turns[p.turn_id];
      const a = t.attempts.find(x => x.attempt === p.attempt);
      a.verdicts.push({by: p.by, verdicts: p.verdicts});
      for (const v of p.verdicts.filter(x => !x.pass)) {
        state.violations.push({id: `v${++state.counters.violation}`, turn_id: p.turn_id, attempt: p.attempt, rule_id: v.rule_id ?? null,
          check_id: v.id, checked_by: 'llm_controller', fragment: v.fragment ?? '', reason: v.reason ?? 'контролёр отклонил', attributed_to: 'narration', result: 'rejected'});
      }
      if (p.verdicts.some(x => !x.pass)) a.result = {...a.result, passed: false, controller_rejected: true};
      return state;
    }
    case 'turn_committed': {
      const t = state.turns[p.turn_id];
      applyConsequences(state, t.consequences);
      if (t.consequences.hidden) applyConsequences(state, t.consequences.hidden);
      // v3.4: инициативы NPC окна хода и изображённая сводка ожидания.
      if (t.consequences.scene) {
        applyScene(state, t.consequences.scene);
        state.scene_life.recap = state.scene_life.recap.slice(t.consequences.scene.recap_consumed);
      }
      if (t.consequences.ambience) commitAmbience(state, t.consequences.ambience); // v3.5: фон окна хода
      for (const x of p.told ?? []) state.social_log.push({id: `s${++state.counters.social}`, kind: 'told_player', ...x, turn_seq: state.turn_seq});
      t.status = 'committed';
      t.final = {attempt: p.attempt, source: p.source, narration: p.narration, unverified: p.unverified};
      if (t.constitution) t.committed_hours = state.clock.social_hours; // Lite: для «перепиши» без сдвига времени
      if (t.duration_ms !== undefined) t.ends_ms = (state.clock.social_ms ?? Math.round(state.clock.social_hours * 3_600_000)) + t.duration_ms;
      state.turn_seq += 1;
      state.pending_turn = null;
      return state;
    }
    case 'npc_returned': {
      // Возвращение — новое событие; принятые решения (обиды, прекращённое обслуживание) им не отменяются.
      const d = (state.departures ?? []).filter(x => x.npc === p.npc && x.status === 'away');
      for (const x of d) Object.assign(x, {status: 'returned', returned: {reason: p.reason, via: p.via, turn_seq: state.turn_seq, scene_seq: state.clock.scene_seq}});
      return state;
    }
    case 'turn_withdrawn': {
      state.turns[p.turn_id].status = 'withdrawn';
      state.pending_turn = null;
      return state;
    }
    case 'cognition_updated':
      state.cognition ??= emptyCognition();
      applyConsequences(state, p.consequences);
      return state;
    case 'world_fact_added':
      state.world ??= {facts: [], evidence: []};
      state.world[p.kind === 'evidence' ? 'evidence' : 'facts'].push(p.item);
      return state;
    case 'time_advanced':
      applyConsequences(state, p.consequences);
      if (p.life) {
        applyConsequences(state, p.life);
        for (const b of p.life.bonds) {
          const cur = state.bonds.find(x => x.kind === b.kind && x.status === 'active' && x.a === b.a && x.b === b.b);
          if (b.status === 'ended' && cur) Object.assign(cur, {status: 'ended', ended_tick: b.ended_tick, reason: b.reason});
          else if (b.status === 'active' && !cur) state.bonds.push({...b});
        }
      }
      state.clock.social_hours += p.hours;
      state.clock.tick_seq += 1;
      return state;
    default:
      if (reduceLite(state, type, p)) return state;
      throw new Error('Неизвестный тип события ' + type);
  }
}
