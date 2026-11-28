// Optional preview server. The generated index.html also opens directly offline.
import http from 'node:http';
import {readFileSync} from 'node:fs';
const file=new URL('./index.html',import.meta.url);
http.createServer((req,res)=>{
 if(new URL(req.url,'http://127.0.0.1').pathname!=='/'){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(readFileSync(file));
}).listen(4318,'127.0.0.1',()=>console.log('Prototype http://127.0.0.1:4318 — synthetic data, no upstream'));
