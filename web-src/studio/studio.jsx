import React from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { cn } from "cn"
import { Button } from "@/ui/button"
import { Input } from "@/ui/input"
import { Sidebar,SidebarProvider,SidebarHeader,SidebarContent,SidebarFooter,SidebarGroup,SidebarGroupLabel,SidebarMenu,SidebarMenuItem,SidebarMenuButton } from "@/ui/sidebar"
import { Table,TableHeader,TableBody,TableHead,TableRow,TableCell } from "@/ui/table"
import { Tabs,TabsList,TabsTrigger } from "@/ui/tabs"
import { Progress } from "@/ui/progress"

import { House,ListTree,Network,History,Layers,PanelLeft,Menu,Search,ChevronDown,ChevronRight,ArrowRight,Settings2,CalendarDays, CircleDot,Diamond,CircleMinus,Bot,GitMerge,FolderGit2,Plus,UserRoundCheck } from "lucide-react"
import { Logo, Terrain } from "./chart.jsx"

function Repo({id}){return !id?<Layers/>:id==="gitlab"?<svg viewBox="0 0 24 24" aria-hidden="true" className="repoIcon"><path d="m1 13 3-10 3 6h10l3-6 3 10-1 3-10 7L2 16z" fill="#de672b"/><path d="m7 9 5 14 5-14Z" fill="#ac391b"/><path d="m1 13 11 10 11-10-6-4H7Z" fill="#ef963a" opacity=".5"/></svg>:id==='github'?<svg viewBox="0 0 24 24" aria-hidden="true" className="repoIcon"><path fill="#24292f" d="M12 1a11 11 0 0 0-3.48 21.44c.55.1.75-.24.75-.53v-2.04c-3.07.67-3.71-1.3-3.71-1.3-.5-1.26-1.22-1.6-1.22-1.6-1-.69.08-.68.08-.68 1.1.08 1.7 1.14 1.7 1.14.97 1.68 2.56 1.19 3.18.9.1-.7.38-1.2.7-1.47-2.44-.28-5.02-1.23-5.02-5.44 0-1.2.43-2.18 1.14-2.95-.11-.28-.5-1.4.11-2.91 0 0 .93-.3 3.03 1.12a10.5 10.5 0 0 1 5.5 0c2.1-1.42 3.03-1.12 3.03-1.12.61 1.51.22 2.63.11 2.91.71.77 1.14 1.75 1.14 2.95 0 4.22-2.58 5.16-5.03 5.43.4.35.75 1.02.75 2.06v3.03c0 .29.2.64.76.53A11 11 0 0 0 12 1Z"/></svg>:<FolderGit2/>}
const nav=[["home",House,"概览"],["list",ListTree,"事项"],["graph",Network,"星图"],["recent",History,"最近阅读"]]

const viewId=k=>k==="list"?"billboard":k
const date=value=>value?.slice(0,10)||""
const roots=new WeakMap()
function mount(at,element) {
  if(!roots.has(at)) roots.set(at,createRoot(at))
  flushSync(()=>roots.get(at).render(element))
}

