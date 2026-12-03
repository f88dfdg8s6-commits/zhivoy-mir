// Хранение конституции: версии в неизменяемой таблице rule_versions (rule_id = 'constitution'),
// действия — в подписанном журнале rule_log. Конституция не входит в таблицу rules, поэтому её нельзя
// отключить, архивировать или перекрыть приоритетом как обычное правило.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {parseConstitution, quotedTerms} from './text.js';
import {fail, hashOf, nowIso} from '../util.js';

const ID = 'constitution';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const BUNDLED_TEXT_PATH = join(ROOT, 'constitution', 'living-world.txt');
export const ENFORCEMENT_PATH = join(ROOT, 'constitution', 'enforcement.json');

let enforcementCache = null;
export function enforcementRegistry() {
  enforcementCache ??= JSON.parse(readFileSync(ENFORCEMENT_PATH, 'utf8'));
  return enforcementCache;
}

export const LEVELS = {
  code: 'обеспечено кодом',
  code_partial: 'частично кодом; остальное — контролёр или рассказчик',
  controller: 'проверяет независимый контролёр (строгий режим); в обычном режиме не проверено',
  instruction: 'только инструкция рассказчику; кодом не проверяется'
};

/** Противоречит ли правило владельца конституции: только по проверяемым условиям, со ссылкой на статью. */
export function constitutionConflicts(parsed, conditions = []) {
  if (!parsed) return [];
  const art = n => parsed.articles.find(a => a.number === n);
  const out = [];
  const k13 = art(13);
  const norm = t => String(t).toLowerCase().replace(/ё/g, 'е').trim();
  // Прямо разрешённые статьёй 13 слова — из предложения со словом «разрешены» в её собственном тексте.
  const permitted = k13 ? k13.text.split(/(?<=[.!?])\s+|\n/).filter(s => /разрешен/i.test(s)).flatMap(quotedTerms).map(norm) : [];
  for (const c of conditions) {
    if (c.kind === 'ends_with_question' && art(26)) out.push({article: 'K26', reason: 'правило требует заканчивать ответ вопросом; статья 26 запрещает заканчивать каждый ответ вопросами к игроку'});
    if (c.kind === 'paraphrase_player_speech' && art(30)) out.push({article: 'K30', reason: 'правило требует пересказывать речь игрока; статья 30 требует включать реплики и монологи полностью, без краткого пересказа'});
    if (c.kind === 'forbidden_phrase' && permitted.includes(norm(c.phrase))) {
      out.push({article: 'K13', phrase: c.phrase, reason: `правило запрещает слово «${c.phrase}», которое статья 13 прямо разрешает в речи совершеннолетних персонажей`});
    }
  }
  return out;
}

export class ConstitutionStore {
  constructor(store) { this.store = store; this.cache = null; }

  row(version) {
    const r = this.store.db.prepare('SELECT * FROM rule_versions WHERE rule_id=? AND version=?').get(ID, version);
    return r && {version: r.version, text: r.original_text, meta: JSON.parse(r.interpretation_json), hash: r.interpretation_hash, created_by: r.created_by, created_at: r.created_at};
  }
  latestVersion() { return this.store.db.prepare('SELECT MAX(version) v FROM rule_versions WHERE rule_id=?').get(ID)?.v ?? 0; }
  activeVersion() { return Number(this.store.meta('constitution_active', '0')); }

  /** Действующая конституция: разобранный текст, версия и хеш; null, если не принята. */
  current() {
    const v = this.activeVersion();
    if (!v) return null;
    if (this.cache?.version === v) return this.cache;
    const r = this.row(v);
    const parsed = parseConstitution(r.text);
    this.cache = {version: v, hash: r.hash, adopted_by: r.created_by, adopted_at: r.meta.approved_at ?? r.created_at, ...parsed};
    return this.cache;
  }
  /** Конкретная редакция (для хода, записанного при ней). */
  at(version) {
    if (!version) return null;
    if (this.cache?.version === version) return this.cache;
    const r = this.row(version);
    return r && {version, hash: r.hash, ...parseConstitution(r.text)};
  }
  ref() { const c = this.current(); return c ? {version: c.version, hash: c.hash} : null; }

  propose({principal, text, note = ''}) {
    let parsed;
    try { parsed = parseConstitution(text); } catch (e) { fail('INVALID_CONSTITUTION', e.message); }
    if (!parsed.articles.length) fail('INVALID_CONSTITUTION', 'В тексте не найдено ни одной статьи вида «1. ЗАГОЛОВОК».');
    const version = this.latestVersion() + 1;
    const prev = this.current();
    const changed = parsed.articles.filter(a => prev?.articles.find(p => p.id === a.id)?.text !== a.text).map(a => a.id);
    const meta = {status: 'proposed', note, article_count: parsed.articles.length, text_hash: parsed.text_hash, changed_articles: changed,
      removed_articles: (prev?.articles ?? []).filter(p => !parsed.articles.some(a => a.id === p.id)).map(p => p.id)};
    const hash = hashOf({text, version});
    this.store.db.prepare('INSERT INTO rule_versions(rule_id,version,original_text,source_name,source_line,priority,interpretation_json,interpretation_hash,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(ID, version, text, 'constitution', null, 100, JSON.stringify(meta), hash, principal.id, nowIso());
    this.store.ruleLog(ID, 'constitution_proposed', version, principal, {text_hash: parsed.text_hash, changed_articles: changed, note});
    return {version, hash, articles: parsed.articles.map(a => ({id: a.id, title: a.title})), changed_articles: changed, removed_articles: meta.removed_articles,
      enforcement_review_required: changed.filter(id => prev), status: 'proposed'};
  }

  approve({principal, version, hash}) {
    const r = this.row(version) ?? fail('NOT_FOUND', `Нет версии конституции ${version}.`);
    if (r.hash !== hash) fail('INTERPRETATION_MISMATCH', 'Хеш версии конституции не совпадает: перечитайте предложенный текст.');
    if (version !== this.latestVersion()) fail('STALE_VERSION', 'Утверждать можно только последнюю предложенную версию.');
    if (version === this.activeVersion()) fail('ALREADY_ACTIVE', 'Эта версия уже действует.');
    this.store.setMeta('constitution_active', version);
    this.cache = null;
    this.store.ruleLog(ID, 'constitution_adopted', version, principal, {hash});
    return {version, hash, status: 'active'};
  }

  history() {
    const versions = this.store.db.prepare('SELECT version, interpretation_hash, created_by, created_at, interpretation_json FROM rule_versions WHERE rule_id=? ORDER BY version').all(ID)
      .map(r => ({version: r.version, hash: r.interpretation_hash, created_by: r.created_by, created_at: r.created_at, ...JSON.parse(r.interpretation_json)}));
    const log = this.store.db.prepare('SELECT seq, action, version, principal, role, details_json, created_at FROM rule_log WHERE rule_id=? ORDER BY seq').all(ID)
      .map(x => ({seq: x.seq, action: x.action, version: x.version, principal: x.principal, role: x.role, details: JSON.parse(x.details_json), created_at: x.created_at}));
    return {active_version: this.activeVersion(), versions, log};
  }
}
