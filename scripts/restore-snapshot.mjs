import {DatabaseSync} from 'node:sqlite';
import {readdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export function restoreV6Snapshot(rows,db,through=6) {
  const existing=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  if (existing.length) throw Error('Restore requires an empty isolated database.');
  const files=readdirSync('drizzle').filter(f=>/^\d{4}_.*\.sql$/.test(f)&&Number(f.slice(0,4))<=through).sort();
  for (const file of files) db.exec(readFileSync('drizzle/'+file,'utf8'));
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name));
  db.exec('BEGIN');
  try {
    for (const row of rows) {
      if (!tables.has(row.source_table)) throw Error('Unknown snapshot table.');
      const data=JSON.parse(row.record);
      const fields=db.prepare('PRAGMA table_info("'+row.source_table+'")').all().map(f=>f.name);
      if (fields.length!==Object.keys(data).length||fields.some(k=>!Object.hasOwn(data,k))) throw Error('Snapshot columns do not match.');
      db.prepare('INSERT INTO "'+row.source_table+'" VALUES ('+fields.map(()=>'?').join(',')+')').run(...fields.map(k=>data[k]));
    }
    if (db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok') throw Error('Snapshot integrity check failed.');
    db.exec('COMMIT');
  } catch (error) {db.exec('ROLLBACK');throw error;}
}
if (process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [snapshot,target,through]=process.argv.slice(2);
  if (!snapshot||!target) throw Error('Provide snapshot JSON and an empty destination SQLite database.');
  restoreV6Snapshot(JSON.parse(readFileSync(snapshot,'utf8')).rows,new DatabaseSync(target),through===undefined?6:Number(through));
}
