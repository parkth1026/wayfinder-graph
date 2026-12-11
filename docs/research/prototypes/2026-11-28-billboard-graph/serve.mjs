// Optional preview server. The generated index.html also opens directly offline.
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {collect,evidenceFor,readDiscussion} from './real-data.mjs';
import {loadIssueFixture,loadIssueFixtureEvidence} from '../../../../fixtures/index.mjs';
const file=new URL('./index.html',import.meta.url);
let busy=false;
http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1:4318');
 if(req.headers.host!=='127.0.0.1:4318'||(req.headers.origin&&req.headers.origin!=='http://127.0.0.1:4318')){res.writeHead(403);res.end();return;}
 if(url.pathname==='/api/discussion'){
  const platform=url.searchParams.get('platform'),id=Number(url.searchParams.get('id')),page=Number(url.searchParams.get('page'));
  res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET'||!['github','gitlab'].includes(platform)||![id,page].every(n=>Number.isSafeInteger(n)&&n>0)){
   res.writeHead(400);res.end('{}');return;
  }
  try{res.end(JSON.stringify(await readDiscussion(platform,id,page)));}
  catch{res.writeHead(502);res.end(JSON.stringify({error:'读取讨论失败，请检查平台连接和本机登录状态。'}));}
  return;
 }
 if(url.pathname==='/api/dataset'){
  res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');
  const platform=url.searchParams.get('platform'),mode=url.searchParams.get('mode');
  if(!['github','gitlab'].includes(platform)||!['snapshot','online'].includes(mode)||req.method!=='GET'){res.writeHead(400);res.end('{}');return;}
  if(busy){res.writeHead(409);res.end(JSON.stringify({error:'已有在线采集在进行，请稍后重试'}));return;}
  try{if(mode==='snapshot'){const id=platform==='github'?'recorded-github-parking-agents-20261129':'recorded-gitlab-aes-agent-20261129';res.end(JSON.stringify({dataset:loadIssueFixture(id),evidence:loadIssueFixtureEvidence(id)}));}else{busy=true;const result=await collect(platform);res.end(JSON.stringify({dataset:result.data,evidence:evidenceFor(result)}));}}
  catch{res.writeHead(502);res.end(JSON.stringify({error:'读取失败；请核对本机 gh/glab 登录、网络及归档。未切换数据。'}));}finally{busy=false;}return;
 }
 const asset={'/':{url:file,type:'text/html'},'/prototype.bundle.js':{url:new URL('./prototype.bundle.js',import.meta.url),type:'text/javascript'},'/prototype.bundle.css':{url:new URL('./prototype.bundle.css',import.meta.url),type:'text/css'}}[url.pathname];
 if(!asset){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',asset.type+'; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(readFileSync(asset.url));
}).listen(4318,'127.0.0.1',()=>console.log('Prototype http://127.0.0.1:4318 — snapshot + read-only live APIs'));
