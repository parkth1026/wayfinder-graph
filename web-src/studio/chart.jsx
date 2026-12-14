import React from "react"
function isolines(){
 const w=460,h=200,d=3
 function z(x,y){
  const a=x+17*Math.sin(y/29+x/45)+8*Math.sin(x/51-y/16)+3*Math.sin(y/7+x/13)
  const b=y+12*Math.sin(x/34+y/65)+4*Math.sin(x/15-y/10)
  const hill=(u,v,p,q)=>Math.exp(-((a-u)**2/p**2+(b-v)**2/q**2))
  return .91*hill(272,74,94,65)+1.36*hill(442,176,91,84)+1.08*hill(426,-40,90,67)+.82*hill(121,232,141,84)+.8*hill(114,-22,77,65)-.44*hill(264,203,85,78)+.001*x
 }
 const values=Array.from({length:Math.ceil(w/d)+2},(_,i)=>Array.from({length:Math.ceil(h/d)+2},(_,j)=>z(i*d,j*d)))
 const bold=[],light=[]
 for(let k=-4;k<34;k++){
  const t=k*.0625,edges=[]
  for(let i=0;i*d<=w;i++)for(let j=0;j*d<=h;j++){
   const v=[values[i][j],values[i+1][j],values[i+1][j+1],values[i][j+1]]
   const hits=[]
   for(let m=0;m<4;m++){
    const a=v[m],b=v[(m+1)%4]
    if((a>=t)===(b>=t))continue
    const r=(t-a)/(b-a)
    hits.push([(d*(i+[r,1,1-r,0][m])).toFixed(1),(d*(j+[0,r,1,1-r][m])).toFixed(1)].join(" "))
   }
   for(let m=0;m<hits.length;m+=2)edges.push([hits[m],hits[m+1]])
  }
  const links=new Map()
  for(const [a,b] of edges){if(!links.has(a))links.set(a,new Set);if(!links.has(b))links.set(b,new Set);links.get(a).add(b);links.get(b).add(a)}
  for(const [p,s] of [...links].sort((a,b)=>a[1].size-b[1].size)){
   if(!s.size)continue
   let current=p,line='M'+p
   while(links.get(current).size){
    const a=links.get(current).values().next().value
    links.get(current).delete(a);links.get(a).delete(current)
    line+='L'+a;current=a
   }
   ;(k%4?light:bold).push(line)
  }
 }
 return [light.join(""),bold.join("")]
}
let paths
export const Terrain=React.memo(function Terrain(){
 const [light,bold]=paths??=isolines()
 return <svg className="terrain" viewBox="0 0 460 200" preserveAspectRatio="xMaxYMid slice" fill="none" aria-hidden="true">
 <defs><linearGradient id="fade"><stop stopColor="white" stopOpacity="0"/><stop offset=".47" stopColor="white"/></linearGradient><mask id="relief"><rect width="460" height="200" fill="url(#fade)"/></mask></defs>
 <g mask="url(#relief)">
 <g stroke="#9fdbc6" strokeLinejoin="round"><path d={light} opacity=".24" strokeWidth=".85"/><path d={bold} opacity=".34" strokeWidth="1.2"/></g>
 <path d="M78 223C93 160 160 213 192 151S253 135 281 125C334 104 292 46 360 50" stroke="#ebd094" opacity=".7" strokeWidth="1.75" strokeLinecap="round" strokeDasharray="4 5"/>
 <circle opacity=".75" cx="192" cy="151" r="5" fill="#103c38" stroke="#ffe0a2" strokeWidth="2.5"/>
 <circle opacity=".75" cx="281" cy="125" r="3.4" fill="#ffe0a2"/>
 <g transform="translate(360 50)" opacity=".82" stroke="#ffe0a2"><circle r="14" opacity=".52"/><circle r="8" fill="#143830" strokeWidth="2"/><circle r="3" fill="#ffe0a2"/></g>
 <path d="M424 105v8m-4-4h8M185 44v8m-4-4h8M101 112v8m-4-4h8M342 170v8m-4-4h8" stroke="#e2ebcb" opacity=".75"/>
 </g></svg>
})
export function Logo(){return <svg className="mark" viewBox="0 0 36 36" fill="none" aria-hidden="true">
 <circle cx="18" cy="18" r="16.5" fill="#0f4d44"/>
 <g stroke="#b8ded1"><path d="M18 4v3m0 22v3M4 18h3m22 0h3"/><circle cx="18" cy="18" r="11.8" opacity=".55"/></g>
 <path d="M27.5 7.5 21 21l-7-6Z" fill="#ffcc7f"/><path d="M8.5 28.5 14 15l7 6Z" fill="#fafff8"/><circle cx="17.7" cy="18" r="2.3" fill="#0c453e" stroke="#fff"/><circle cx="17.7" cy="18" r=".8" fill="#fff"/>
 </svg>}

