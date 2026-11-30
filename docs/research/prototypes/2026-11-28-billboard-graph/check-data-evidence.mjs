import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {here,evidenceFor} from './real-data.mjs';
import {verifyDataEvidence} from './data-evidence.mjs';
import {checkGoldenInventory} from './golden-inventory.mjs';
import {loadIssueFixture,loadIssueFixtureEvidence} from '../../../../fixtures/index.mjs';
import {fixturesDir} from '../../../../fixtures/issues/paths.mjs';
const dataset=loadIssueFixture('recorded-github-parking-agents-20261129'),{raw,manifest}=loadIssueFixtureEvidence('recorded-github-parking-agents-20261129');
assert.equal((await verifyDataEvidence(dataset,{raw,manifest})).status,'PASS');
assert.equal((await verifyDataEvidence(dataset,null)).status,'UNVERIFIED');
for(const field of ['raw','dataset','manifest']){
 const altered=structuredClone({raw,dataset,manifest});
 if(field==='raw')altered.raw.issues[0].title+=' changed';
 if(field==='dataset')altered.dataset.issues[0].title+=' changed';
 if(field==='manifest')altered.manifest.issueCount++;
 await assert.rejects(()=>verifyDataEvidence(altered.dataset,{raw:altered.raw,manifest:altered.manifest}));
}
// Even self-consistent fresh hashes cannot hide a wrong projection.
const altered=structuredClone(dataset);altered.issues[0].title+=' changed';
await assert.rejects(()=>verifyDataEvidence(altered,evidenceFor({raw,data:altered})),/重放/);
const missing=checkGoldenInventory({exists:path=>!path.startsWith(resolve(fixturesDir,'v1/recorded/gitlab-aes-agent-2026-11-29'))});
assert.equal(missing.status,'INCOMPLETE');assert(missing.missing.length>0);
const frozen=spawnSync(process.execPath,[resolve(here,'fixtures/golden/freeze.mjs'),'--version=v1'],{encoding:'utf8',windowsHide:true});assert.notEqual(frozen.status,0);assert.match(frozen.stderr,/BASELINE_EXISTS/);
console.log('PASS: recorded proof, unverified import, 4 tamper checks, missing private evidence and overwrite refusal');
