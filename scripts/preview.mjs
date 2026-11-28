import {createServer} from 'node:http';
import {readFileSync,readdirSync} from 'node:fs';
import {Readable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.js';

const sql = new DatabaseSync(':memory:');
for (const file of readdirSync('drizzle').filter(name=>name.endsWith('.sql')).sort()) sql.exec(readFileSync('drizzle/'+file,'utf8'));
const DB = {prepare(query) {
  const statement = sql.prepare(query);
  return {bind(...args) { return {
    first:async()=>statement.get(...args),
    all:async()=>({results:statement.all(...args)}),
    run:()=>statement.columns().length?{results:statement.all(...args)}:{meta:statement.run(...args)}
  }; }};
}, async batch(statements) {
  sql.exec('BEGIN');
  try {
    const results=await Promise.all(statements.map(statement=>statement.run()));
    sql.exec('COMMIT');
    return results;
  } catch (error) {
    sql.exec('ROLLBACK');
    throw error;
  }
}};
const handler = async (req,res)=>{
  const origin = 'http://'+req.headers.host;
  const path = req.url.split('?')[0];
  if (path.startsWith('/api/')) {
    const request = new Request(origin+req.url,{
      method:req.method,headers:{...req.headers,'oai-authenticated-user-id':'local-test'},
      ...(req.method==='GET' ? {} : {duplex:'half',body:Readable.toWeb(req)})
    });
    const response = await api(request,{DB},path).catch(e=>Response.json({error:e.message},{status:500}));
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }
  const name = path==='/' ? 'index.html' : path.slice(1);
  const types = {html:'text/html',js:'text/javascript',css:'text/css'};
  try {
    if (!/^[a-z]+\.(html|css|js)$/.test(name)) throw Error();
    res.writeHead(200,{'Content-Type':types[name.split('.').at(-1)]+'; charset=utf-8','Cache-Control':'no-store'});
    res.end(readFileSync('web/'+name));
  } catch { res.writeHead(404); res.end(); }
};
const portOption = process.argv.indexOf('--port');
const port = portOption<0 ? Number(process.env.PORT ?? 3000) : Number(process.argv[portOption+1]);
createServer(handler).listen(port,'0.0.0.0');
