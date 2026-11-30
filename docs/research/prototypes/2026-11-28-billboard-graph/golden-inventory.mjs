// Read the original frozen baseline through data references; never regenerate truth.
import {readFileSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadIssueFixture,loadInvalidIssueFixtures,loadIssueAdapterFixtures} from '../../../../fixtures/index.mjs';
import {fixturesDir,fixtureAssetPath} from '../../../../fixtures/issues/paths.mjs';
import {checkGoldenInventory as frozenInventory,goldenDir,prototypeDir,sha256,bytesOf} from './fixtures/golden/inventory.mjs';
export {goldenDir,prototypeDir,sha256,bytesOf};
const here=dirname(fileURLToPath(import.meta.url));
const legacyPrivate=resolve(here,'../../../../data/billboard-graph');
export function resolveGoldenPath(path){
 path=resolve(path);
 for(const name of ['raw.json','dataset.json','manifest.json']){
  if(path===resolve(here,'datasets/github-2026-11-29',name))return resolve(fixturesDir,'v1/recorded/github-parking-agents-2026-11-29',name);
  if(path===resolve(legacyPrivate,'gitlab/2026-11-29',name))return fixtureAssetPath('data/fixtures/issues/v1/recorded/gitlab-aes-agent-2026-11-29/'+name,true);
 }
 if(path===resolve(here,'fixtures/real-github.json'))return resolve(fixturesDir,'v1/representative/github.json');
 if(path===resolve(here,'fixtures/invalid.json'))return resolve(fixturesDir,'v1/invalid.json');
 if(path===resolve(legacyPrivate,'fixtures/real-gitlab.json'))return fixtureAssetPath('data/fixtures/issues/v1/representative/gitlab.json',true);
 return path;
}
function expand(value){
 if(Array.isArray(value))return value.map(expand);
 if(value&&typeof value==='object'){
  if(Object.keys(value).length===1){
   if(value.$issueFixture)return loadIssueFixture(value.$issueFixture);
   if(value.$invalidIssues)return loadInvalidIssueFixtures();
   if(value.$adapterInputs)return loadIssueAdapterFixtures().map(({id,raw})=>({id,raw}));
  }
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,expand(item)]));
 }
 return value;
}
const virtual=new Map([
 [resolve(here,'fixtures/catalog.json'),'fixtures/catalog.refs.json'],
 [resolve(goldenDir,'v1/inputs.json'),'fixtures/golden/v1/inputs.refs.json'],
]);
export function readGoldenFile(path){const template=virtual.get(resolve(path));return template?bytesOf(expand(JSON.parse(readFileSync(resolve(here,template))))):readFileSync(resolveGoldenPath(path));}
export function existsGoldenFile(path){return virtual.has(resolve(path))||existsSync(resolveGoldenPath(path));}
export function loadGoldenCatalog(){return JSON.parse(readGoldenFile(resolve(here,'fixtures/catalog.json')));}
export function checkGoldenInventory({read=readGoldenFile,exists=existsSync,...options}={}){return frozenInventory({...options,read,exists:path=>virtual.has(resolve(path))||exists(resolveGoldenPath(path))});}
