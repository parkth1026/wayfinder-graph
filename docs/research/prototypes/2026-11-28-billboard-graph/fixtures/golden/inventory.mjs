import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
export const goldenDir=dirname(fileURLToPath(import.meta.url));
export const prototypeDir=resolve(goldenDir,'../..');
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export const bytesOf=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
export function checkGoldenInventory({version='v1',publicOnly=false,read=path=>readFileSync(path),exists=path=>existsSync(path)}={}){
 if(!/^v[1-9]\d*$/.test(version))throw Error('Invalid baseline version');
 const folder=resolve(goldenDir,version),manifestBytes=read(resolve(folder,'manifest.json'));
 const expected=String(read(resolve(folder,'manifest.sha256'))).trim();
 if(sha256(manifestBytes)!==expected)throw Error('GOLDEN_MANIFEST_CHANGED');
 const manifest=JSON.parse(manifestBytes),checks=[],missing=[];
 for(const [path,hash] of Object.entries(manifest.frozenFiles)){if(sha256(read(resolve(folder,path)))!==hash)throw Error('GOLDEN_FILE_CHANGED: '+path);checks.push(path);}
 for(const [path,hash] of Object.entries(manifest.workingArtifacts)){if(sha256(read(resolve(prototypeDir,path)))!==hash)throw Error('WORKING_FIXTURE_DRIFT: '+path);checks.push(path);}
 for(const [path,hash] of Object.entries(manifest.oracleSources)){if(sha256(read(resolve(prototypeDir,path)))!==hash)throw Error('ORACLE_CHANGED: '+path);checks.push(path);}
 for(const source of manifest.recordedSources){
  if(publicOnly&&source.visibility==='local-private')continue;
  for(const [path,hash] of Object.entries(source.files)){const full=resolve(prototypeDir,path);if(!exists(full)){missing.push(path);continue;}if(sha256(read(full))!==hash)throw Error('RECORDED_SOURCE_CHANGED: '+path);checks.push(path);}
 }
 return {status:missing.length?'INCOMPLETE':'PASS',scope:publicOnly?'PUBLIC_ONLY':'FULL',version,manifestSha256:expected,checks:checks.length,missing,manifest};
}