function SidebarNav({view,selected,projects,recents,manage}){
 const row=(action,icon,title,current,count,tooltip=title)=><SidebarMenuItem key={action}>
   <SidebarMenuButton data-do={action} isActive={current} aria-current={current&&action.startsWith("view:")?"page":undefined}
     data-view={action.startsWith("view:")?viewId(action.slice(5)):undefined} title={tooltip} aria-label={title}>
     {icon}<span className="truncate">{title}</span>{count!=null&&<small>{count}</small>}
   </SidebarMenuButton>
 </SidebarMenuItem>
 return <SidebarProvider style={{"--sidebar-width":"100%"}} onOpenChange={()=>document.querySelector('[data-do="collapse"]')?.click()}>
 <Sidebar collapsible="none">
 <SidebarHeader><div className="brand"><Logo/><strong>Wayfinder</strong><Button data-do="collapse" variant="ghost" size="icon-sm" aria-label="收起或展开侧栏"><PanelLeft/></Button></div></SidebarHeader>
 <SidebarContent><SidebarGroup><SidebarMenu>{nav.map(([k,I,n])=>row("view:"+k,<I/>,n,view===k))}</SidebarMenu></SidebarGroup>
 <SidebarGroup className="repoGroup"><SidebarGroupLabel>仓库范围</SidebarGroupLabel><SidebarMenu>
 {row("all",<Layers/>,"全部仓库",!selected,projects.length && projects.every(p=>p.open!=null)? projects.reduce((sum,p)=>sum+p.open,0):null)}
 {projects.map(p=>row("repo:"+p.key,<Repo id={p.platform}/>,p.name,p===selected,p.open,p.path))}
 {row("scope",<Plus/>,"管理仓库范围",false)}
 </SidebarMenu></SidebarGroup>
 {recents.length>0&&<SidebarGroup className="recents"><SidebarGroupLabel>最近阅读</SidebarGroupLabel><SidebarMenu>{recents.slice(0,5).map(i=>row("item:"+i.key,<Repo id={i.repo.platform}/>,"#"+i.iid+" "+i.title,false,null,i.repo.path+" #"+i.iid+" "+i.title))}</SidebarMenu></SidebarGroup>}
 </SidebarContent>
 <SidebarFooter><SidebarMenu>{row("settings",<Settings2/>,"显示与诊断",false)}</SidebarMenu></SidebarFooter>
 </Sidebar></SidebarProvider>
}
function Header({view,selected,snapshot}){
 return <>
 <Button variant="ghost" size="icon-sm" aria-label="工作空间导航" data-do="menu" className="menu"><Menu/></Button>
 <Button variant="ghost" size="sm" data-do="scope" className="repoSwitch" title="仓库范围"><Repo id={selected?.platform}/><span>{selected?.name||"全部仓库"}</span><ChevronDown data-icon="inline-end"/></Button>
 <nav id="navmini">{nav.map(([v,I,title])=><Button key={v} variant={view===v?"secondary":"ghost"} size="sm" data-do={"view:"+v} data-view={viewId(v)} aria-current={view===v?"page":undefined}><I data-icon="inline-start"/>{title}</Button>)}</nav>
 <label className="quickSearch"><Search/><Input id="query" type="search" aria-label="查找 Issue" placeholder="标题、正文、编号或链接" title="/ 搜索 · ↓ 进入结果 · 标签可输入 tag:或 label:"/><kbd>/</kbd></label>
 <Button data-do="scope" variant="ghost" size="sm" className="snapshot" aria-label="仓库与同步时间"><CalendarDays data-icon="inline-start"/><span>{snapshot}</span></Button>
 </>
}
export function mountNavigation(props){
 mount(document.getElementById("worknav"),<SidebarNav {...props}/>)
 mount(document.getElementById("workhead"),<Header {...props}/>)
}
const statLabels=[["","未关闭",CircleDot],["goals","目标",Diamond],["blocked","受阻",CircleMinus],["human","待决策",UserRoundCheck],["ai","AI 可接手",Bot]]
function Stats({counts}){
 return <div className="stats">{statLabels.map(([key,n,I])=>
  <Button key={key} variant="ghost" data-do={key?"filter:"+key:"view:list"} className={cn("metric",key)}>
   <span><I/>{n}</span><strong>{counts[key||"open"]}{!key&&<small> / {counts.total}</small>}</strong>
  </Button>)}</div>
}

