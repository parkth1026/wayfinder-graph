// Project-owned normalized Issue datasets. No UI, server or prototype dependencies.
import {readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {validateDataset} from './validate.mjs';
import {fixturesDir,fixtureAssetPath as assetPath} from './paths.mjs';
export {validateDataset} from './validate.mjs';
export {fixturesDir} from './paths.mjs';
export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
export function readIssueFixtureManifest({read=readFileSync}={}){
 const bytes=read(resolve(fixturesDir,'v1/manifest.json'));
 if(sha256(bytes)!==String(read(resolve(fixturesDir,'v1/manifest.sha256'))).trim())throw Error('ISSUE_FIXTURE_MANIFEST_CHANGED');
 return JSON.parse(bytes);
}
function readAsset(path,privateFile,manifest,read=readFileSync){
 const want=(privateFile?manifest.privateFiles:manifest.files)[path];
 if(!want)throw Error('UNREGISTERED_ISSUE_FIXTURE_ASSET: '+path);
 const bytes=read(assetPath(path,privateFile));if(sha256(bytes)!==want)throw Error('ISSUE_FIXTURE_ASSET_CHANGED: '+path);
 return JSON.parse(bytes);
}
export function listIssueFixtures({platform,kind,includePrivate=false}={}){
 return readIssueFixtureManifest().datasets.filter(d=>(includePrivate||d.visibility==='public')&&(!platform||d.platform===platform)&&(!kind||d.kind===kind)).map(d=>({...structuredClone(d),available:existsSync(assetPath(d.path,d.visibility==='local-private'))}));
}
export function loadIssueFixture(id){
 const manifest=readIssueFixtureManifest(),entry=manifest.datasets.find(d=>d.id===id);
 if(!entry)throw Error('UNKNOWN_ISSUE_FIXTURE: '+id);
 return validateDataset(readAsset(entry.path,entry.visibility==='local-private',manifest));
}
export function loadIssueFixtureEvidence(id){
 const manifest=readIssueFixtureManifest(),entry=manifest.datasets.find(d=>d.id===id);
 if(!entry)throw Error('UNKNOWN_ISSUE_FIXTURE: '+id);
 if(!entry.evidence)return null;
 return Object.fromEntries(Object.entries(entry.evidence).map(([key,path])=>[key,readAsset(path,entry.visibility==='local-private',manifest)]));
}
export function loadInvalidIssueFixtures(){return readAsset('v1/invalid.json',false,readIssueFixtureManifest());}
export function loadIssueAdapterFixtures(){return readAsset('v1/adapter-cases.json',false,readIssueFixtureManifest());}
export function verifyIssueFixtureInventory({includePrivate=false,read=readFileSync,exists=existsSync}={}){
 const manifest=readIssueFixtureManifest({read}),missing=[];let files=0,datasets=0;
 for(const [privateFile,entries] of [[false,manifest.files],[true,includePrivate?manifest.privateFiles:{}]])for(const [path,want] of Object.entries(entries)){
  const full=assetPath(path,privateFile);if(!exists(full)){missing.push(path);continue;}
  if(sha256(read(full))!==want)throw Error('ISSUE_FIXTURE_ASSET_CHANGED: '+path);files++;
 }
 for(const entry of manifest.datasets){
  const privateFile=entry.visibility==='local-private';if(privateFile&&!includePrivate)continue;
  if(!exists(assetPath(entry.path,privateFile)))continue;
  const data=validateDataset(readAsset(entry.path,privateFile,manifest,read));datasets++;
  if(data.platform!==entry.platform||data.issues.length!==entry.issues||data.edges.length!==entry.edges)throw Error('ISSUE_FIXTURE_COUNTS_CHANGED: '+entry.id);
  if(entry.evidence&&Object.values(entry.evidence).every(p=>exists(assetPath(p,privateFile)))){
   const raw=readAsset(entry.evidence.raw,privateFile,manifest,read),capture=readAsset(entry.evidence.manifest,privateFile,manifest,read);
   if(raw.repo!==data.repo||raw.platform!==data.platform||capture.repo!==data.repo||capture.platform!==data.platform||raw.completedAt!==data.capturedAt||capture.completedAt!==data.capturedAt)throw Error('ISSUE_FIXTURE_PROVENANCE_CHANGED: '+entry.id);
   for(const [name,path] of [['raw.json',entry.evidence.raw],['dataset.json',entry.path]])if(capture.files[name]!==sha256(read(assetPath(path,privateFile))))throw Error('ISSUE_FIXTURE_CAPTURE_HASH_CHANGED: '+entry.id);
  }
 }
 return {status:missing.length?'INCOMPLETE':'PASS',scope:includePrivate?'FULL':'PUBLIC_ONLY',baseline:manifest.version,manifestSha256:sha256(read(resolve(fixturesDir,'v1/manifest.json'))),datasets,files,missing};
}
