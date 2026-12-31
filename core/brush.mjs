// Shared by the local preview and the authoritative edit on release.
export function topology(triangles, count, model) {
  const neighbors = Array.from({ length: count }, () => new Set());
  const edges = new Map();
  const faces = Array.from({ length: count }, () => []);
  for (const face of triangles) {
    face.forEach((a, i) => {
      const b = face[(i + 1) % 3];
      faces[a].push(face);
      neighbors[a].add(b);
      neighbors[b].add(a);
      const key = Math.min(a, b) * count + Math.max(a, b);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    });
  }
  const boundary = new Set();
  for (const [key, uses] of edges) {
    if (uses === 1) boundary.add(Math.floor(key / count)).add(key % count);
  }
  if (model && !model.lockBoundary) boundary.clear();
  const factor=model ? Math.max(.00001,model.bounds.diagonal/200) : 1;
  return { neighbors, boundary, faces, factor, minRadius: model ? Math.min(5,10**Math.floor(Math.log10(factor))) : 5,
    maxRadius:model ? Math.max(50,Math.round(factor*50)) : 50 };
}

// Shortest edge paths on the surface, so nearby disconnected sheets stay separate.
export function region({ neighbors }, points, center, radius) {
  const distances = new Map([[center, 0]]);
  const queue = [[center, 0]];
  for (let i = 0; i < queue.length; i++) {
    const [a, d] = queue[i];
    if (distances.get(a) !== d) continue;
    const [x, y, z] = points[a];
    for (const b of neighbors[a]) {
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
    const ids=new Map(base.map((p,i)=>[key(p),i]));
    if (ids.size!==base.length) return null;
    const pairs=base.map(p=>ids.get(key(p,-1)));
    return pairs.includes(undefined) ? null : pairs;
  }
  const ids = new Map(base.map(([x,,z],i) => [x + ',' + z,i]));
  return base.map(([x,,z]) => ids.get(-x + ',' + z));
}

function normal(graph, points, id) {
  let x = 0, y = 0, z = 0;
  for (const [a,b,c] of graph.faces[id]) {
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
  function offset(i) {
    if (offsets.has(i)) return offsets.get(i);
    const group=graph.neighbors[i], sum=[0,0,0];
    for (const j of group) for (let k=0;k<3;k++) sum[k]+=points[j][k];
    const delta=group.size ? sum.map((v,k)=>v/group.size-points[i][k]) : sum;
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
      const group=graph.neighbors[id], mean=[0,0,0];
      if (!group.size) return p;
      for (const j of group) {
        const d=offset(j);
        for (let k=0;k<3;k++) mean[k]+=d[k];
      }
      return p.map((v,k)=>v+w*.45*(delta[k]-mean[k]/group.size));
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
  let layer = makeLayer(graph,base,points,mask,options);
  let accumulated = false;
  return {
    get weights() { return layer.weights; },
    add: id => layer.add(id),
    preview: delta => layer.preview(delta),
    changed: () => accumulated || layer.changed(),
    advance() {
      const result = layer.preview();
      accumulated ||= layer.changed();
      layer = makeLayer(graph,base,result.points,mask,options);
    }
  };
}

function makeLayer(graph, base, points, mask, options) {
  const { brush, radiusMm, strength, mirror, smoothMode='normal' } = options;
  const smooth=brush==='smooth' && smoothLayer(graph,points,smoothMode);
  const flatten=smooth && smoothMode==='flatten';
  const weights = new Map(), sources = new Map();
  const next = points.slice(), nextMask = new Set(mask);
  const masking = brush === 'mask' || brush === 'erase';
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
    for (const id of brush === 'grab' ? weights.keys() : touched) {
      if (graph.boundary.has(id)) continue;
      if (masking) {
        if (brush === 'mask') nextMask.add(id);
        else nextMask.delete(id);
        continue;
      }
      if (mask.has(id)) continue;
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
