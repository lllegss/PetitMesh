// Shared by the local preview and the authoritative edit on release.
export function topology(triangles, count, model) {
  // Contiguous ranges of incident face IDs, in original triangle order.
  const faceStart = new Uint32Array(count+1), faceIds = new Uint32Array(triangles.length*3);
  for (const [a,b,c] of triangles) {
    faceStart[a+1]++; faceStart[b+1]++; faceStart[c+1]++;
  }
  for (let i=1;i<=count;i++) faceStart[i]+=faceStart[i-1];
  const cursor=faceStart.slice();
  for (let i=0;i<triangles.length;i++) {
    const [a,b,c]=triangles[i];
    faceIds[cursor[a]++]=i; faceIds[cursor[b]++]=i; faceIds[cursor[c]++]=i;
  }
  // Count edges at one vertex at a time. Retain the insertion order of
  // the original neighbor sets, including the order used by smoothing.
  const start=new Uint32Array(count+1), neighbors=new Uint32Array(2*faceIds.length);
  const uses=cursor.fill(0), lock=!model || model.lockBoundary;
  const boundary = new Set();
  let end=0;
  for (let i=0;i<count;i++) {
    for (let k=faceStart[i];k<faceStart[i+1];k++) {
      const [a,b,c]=triangles[faceIds[k]];
      const first=i===a || i===c ? b : a, second=i===c ? a : c;
      if (!uses[first]++) neighbors[end++]=first;
      if (!uses[second]++) neighbors[end++]=second;
    }
    for (let k=start[i];k<end;k++) {
      const j=neighbors[k];
      if (lock && uses[j]===1) boundary.add(i);
      uses[j]=0;
    }
    start[i+1]=end;
  }
  const factor=model ? Math.max(.00001,model.bounds.diagonal/200) : 1;
  return { start, neighbors, boundary, triangles, faceStart, faceIds, factor, minRadius: model ? Math.min(5,10**Math.floor(Math.log10(factor))) : 5,
    maxRadius:model ? Math.max(50,Math.round(factor*50)) : 50 };
}

// Shortest edge paths on the surface, so nearby disconnected sheets stay separate.
export function region({ start, neighbors }, points, center, radius) {
  const distances = new Map([[center, 0]]);
  const queue = [[center, 0]];
  for (let i = 0; i < queue.length; i++) {
    const [a, d] = queue[i];
    if (distances.get(a) !== d) continue;
    const [x, y, z] = points[a];
    for (let k=start[a];k<start[a+1];k++) {
      const b=neighbors[k];
      const p = points[b];
      const next = d + Math.hypot(p[0] - x, p[1] - y, p[2] - z);
      if (next >= radius || next >= (distances.get(b) ?? Infinity)) continue;
      distances.set(b, next);
      queue.push([b, next]);
    }
  }
  const weights = new Map();
  for (const [id, d] of distances) {
    const t = 1 - d / radius;
    weights.set(id, t * t * (3 - 2 * t));
  }
  return weights;
}

// The sample has a regular XZ grid, with asymmetric heights. Pair in the
// original grid, never by proximity after deformation.
export function mirrorMap(base,model) {
  if (model) {
    const {center,diagonal}=model.bounds;
    const eps=diagonal*1e-6;
    const key=([x,y,z],sign=1)=>[sign*Math.round((x-center[0])/eps),Math.round(y/eps),Math.round(z/eps)].join(',');
    const ids=new Map();
    for (let i=0;i<base.length;i++) {
      const k=key(base[i]);
      if (ids.has(k)) return null;
      ids.set(k,i);
    }
    const pairs=new Uint32Array(base.length);
    for (let i=0;i<base.length;i++) {
      const j=ids.get(key(base[i],-1));
      if (j===undefined) return null;
      pairs[i]=j;
    }
    return pairs;
  }
  const ids = new Map(base.map(([x,,z],i) => [x + ',' + z,i]));
  return base.map(([x,,z]) => ids.get(-x + ',' + z));
}

