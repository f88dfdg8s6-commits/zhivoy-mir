// Строгий внешний шлюз. Игрок обращается к шлюзу, а не к языковой модели напрямую.
// Шлюз публикует только повествование, прошедшее проверки кода и вердикт независимого
// контролёра; иначе — серверное резервное повествование. Непроверенный текст модели
// пользователю не передаётся никогда.
//
// Адаптеры моделей подключаются как функции:
//   interpreter({context, player_text, actor_id, feedback}) -> {acts, facts?}  (facts: said|visible|covert, см. docs/COGNITION.md)
//   narrator({context, sealed, player_text, feedback}) -> {narration, reaction_spans}
//   controller.reviewInterpretation({player_text, acts, facts, context}) -> {approved, notes}  (проверяет обе составляющие)
//   controller.verify({narration, checklist, sealed, player_text}) -> [{id, pass, fragment, reason}]
// Контролёр должен быть независимой моделью/сессией: шлюз действует от отдельного участника.
import {EngineError} from './util.js';

export class StrictGateway {
  constructor({engine, serverToken, controllerToken, interpreter, narrator, controller, maxAttempts = 3}) {
    Object.assign(this, {engine, interpreter, narrator, controller, maxAttempts});
    this.server = engine.authenticate(serverToken);
    this.ctrl = engine.authenticate(controllerToken);
    if (this.ctrl.role !== 'controller') throw new Error('Контролёр шлюза должен иметь роль controller.');
    this.seq = 0;
  }
  op(kind) { return `gw-${Date.now().toString(36)}-${process.pid}-${++this.seq}-${kind}`; }
  rev(universe_id) { return this.engine.call(this.server, 'get_turn_context', {universe_id}).revision; }
  as(who, tool, input) { return this.engine.call(who === 'ctrl' ? this.ctrl : this.server, tool, {operation_id: this.op(tool), ...input, ...(input.universe_id ? {expected_revision: this.rev(input.universe_id)} : {})}); }

  async playerTurn({principal, universe_id, turn_id, player_text}) {
    if (principal.role !== 'player' || !principal.character_id) throw new EngineError('FORBIDDEN', 'Ход через шлюз отправляет только игрок.');
    const actor_id = principal.character_id; // автор слов подтверждён токеном игрока
    const context = this.engine.call(this.server, 'get_turn_context', {universe_id});
    const log = [];
    let sealed;
    // 1. Интерпретация и её независимое утверждение (до расчёта реакций).
    let feedback = null, acts, facts;
    for (let i = 0; i < 2 && !sealed; i++) {
      try { ({acts, facts} = await this.interpreter({context, player_text, actor_id, feedback})); }
      catch (e) { log.push({stage: 'interpret', technical: String(e.message ?? e)}); continue; }
      try {
        let res = i === 0 || !this.turnExists(universe_id, turn_id)
          ? this.as('server', 'submit_action', {universe_id, turn_id, actor_id, player_text, acts, ...(facts?.length ? {facts} : {})})
          // Исправление атомарно заменяет и акты, и факты; отсутствие фактов — явное удаление прежних.
          : this.as('server', 'revise_interpretation', {universe_id, turn_id, acts, facts: facts ?? []});
        if (res.status === 'awaiting_review') {
          // Контролёр получает актуальную интерпретацию целиком (из движка, а не из памяти шлюза).
          const current = this.engine.call(this.ctrl, 'get_turn', {universe_id, turn_id}).interpretation;
          const review = await this.controller.reviewInterpretation({player_text, acts: current.acts, facts: current.facts, context});
          res = this.as('ctrl', 'review_interpretation', {universe_id, turn_id, approved: !!review.approved, notes: review.notes ?? '', interpretation_hash: current.hash});
          if (!review.approved) { feedback = review.notes; log.push({stage: 'review', rejected: review.notes}); continue; }
        }
        sealed = res;
      } catch (e) {
        log.push({stage: 'submit', error: e.toJSON?.() ?? String(e)});
        feedback = e.message;
      }
    }
    if (!sealed) {
      if (this.turnExists(universe_id, turn_id)) this.as('server', 'withdraw_action', {universe_id, turn_id});
      // Технический сбой или неразрешённая интерпретация не засчитываются игроку.
      return {published: false, turn_id, message: 'Ход не обработан из-за технической проблемы интерпретации. Состояние не изменено; отправьте ход ещё раз.', counts_against_player: false, log};
    }
    // 2. Повествование: проверки кода, затем независимый контролёр. Публикуется только принятое.
    feedback = null;
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      let draft;
      try { draft = await this.narrator({context, sealed, player_text, feedback}); }
      catch (e) { log.push({stage: 'narrate', technical: String(e.message ?? e)}); continue; }
      const checked = this.as('server', 'submit_narration', {universe_id, turn_id, narration: draft.narration, reaction_spans: draft.reaction_spans ?? {}, commit: false});
      if (!checked.passed) { feedback = checked.violations; log.push({stage: 'code_check', violations: checked.violations}); continue; }
      let verdicts;
      try { verdicts = await this.controller.verify({narration: draft.narration, checklist: checked.llm_checklist, sealed, player_text}); }
      catch (e) { log.push({stage: 'controller', technical: String(e.message ?? e)}); continue; }
      this.as('ctrl', 'submit_verdict', {universe_id, turn_id, attempt: checked.attempt, verdicts});
      if (!verdicts.every(v => v.pass) || verdicts.length < checked.llm_checklist.length) {
        feedback = verdicts.filter(v => !v.pass); log.push({stage: 'controller_check', rejected: feedback}); continue;
      }
      const done = this.as('server', 'commit_turn', {universe_id, turn_id, attempt: checked.attempt});
      return {published: true, source: 'verified', turn_id, narration: done.narration, log};
    }
    const fb = this.as('server', 'commit_turn', {universe_id, turn_id, fallback: true});
    return {published: true, source: 'server_fallback', turn_id, narration: fb.narration, log,
      note: 'Повествование модели не прошло проверку; опубликован проверяемый серверный текст. Последствия не изменены.'};
  }
  turnExists(universe_id, turn_id) {
    try { this.engine.call(this.server, 'get_turn', {universe_id, turn_id}); return true; } catch { return false; }
  }
}
