import * as T from 'three';

// The main view, wire and pinned view share attributes. Merge pending
// uploads in case a view was hidden when the previous update was made.
export function upload(attribute,first,last) {
  const range=attribute.updateRanges[0], size=attribute.itemSize;
  const lo=Math.min(first*size,range?.start ?? Infinity);
  const hi=Math.max((last+1)*size,range ? range.start+range.count : 0);
  attribute.clearUpdateRanges();
  attribute.addUpdateRange(lo,hi-lo);
  attribute.needsUpdate=true;
}

// Match BufferGeometry.computeVertexNormals, including Float32 rounding
// after each face. The full adjacency includes faces hidden by masks.
export function editGeometry(geometry,graph) {
  const {position,normal}=geometry.attributes;
  const {triangles,faceStart,faceIds,start,neighbors}=graph;
  const tree=pickTree(position,graph);
  const a=new T.Vector3(), b=new T.Vector3(), c=new T.Vector3(), sum=new T.Vector3();
  function update(points,ids) {
    if (!ids || ids.size>points.length/6) {
      for (let i=0;i<points.length;i++) position.setXYZ(i,...points[i]);
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
      upload(position,0,position.count-1);
      upload(normal,0,normal.count-1);
      tree.refit();
      return;
    }
    if (!ids.size) return;
    const dirty=new Set();
    let lo=points.length,hi=0;
    for (const i of ids.keys()) {
      position.setXYZ(i,...points[i]);
      geometry.boundingSphere.expandByPoint(a.fromBufferAttribute(position,i));
      lo=Math.min(lo,i); hi=Math.max(hi,i);
      dirty.add(i);
      for (let j=start[i];j<start[i+1];j++) dirty.add(neighbors[j]);
    }
    upload(position,lo,hi);
    for (const i of dirty) {
      let x=0,y=0,z=0;
      for (let k=faceStart[i];k<faceStart[i+1];k++) {
        const t=triangles[faceIds[k]];
        b.fromBufferAttribute(position,t[1]);
        a.fromBufferAttribute(position,t[0]).sub(b);
        c.fromBufferAttribute(position,t[2]).sub(b).cross(a);
        x=Math.fround(x+c.x); y=Math.fround(y+c.y); z=Math.fround(z+c.z);
      }
      sum.set(x,y,z).normalize();
      normal.setXYZ(i,sum.x,sum.y,sum.z);
      lo=Math.min(lo,i); hi=Math.max(hi,i);
    }
    upload(normal,lo,hi);
    tree.refit(ids);
  }
  return {update,pick:tree.pick,upload};
}

// Group nearby triangles by interleaving the bits of their centroids
// (Morton order). Only this permutation is sorted, never the mesh index.
function spatialOrder(position,triangles) {
  const bounds=new T.Box3().setFromBufferAttribute(position);
  const scale=bounds.getSize(new T.Vector3()).toArray().map(d=>d ? 1023/(3*d) : 0);
  const min=bounds.min.toArray(), p=position.array;
  function spread(n) {
    n=(n | n<<16) & 0x030000ff;
    n=(n | n<<8) & 0x0300f00f;
    n=(n | n<<4) & 0x030c30c3;
    return (n | n<<2) & 0x09249249;
  }
  const keys=new Uint32Array(triangles.length), order=new Uint32Array(keys.length);
  for (let i=0;i<keys.length;i++) {
    const [a,b,c]=triangles[i];
    order[i]=i;
    for (let k=0;k<3;k++) {
      const distance=p[a*3+k]+p[b*3+k]+p[c*3+k]-3*min[k];
      keys[i]|=spread(Math.round(distance*scale[k]))<<k;
    }
  }
  return order.sort((a,b)=>keys[a]-keys[b]);
}

// A bounding volume hierarchy for double-sided meshes in world coordinates.
// Refit just the leaves touched by the brush and their shared ancestors.
function pickTree(position,{triangles,faceStart,faceIds}) {
  const order=spatialOrder(position,triangles), leaf=new Uint32Array(order.length);
  const width=32, first=2**Math.ceil(Math.log2(Math.ceil(order.length/width)));
  const boxes=Array.from({length:first+Math.ceil(order.length/width)},()=>new T.Box3());
  for (let i=0;i<order.length;i++) leaf[order[i]]=first+Math.floor(i/width);
  const a=new T.Vector3(), b=new T.Vector3(), c=new T.Vector3(), point=new T.Vector3();
  function fit(node) {
    const box=boxes[node].makeEmpty();
    if (node<first) {
      if (boxes[node*2]) box.union(boxes[node*2]);
      if (boxes[node*2+1]) box.union(boxes[node*2+1]);
      return;
    }
    const offset=(node-first)*width, end=Math.min(order.length,offset+width);
    for (let i=offset;i<end;i++) {
      const t=triangles[order[i]];
      for (let j=0;j<3;j++) box.expandByPoint(point.fromBufferAttribute(position,t[j]));
    }
  }
  function refit(ids) {
    if (!ids) {
      for (let i=boxes.length-1;i>0;i--) fit(i);
      return;
    }
    // All leaves are at the same depth, so parents appended during
    // iteration are processed after both children have been updated.
    const dirty=new Set();
    for (const id of ids.keys()) for (let k=faceStart[id];k<faceStart[id+1];k++) dirty.add(leaf[faceIds[k]]);
    for (const node of dirty) {
      fit(node);
      if (node>1) dirty.add(node>>1);
    }
  }
  refit();
  function pick(ray,visible,hidden) {
    let best=Infinity, index=Infinity;
    const hit=new T.Vector3();
    function visit(node) {
      const box=boxes[node];
      if (!box || box.isEmpty() || !ray.intersectsBox(box)) return;
      if (node<first) {
        visit(node*2);
        visit(node*2+1);
        return;
      }
      const offset=(node-first)*width, end=Math.min(order.length,offset+width);
      for (let i=offset;i<end;i++) {
        const id=order[i],t=triangles[id];
        if (hidden && (hidden.has(t[0]) || hidden.has(t[1]) || hidden.has(t[2]))) continue;
        a.fromBufferAttribute(position,t[0]);
        b.fromBufferAttribute(position,t[1]);
        c.fromBufferAttribute(position,t[2]);
        if (!ray.intersectTriangle(a,b,c,false,point) || !visible(point)) continue;
        const d=point.distanceToSquared(ray.origin);
        if (d<best || (d===best && id<index)) {
          best=d; index=id; hit.copy(point);
        }
      }
    }
    visit(1);
    if (index===Infinity) return null;
    const [i,j,k]=triangles[index];
    return {point:hit,face:{a:i,b:j,c:k}};
  }
  return {pick,refit};
}
