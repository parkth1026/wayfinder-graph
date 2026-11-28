// All issues and business descriptions below are synthetic, not tracker records.
const demoIssues=[
 {id:100,parent:null,title:'支付能力',tags:['payments'],status:'open',workflow:'In progress',owner:'Lin',body:'目标：让用户完成支付、退款及异常恢复。'},
 {id:101,parent:100,title:'接入支付渠道',tags:['api'],status:'open',workflow:'In progress',owner:'Lin'},
 {id:102,parent:101,title:'签名校验',tags:['security','api'],status:'open',workflow:'In review',owner:'Mei',body:'校验回调签名，拒绝无效请求。依赖平台团队发放密钥。'},
 {id:103,parent:101,title:'回调防重放',tags:['security'],status:'closed',workflow:'Done',owner:'Mei',body:'已关闭；仍有一条当前不可读的前置记录，不能推断它已完成。'},
 {id:104,parent:100,title:'退款接口',tags:['api'],status:'open',workflow:'Todo',owner:'Lin'},
 {id:105,parent:100,title:'支付回归',tags:['qa'],status:'open',workflow:'Todo',owner:'Kai'},
 {id:200,parent:null,title:'发布与可观测性',tags:['ops'],status:'open',workflow:'Todo',owner:'Kai'},
 {id:201,parent:200,title:'异常告警',tags:['ops'],status:'open',workflow:'Todo',owner:'Kai'},
 {id:204,parent:200,title:'跨团队联调收尾',tags:['qa'],status:'open',workflow:'Todo',owner:'Kai'},
 {id:300,parent:null,title:'账号与访问控制',tags:['account'],status:'open',workflow:'In progress',owner:'Mei'},
 {id:301,parent:300,title:'登录安全检查',tags:['security'],status:'open',workflow:'Todo',owner:'Mei'},
 {id:303,parent:300,title:'接口安全规范',tags:['docs'],status:'closed',workflow:'Done',owner:'Mei'},
 {id:400,parent:null,title:'修正帮助页中的过期链接',tags:['docs'],status:'open',workflow:'Todo',owner:'Lin'},
 {id:900,parent:null,title:'平台密钥服务',tags:['platform'],status:'open',workflow:'In progress',owner:'Rui'},
 {id:901,parent:900,title:'发放回调密钥',tags:['platform'],status:'open',workflow:'In progress',owner:'Rui'},
 {id:902,parent:900,title:'完成密钥审计',tags:['platform'],status:'open',workflow:'Todo',owner:'Rui'},
 ...Array.from({length:11},(_,i)=>({id:500+i,parent:null,title:['优化通知偏好','补齐导出说明','统一日期显示','归档旧环境记录','整理测试账号','更新操作手册','清理失效配置','支持项目收藏','核对限流提示','补充版本说明','回收临时资源'][i],tags:[i%2?'docs':'ops'],status:i===7?'closed':'open',workflow:i===7?'Done':'Todo',owner:i%2?'Kai':'Lin'}))
];
const demoEdges=[
 {from:901,to:102,kind:'blocks'}, {from:102,to:104,kind:'blocks'},
 {from:103,to:105,kind:'blocks'}, {from:105,to:204,kind:'blocks'},
 {from:902,to:901,kind:'blocks'}, {from:102,to:303,kind:'relates'},
 {from:903,to:103,kind:'blocks'}
];
const itemById=id=>demoIssues.find(i=>i.id===id);
const childItems=id=>demoIssues.filter(i=>i.parent===id);
function descendants(id){const out=[];for(const c of childItems(id)){out.push(c.id,...descendants(c.id));}return out;}
function ancestorIds(id){const out=[];let n=itemById(id);while(n?.parent!=null){out.push(n.parent);n=itemById(n.parent);}return out;}
function rootId(id){return ancestorIds(id).at(-1)??id;}
function safe(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
