// PROTOTYPE: synthetic planning map, deliberately includes branches and an unknown blocker.
export const map = {iid:100,title:'让 GitHub Issue 关系更容易读懂',labels:['wayfinder:map'],state:'open',blockers:[],nativeLinks:[],externalLinks:[],description:'## Destination\n让人打开一个事项，就能理解前置、影响与当前可讨论的问题。'};
const rows = [
 [101,'梳理真实阅读场景','closed','research',[],null,'已确认：先回答谁阻塞它、它影响谁，再选择要读的范围。'],
 [102,'明确阅读范围与默认焦点','open','grilling',[101],null,'需要你决定：默认看直接关系，还是全部上游？这是证据面板设计的前置。'],
 [103,'设计依赖证据面板','open','prototype',[102],null,'希望在不离开关系图的情况下，核实前置事项、状态和关系出处。'],
 [104,'设计跨范围关系入口','open','prototype',[102,106],null,'同时依赖范围定义，以及另一张地图中的权限提示结论。'],
 [105,'实现范围与阅读器联动','open','task',[103],'Lin','采用确认后的原型，保证选节点与切范围不会丢失阅读位置。'],
 [106,'确认跨仓库权限提示','open','grilling',[],null,'这项来自另一张地图；当前有权限读到标题和状态。'],
 [107,'统一关系方向用词','closed','grilling',[101],null,'已决定：A 阻塞 B，表示 A 是 B 的前置。父子归属不自动成为阻塞。'],
 [108,'补齐文字关系清单','open','task',[107,102],'Mei','图之外还需要可读的前置与后续清单。'],
 [109,'校对图例与状态文字','closed','task',[107],null,'已完成图例用词核对；关闭不自动等于产品验收通过。'],
 [110,'核实外部接口前置','open','research',[998],null,'外部前置 #998 不在当前快照，不能把它当成已关闭或没有阻塞。'],
 [111,'确定键盘阅读路径','open','grilling',[101],null,'输入与返回路径已具备讨论条件，尚无人认领。'],
 [112,'验证复杂地图阅读任务','open','research',[105,108,109,110,111],null,'以同一组问题比较界面，不用截图观感代替阅读效果。'],
];
export const entries = rows.map(([iid,title,state,type,blockers,assignee,description])=>({iid,title,state,type,blockers,assignee,description,labels:[`wayfinder:${type}`],mapIid:iid===106?900:100,nativeLinks:[],externalLinks:[],updatedAt:'2026-11-28T10:00:00+08:00',sourceUrl:`https://github.com/example/reading-demo/issues/${iid}`}));
export const edges = entries.flatMap(e=>e.blockers.map(from=>({from,to:e.iid,kind:'blocks',source:{kind:'description',issueIid:e.iid,text:`#${e.iid} 正文 Blocked by #${from}`}})));
export const get = iid => iid===100?map:entries.find(e=>e.iid===iid);
export const isKnown = iid => !!get(iid);
export function status(e){
 if(e.state==='closed') return 'done';
 if(e.blockers.some(id=>!get(id))) return 'unknown';
 if(e.blockers.some(id=>get(id).state!=='closed')) return 'blocked';
 if(e.assignee) return 'claimed';
 return 'frontier';
}
export function detail(iid){
 const e=get(iid);
 const relation=(id,kind)=>{const other=get(id);return {iid:id,kind,title:other?.title??'外部前置，快照中不可读',state:other?.state??null,missing:!other,external:other?.mapIid!==e.mapIid,evidence:`#${kind==='blocked-by'?iid:id} 正文 Blocked by #${kind==='blocked-by'?id:iid}`};};
 const body=e.iid===100?e.description:[`Part of #${e.mapIid}`,...e.blockers.map(id=>`Blocked by #${id}`),'',e.description].join('\n');
 return {...e,description:body,revision:1,project:{id:'demo/reading',name:'reading-demo',path:'example/reading-demo'},relations:[...(e.blockers??[]).map(id=>relation(id,'blocked-by')),...edges.filter(x=>x.from===iid).map(x=>relation(x.to,'blocks'))],notes:[{author:'demo-reviewer',createdAt:'2026-11-28 10:00',body:'模拟讨论：请先核实前置关系，再决定下一步阅读范围。'}]};
}
