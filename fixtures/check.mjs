import './issues/check.mjs';
import assert from 'node:assert/strict';
import {loadDemoProjects,sha256} from './index.mjs';
import {verifyPlatformApiFixtures} from './platform-api/index.mjs';
import {dataPaths} from './issues/paths.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {verifyFixtureLayout} from './layout-check.mjs';
assert.equal(sha256(JSON.stringify(loadDemoProjects())),
  '24c511c977e021df723619838e7678c65ff33d3fe75c702cfbef762910d0dc54', 'README_DEMO_V1_CHANGED');
const report=verifyPlatformApiFixtures(),folder=resolve(dataPaths.results,'platform-api');mkdirSync(folder,{recursive:true});writeFileSync(resolve(folder,'verification.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
const layout=verifyFixtureLayout(),layoutFolder=resolve(dataPaths.results,'fixture-layout');mkdirSync(layoutFolder,{recursive:true});writeFileSync(resolve(layoutFolder,'verification.json'),JSON.stringify(layout,null,2)+'\n');console.log(JSON.stringify(layout,null,2));
