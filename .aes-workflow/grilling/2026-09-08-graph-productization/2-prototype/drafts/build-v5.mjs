import {readFileSync,writeFileSync} from 'node:fs';
const dir=new URL('./',import.meta.url);
let html=readFileSync(new URL('v4-mock.html',dir),'utf8').replaceAll('draft v4','draft v5').replaceAll('v4 旅程对照物','v5 旅程对照物').replaceAll('对照物 v4','对照物 v5').replaceAll('graph-journey-v4','graph-journey-v5');
html=html.replace('</style>',`.graph-scroll.camera{position:relative;overflow:hidden;display:block;padding:0;touch-action:none;cursor:grab;overscroll-behavior:contain}.graph-scroll.camera.dragging{cursor:grabbing;user-select:none}.camera .graph-frame{position:absolute;inset:0;margin:0;width:100%!important;height:100%!important;pointer-events:none}.camera .graph-inner{pointer-events:auto;will-change:transform}.camera .graph-node{touch-action:none}.camera:focus-visible{outline:2px solid var(--blue);outline-offset:-3px}</style>`);
html=html.replace('</body>',`<script>
// CAMERA_MODEL_START
function zoomCamera(camera,nextZoom,point){const z=Math.max(.25,Math.min(3,nextZoom));const ratio=z/camera.z;return{x:point.x-(point.x-camera.x)*ratio,y:point.y-(point.y-camera.y)*ratio,z}}
function fitCamera(width,height,viewportWidth,viewportHeight){const z=Math.max(.25,Math.min(1,(viewportWidth-40)/width,(viewportHeight-40)/height));return{x:(viewportWidth-width*z)/2,y:(viewportHeight-height*z)/2,z}}
// CAMERA_MODEL_END
const renderGraphBeforeCamera=renderGraph;
renderGraph=function(matches){state.scroll[state.project+':graphXY']??=[0,0];renderGraphBeforeCamera(matches);const area=document.querySelector('.graph-scroll'),inner=document.querySelector('.graph-inner');if(!area||!inner||!$('graphZoom'))return;area.classList.add('camera');area.tabIndex=0;area.setAttribute('role','group');area.setAttribute('aria-label','关系画布：滚轮缩放，拖动空白平移；空格加拖动或中键平移；加减缩放，0适配');const width=parseFloat(inner.style.width),height=parseFloat(inner.style.height);if(!width||!height)return;const key=state.project+':'+state.graphFocus;state.cameras??={};let camera=state.cameras[key]||fitCamera(width,height,area.clientWidth,area.clientHeight);let drag=null,space=false,suppressClick=false;
 const center=()=>({x:area.clientWidth/2,y:area.clientHeight/2});
 const point=e=>{const r=area.getBoundingClientRect();return{x:(e.clientX-r.left)*(area.clientWidth/r.width),y:(e.clientY-r.top)*(area.clientHeight/r.height)}};
 const paint=()=>{inner.style.transform='translate('+camera.x+'px,'+camera.y+'px) scale('+camera.z+')';$('graphZoom').textContent='画布 '+Math.round(camera.z*100)+'%';state.cameras[key]={...camera};state.zoom=camera.z;save()};
 const zoom=(value,p=center())=>{camera=zoomCamera(camera,value,p);paint()};
 const fit=()=>{camera=fitCamera(width,height,area.clientWidth,area.clientHeight);paint()};
 $('fitGraph').onclick=fit;$('fitGraph').textContent='适配全图';$('graphMinus').onclick=()=>zoom(camera.z/1.2);$('graphPlus').onclick=()=>zoom(camera.z*1.2);
 const reset=button('100%',()=>{camera={x:(area.clientWidth-width)/2,y:(area.clientHeight-height)/2,z:1};paint()},'small');reset.title='画布恢复100%并居中，不改变整体界面缩放';$('graphPlus').after(reset);
 const note=document.createElement('div');note.className='small muted';note.textContent='滚轮缩放 · 空白拖动平移 · 空格/中键拖动 · 0适配';document.querySelector('.graph-tools').append(note);
 area.addEventListener('wheel',e=>{e.preventDefault();if(e.shiftKey){camera.x-=(e.deltaX||e.deltaY);paint();return}const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?area.clientHeight:1);zoom(camera.z*Math.exp(-Math.max(-240,Math.min(240,pixels))*.0025),point(e))},{passive:false});
 area.addEventListener('pointerdown',e=>{if(e.button!==0&&e.button!==1)return;if(e.button===0&&!space&&e.target.closest('button,a,input'))return;e.preventDefault();area.focus({preventScroll:true});drag={id:e.pointerId,start:point(e),origin:{...camera},moved:false};area.setPointerCapture(e.pointerId);area.classList.add('dragging')},true);
 area.addEventListener('pointermove',e=>{if(!drag||drag.id!==e.pointerId)return;const p=point(e),dx=p.x-drag.start.x,dy=p.y-drag.start.y;drag.moved||=Math.hypot(dx,dy)>3;camera={...camera,x:drag.origin.x+dx,y:drag.origin.y+dy};paint()});
 const stop=e=>{if(!drag||drag.id!==e.pointerId)return;suppressClick=drag.moved;drag=null;area.classList.remove('dragging');if(area.hasPointerCapture(e.pointerId))area.releasePointerCapture(e.pointerId);setTimeout(()=>{suppressClick=false},0)};
 area.addEventListener('pointerup',stop);area.addEventListener('pointercancel',stop);area.addEventListener('lostpointercapture',()=>{drag=null;area.classList.remove('dragging')});area.addEventListener('click',e=>{if(suppressClick){e.preventDefault();e.stopPropagation()}},true);area.addEventListener('auxclick',e=>{if(e.button===1)e.preventDefault()});
 area.addEventListener('keydown',e=>{if(e.code==='Space'){space=true;e.preventDefault();return}if(e.target!==area)return;if(['+','=','-','0','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();if(e.key==='0')fit();else if(e.key==='+'||e.key==='=')zoom(camera.z*1.2);else if(e.key==='-')zoom(camera.z/1.2);else{camera.x+=e.key==='ArrowLeft'?40:e.key==='ArrowRight'?-40:0;camera.y+=e.key==='ArrowUp'?40:e.key==='ArrowDown'?-40:0;paint()}}});area.addEventListener('keyup',e=>{if(e.code==='Space'){space=false;e.preventDefault()}});area.addEventListener('blur',()=>{space=false});
 paint();requestAnimationFrame(()=>{camera=state.cameras[key]||camera;paint()});
};
if(state.view==='graph')render();
</script></body>`);
writeFileSync(new URL('v5-mock.html',dir),html);
