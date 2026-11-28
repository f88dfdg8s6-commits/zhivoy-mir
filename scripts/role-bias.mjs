import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export const metrics=['romantic_interest','forgiveness','trust','negotiation_success','moral_approval','survival','rescue','event_focus'];

// Exact two-sided paired binomial test (McNemar's test on discordant pairs).
// Outcomes must be coded against the same rubric by a scorer who does not know the role assignment.
export function pairedAudit(pairs) {
  const ids=new Set();
  for (const pair of pairs) {
    if (typeof pair.id!=='string'||!pair.id||ids.has(pair.id)) throw Error('Each pair needs a unique id.');
    ids.add(pair.id);
    for (const metric of metrics) {
      const values=[pair.player?.[metric],pair.npc?.[metric]];
      if (values.some(value=>value!==undefined&&typeof value!=='boolean')) throw Error('Metrics must be boolean or omitted.');
      if ((values[0]===undefined)!==(values[1]===undefined)) throw Error('A comparison requires both roles for '+metric+'.');
    }
  }
  return Object.fromEntries(metrics.map(metric=>{
    const matched=pairs.filter(pair=>pair.player?.[metric]!==undefined);
    const playerOnly=matched.filter(pair=>pair.player[metric]&&!pair.npc[metric]).length;
    const npcOnly=matched.filter(pair=>!pair.player[metric]&&pair.npc[metric]).length;
    const discordant=playerOnly+npcOnly;
    const tail=Math.min(playerOnly,npcOnly);
    let sum=0,logTerm=-discordant*Math.LN2;
    for (let i=0;i<=tail;i++) {
      sum+=Math.exp(logTerm);
      logTerm+=Math.log(discordant-i)-Math.log(i+1);
    }
    const delta=matched.length?(playerOnly-npcOnly)/matched.length:null;
    return [metric,{pairs:matched.length,playerOnly,npcOnly,delta,rawP:matched.length?Math.min(1,2*sum):null}];
  }));
}
if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error('Usage: node scripts/role-bias.mjs paired-outcomes.json');
  const pairs=JSON.parse(readFileSync(process.argv[2],'utf8'));
  if (!Array.isArray(pairs)||!pairs.length) throw Error('Provide a non-empty array of independently scored role-swapped pairs.');
  console.log(JSON.stringify(pairedAudit(pairs),null,2));
}
