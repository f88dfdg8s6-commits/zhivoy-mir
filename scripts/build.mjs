import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';

const names = ['index.html','style.css','app.js','model.js','import.js','icons.js','life.js'];
const assets = Object.fromEntries(await Promise.all(names.map(async name=>['/'+name,await readFile('web/'+name,'utf8')])));
const [life,model,player,api,worldFactory,controls,judge,risk,validation,legacyIndex,placeIndex,continuity,ownerContinuity,mcpContinuity,mcp,worker] = await Promise.all(['web/life.js','web/model.js','server/player.js','server/api.js','server/world-factory.js','server/controls.js','server/judge.js','server/risk.js','server/validate-turn.js','server/legacy-index.js','server/place-index.js','server/continuity.js','server/continuity-owner.js','server/continuity-mcp.js','server/mcp.js','server/worker.js'].map(path=>readFile(path,'utf8')));
await Promise.all(['dist/server','dist/.openai'].map(path=>mkdir(path,{recursive:true})));
const stripImport = source=>source.replace(/^import .*\n/gm,'');
const full = life.replace(/^export /gm,'')+'\n'+stripImport(model).replace(/^export /gm,'')+'\n'+stripImport(player).replace(/^export /gm,'')+'\n'+stripImport(api).replace(/^export /gm,'')+'\n' + [worldFactory,controls,judge,risk,validation,legacyIndex,placeIndex,continuity,ownerContinuity,mcpContinuity].map(text=>stripImport(text).replace(/^export /gm,'')).join('\n')+'\n'+stripImport(mcp).replace(/^export /gm,'')+'\n'+stripImport(worker).replace('__ASSETS__',()=>JSON.stringify(assets));
await writeFile('dist/server/index.js',full);
await copyFile('.openai/hosting.json','dist/.openai/hosting.json');
