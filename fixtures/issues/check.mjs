import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {listIssueFixtures,loadIssueFixture,loadIssueFixtureEvidence,loadInvalidIssueFixtures,loadIssueAdapterFixtures,readIssueFixtureManifest,verifyIssueFixtureInventory,validateDataset,fixturesDir} from './index.mjs';
import {dataPaths,fixtureAssetPath} from './paths.mjs';
const includePrivate=process.argv.includes('--full');
const inventory=verifyIssueFixtureInventory({includePrivate});
assert.equal(inventory.status,'PASS',JSON.stringify(inventory));
const entries=listIssueFixtures({includePrivate}),synthetic=entries.filter(e=>e.kind==='synthetic');
assert.equal(synthetic.length,81);assert.equal(new Set(entries.map(e=>e.id)).size,entries.length);
let datasets=0,invalidInputs=0,provenanceChecks=0;
for(const entry of entries){
 const data=loadIssueFixture(entry.id);validateDataset(data);datasets++;
 assert.equal(data.platform,entry.platform);assert.equal(data.issues.length,entry.issues);assert.equal(data.edges.length,entry.edges);
 if(entry.kind==='synthetic'){assert.equal(data.provenance.kind,'synthetic');assert.equal(data.fixtureId,entry.id);}
 const evidence=loadIssueFixtureEvidence(entry.id);
 if(evidence){assert.equal(evidence.raw.repo,data.repo);assert.equal(evidence.manifest.issueCount,data.issues.length);assert.equal(evidence.manifest.edgeCount,data.edges.length);provenanceChecks++;}
 // Mutating one consumer's copy must not change the next consumer's input.
 if(data.issues.length){data.issues[0].title+=' local consumer edit';assert.notEqual(loadIssueFixture(entry.id).issues[0].title,data.issues[0].title);}
}
for(const c of loadInvalidIssueFixtures()){assert.throws(()=>validateDataset(c.data),undefined,c.id);invalidInputs++;}
const adapters=loadIssueAdapterFixtures();assert.equal(adapters.length,15);assert(adapters.every(c=>c.raw&&c.expected));
const singleton=loadIssueFixture('github-singleton');
for(const mutate of [d=>d.mode='bogus',d=>d.capturedAt=42,d=>d.fixtureId=42,d=>d.provenance=[],d=>d.issues[0].parentEvidence=42,d=>d.issues[0].updatedAt=42]){const bad=structuredClone(singleton);mutate(bad);assert.throws(()=>validateDataset(bad));invalidInputs++;}
for(const value of [42,null]){const badEvidence=loadIssueFixture('github-blocks-open-open-internal');badEvidence.edges[0].evidence=value;assert.throws(()=>validateDataset(badEvidence));invalidInputs++;}
// Negative controls only alter bytes in memory; frozen files are never rewritten.
const victim=resolve(fixturesDir,'v1/synthetic/github-singleton.json');
assert.throws(()=>verifyIssueFixtureInventory({read:p=>p===victim?Buffer.concat([readFileSync(p),Buffer.from(' ')]):readFileSync(p)}),/ISSUE_FIXTURE_ASSET_CHANGED/);
const manifest=resolve(fixturesDir,'v1/manifest.json');
assert.throws(()=>verifyIssueFixtureInventory({read:p=>p===manifest?Buffer.concat([readFileSync(p),Buffer.from(' ')]):readFileSync(p)}),/ISSUE_FIXTURE_MANIFEST_CHANGED/);
const privatePaths=new Set(Object.keys(readIssueFixtureManifest().privateFiles).map(p=>fixtureAssetPath(p,true)));
assert.equal(verifyIssueFixtureInventory({includePrivate:true,exists:p=>!privatePaths.has(p)}).status,'INCOMPLETE');
assert.throws(()=>loadIssueFixture('../unregistered'),/UNKNOWN_ISSUE_FIXTURE/);
const receipt={...inventory,datasets,synthetic:synthetic.length,invalidInputs,adapterCapsules:adapters.length,recordedProvenanceChecks:provenanceChecks,negativeControls:3,consumerIsolation:'PASS',scopeLimits:'Data integrity/schema/source evidence only. Adapter capsules are supplied inputs/expected facts; this command does not execute an upstream adapter or UI.'};
const out=resolve(dataPaths.results,'issues');mkdirSync(out,{recursive:true});writeFileSync(resolve(out,includePrivate?'v1-full.json':'v1-public.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt,null,2));
