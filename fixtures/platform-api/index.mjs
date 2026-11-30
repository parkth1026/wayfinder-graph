import {readFileSync,mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {generateDatasets,generateGitHubDatasets,computeExpectations} from './factory.mjs';
import {dataPaths} from '../issues/paths.mjs';
export {generateDatasets,generateGitHubDatasets,computeExpectations};
const here=dirname(fileURLToPath(import.meta.url)),sha=x=>createHash('sha256').update(x).digest('hex');
function materialize(){
 const bytes=readFileSync(resolve(here,'manifest.json'));if(sha(bytes)!==String(readFileSync(resolve(here,'manifest.sha256'))).trim())throw Error('PLATFORM_FIXTURE_MANIFEST_CHANGED');
 const manifest=JSON.parse(bytes);if(sha(readFileSync(resolve(here,'factory.mjs')))!==manifest.factorySha256)throw Error('PLATFORM_FIXTURE_FACTORY_CHANGED');
 const datasets=generateDatasets(),expectations=computeExpectations(datasets),datasetBytes=JSON.stringify(datasets),expectationBytes=JSON.stringify(expectations,null,1);
 if(sha(datasetBytes)!==manifest.datasetSha256||sha(expectationBytes)!==manifest.expectationsSha256||sha(JSON.stringify(generateGitHubDatasets()))!==manifest.githubSha256)throw Error('PLATFORM_FIXTURE_OUTPUT_CHANGED');
 return {datasets,expectations,datasetBytes,expectationBytes,manifest};
}
export function verifyPlatformApiFixtures(){const {manifest}=materialize();return {status:'PASS',version:manifest.version,datasetSha256:manifest.datasetSha256,expectationsSha256:manifest.expectationsSha256,githubSha256:manifest.githubSha256};}
export function ensureFixtures(){
 const {datasets,expectations,datasetBytes,expectationBytes,manifest}=materialize();
 mkdirSync(dataPaths.temporary,{recursive:true});const work=mkdtempSync(join(dataPaths.temporary,'platform-api-'));
 const datasetFile=join(work,'datasets.json'),expectFile=join(work,'expectations.json');writeFileSync(datasetFile,datasetBytes);writeFileSync(expectFile,expectationBytes);
 return {datasetFile,expectFile,datasetSha256:manifest.datasetSha256,expectationsSha256:manifest.expectationsSha256,datasets,expectations};
}
