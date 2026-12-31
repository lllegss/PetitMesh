// Display/AI summary only. Always calculate actual edits from the original snapshot.
const round = value => Number(value.toPrecision(5));
const bounds = () => [[Infinity,Infinity,Infinity],[-Infinity,-Infinity,-Infinity]];
const rounded = box => box.map(p=>p.map(round));
function include(box,p) {
  for (let j=0;j<3;j++) {
    box[0][j]=Math.min(box[0][j],p[j]);
    box[1][j]=Math.max(box[1][j],p[j]);
  }
}

function movement(points,base,editable) {
  const box=bounds();
  let changed=0, inTarget=0, peak=0, index;
  for (let i=0;i<points.length;i++) {
    const p=points[i], b=base[i];
    if (p===b || (p[0]===b[0] && p[1]===b[1] && p[2]===b[2])) continue;
    changed++;
    if (!editable.has(i)) continue;
    inTarget++;
    include(box,p);
    const d=Math.hypot(p[0]-b[0],p[1]-b[1],p[2]-b[2]);
    if (d>peak) { peak=d;index=i; }
  }
  if (!inTarget) return {changed,inTarget};
  const point=points[index];
  return {changed,inTarget,changedTargetBoundsMm:rounded(box),
    peakInTarget:{id:index,atMm:point.map(round),deltaMm:point.map((v,j)=>round(v-base[index][j])),distanceMm:round(peak)}};
}

function mark({mark:{n,label,note}}) {
  return {n,label,note};
}

export function requestBrief({request,positionsMm,basePositionsMm},manualBase) {
  const {requestId,revision,intent,note,whole,painted,selection,vertexIds,protectedVertexIds,reference,views}=request;
  const locked=new Set(protectedVertexIds), editable=new Set();
  const model=bounds(), area=bounds();
  for (const p of positionsMm) include(model,p);
  for (const id of vertexIds) if (!locked.has(id)) {
    editable.add(id);
    include(area,positionsMm[id]);
  }
  return {
    requestId,revision,note,intent,
    ...(request.regions && {regions:request.regions.map(({n,note,vertexIds,screenshot})=>({
      n,note,editable:vertexIds.length,...(screenshot && {screenshot:true})
    }))}),
    model:{vertices:positionsMm.length,boundsMm:rounded(model)},
    target:{type:painted?'painted':whole?'whole':'brush',editable:editable.size,
      protectedTotal:locked.size,boundsMm:editable.size ? rounded(area) : null,
      ...(selection && {vertexId:selection.vertexId,radiusMm:selection.radiusMm})},
    // A server without an edit baseline cannot attribute the original-to-current delta.
    manual:manualBase ? {since:manualBase.since,...movement(positionsMm,manualBase.points,editable)} : null,
    ...(manualBase?.points!==basePositionsMm && {fromOriginal:movement(positionsMm,basePositionsMm,editable)}),
    ...(reference && {reference:mark(reference)}),
    ...(views?.length && {views:views.map(v=>v.reference ? mark(v.reference) : null)})
  };
}
