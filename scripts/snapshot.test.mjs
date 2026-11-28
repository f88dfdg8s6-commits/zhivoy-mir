import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {restoreV6Snapshot} from './restore-snapshot.mjs';

test('V6 full snapshot restores every source table and preserves nested multiline state in isolation',()=>{
  const source=new DatabaseSync(':memory:');
  for (const file of readdirSync('drizzle').filter(f=>/^000[0-6]_.*\.sql$/.test(f)).sort()) source.exec(readFileSync('drizzle/'+file,'utf8'));
  const tables=source.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  for (const {name} of tables) {
    const columns=source.prepare('PRAGMA table_info('+name+')').all();
    source.prepare('INSERT INTO '+name+' VALUES ('+columns.map(()=>'?').join(',')+')').run(...columns.map(c=>c.name==='owner'?'owner':c.name==='mode'?'survival':c.name==='recall'?'{}':c.type==='INTEGER'?7:'Тест "quoted"\nстрока'));
  }
  source.exec(readFileSync('drizzle/0007_v6_snapshot.sql','utf8'));
  const rows=source.prepare('SELECT * FROM v6_snapshot').all();
  assert.equal(rows.length,tables.length);
  const restored=new DatabaseSync(':memory:');
  restoreV6Snapshot(rows,restored);
  for (const {name} of tables) assert.deepEqual(restored.prepare('SELECT * FROM '+name).all(),source.prepare('SELECT * FROM '+name).all());
  assert.throws(()=>restoreV6Snapshot(rows,restored),/empty isolated database/);
});
