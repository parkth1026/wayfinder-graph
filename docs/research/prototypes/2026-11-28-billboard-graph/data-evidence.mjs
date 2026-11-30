import {validateDataset} from './dataset-validation.mjs';
import {normalize} from './dataset-normalization.mjs';
export const artifactJSON=value=>JSON.stringify(value,null,2)+'\n';
export async function artifactHash(value){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(artifactJSON(value))))].map(b=>b.toString(16).padStart(2,'0')).join('');}
export async function verifyDataEvidence(data,evidence){
 validateDataset(data);
 if(!evidence?.raw||!evidence?.manifest)return {status:'UNVERIFIED',checks:['数据结构通过；未附原始响应与 manifest，来源尚未核验。']};
 const {raw,manifest}=evidence,checks=[];
 const require=(condition,label)=>{if(!condition)throw Error(label+'不一致');checks.push(label+'通过');};
 require(raw.platform===data.platform&&raw.repo===data.repo&&manifest.platform===data.platform&&manifest.repo===data.repo,'仓库与平台');
 require(raw.completedAt===data.capturedAt&&manifest.completedAt===data.capturedAt,'采集时间');
 require(await artifactHash(raw)===manifest.files?.['raw.json'],'原始响应 SHA-256');
 require(await artifactHash({...data,mode:'snapshot'})===manifest.files?.['dataset.json'],'展示数据 SHA-256');
 require(manifest.issueCount===data.issues.length&&manifest.edgeCount===data.edges.length,'事项与关系条数');
 require(artifactJSON(normalize(raw))===artifactJSON({...data,mode:'snapshot'}),'原始响应重放');
 return {status:'PASS',checks,limits:'校验归档完整性与转换一致性；不证明平台记录本身正确，也不证明快照与此刻线上相同。'};
}
