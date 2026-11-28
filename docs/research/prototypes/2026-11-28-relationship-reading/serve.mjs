// PROTOTYPE server. No credentials, upstream requests, product writes or persistence.
import http from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,dirname,extname,sep} from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
import {graphScope} from './baseline-source/server/graph.ts';
import {entries,map,get,edges} from './fixture.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const baseline=resolve(here,'baseline-source/web');
const store={issues:()=>[map,...entries],issue:get,relatesNeighbors:()=>[],relatesPairs:()=>[]};
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.jpg':'image/jpeg','.md':'text/plain; charset=utf-8'};
http.createServer((req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1');
 res.setHeader('Cache-Control','no-store');
 if(u.pathname==='/api/graph'){
  const focus=Number(u.searchParams.get('focus')||103);
  const result=graphScope(store,focus);
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({...result,focus:{iid:focus,title:get(focus)?.title,isMap:focus===100},links:{staleCount:0,truncated:false}}));return;
 }
 if(u.pathname==='/baseline'){
  let html=readFileSync(resolve(baseline,'index.html'),'utf8');
  html=html.replace('href="./styles.css"','href="/current/styles.css"').replace(/<script[^>]*src="[^\"]+"[^>]*><\/script>/g,'');
  html=html.replace('</body>','<script type="module" src="/baseline.mjs"></script></body>');
  res.setHeader('Content-Type',types['.html']);res.end(html);return;
 }
 if(u.pathname.startsWith('/current/')){
  const name=u.pathname.slice('/current/'.length);
  if(!/^[a-z]+\.(js|css)$/.test(name)){res.writeHead(404);res.end();return;}
  const file=resolve(baseline,name.endsWith('.js')?name.replace(/\.js$/,'.ts'):name);
  if(!existsSync(file)){res.writeHead(404);res.end();return;}
  const text=readFileSync(file,'utf8');
  res.setHeader('Content-Type',types[extname(name)]);
  res.end(name.endsWith('.js')?stripTypeScriptTypes(text):text);return;
 }
 const relative=decodeURIComponent(u.pathname==='/'?'/index.html':u.pathname);
 const file=resolve(here,'.'+relative);
 if(!file.startsWith(here+sep)||!existsSync(file)){res.writeHead(404);res.end('Not found');return;}
 res.setHeader('Content-Type',types[extname(file)]||'application/octet-stream');res.end(readFileSync(file));
}).listen(Number(process.env.PROTOTYPE_PORT||4317),'127.0.0.1',()=>console.log('PROTOTYPE http://127.0.0.1:4317 — same fixture, actual current renderer, no upstream'));