function normal(graph, points, id) {
  let x = 0, y = 0, z = 0;
  for (let k=graph.faceStart[id];k<graph.faceStart[id+1];k++) {
    const [a,b,c]=graph.triangles[graph.faceIds[k]];
    const p = points[a], q = points[b], r = points[c];
    const u = q[0]-p[0], v = q[1]-p[1], w = q[2]-p[2];
    x += v*(r[2]-p[2]) - w*(r[1]-p[1]);
    y += w*(r[0]-p[0]) - u*(r[2]-p[2]);
    z += u*(r[1]-p[1]) - v*(r[0]-p[0]);
  }
  const n = Math.hypot(x,y,z) || 1;
  return [x/n,y/n,z/n];
}

export const flowBrushes = ['inflate','deflate','smooth'];
export const brushNames = ['line','grab','inflate','deflate','smooth','restore','mask','erase'];
export const smoothModes = ['normal','surface','flatten','relax'];

// Fit each dab in its own neighborhood. Mirrored points may already have
// different heights, so sample the opposite side separately.
function brushPlane(graph,points,area,pairs) {
  const center=[0,0,0], direction=[0,0,0];
  let total=0;
  for (const [id,w] of area) {
    const i=pairs ? pairs[id] : id, n=normal(graph,points,i);
    total+=w;
    for (let k=0;k<3;k++) {
      center[k]+=points[i][k]*w;
      direction[k]+=n[k]*w;
    }
  }
  const length=Math.hypot(...direction);
  if (length<total*1e-6) return null;
  return {center:center.map(v=>v/total),direction:direction.map(v=>v/length)};
}

function smoothLayer(graph,points,mode) {
  const offsets=new Map();
  const {start,neighbors}=graph;
  function offset(i) {
    if (offsets.has(i)) return offsets.get(i);
    const count=start[i+1]-start[i], sum=[0,0,0];
    for (let j=start[i];j<start[i+1];j++) for (let k=0;k<3;k++) sum[k]+=points[neighbors[j]][k];
    const delta=count ? sum.map((v,k)=>v/count-points[i][k]) : sum;
    offsets.set(i,delta);
    return delta;
  }
  return (id,w,plane)=>{
    const p=points[id];
    if (mode==='flatten') {
      if (!plane) return p;
      const {center,direction}=plane;
      const height=direction.reduce((sum,n,k)=>sum+(center[k]-p[k])*n,0);
      return p.map((v,k)=>v+w*height*direction[k]);
    }
    const delta=offset(id);
    if (mode==='surface') {
      // Neighboring offsets share the curvature of a broad round surface.
      // Cancel that common motion, damping the two-pass filter for stability.
      const count=start[id+1]-start[id], mean=[0,0,0];
      if (!count) return p;
      for (let j=start[id];j<start[id+1];j++) {
        const d=offset(neighbors[j]);
        for (let k=0;k<3;k++) mean[k]+=d[k];
      }
      return p.map((v,k)=>v+w*.45*(delta[k]-mean[k]/count));
    }
    if (mode==='relax') {
      const n=normal(graph,points,id);
      const depth=n.reduce((sum,a,k)=>sum+a*delta[k],0);
      return p.map((v,k)=>v+w*(delta[k]-depth*n[k]));
    }
    return p.map((v,k)=>v+w*delta[k]);
  };
}

// Within each time slice keep the greatest influence on each vertex.
// Repeated samples cannot pile up at low mouse speed. Client and server
// replay the same vertex IDs, independent of frame rate.
export function beginStroke(graph, base, points, mask, options) {
  const affected=new Set();
  let layer = makeLayer(graph,base,points,mask,options,affected);
  let accumulated = false;
  return {
    affected,
    get weights() { return layer.weights; },
    add: id => layer.add(id),
    preview: delta => layer.preview(delta),
    changed: () => accumulated || layer.changed(),
    advance() {
      const result = layer.preview();
      accumulated ||= layer.changed();
      layer = makeLayer(graph,base,result.points,mask,options,affected);
    }
  };
}

