import{readFileSync}from'node:fs';import{runInNewContext}from'node:vm';import assert from'node:assert/strict';
const html=readFileSync(new URL('v5-mock.html',import.meta.url),'utf8');const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);new Function(scripts.join('\n'));
const source=scripts.join('\n').split('// CAMERA_MODEL_START')[1].split('// CAMERA_MODEL_END')[0];const{zoomCamera,fitCamera}=runInNewContext(source+'\n({zoomCamera,fitCamera})');
const old={x:30,y:-20,z:.8},cursor={x:180,y:250},next=zoomCamera(old,1.6,cursor);
assert(Math.abs((cursor.x-next.x)/next.z-(cursor.x-old.x)/old.z)<1e-9);
assert(Math.abs((cursor.y-next.y)/next.z-(cursor.y-old.y)/old.z)<1e-9);
assert.equal(zoomCamera(old,20,cursor).z,3);assert.equal(zoomCamera(old,0,cursor).z,.25);
const fit=fitCamera(704,484,640,480);assert(Math.abs(fit.x*2+704*fit.z-640)<1e-9);assert(Math.abs(fit.y*2+484*fit.z-480)<1e-9);
assert.deepEqual(old,{x:30,y:-20,z:.8});console.log('PASS syntax, cursor-anchor invariance, zoom bounds, centered fit, input isolation. Real pointer/wheel UI NOT_RUN.');
