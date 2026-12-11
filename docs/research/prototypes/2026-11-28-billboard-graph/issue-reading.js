// Presentation only: escaped Markdown subset; raw HTML and images stay literal.
// No platform state, relationship parsing or fixture truth is inferred here.
function issueMarkdown(source){
 const tokens=[];
 const inline=text=>{
  const hold=html=>`\u0000${tokens.push(html)-1}\u0000`;
  let s=String(text).replace(/`([^`]+)`/g,(_,code)=>hold(`<code>${safe(code)}</code>`));
  s=s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,(_,label,url)=>{
   try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol))return _;
    return hold(`<a href="${safe(u.href)}" target="_blank" rel="noopener noreferrer">${safe(label)}</a>`);
   }catch{return _;}
  });
  s=safe(s).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/(^|\s)\*([^*\n]+)\*/g,'$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g,(_,n)=>tokens[Number(n)]??'');
 };
 const lines=String(source||'（正文为空）').replace(/\r\n?/g,'\n').split('\n'),out=[];
 for(let n=0;n<lines.length;){
  let line=lines[n];
  // GitHub/GitLab hide standalone HTML comments in prose. Fenced examples remain verbatim.
  while(/^\s*<!--/.test(line)){
   while(!line.includes('-->')&&++n<lines.length)line=lines[n];
   if(n>=lines.length)break;
   line=line.slice(line.indexOf('-->')+3);
   }
  if(n>=lines.length)break;
  if(/^\s*```/.test(line)){const code=[];n++;while(n<lines.length&&!/^\s*```/.test(lines[n]))code.push(lines[n++]);n++;out.push(`<pre><code>${safe(code.join('\n'))}</code></pre>`);continue;}
  if(!line.trim()){n++;continue;}
  // Only these structural tags are emitted. All user-supplied markup and attributes stay escaped.
  if(line.trim()==='<details>'){out.push('<details>');n++;continue;}
  if(line.trim()==='</details>'){out.push('</details>');n++;continue;}
  const summary=line.trim().match(/^<summary>(.*)<\/summary>$/i);
  if(summary){out.push('<summary>'+inline(summary[1].replace(/<\/?strong>/gi,'**'))+'</summary>');n++;continue;}
  const h=line.match(/^(#{1,6})\s+(.+)$/);if(h){const level=h[1].length;out.push(`<h${level}>${inline(h[2])}</h${level}>`);n++;continue;}
  if(/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)){out.push('<hr>');n++;continue;}
  if(/^>\s?/.test(line)){const text=[];while(n<lines.length&&/^>\s?/.test(lines[n]))text.push(inline(lines[n++].replace(/^>\s?/,'')));out.push(`<blockquote>${text.join('<br>')}</blockquote>`);continue;}
  if(/^\s*[-*+]\s+|^\s*\d+\.\s+/.test(line)){
   const ordered=/^\s*\d+\./.test(line),tag=ordered?'ol':'ul',items=[];
   const re=ordered?/^\s*\d+\.\s+/:/^\s*[-*+]\s+/;
   while(n<lines.length&&re.test(lines[n]))items.push(`<li>${inline(lines[n++].replace(re,'')).replace(/^\[([ xX])\]\s*/,(_,v)=>`<span class="p-task" aria-label="${v===' '?'未完成':'已完成'}">${v===' '?'☐':'☑'}</span> `)}</li>`);
   out.push(`<${tag}>${items.join('')}</${tag}>`);continue;
  }
  if(line.includes('|')&&/^\s*\|?\s*:?-{3,}/.test(lines[n+1]??'')){
   const cells=l=>l.trim().replace(/^\||\|$/g,'').split('|').map(s=>s.trim());
   const headers=cells(line);n+=2;const rows=[];while(n<lines.length&&lines[n].includes('|')&&lines[n].trim())rows.push(cells(lines[n++]));
   out.push(`<div class="p-table-scroll"><table><thead><tr>${headers.map(s=>`<th scope="col">${inline(s)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(s=>`<td>${inline(s)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);continue;
  }
  const text=[inline(line)];n++;
  while(n<lines.length&&lines[n].trim()&&!/^\s*(?:<!--|<\/?details>|<summary>)/.test(lines[n])&&!/^(#{1,6}\s|>|\s*```|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[n])&&!(lines[n].includes('|')&&/^\s*\|?\s*:?-{3,}/.test(lines[n+1]??'')))text.push(inline(lines[n++]));
  out.push(`<p>${text.join('<br>')}</p>`);
 }
 return out.join('');
}


// Empty selection means all tags. The prefix keeps literal provider labels unambiguous.
function issueTagMatches(issue,value){
 return !value||(value==='none'?!issue.tags.length:issue.tags.includes(value.slice(1)));
}
function issueTagOptions(issues,selected=''){
 const counts=new Map();
 for(const i of issues)for(const tag of new Set(i.tags))counts.set(tag,(counts.get(tag)||0)+1);
 const options=[['','全部标签',issues.length],...[...counts].sort(([a],[b])=>a.localeCompare(b)).map(([tag,n])=>[':'+tag,tag,n])];
 const none=issues.filter(i=>!i.tags.length).length;
 if(none)options.push(['none','无标签',none]);
 return options.map(([value,name,n])=>`<option value="${safe(value)}" ${selected===value?'selected':''}>${safe(name)} · ${n}</option>`).join('');
}
// Matt's five triage roles and the Wayfinder issue types keep the same hue on both providers.
const tagHues=new Map(Object.entries({
 'needs-triage':12,'needs-info':29,'ready-for-agent':138,'ready-for-human':214,'wontfix':null,
 'wayfinder:map':48,'wayfinder:task':274,'wayfinder:grilling':327,'wayfinder:research':174,'wayfinder:prototype':197,
 'bug':353,'enhancement':103,'github-archive':224,'needs-manual-test':65,'blocked':4
}));
const mapTag='wayfinder:map';
function issueKindTag(issue){
 return issue.tags.includes(mapTag)?mapTag:issue.tags.find(tag=>tag.startsWith('wayfinder:'));
}
const assignedKindHues=new Map([...tagHues].filter(([tag])=>tag.startsWith('wayfinder:')));
function tagHue(tag){
 if(tagHues.has(tag))return tagHues.get(tag);
 if(assignedKindHues.has(tag))return assignedKindHues.get(tag);
 let hash=2166136261;
 for(const char of tag)hash=Math.imul(hash^char.codePointAt(0),16777619)>>>0;
 // Reserve 35–60 degrees for Map. Keep imported issue types distinct from the existing palette.
 const span=334;
 let slot=hash%span;
 const hue=()=>slot<35?slot:slot+26;
 if(tag.startsWith('wayfinder:')){
  const used=new Set(assignedKindHues.values());
  let gap=Math.max(1,Math.min(20,Math.floor(span/(used.size+1)/2)));
  while(gap>0){
   const candidate=hue();
   if([...used].every(h=>Math.min(Math.abs(h-candidate),360-Math.abs(h-candidate))>=gap))break;
   slot=(slot+137)%span;
   if(slot===hash%span)gap=Math.floor(gap/2);
  }
  assignedKindHues.set(tag,hue());
 }
 return hue();
}
function tagStyle(tag){
 const hue=tagHue(tag);
 return hue===null?'--tag-h:220;--tag-s:5%':`--tag-h:${hue}`;
}
function tagBadge(tag){
 return `<span class="p-tag issue-tag${tag===mapTag?' map-tag':''}" style="${tagStyle(tag)}" title="${safe(tag)}">${safe(tag)}</span>`;
}
function tagBadges(i){
 return i.tags.map(tagBadge).join('')||'<span class="nav-untagged">无标签</span>';
}
let dependencyDataset,openDependencies;
function activePeers(issue,direction){
 if(issue.status!=='open')return [];
 if(dependencyDataset!==currentData){
  const open=new Set(demoIssues.filter(i=>i.status==='open').map(i=>i.id));
  openDependencies={before:new Map(),after:new Map()};
  function add(index,owner,peer){
   if(!index.has(owner))index.set(owner,new Set());
   index.get(owner).add(peer);
  }
  for(const e of demoEdges){
   if(e.kind!=='blocks'||!open.has(e.from)||!open.has(e.to))continue;
   add(openDependencies.before,e.to,e.from);
   add(openDependencies.after,e.from,e.to);
  }
  dependencyDataset=currentData;
 }
 return [...(openDependencies[direction].get(issue.id)??[])];
}
function dependencyBadge(issue,direction){
 const ids=activePeers(issue,direction);
 if(!ids.length)return '';
 const incoming=direction==='before',label=incoming?'blocked by':'blocks',limit=incoming?2:3;
 const explanation=label+' '+ids.map(id=>'#'+id).join(', ');
 const link=id=>`<a data-dependency-target="${id}" ${incoming?`data-blocker="${id}"`:''} href="${safe(issueAddress(id))}" aria-haspopup="dialog" aria-label="预览 #${id}（#${issue.id} ${label} #${id}）">#${id}</a>`;
 const overflow=ids.length>limit?`<span class="blocked-extra" hidden>${ids.slice(limit).map(link).join(', ')}</span><button type="button" data-blocker-more aria-label="${label} 其余 ${ids.length-limit} 项" aria-expanded="false">+${ids.length-limit}</button>`:'';
 return `<span class="dependency-badge ${incoming?'blocked-badge':'blocks-badge'}" data-owner="${issue.id}" data-direction="${direction}" ${incoming?`data-blocked-issue="${issue.id}"`:''} title="${explanation}"><span aria-hidden="true">${incoming?'⊘':'→'}</span> ${label} ${ids.slice(0,limit).map(link).join(', ')}${overflow}</span>`;
}
function dependencyBadges(issue){
 return dependencyBadge(issue,'before')+dependencyBadge(issue,'after');
}
