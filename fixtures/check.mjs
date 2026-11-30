import './issues/check.mjs';
import {verifyPlatformApiFixtures} from './platform-api/index.mjs';
import {dataPaths} from './issues/paths.mjs';
import {mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {verifyFixtureLayout} from './layout-check.mjs';
const report=verifyPlatformApiFixtures(),folder=resolve(dataPaths.results,'platform-api');mkdirSync(folder,{recursive:true});writeFileSync(resolve(folder,'verification.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
const layout=verifyFixtureLayout(),layoutFolder=resolve(dataPaths.results,'fixture-layout');mkdirSync(layoutFolder,{recursive:true});writeFileSync(resolve(layoutFolder,'verification.json'),JSON.stringify(layout,null,2)+'\n');console.log(JSON.stringify(layout,null,2));