function makeLayer(graph, base, points, mask, options, affected) {
  const { brush, radiusMm, strength, mirror, smoothMode='normal' } = options;
  const smooth=brush==='smooth' && smoothLayer(graph,points,smoothMode);
  const flatten=smooth && smoothMode==='flatten';
  const weights = new Map(), sources = new Map();
  const masking = brush === 'mask' || brush === 'erase';
  // Hover only needs weights. Allocate the edit buffer on first preview.
  let next, nextMask;
  const touched = new Set();
  function include(id, source, w) {
    if (w <= (weights.get(id) ?? 0)) return;
    weights.set(id,w);
    sources.set(id,source);
    touched.add(id);
  }
  function add(center) {
    const area=region(graph,points,center,radiusMm);
    const plane=flatten && brushPlane(graph,points,area);
    const opposite=flatten && mirror && brushPlane(graph,points,area,graph.mirror);
    for (const [id,w] of area) {
      include(id,flatten ? plane : id,w);
      if (mirror) include(graph.mirror[id],flatten ? opposite : id,w);
    }
  }
  function preview(delta) {
    next ??= masking ? points : points.slice();
    nextMask ??= masking ? new Set(mask) : mask;
    for (const id of brush === 'grab' ? weights.keys() : touched) {
      if (graph.boundary.has(id)) continue;
      if (masking) {
        if (brush === 'mask') nextMask.add(id);
        else nextMask.delete(id);
        continue;
      }
      if (mask.has(id)) continue;
      affected.add(id);
      const source = sources.get(id);
      const p = points[id], w = weights.get(id)*strength;
      if (brush === 'restore') {
        next[id] = p.map((v,k) => v + w*(base[id][k]-v));
      } else if (smooth) {
        next[id] = smooth(id,w,source);
      } else {
        const motion = brush === 'grab' ? delta : normal(graph,points,source);
        const amount = brush === 'grab' ? w : w*(brush === 'inflate' ? 1.5 : -1.5)*Math.min(graph.factor??1,10);
        const sign = !mirror ? 1 : graph.mirror[id] === id ? 0 : source === id ? 1 : -1;
        next[id] = p.map((v,k) => v + amount*motion[k]*(k === 0 ? sign : 1));
      }
    }
    touched.clear();
    return { points: next, mask: nextMask };
  }
  function changed() {
    if (!next) return false;
    if (masking) return nextMask.size !== mask.size;
    for (const id of weights.keys()) {
      if (next[id].some((v,k)=>Math.abs(v-points[id][k])>1e-10)) return true;
    }
    return false;
  }
  return { add, preview, weights, changed };
}

// A guide consists of ordered surface vertices and screen-plane offsets in mm.
// Interpolate the offsets within a narrow band. The brush falloff sets the
// outer influence, independently of how densely the guide was sampled.
export function fitLine(graph, points, mask, options, regions = new Map()) {
  const { centers, deltasMm, radiusMm, strength, mirror } = options;
  const weights = new Map(), sums = new Map();
  const anchors = new Map(centers.map((id,i)=>[id,deltasMm[i]]));
  function accumulate(id,d,w,reflect) {
    if (graph.boundary.has(id) || mask.has(id)) return;
    const v = sums.get(id) ?? [0,0,0,0];
    const factor = w / Math.max(.001, 1-w);
    v[0] += factor*d[0]*(reflect ? -1 : 1);
    v[1] += factor*d[1];
    v[2] += factor*d[2];
    v[3] += factor;
    sums.set(id,v);
    weights.set(id,Math.max(w,weights.get(id) ?? 0));
  }
  for (const [center,delta] of anchors) {
    if (!regions.has(center)) regions.set(center,region(graph,points,center,radiusMm));
    for (const [id,w] of regions.get(center)) {
      accumulate(id,delta,w,false);
      if (mirror && graph.mirror[id] !== id) accumulate(graph.mirror[id],delta,w,true);
    }
  }
  const next = points.slice();
  let changed = false;
  for (const [id,v] of sums) {
    const anchor = anchors.get(id);
    const opposite = mirror && anchors.get(graph.mirror[id]);
    next[id] = points[id].map((p,k)=>{
      const offset = anchor ? anchor[k] : opposite ? opposite[k]*(k===0?-1:1) : v[k]/v[3];
      const d = mirror && k===0 && graph.mirror[id]===id ? 0 : offset*strength*weights.get(id);
      if (Math.abs(d)>1e-10) changed = true;
      return p + d;
    });
  }
  return { points:next, changed, weights };
}
