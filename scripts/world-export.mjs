// Turns create_world arguments into a full «Живой мир» JSON export for import on the site.
// Usage: node scripts/world-export.mjs worlds/den-apokalipsisa.create.json > den-apokalipsisa.json
import {readFileSync} from 'node:fs';
import {worldFromSpec,checkSettings} from '../server/world-factory.js';
import {backup} from '../web/model.js';

const file=process.argv[2];
if (!file) { console.error('Укажите файл с аргументами create_world.'); process.exit(1); }
const spec=JSON.parse(readFileSync(file,'utf8'));
checkSettings(spec);
process.stdout.write(await backup(worldFromSpec(spec))+'\n');
