// Серверное хранилище на node:sqlite. Журналы событий, версий правил и безопасности
// только дополняются (UPDATE/DELETE запрещены триггерами) и связаны HMAC-цепочкой,
// ключ которой хранится на сервере и никогда не возвращается клиентам.
import {DatabaseSync} from 'node:sqlite';
import {existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {isV36} from './lite/rules.js';
import {EngineError, fail, hmac, nowIso, randomToken, safeEqualHex, sha256} from './util.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS principals (
  id TEXT PRIMARY KEY, role TEXT NOT NULL, universes TEXT NOT NULL, character_id TEXT,
  token_hash TEXT NOT NULL UNIQUE, label TEXT, revoked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS universes (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL,
  state_hash TEXT NOT NULL, head_mac TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (
  universe_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL,
  payload_json TEXT NOT NULL, prev_mac TEXT NOT NULL, mac TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (universe_id, seq));
CREATE TABLE IF NOT EXISTS idempotency (
  principal TEXT NOT NULL, operation_id TEXT NOT NULL, request_hash TEXT NOT NULL, response_json TEXT NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY (principal, operation_id));
CREATE TABLE IF NOT EXISTS rules (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, status TEXT NOT NULL, priority INTEGER NOT NULL,
  active_version INTEGER, latest_version INTEGER NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rule_versions (
  rule_id TEXT NOT NULL, version INTEGER NOT NULL, original_text TEXT NOT NULL, source_name TEXT, source_line INTEGER,
  priority INTEGER NOT NULL, interpretation_json TEXT NOT NULL, interpretation_hash TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (rule_id, version));
CREATE TABLE IF NOT EXISTS rule_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL, action TEXT NOT NULL, version INTEGER,
  principal TEXT NOT NULL, role TEXT NOT NULL, details_json TEXT NOT NULL, ruleset_seq INTEGER NOT NULL,
  prev_mac TEXT NOT NULL, mac TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS security_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, principal TEXT, role TEXT, action TEXT NOT NULL, target TEXT,
  reason TEXT NOT NULL, created_at TEXT NOT NULL);
`;
/*
 * v3.6: защита журнала от старой сборки. Сборки 3.4 и 3.5 не знают правил lite-3.6 и не проверяют версию: они приняли бы
 * такую вселенную за v3.3 и дописали бы в неё ходы по чужим правилам — журнал перестал бы воспроизводиться, а он
 * только дополняется. Поэтому запись в журнал вселенной lite-3.6 возможна лишь при открытом затворе, который открывает
 * внутри своей транзакции только знающая сборка; у старой запись прерывается целиком. Таблица создаётся при первой
 * вселенной lite-3.6: базы без таких вселенных не меняются.
 */
const GUARD = `
CREATE TABLE IF NOT EXISTS universe_guard (universe_id TEXT PRIMARY KEY, rules TEXT NOT NULL, open INTEGER NOT NULL DEFAULT 0);
CREATE TRIGGER IF NOT EXISTS events_rules_guard BEFORE INSERT ON events
  WHEN EXISTS (SELECT 1 FROM universe_guard g WHERE g.universe_id = NEW.universe_id AND g.open <> 1)
  BEGIN SELECT RAISE(ABORT, 'RULES_UNSUPPORTED: universe requires a build that knows its rules'); END;`;
const APPEND_ONLY = ['events', 'rule_versions', 'rule_log', 'security_log'];

export class Store {
  constructor(path, {secret} = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), {recursive: true});
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    this.db.exec(SCHEMA);
    for (const t of APPEND_ONLY) {
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, 'append-only'); END;
        CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, 'append-only'); END;`);
    }
    // Ключ HMAC: переменная окружения или файл рядом с базой (права 0600). Не хранится в базе.
    let key = secret ?? process.env.SOCIAL_ENGINE_SECRET;
    if (!key && path !== ':memory:') {
      const file = join(dirname(path), 'social-engine.key');
      // Непустой журнал без ключа: новый ключ молча разорвал бы цепочку подписей. Ключ нужно вернуть, а не создать.
      if (!existsSync(file) && this.sampleEvents().length) { this.db.close(); fail('KEY_MISSING', 'В базе есть журнал, а файла social-engine.key рядом нет. Верните ключ из резервной копии (он лежит рядом с базой); новый ключ не создан, данные не изменены.'); }
      if (!existsSync(file)) { writeFileSync(file, randomToken(48), {mode: 0o600}); chmodSync(file, 0o600); }
      key = readFileSync(file, 'utf8').trim();
    }
    if (!key) key = randomToken(48);
    Object.defineProperty(this, 'secret', {value: key, enumerable: false, writable: false});
    // Чужой ключ: не сошлась ни одна из проверенных подписей. (Одна не сошлась — это порча записи, её найдёт verify_integrity.)
    const sample = this.sampleEvents();
    if (sample.length > 1 && sample.every(e => !safeEqualHex(this.eventMac(e), e.mac))) {
      this.db.close();
      fail('KEY_MISMATCH', 'Ключ social-engine.key не подходит к этой базе: подписи журнала не сходятся. Верните ключ из той же резервной копии, что и база; данные не изменены.');
    }
  }
  /** Первая и последняя записи журнала — для проверки ключа при открытии. */
  sampleEvents() {
    const q = dir => this.db.prepare(`SELECT * FROM events ORDER BY rowid ${dir} LIMIT 1`).get();
    return [q('ASC'), q('DESC')].filter((e, i, a) => e && (i === 0 || e.mac !== a[0].mac));
  }
  eventMac(e) { return hmac(this.secret, [e.prev_mac, e.universe_id, e.seq, e.type, e.principal, e.role, e.payload_json].join('|')); }
  close() { this.db.close(); }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* уже откатано */ }
      if (e instanceof EngineError) throw e;
      if (/database is locked|SQLITE_BUSY/i.test(String(e?.message))) fail('STORAGE_BUSY', 'Хранилище занято, повторите запрос.', {technical: true, retryable: true});
      throw new EngineError('STORAGE_ERROR', 'Техническая ошибка хранилища: ' + String(e?.message ?? e).slice(0, 200), {technical: true, retryable: true});
    }
  }
  meta(key, fallback = null) { return this.db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? fallback; }
  setMeta(key, value) { this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)); }
  seed(label) { return hmac(this.secret, 'seed:' + label); }

  // ---- Участники и токены ----
  addPrincipal({id, role, universes = '*', character_id = null, label = ''}) {
    const token = randomToken(32);
    this.db.prepare('INSERT INTO principals(id,role,universes,character_id,token_hash,label,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(id, role, JSON.stringify(universes), character_id, sha256(token), label, nowIso());
    return token;
  }
  principalByToken(token) {
    if (typeof token !== 'string' || token.length < 20) return null;
    const row = this.db.prepare('SELECT * FROM principals WHERE token_hash=? AND revoked=0').get(sha256(token));
    if (!row || !safeEqualHex(row.token_hash, sha256(token))) return null;
    return {id: row.id, role: row.role, universes: JSON.parse(row.universes), character_id: row.character_id};
  }
  grantUniverse(principalId, universeId) {
    const row = this.db.prepare('SELECT universes FROM principals WHERE id=?').get(principalId);
    if (!row) return;
    const list = JSON.parse(row.universes);
    if (!Array.isArray(list) || list.includes(universeId)) return; // «*» и «sandbox» уже покрывают новую вселенную
    this.db.prepare('UPDATE principals SET universes=? WHERE id=?').run(JSON.stringify([...list, universeId]), principalId);
  }
  revokePrincipal(id) { this.db.prepare('UPDATE principals SET revoked=1 WHERE id=?').run(id); }

  // ---- Идемпотентность ----
  idem(principal, operationId) {
    return this.db.prepare('SELECT request_hash, response_json FROM idempotency WHERE principal=? AND operation_id=?').get(principal, operationId);
  }
  putIdem(principal, operationId, requestHash, response) {
    this.db.prepare('INSERT INTO idempotency(principal,operation_id,request_hash,response_json,created_at) VALUES(?,?,?,?,?)')
      .run(principal, operationId, requestHash, JSON.stringify(response), nowIso());
  }

  // ---- Вселенные и журнал событий ----
  universe(id) {
    const row = this.db.prepare('SELECT * FROM universes WHERE id=?').get(id);
    if (!row) return null;
    return {id: row.id, owner: row.owner, revision: row.revision, state: JSON.parse(row.state_json), state_hash: row.state_hash, head_mac: row.head_mac};
  }
  universeIds() { return this.db.prepare('SELECT id FROM universes ORDER BY id').all().map(r => r.id); }

  append(universeId, {expectedRevision, events, state, stateHash, principal, owner}) {
    const row = this.db.prepare('SELECT revision, head_mac FROM universes WHERE id=?').get(universeId);
    const revision = row?.revision ?? 0;
    if (expectedRevision !== revision) {
      fail('REVISION_CONFLICT', `Ожидалась ревизия ${expectedRevision}, текущая ${revision}. Перечитайте состояние и повторите.`,
        {technical: true, retryable: true, details: {current_revision: revision}});
    }
    let prev = row?.head_mac ?? 'genesis:' + universeId, seq = revision;
    const guarded = isV36(state);
    if (guarded) {
      this.db.exec(GUARD);
      this.db.prepare('INSERT INTO universe_guard(universe_id, rules, open) VALUES(?,?,1) ON CONFLICT(universe_id) DO UPDATE SET rules=excluded.rules, open=1').run(universeId, state.rules);
    }
    const ins = this.db.prepare('INSERT INTO events(universe_id,seq,type,principal,role,payload_json,prev_mac,mac,created_at) VALUES(?,?,?,?,?,?,?,?,?)');
    for (const e of events) {
      seq++;
      const payload = JSON.stringify(e.payload);
      const mac = hmac(this.secret, [prev, universeId, seq, e.type, principal.id, principal.role, payload].join('|'));
      ins.run(universeId, seq, e.type, principal.id, principal.role, payload, prev, mac, nowIso());
      prev = mac;
    }
    if (guarded) this.db.prepare('UPDATE universe_guard SET open=0 WHERE universe_id=?').run(universeId);
    const json = JSON.stringify(state);
    if (row) this.db.prepare('UPDATE universes SET revision=?, state_json=?, state_hash=?, head_mac=?, updated_at=? WHERE id=?').run(seq, json, stateHash, prev, nowIso(), universeId);
    else this.db.prepare('INSERT INTO universes(id,owner,revision,state_json,state_hash,head_mac,updated_at) VALUES(?,?,?,?,?,?,?)').run(universeId, owner, seq, json, stateHash, prev, nowIso());
    return seq;
  }
  events(universeId, {after = 0, limit = 1000} = {}) {
    return this.db.prepare('SELECT * FROM events WHERE universe_id=? AND seq>? ORDER BY seq LIMIT ?').all(universeId, after, limit)
      .map(r => ({seq: r.seq, type: r.type, principal: r.principal, role: r.role, payload: JSON.parse(r.payload_json), prev_mac: r.prev_mac, mac: r.mac, created_at: r.created_at}));
  }
  /** События заданных видов (полезная нагрузка и номер), по порядку журнала. */
  eventsOfTypes(universeId, types) {
    const q = `SELECT seq, type, payload_json FROM events WHERE universe_id=? AND type IN (${types.map(() => '?').join(',')}) ORDER BY seq`;
    return this.db.prepare(q).all(universeId, ...types).map(r => ({seq: r.seq, type: r.type, payload: JSON.parse(r.payload_json)}));
  }
  verifyChain(universeId) {
    let prev = 'genesis:' + universeId, expected = 1;
    const problems = [];
    for (const r of this.db.prepare('SELECT * FROM events WHERE universe_id=? ORDER BY seq').all(universeId)) {
      if (r.seq !== expected) problems.push(`пропуск в журнале на ${expected}`);
      if (r.prev_mac !== prev) problems.push(`разрыв цепочки на событии ${r.seq}`);
      const mac = hmac(this.secret, [r.prev_mac, universeId, r.seq, r.type, r.principal, r.role, r.payload_json].join('|'));
      if (!safeEqualHex(mac, r.mac)) problems.push(`подпись события ${r.seq} не совпадает`);
      prev = r.mac; expected = r.seq + 1;
    }
    const head = this.db.prepare('SELECT head_mac, revision FROM universes WHERE id=?').get(universeId);
    if (head && (head.head_mac !== prev || head.revision !== expected - 1)) problems.push('заголовок вселенной не соответствует журналу');
    return {ok: problems.length === 0, events: expected - 1, problems};
  }

  // ---- Журнал безопасности ----
  security(principal, action, target, reason) {
    this.db.prepare('INSERT INTO security_log(principal,role,action,target,reason,created_at) VALUES(?,?,?,?,?,?)')
      .run(principal?.id ?? null, principal?.role ?? null, action, target ?? null, reason, nowIso());
  }
  securityLog(limit = 100) { return this.db.prepare('SELECT * FROM security_log ORDER BY seq DESC LIMIT ?').all(limit); }

  // ---- Реестр правил ----
  ruleLog(ruleId, action, version, principal, details) {
    const seq = Number(this.meta('ruleset_seq', '0')) + (['activated', 'disabled', 'enabled', 'archived', 'restored', 'superseded'].includes(action) ? 1 : 0);
    this.setMeta('ruleset_seq', seq);
    const prev = this.db.prepare('SELECT mac FROM rule_log ORDER BY seq DESC LIMIT 1').get()?.mac ?? 'genesis:rules';
    const details_json = JSON.stringify(details ?? {});
    const created = nowIso();
    const mac = hmac(this.secret, [prev, ruleId, action, version ?? '', principal.id, principal.role, details_json, seq].join('|'));
    this.db.prepare('INSERT INTO rule_log(rule_id,action,version,principal,role,details_json,ruleset_seq,prev_mac,mac,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(ruleId, action, version ?? null, principal.id, principal.role, details_json, seq, prev, mac, created);
    return seq;
  }
  verifyRuleLog() {
    let prev = 'genesis:rules';
    const problems = [];
    for (const r of this.db.prepare('SELECT * FROM rule_log ORDER BY seq').all()) {
      if (r.prev_mac !== prev) problems.push(`разрыв цепочки правил на ${r.seq}`);
      const mac = hmac(this.secret, [r.prev_mac, r.rule_id, r.action, r.version ?? '', r.principal, r.role, r.details_json, r.ruleset_seq].join('|'));
      if (!safeEqualHex(mac, r.mac)) problems.push(`подпись записи правил ${r.seq} не совпадает`);
      prev = r.mac;
    }
    return {ok: problems.length === 0, problems};
  }
}