function outcome(i){
 const {ready,still,freed}=i.scenario
 const next=i.repo.nodes.get(freed[0])
 if(ready.length) return <>{ready.length>3?ready.length+" 项":ready.map(id=>"#"+id).join("、")} 可开工{still.length>0&&<span className="whitespace-nowrap">，另 {still.length} 项受阻</span>}</>
 if(!next) return still.length+" 项仍受阻"
 const remaining=next.progress ? next.progress.total-next.progress.closed:0
 return "#"+next.iid+(remaining?" 还有 "+remaining+" 个子项未完成，暂不能接手":next.human?" 待决策":" 尚不满足开工条件")+(still.length?"，另 "+still.length+" 项受阻":"")
}
function Compare({projects,pair,joins,limited}){
 const rows=pair.map(i=>[i,i.scenario])
 const bar=(i,p,r)=>{const n=r?p.ready.length:p.downstream.length;return <TableCell className={cn("quant",r&&n>0&&"starts",n===0&&"zero")}><b>{n}</b></TableCell>}
 return <section className="compare">
 <div className="sectionHead"><h2>先完成哪一项？</h2><small className="scopeHint">比较可推进的上游 · 仅按已收录关系推演</small></div>
 {!rows.length?<p className="atlasEmpty">{limited?"当前范围的关系信息不足，进入单仓星图核对。":"当前没有既可推进又有下游阻塞的事项。"}</p>:<Table aria-label="完成后的影响对比">
 <TableHeader><TableRow><TableHead>假设完成</TableHead><TableHead><span className="gainLabel">新增<span>可</span>开工</span></TableHead><TableHead>共影响</TableHead><TableHead className="impactReason">完成后的变化</TableHead><TableHead><span className="sr-only">操作</span></TableHead></TableRow></TableHeader>
 <TableBody>{rows.map(([i,p])=><TableRow key={i.key}>
 <TableCell><div className="choiceMeta"><button className="topic" data-do={"item:"+i.key} title={i.title}><strong>{i.title}</strong><span><Repo id={i.repo.platform}/>{i.repo.name} #{i.iid}</span></button>{i.map&&<button className="mapref" data-do={"item:"+i.map.key} title={"所属目标 "+i.map.title}><Diamond/>#{i.map.iid}</button>}</div><div className="impactInline">{outcome(i)}</div></TableCell>
 {bar(i,p,true)}{bar(i,p,false)}
 <TableCell className="impactReason">{outcome(i)}</TableCell>
 <TableCell><div className="actions"><Button size="sm" variant="ghost" data-do={"impact:"+i.key}>明细</Button><Button size="sm" variant="outline" data-do={"sim:"+i.key}>推演<ArrowRight data-icon="inline-end"/></Button></div></TableCell>
 </TableRow>)}</TableBody></Table>}
 {joins.length>0&&<div className="joins"><span><GitMerge/>等待多项前置</span>{joins.map(i=><div key={i.key}>
 <Button data-do={"graph:"+i.key} variant="ghost" size="sm" title={"查看路径 · "+i.title}><Repo id={i.repo.platform}/>{projects.length>1?i.repo.name+" ":""}#{i.iid}</Button>
 <Button data-do={"proof:"+i.key} aria-label={"#"+i.iid+" 前置依据"} variant="ghost" size="sm">{i.openBlockerIids.length} 项前置<ChevronRight data-icon="inline-end"/></Button></div>)}</div>}
 </section>
}
function Goals({goals,counts}){
 return <section className="goalsPanel"><div className="sectionHead"><h2>目标进展</h2><Button variant="ghost" size="sm" data-do="filter:risk">有风险 {counts.risk}<ChevronRight data-icon="inline-end"/></Button></div>
 <Table><TableHeader><TableRow><TableHead>目标</TableHead><TableHead>已关闭 / 全部</TableHead><TableHead>受阻</TableHead></TableRow></TableHeader>
 <TableBody>{goals.map(i=>{const p=i.progress;return <TableRow key={i.key}>
 <TableCell><button className="grow" data-do={"item:"+i.key} title={i.title}><strong><Diamond aria-hidden="true"/>{i.title.replace(/^(地图|Map|map)[：:]\s*/,"")}</strong><span><Repo id={i.repo.platform}/>#{i.iid}<time title={date(i.updatedAt)}>{date(i.updatedAt).slice(5)} 更新</time></span></button></TableCell>
 <TableCell>{p?<div className="goalprogress">{p.closed} / {p.total}<Progress value={100*p.closed/p.total} aria-label="已关闭比例"/></div>:"无子项"}</TableCell>
 <TableCell>{p?.blocked?<span className="risk"><CircleMinus/>{p.blocked}</span>:"—"}</TableCell></TableRow>})}</TableBody></Table>
 </section>
}
function Queue({o,all,metrics,counts,limited}){
 const [tab,chooseTab]=React.useState("human")
 const q=o.filter(metrics[tab]).sort((a,b)=>Number(metrics.blocked(a))-Number(metrics.blocked(b))||b.impact-a.impact)
 const mini=(i,recent=false)=><button key={i.key} data-do={"item:"+i.key} className="brief"><strong title={i.title}>{recent?i.title:i.title.replace(/^决策[：:]\s*/,"")}</strong><span><Repo id={i.repo.platform}/>{i.repo.name} #{i.iid}{recent&&<time>{date(i.updatedAt)}</time>}{!recent&&metrics.blocked(i)&&<em>等待 {i.openBlockerIids.length} 项前置</em>}</span></button>
 return <section className="queuePanel"><div className="sectionHead"><Tabs value={tab} onValueChange={chooseTab}><TabsList variant="line"><TabsTrigger value="human" data-do="queue:human">待决策 {counts.human}</TabsTrigger><TabsTrigger value="ai" data-do="queue:ai">AI 可接手 {counts.ai}</TabsTrigger></TabsList></Tabs>
 <Button size="sm" variant="ghost" data-do={"filter:"+tab}>全部<ChevronRight data-icon="inline-end"/></Button></div>
 {q.length?q.slice(0,5).map(i=>mini(i)):<p className="atlasEmpty">{limited?"仅展示已加载的事项，请点全部查看完整队列。":"当前没有符合条件的事项。"}</p>}
 <div className="sectionHead latest"><h2>最近更新</h2><span>按更新时间</span></div>{[...all].sort((a,b)=>date(b.updatedAt).localeCompare(date(a.updatedAt))).slice(0,4).map(i=>mini(i,true))}</section>
}

