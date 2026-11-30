import {resolve,dirname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
export const fixturesDir=dirname(fileURLToPath(import.meta.url));
export const repoRoot=resolve(fixturesDir,'../..');
export const capturesDir=resolve(fixturesDir,'captures');
export const dataPaths=Object.freeze({
 results:resolve(repoRoot,'data/test-results'),
 temporary:resolve(repoRoot,'data/tmp'),
});
function within(base,path){const full=resolve(base,path),rel=relative(base,full);if(rel.startsWith('..')||isAbsolute(rel))throw Error('FIXTURE_PATH_OUTSIDE_ROOT');return full;}
export function fixtureAssetPath(path,privateFile=false){
 if(!privateFile)return within(fixturesDir,path);
 // v1 manifest names are frozen logical addresses. Only physical storage moves.
 const prefix='data/fixtures/issues/';
 if(!path.startsWith(prefix))throw Error('UNKNOWN_PRIVATE_FIXTURE_ADDRESS');
 return within(fixturesDir,path.slice(prefix.length));
}
