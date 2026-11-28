import {api} from './api.js';
import {mainMcp} from './mcp.js';

const assets = __ASSETS__;
const types = {html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8'};
export default {async fetch(request,env) {
  try {
    const path = new URL(request.url).pathname;
    if (path === '/mcp' && request.method === 'POST') return await mainMcp(request,env);
    if (path.startsWith('/api/')) return await api(request,env,path);
    const key = path === '/' ? '/index.html' : path;
    if (!Object.hasOwn(assets,key)) return new Response('Страница не найдена',{status:404});
    const type = types[key.split('.').at(-1)];
    return new Response(request.method === 'HEAD' ? null : assets[key],{headers:{
      'Content-Type':type, 'Cache-Control':'no-cache', 'X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'same-origin', 'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'"
    }});
  } catch (err) {
    console.error(err);
    return Response.json({error:'Не удалось обратиться к хранилищу. Попробуйте ещё раз.'},{status:500,headers:{'Cache-Control':'no-store'}});
  }
}};
