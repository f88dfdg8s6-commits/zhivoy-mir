// Постоянный реестр правил: идентификаторы, оригинальный текст, версии, приоритеты,
// область применения, статус и утверждение интерпретации владельцем.
import {analyze, compileRule, splitDocument, CODE_CONDITIONS, conditionKey} from './compile.js';
import {checkCondition} from './check.js';
import {fail, hashOf, nowIso} from '../util.js';
import {constitutionConflicts} from '../constitution/store.js';

const LIMIT_RULE = 50_000, LIMIT_DOC = 200_000;
const CATEGORY_RANK = {code: 3, llm: 2, artistic: 1};

export class RuleRegistry {
  constructor(store) { this.store = store; }

  get seq() { return Number(this.store.meta('ruleset_seq', '0')); }

  version(ruleId, version) {
    const r = this.store.db.prepare('SELECT * FROM rule_versions WHERE rule_id=? AND version=?').get(ruleId, version);
    return r && {rule_id: r.rule_id, version: r.version, text: r.original_text, source_name: r.source_name, source_line: r.source_line,
      priority: r.priority, interpretation: JSON.parse(r.interpretation_json), interpretation_hash: r.interpretation_hash,
      created_by: r.created_by, created_at: r.created_at};
  }
  rule(ruleId) {
    const r = this.store.db.prepare('SELECT * FROM rules WHERE id=?').get(ruleId);
    if (!r) fail('RULE_NOT_FOUND', `Правило ${ruleId} не найдено.`);
    return {...r, pending_version: r.latest_version !== r.active_version && r.status !== 'archived' && this.pendingVersion(r) ? r.latest_version : null};
  }
  pendingVersion(r) {
    const last = this.store.db.prepare("SELECT action, version FROM rule_log WHERE rule_id=? ORDER BY seq DESC").all(r.id);
    return last.find(x => x.version === r.latest_version && ['proposed', 'edited'].includes(x.action)) && !last.find(x => x.version === r.latest_version && ['activated', 'rejected'].includes(x.action));
  }

  /** Правила, действующие во вселенной сейчас (глобальные + локальные). Загружаются из базы на каждый ход. */
  active(universeId) {
    const rows = this.store.db.prepare("SELECT * FROM rules WHERE status='active' AND (scope='global' OR scope=?) ORDER BY priority DESC, id").all('universe:' + universeId);
    const rules = rows.map(r => {
      const v = this.version(r.id, r.active_version);
      return {id: r.id, version: v.version, scope: r.scope, priority: r.priority, text: v.text,
        category: v.interpretation.category, coverage: v.interpretation.coverage, note: v.interpretation.note,
        conditions: v.interpretation.conditions, llm_question: v.interpretation.llm_question, interpretation_hash: v.interpretation_hash};
    });
    // Противоречащие правила, утверждённые владельцем с разными приоритетами: действует более приоритетное.
    for (const r of rules) {
      for (const other of rules) {
        if (other === r || other.priority <= r.priority) continue;
        const {conflicts} = analyze({text: r.text, interpretation: {conditions: r.conditions}}, [{...other, interpretation: {conditions: other.conditions}}]);
        if (conflicts.length) r.overridden_by = other.id;
      }
    }
    const ruleset = {seq: this.seq, hash: hashOf(rules.map(r => [r.id, r.version, r.overridden_by ?? null]))};
    return {ruleset, rules};
  }

  list({scope, includeInactive = false} = {}) {
    const rows = this.store.db.prepare('SELECT * FROM rules ORDER BY id').all()
      .filter(r => (!scope || r.scope === scope) && (includeInactive || r.status === 'active' || r.status === 'pending_approval'));
    return rows.map(r => {
      const v = this.version(r.id, r.active_version ?? r.latest_version);
      return {id: r.id, scope: r.scope, status: r.status, priority: r.priority, active_version: r.active_version,
        latest_version: r.latest_version, text: v.text, category: v.interpretation.category, coverage: v.interpretation.coverage};
    });
  }

  history(ruleId) {
    const r = this.rule(ruleId);
    const versions = [];
    for (let v = 1; v <= r.latest_version; v++) versions.push(this.version(ruleId, v));
    const log = this.store.db.prepare('SELECT seq, action, version, principal, role, details_json, ruleset_seq, created_at FROM rule_log WHERE rule_id=? ORDER BY seq').all(ruleId)
      .map(x => ({...x, details: JSON.parse(x.details_json), details_json: undefined}));
    return {rule: {id: r.id, scope: r.scope, status: r.status, priority: r.priority, active_version: r.active_version, latest_version: r.latest_version}, versions, log};
  }

