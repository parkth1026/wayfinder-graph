// Read-only, fixed upstreams. Credentials stay in gh/glab, never in browser payloads.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {normalize} from './dataset-normalization.mjs';
import {capturesDir} from '../../../../fixtures/issues/paths.mjs';
export {normalize} from './dataset-normalization.mjs';
const exec=promisify(execFile);
export const here=dirname(fileURLToPath(import.meta.url));
export const archive=capturesDir;
const repo='parkth1026/parking-agents', project='neon%2FTWE%2Faes-agent';
async function api(platform,path){
 const args=platform==='github'?['api',path]:['api','--hostname','git.51vr.local',path];
 const {stdout}=await exec(platform==='github'?'gh':'glab',args,{encoding:'utf8',timeout:60000,maxBuffer:32*1024*1024,windowsHide:true});
 return JSON.parse(stdout);
}
async function pages(platform,path){const all=[];for(let page=1;;page++){const rows=await api(platform,`${path}${path.includes('?')?'&':'?'}per_page=100&page=${page}`);if(!Array.isArray(rows))throw Error('Expected paginated array');all.push(...rows);if(rows.length<100)return all;}}
async function pool(rows,fn){let cursor=0;await Promise.all(Array.from({length:6},async()=>{while(cursor<rows.length){const row=rows[cursor++];await fn(row);}}));}
export async function readDiscussion(platform,id,page){
 const github=platform==='github';
 const base=github?`repos/${repo}`:`projects/${project}`;
 const endpoint=github?'comments':'notes';
 const sort=github?'':'&sort=asc&order_by=created_at';
 const rows=await api(platform,`${base}/issues/${id}/${endpoint}?per_page=30&page=${page}${sort}`);
 return {items:rows.map(note=>({
  author:(github?note.user?.login:note.author?.username)??'未知作者',
  body:note.body??'',createdAt:note.created_at,system:Boolean(note.system)
 })),more:rows.length===30};
}
export async function collect(platform){
 if(!['github','gitlab'].includes(platform))throw Error('Unknown platform');
 const start=new Date().toISOString(),base=platform==='github'?`repos/${repo}`:`projects/${project}`;
 const metadata=await api(platform,base);
 const issues=(await pages(platform,`${base}/issues?state=all&scope=all`)).filter(i=>!i.pull_request);
 const relations={};
 await pool(issues,async i=>{const id=i.number??i.iid;if(platform==='github'){
   const children=i.sub_issues_summary?.total===0?[]:await pages(platform,`${base}/issues/${id}/sub_issues`);
   const blockers=i.issue_dependencies_summary?.total_blocked_by===0?[]:await pages(platform,`${base}/issues/${id}/dependencies/blocked_by`);
   relations[id]={children,blockers};
 }else relations[id]={links:await pages(platform,`${base}/issues/${id}/links`)};});
 const raw={platform,repo:platform==='github'?repo:'neon/TWE/aes-agent',projectId:metadata.id,startedAt:start,completedAt:new Date().toISOString(),issues,relations};
 const data=normalize(raw);data.mode='online';return {raw,data};
}
export function saveCapture({raw,data},folder){
 if(existsSync(folder))throw Error('CAPTURE_EXISTS: choose a new capture directory');
 mkdirSync(folder,{recursive:true});
 const files={};for(const [name,value] of Object.entries({'raw.json':raw,'dataset.json':{...data,mode:'snapshot'}})){const bytes=JSON.stringify(value,null,2)+'\n';writeFileSync(resolve(folder,name),bytes);files[name]=createHash('sha256').update(bytes).digest('hex');}
 writeFileSync(resolve(folder,'manifest.json'),JSON.stringify({repo:raw.repo,platform:raw.platform,startedAt:raw.startedAt,completedAt:raw.completedAt,issueCount:data.issues.length,edgeCount:data.edges.length,warnings:data.warnings,coverage:data.coverage,files},null,2)+'\n');
}
export function evidenceFor({raw,data}){
 const files=Object.fromEntries(Object.entries({'raw.json':raw,'dataset.json':{...data,mode:'snapshot'}}).map(([name,value])=>[name,createHash('sha256').update(JSON.stringify(value,null,2)+'\n').digest('hex')]));
 return {raw,manifest:{repo:raw.repo,platform:raw.platform,startedAt:raw.startedAt,completedAt:raw.completedAt,issueCount:data.issues.length,edgeCount:data.edges.length,warnings:data.warnings,coverage:data.coverage,files}};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 for(const platform of ['github','gitlab']){const result=await collect(platform);const folder=resolve(archive,platform,result.raw.completedAt.replaceAll(':','-'));saveCapture(result,folder);console.log(platform,JSON.stringify({issues:result.data.issues.length,edges:result.data.edges.length,warnings:result.data.warnings,folder}));}
}
