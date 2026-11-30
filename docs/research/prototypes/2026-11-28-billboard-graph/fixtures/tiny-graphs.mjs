import assert from 'node:assert/strict';
import {node} from './cases.mjs';
// Exhaustive *labelled* forests + directed blocks graphs on 3 known nodes.
// Status is orthogonal to scope and covered by the independent state-pair matrix.
export function checkTinyGraphs(install,scopeFor){
 const ids=[1,2,3],pairs=ids.flatMap(a=>ids.filter(b=>b!==a).map(b=>[a,b]));let graphs=0,scopeChecks=0;
 for(const a of [null,2,3])for(const b of [null,1,3])for(const c of [null,1,2]){
  const parent=[a,b,c];
  // Warshall closure is independent of descendants() and ancestorIds().
  const owns=ids.map((_,i)=>ids.map((__,j)=>i===j||parent[j]===ids[i]));
  for(let k=0;k<3;k++)for(let i=0;i<3;i++)for(let j=0;j<3;j++)owns[i][j]||=owns[i][k]&&owns[k][j];
  if(ids.some((_,i)=>ids.some((__,j)=>i!==j&&owns[i][j]&&owns[j][i])))continue;
  for(let mask=0;mask<64;mask++){
   const chosen=pairs.filter((_,i)=>mask&(1<<i)),adj=ids.map(()=>ids.map(()=>false));
   for(const [from,to] of chosen){adj[from-1][to-1]=true;adj[to-1][from-1]=true;}
   const issues=ids.map((id,i)=>node(id,parent[i]));
   for(const platform of ['github','gitlab'])for(const kinds of ['blocks','relates','mixed']){
    const edges=chosen.map(([from,to],i)=>({from,to,kind:kinds==='mixed'?(i%2?'blocks':'relates'):kinds}));
    install({platform,issues,edges});
    for(let focus=0;focus<3;focus++)for(const extra of [false,true]){
     const expectedMembers=ids.filter((_,j)=>owns[focus][j]),reachable=ids.map(id=>expectedMembers.includes(id));
     for(let hop=0;hop<(extra?2:1);hop++){const previous=[...reachable];for(let j=0;j<3;j++)reachable[j]||=previous.some((yes,i)=>yes&&adj[i][j]);}
     const actual=scopeFor({focus:focus+1,extra});
     assert.deepEqual([...actual.members].sort(),expectedMembers);
     assert.deepEqual([...actual.known].sort(),ids.filter((_,i)=>reachable[i]));
     assert.equal(actual.unknown.length,0);scopeChecks++;
    }
   }
   graphs++;
  }
 }
 assert.equal(graphs,1024);assert.equal(scopeChecks,36864);
 return {nodes:3,labelledForestGraphPairs:graphs,scopeChecks,kindPermutations:'all-blocks / all-relates / alternating; scope ignores kinds',statuses:'orthogonal, separate pair matrix'};
}