  existingFor(scope, excludeId) {
    // Для анализа: правила той же области и глобальные (глобальные сравниваются со всеми).
    const rows = this.store.db.prepare("SELECT * FROM rules WHERE status IN ('active','pending_approval','disabled') AND id<>?").all(excludeId ?? '');
    return rows.filter(r => scope === 'global' || r.scope === 'global' || r.scope === scope).map(r => {
      const v = this.version(r.id, r.active_version ?? r.latest_version);
      return {id: r.id, version: v.version, scope: r.scope, status: r.status, text: v.text, interpretation: v.interpretation};
    });
  }

  propose({principal, scope, text, priority = 50, source_name = null, source_line = null}) {
    if (typeof text !== 'string' || !text.trim()) fail('INVALID_INPUT', 'Пустой текст правила.');
    if (text.length > LIMIT_RULE) fail('INVALID_INPUT', `Правило длиннее ${LIMIT_RULE} символов.`);
    const interpretation = compileRule(text);
    const analysis = this.withConstitution(analyze({text, interpretation}, this.existingFor(scope)), interpretation.conditions);
    const n = Number(this.store.meta('rule_counter', '0')) + 1;
    this.store.setMeta('rule_counter', n);
    const id = `rule-${n}`;
    const full = {...interpretation, analysis};
    this.store.db.prepare('INSERT INTO rules(id,scope,status,priority,active_version,latest_version,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, scope, 'pending_approval', priority, null, 1, principal.id, nowIso());
    this.store.db.prepare('INSERT INTO rule_versions(rule_id,version,original_text,source_name,source_line,priority,interpretation_json,interpretation_hash,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, 1, text, source_name, source_line, priority, JSON.stringify(full), interpretation.interpretation_hash, principal.id, nowIso());
    this.store.ruleLog(id, 'proposed', 1, principal, {scope, priority, source_name, source_line});
    return {rule_id: id, version: 1, scope, priority, status: 'pending_approval', original_text: text, interpretation: full};
  }

  proposeDocument({principal, scope, content, format, source_name, priority}) {
    if (typeof content !== 'string') fail('INVALID_INPUT', 'Документ должен быть текстом.');
    if (content.length > LIMIT_DOC) fail('INVALID_INPUT', `Документ длиннее ${LIMIT_DOC} символов.`);
    if (/[\u0000-\u0008\u000E-\u001F]/.test(content)) fail('INVALID_INPUT', 'Документ содержит двоичные данные; принимаются только TXT и MD.');
    const parts = splitDocument(content, format);
    if (!parts.length) fail('INVALID_INPUT', 'В документе не найдено ни одного правила.');
    if (parts.length > 200) fail('INVALID_INPUT', 'Слишком много правил в одном документе (максимум 200).');
    return parts.map(p => this.propose({principal, scope, text: p.section ? `${p.text}` : p.text, priority, source_name, source_line: p.line}));
  }

  edit({principal, ruleId, text, priority}) {
    const r = this.rule(ruleId);
    if (r.status === 'archived') fail('RULE_ARCHIVED', 'Архивное правило сначала нужно восстановить.');
    if (text.length > LIMIT_RULE) fail('INVALID_INPUT', `Правило длиннее ${LIMIT_RULE} символов.`);
    const interpretation = compileRule(text);
    const analysis = this.withConstitution(analyze({text, interpretation}, this.existingFor(r.scope, ruleId)), interpretation.conditions);
    const version = r.latest_version + 1;
    const prio = priority ?? r.priority;
    this.store.db.prepare('INSERT INTO rule_versions(rule_id,version,original_text,source_name,source_line,priority,interpretation_json,interpretation_hash,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(ruleId, version, text, null, null, prio, JSON.stringify({...interpretation, analysis}), interpretation.interpretation_hash, principal.id, nowIso());
    this.store.db.prepare('UPDATE rules SET latest_version=? WHERE id=?').run(version, ruleId);
    if (r.status === 'pending_approval' && r.active_version == null) this.store.db.prepare('UPDATE rules SET priority=? WHERE id=?').run(prio, ruleId);
    this.store.ruleLog(ruleId, 'edited', version, principal, {previous_version: r.latest_version, note: 'новая версия ждёт утверждения; прежняя действует до утверждения'});
    return {rule_id: ruleId, version, status: r.active_version ? r.status : 'pending_approval', active_version: r.active_version, interpretation: {...interpretation, analysis}};
  }

  approve({principal, ruleId, version, interpretationHash, acknowledgeConflicts = false, categoryOverride, conditions}) {
    const r = this.rule(ruleId);
    const v = this.version(ruleId, version);
    if (!v) fail('RULE_NOT_FOUND', `Нет версии ${version}.`);
    if (version !== r.latest_version) fail('STALE_VERSION', 'Утверждать можно только последнюю версию правила.');
    if (r.active_version === version) fail('ALREADY_ACTIVE', 'Эта версия уже действует.');
    if (interpretationHash !== v.interpretation_hash) fail('INTERPRETATION_MISMATCH', 'Хеш интерпретации не совпадает: перечитайте интерпретацию перед утверждением.');
    let interp = v.interpretation;
    if (conditions) {
      // Владелец может явно задать условия из фиксированной библиотеки — это делает правило проверяемым кодом.
      for (const c of conditions) if (!CODE_CONDITIONS.includes(c.kind)) fail('INVALID_CONDITION', `Условие ${c.kind} не поддерживается кодом.`);
      interp = {...interp, conditions, category: 'code', coverage: 'owner_defined',
        note: 'Условия заданы владельцем вручную; код проверяет только их, смысл текста шире условий может не охватываться.'};
    }
    if (categoryOverride) {
      if (categoryOverride === 'code' && !interp.conditions.some(c => CODE_CONDITIONS.includes(c.kind))) {
        fail('CATEGORY_NOT_ENFORCEABLE', 'Нельзя объявить правило строго контролируемым кодом без проверяемых условий.');
      }
      if (CATEGORY_RANK[categoryOverride] > CATEGORY_RANK[interp.category] && categoryOverride === 'code') {
        fail('CATEGORY_NOT_ENFORCEABLE', 'Повышение до категории code возможно только через явные условия.');
      }
      interp = {...interp, category: categoryOverride, note: interp.note + ` Категория изменена владельцем на «${categoryOverride}».`};
      if (categoryOverride === 'llm' && !interp.llm_question) interp.llm_question = `Соблюдено ли в повествовании правило: «${v.text.slice(0, 1500)}»?`;
    }
    // Конституция выше правил владельцев: противоречащее ей правило не утверждается ни с каким подтверждением.
    const against = this.constitutionConflictsOf(interp.conditions);
    if (against.length) fail('CONSTITUTION_CONFLICT', `Правило противоречит конституции (${against.map(c => c.article).join(', ')}). Владелец может уточнять конституцию, но не отменять и не ослаблять её.`, {details: {constitution_conflicts: against}});
    const analysis = analyze({text: v.text, interpretation: interp}, this.existingFor(r.scope, ruleId).filter(x => x.status === 'active'));
    if ((analysis.conflicts.length || analysis.duplicates.length) && !acknowledgeConflicts) {
      fail('RULE_CONFLICT', 'Правило противоречит действующим или дублирует их. Подтвердите acknowledge_conflicts или измените правило.', {details: analysis});
    }
    for (const c of analysis.conflicts) {
      const other = this.rule(c.rule_id);
      if (other.priority === v.priority) fail('RULE_CONFLICT', `Противоречие с ${c.rule_id} при равном приоритете ${v.priority}: задайте разные приоритеты.`, {details: analysis});
    }
    const finalHash = hashOf(interp);
    if (conditions || categoryOverride) {
      // Сохраняем утверждённую интерпретацию как новую неизменяемую версию с тем же текстом.
      const nv = version + 1;
      this.store.db.prepare('INSERT INTO rule_versions(rule_id,version,original_text,source_name,source_line,priority,interpretation_json,interpretation_hash,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(ruleId, nv, v.text, v.source_name, v.source_line, v.priority, JSON.stringify({...interp, analysis}), finalHash, principal.id, nowIso());
      this.store.db.prepare('UPDATE rules SET latest_version=? WHERE id=?').run(nv, ruleId);
      this.store.ruleLog(ruleId, 'owner_interpretation', nv, principal, {from_version: version, category: interp.category});
      version = nv;
    }
    this.store.db.prepare("UPDATE rules SET status='active', active_version=?, priority=? WHERE id=?").run(version, v.priority, ruleId);
    const seq = this.store.ruleLog(ruleId, 'activated', version, principal, {interpretation_hash: finalHash, category: interp.category, acknowledged: analysis});
    return {rule_id: ruleId, version, status: 'active', category: interp.category, coverage: interp.coverage, ruleset_seq: seq};
  }

  reject({principal, ruleId, version, reason}) {
    const r = this.rule(ruleId);
    this.store.ruleLog(ruleId, 'rejected', version, principal, {reason});
    if (!r.active_version) this.store.db.prepare("UPDATE rules SET status='rejected' WHERE id=?").run(ruleId);
    return {rule_id: ruleId, version, status: r.active_version ? r.status : 'rejected'};
  }

  setStatus({principal, ruleId, action, reason}) {
    const r = this.rule(ruleId);
    const map = {disable: ['active', 'disabled'], enable: ['disabled', 'active'], archive: [null, 'archived'], restore: ['archived', null]};
    const [from, to] = map[action] ?? fail('INVALID_INPUT', 'Неизвестное действие.');
    if (r.status === 'suspended' && action !== 'archive') fail('SUSPENDED_BY_CONSTITUTION', 'Правило приостановлено конституцией; его можно изменить (edit_rule) или архивировать.');
    if (from && r.status !== from) fail('INVALID_STATE', `Действие ${action} невозможно в статусе ${r.status}.`);
    if (action === 'archive' && r.status === 'archived') fail('INVALID_STATE', 'Правило уже в архиве.');
    const target = to ?? (r.active_version ? 'disabled' : 'pending_approval');
    if (target === 'active' && !r.active_version) fail('INVALID_STATE', 'У правила нет утверждённой версии.');
    if (target === 'active') {
      const against = this.constitutionConflictsOf(this.version(ruleId, r.active_version).interpretation.conditions);
      if (against.length) fail('CONSTITUTION_CONFLICT', 'Правило противоречит действующей конституции.', {details: {constitution_conflicts: against}});
    }
    this.store.db.prepare('UPDATE rules SET status=? WHERE id=?').run(target, ruleId);
    const seq = this.store.ruleLog(ruleId, {disable: 'disabled', enable: 'enabled', archive: 'archived', restore: 'restored'}[action], r.active_version, principal, {reason: reason ?? '', from: r.status, to: target});
    return {rule_id: ruleId, status: target, ruleset_seq: seq};
  }

  constitutionConflictsOf(conditions) { return constitutionConflicts(this.constitution?.current() ?? null, conditions ?? []); }
  withConstitution(analysis, conditions) {
    const c = this.constitutionConflictsOf(conditions);
    return c.length ? {...analysis, constitution_conflicts: c} : analysis;
  }

  /**
   * После принятия новой редакции конституции: противоречащие ей действующие правила приостанавливаются
   * (не удаляются) с указанием статьи и причины; приостановленные, которые больше не противоречат, восстанавливаются.
   */
  reconcileWithConstitution(principal) {
    const suspended = [], restored = [];
    for (const r of this.store.db.prepare("SELECT * FROM rules WHERE status IN ('active','suspended') ORDER BY id").all()) {
      const against = this.constitutionConflictsOf(this.version(r.id, r.active_version).interpretation.conditions);
      if (r.status === 'active' && against.length) {
        this.store.db.prepare("UPDATE rules SET status='suspended' WHERE id=?").run(r.id);
        this.store.ruleLog(r.id, 'suspended_by_constitution', r.active_version, principal, {conflicts: against, constitution_version: this.constitution.activeVersion()});
        suspended.push({rule_id: r.id, conflicts: against});
      } else if (r.status === 'suspended' && !against.length) {
        this.store.db.prepare("UPDATE rules SET status='active' WHERE id=?").run(r.id);
        this.store.ruleLog(r.id, 'restored_by_constitution', r.active_version, principal, {constitution_version: this.constitution.activeVersion()});
        restored.push({rule_id: r.id});
      }
    }
    return {rules_suspended: suspended, rules_restored: restored};
  }

  /** Проверка повествования по набору правил, зафиксированному за ходом. */
  evaluate(snapshot, {narration, speech}) {
    const violations = [], passed = [], llm = [], artistic = [], skipped = [];
    for (const rule of snapshot.rules) {
      if (rule.overridden_by) { skipped.push({rule_id: rule.id, reason: `перекрыто более приоритетным ${rule.overridden_by}`}); continue; }
      let codeFail = false;
      for (const c of rule.conditions) {
        if (!CODE_CONDITIONS.includes(c.kind)) continue;
        const v = checkCondition(c, {narration, speech});
        if (v) { codeFail = true; violations.push({rule_id: rule.id, rule_version: rule.version, condition: conditionKey(c), checked_by: 'code', ...v}); }
      }
      if (rule.category === 'llm') llm.push({id: `rule:${rule.id}@${rule.version}`, rule_id: rule.id, rule_version: rule.version, kind: 'rule', question: rule.llm_question, code_checked_part_failed: codeFail});
      else if (rule.category === 'artistic') artistic.push({rule_id: rule.id, rule_version: rule.version, text: rule.text, status: 'не проверяется: художественная инструкция'});
      else if (!codeFail) passed.push({rule_id: rule.id, rule_version: rule.version});
    }
    return {violations, passed, llm_checklist: llm, artistic_unverified: artistic, skipped};
  }
}