export function mountOverview(at,props){
 mount(at,<div className="workspace home">
  <section className="atlasBand"><Terrain/><div className="homeHeading"><h1>工作概览</h1><span>{props.scope}</span><time>{props.snapshot}</time></div><Stats {...props}/></section>
  {props.limited&&<div className="availability">仅统计已同步数据。部分仓库仅有摘要或关系待核实，推演只比较已完整载入的仓库。</div>}
  <Compare {...props}/>
  <div className="lower"><Goals {...props}/><Queue {...props}/></div>
 </div>)
}
export function unmount(at){
 const current=roots.get(at)
 if(current) { current.unmount(); roots.delete(at) }
}

function ReadingIndex({rows,query}) {
 const list=React.useRef(null)
 const current=rows.findIndex(row=>row.selected)
 React.useLayoutEffect(()=>{
   list.current.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"})
 },[current])
 return <>
   <div className="indexHeading"><strong>列表结果</strong><span>{rows.length} 项</span></div>
   {query&&<div className="indexQuery">{query}</div>}
   <div className="indexItems" ref={list}>
     {rows.map((row,index)=><button type="button" key={index} aria-current={row.selected?"page":undefined} onClick={row.open}>
       <span><Repo id={row.platform}/>{row.repository} #{row.iid} · {row.closed?"已关闭":"未关闭"}</span>
       <strong title={row.title}>{row.title}</strong>
     </button>)}
   </div>
 </>
}
export function mountPreviewIndex(at,rows,query) {
 mount(at,<ReadingIndex rows={rows} query={query}/>)
}


