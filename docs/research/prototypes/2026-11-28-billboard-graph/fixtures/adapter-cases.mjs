// Synthetic API reports, following the archived field shapes; no live calls.
const issue=(p,id,body='')=>p==='github'?{number:id,title:`issue ${id}`,body,state:'open',labels:[],assignees:[],html_url:`https://github.com/parkth1026/parking-agents/issues/${id}`}:{iid:id,title:`issue ${id}`,description:body,state:'opened',labels:[],assignees:[],web_url:`http://git.51vr.local/neon/TWE/aes-agent/-/issues/${id}`};
const raw=(p,issues,relations={})=>({platform:p,repo:p==='github'?'parkth1026/parking-agents':'neon/TWE/aes-agent',projectId:2390,completedAt:'2026-11-29T00:00:00.000Z',issues,relations});
const gh=id=>issue('github',id),gl=(id,b)=>issue('gitlab',id,b);
const link=(iid,kind='relates_to',project_id=2390)=>({iid,project_id,link_type:kind,web_url:`https://example.invalid/issues/${iid}`});
export function adapterCases(){return [
 {id:'github-native-over-body',raw:raw('github',[gh(1),issue('github',2,'Part of #99\nBlocked by #98\nsee #97')],{1:{children:[gh(2)],blockers:[]},2:{children:[],blockers:[gh(1)]}}),parents:[[1,null],[2,1]],edges:[[1,2,'blocks']],warnings:0},
 {id:'github-bare-reference-is-not-edge',raw:raw('github',[issue('github',1,'see #2'),gh(2)]),parents:[[1,null],[2,null]],edges:[],warnings:0},
 {id:'github-duplicate-native-edge',raw:raw('github',[gh(1),gh(2)],{2:{children:[],blockers:[gh(1),gh(1)]}}),parents:[[1,null],[2,null]],edges:[[1,2,'blocks']],warnings:0},
 {id:'github-cross-repo-same-number',raw:raw('github',[gh(1)],{1:{children:[],blockers:[{...gh(1),html_url:'https://github.com/another/repo/issues/1'}]}}),parents:[[1,null]],edges:[],warnings:1},
 {id:'gitlab-native-relates-plus-text-blocks',raw:raw('gitlab',[gl(1,''),gl(2,'Part of #1\nBlocked by: #1, #1')],{1:{links:[link(2)]},2:{links:[link(1)]}}),parents:[[1,null],[2,1]],edges:[[1,2,'blocks'],[1,2,'relates']],warnings:0},
 {id:'gitlab-crlf-unavailable-blocker',raw:raw('gitlab',[gl(1,''),gl(2,'Part of #1\r\nBlocked by #99\r\n')]),parents:[[1,null],[2,1]],edges:[[99,2,'blocks']],warnings:0},
 {id:'gitlab-reference-only',raw:raw('gitlab',[gl(1,'See #2 and https://example.invalid/#3'),gl(2,'')]),parents:[[1,null],[2,null]],edges:[],warnings:0},
 {id:'gitlab-missing-parent-warning',raw:raw('gitlab',[gl(1,'Part of #99')]),parents:[[1,null]],edges:[],warnings:1},
 {id:'gitlab-cross-project-same-number',raw:raw('gitlab',[gl(1,'')],{1:{links:[link(1,'relates_to',999)]}}),parents:[[1,null]],edges:[],warnings:1},
 {id:'gitlab-unmapped-link-warning',raw:raw('gitlab',[gl(1,''),gl(2,'')],{1:{links:[link(2,'blocked_by')]}}),parents:[[1,null],[2,null]],edges:[],warnings:1},
 {id:'gitlab-fenced-example-not-fact',raw:raw('gitlab',[gl(1,'```md\nPart of #99\nBlocked by #98\n```\n\n> Part of #97\nJust mention #96')]),parents:[[1,null]],edges:[],warnings:0},
 {id:'gitlab-conflicting-parents',raw:raw('gitlab',[gl(1,''),gl(2,''),gl(3,'Part of #1\nPart of #2')]),error:'Conflicting parents'},
 {id:'github-conflicting-parents',raw:raw('github',[gh(1),gh(2),gh(3)],{1:{children:[gh(3)],blockers:[]},2:{children:[gh(3)],blockers:[]}}),error:'Conflicting parents'},
 {id:'duplicate-issue-id',raw:raw('github',[gh(1),gh(1)]),error:'重复'},
 {id:'gitlab-parent-cycle',raw:raw('gitlab',[gl(1,'Part of #2'),gl(2,'Part of #1')]),error:'Hierarchy cycle'}
];}
