// Local Node client. Only mesh data crosses the loopback connection.
// The editing callback runs in the caller's process, never on the server.
const uuid='[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const target=new RegExp('^(http://127[.]0[.]0[.]1:[1-9][0-9]{0,4}/ai/'+uuid+')/request/(req-'+uuid+')$');

module.exports=async function edit(link,summary,calculate) {
  const match=typeof link==='string' && target.exec(link);
  if (!match || new URL(link).href!==link) throw Error('Expected a pinned PetitMesh request URL');
  if (typeof calculate!=='function' || typeof summary!=='string' || !summary.trim() || summary.length>500)
    throw Error('Expected a short summary and an edit callback');
  const [,url,requestId]=match;
  async function api(resource,input) {
    const response=await fetch(url+'/'+resource,{
      redirect:'error',signal:AbortSignal.timeout(30000),
      ...(input && {method:'POST',headers:{Origin:new URL(url).origin,'Content-Type':'application/json'},
        body:JSON.stringify(input)})
    });
    if (!response.ok) throw Error('PetitMesh HTTP '+response.status+
      (response.status===409?' · request changed or already answered. Check /request.':''));
    return response.json();
  }
  const snapshot=await api('snapshots/'+requestId);
  const {request,positionsMm,triangles,basePositionsMm,manualBasePositionsMm,manualSince}=snapshot;
  if (request?.requestId!==requestId || request.snapshotId!==requestId) throw Error('Unexpected snapshot');
  const locked=new Set(request.protectedVertexIds);
  const ids=request.vertexIds.filter(i=>!locked.has(i));
  const allowed=new Set(ids);
  const p=positionsMm.map(row=>row.slice());
  const before=manualBasePositionsMm ?? basePositionsMm;
  const manualDeltaMm=i=>manualSince ? positionsMm[i].map((v,k)=>v-before[i][k]) : null;
  await calculate({p,ids,triangles,request,manualDeltaMm,basePositionsMm,manualSince});
  if (p.length!==positionsMm.length) throw Error('Changed vertex count');
  const deltasMm=[];
  let maxMm=0;
  for (let i=0;i<p.length;i++) {
    const row=p[i];
    if (!Array.isArray(row) || row.length!==3) throw Error('Invalid coordinates at '+i);
    const [x,y,z]=row;
    if (![x,y,z].every(Number.isFinite)) throw Error('Non-finite coordinates at '+i);
    const [a,b,c]=positionsMm[i];
    if (x===a && y===b && z===c) continue;
    if (!allowed.has(i)) throw Error('Outside editable region at '+i);
    const distance=Math.hypot(x-a,y-b,z-c);
    if (distance>100) throw Error('Movement exceeds 100 mm at '+i);
    maxMm=Math.max(maxMm,distance);
    deltasMm.push([i,x-a,y-b,z-c]);
  }
  if (!deltasMm.length) throw Error('No changes');
  const receipt=await api('proposal',{requestId,summary,deltasMm});
  if (receipt.status!=='pending' || receipt.requestId!==requestId || receipt.changedCount!==deltasMm.length)
    throw Error('Unexpected receipt. Check /request before retrying.');
  const result={...receipt,maxMm};
  console.log(JSON.stringify(result));
  return result;
};
