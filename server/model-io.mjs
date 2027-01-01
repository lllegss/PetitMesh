// Static geometry only. No paths, textures or buffers are resolved outside the supplied bytes.
import {createHash} from 'node:crypto';
import {Matrix4, Quaternion, ShapeUtils, Vector2, Vector3} from 'three';
import {ApiError} from './workspace.mjs';

const maxVertices=500000, maxFaces=1000000;
const units={mm:1,cm:10,m:1000};
const check=(ok,msg='invalid_model')=>{ if (!ok) throw new ApiError(msg); };
const finite=v=>v.length===3 && v.every(x=>Number.isFinite(x)&&Math.abs(x)<=1e9);
const index=(n,count)=>n<0 ? count+n : n-1;
const validIndex=(id,count)=>Number.isInteger(id) && id>=0 && id<count;

function builder() {
  const positions=[],triangles=[],welded=new Map();
  function vertex(p,weld=false) {
    check(finite(p));
    const key=weld && p.join(',');
    if (weld && welded.has(key)) return welded.get(key);
    check(positions.length<maxVertices,'model_limit');
    const id=positions.push(p)-1;
    if (weld) welded.set(key,id);
    return id;
  }
  function triangle(a,b,c) {
    check(triangles.length<maxFaces,'model_limit');
    check([a,b,c].every(i=>validIndex(i,positions.length)));
    if (a!==b && a!==c && b!==c) triangles.push([a,b,c]);
  }
  return {positions,triangles,vertex,triangle,welded};
}

// Keep the source polygons (including per-corner UV and normal indices) for
// native OBJ export. Project each n-gon along its dominant normal for display.
function readObj(bytes,out) {
  const lines=bytes.toString('utf8').replace(/^\uFEFF/,'').replace(/\\\r?\n/g,' ').split(/\r\n?|\n/);
  const vertices=[],normals=[],faces=[];
  const {positions,triangles,vertex,triangle}=out;
  for (const [line,text] of lines.entries()) {
    const [type,...args]=text.split('#',1)[0].trim().split(/\s+/);
    if (type==='v') {
      check(args.length>=3);
      vertex(args.slice(0,3).map(Number));
      vertices.push(line);
    } else if (type==='vn') {
      check(normals.length<maxFaces*3,'model_limit');
      normals.push(line);
    } else if (type==='f') {
      check(args.length>=3);
      check(args.length<=4096 && faces.length<maxFaces,'model_limit');
      const ids=[],ns=[];
      for (const token of args) {
        const [v,,n]=token.split('/');
        const id=index(Number(v),positions.length);
        check(validIndex(id,positions.length));
        ids.push(id);
        ns.push(n ? index(Number(n),normals.length) : -1);
      }
      const start=triangles.length;
      if (ids.length===3) triangle(...ids);
      else {
        const sum=[0,0,0];
        ids.forEach((id,i)=>{
          const a=positions[id], b=positions[ids[(i+1)%ids.length]];
          for (let k=0;k<3;k++) sum[k]+=(a[k]-b[k])*(a[(k+1)%3]+b[(k+1)%3]);
        });
        const k=sum.map(Math.abs).indexOf(Math.max(...sum.map(Math.abs)));
        const poly=ids.map(id=>new Vector2(positions[id][k],positions[id][(k+1)%3]));
        const flip=ShapeUtils.isClockWise(poly);
        const cut=ShapeUtils.triangulateShape(poly,[]);
        check(cut.length===poly.length-2,'invalid_polygon');
        for (const [a,b,c] of cut) triangle(ids[a],ids[flip?c:b],ids[flip?b:c]);
      }
      if (ns.some(n=>n>=0)) faces.push({start,end:triangles.length,ns});
    }
  }
  return {lines,vertices,normals,faces};
}

function readStl(bytes,{vertex,triangle}) {
  const count=bytes.length>=84 ? bytes.readUInt32LE(80) : 0;
  if (count && bytes.length===84+50*count) {
    check(count<=maxFaces,'model_limit');
    for (let i=0;i<count;i++) {
      const offset=96+50*i;
      triangle(...[0,12,24].map(p=>vertex([0,4,8].map(j=>bytes.readFloatLE(offset+p+j)),true)));
    }
  } else {
    const text=bytes.toString('utf8');
    check(/^\s*solid\b/i.test(text));
    let ids=null;
    for (const line of text.split(/\r\n?|\n/)) {
      const [type,...args]=line.trim().split(/\s+/);
      if (type==='facet') { check(!ids); ids=[]; }
      if (type==='vertex') {
        check(ids && ids.length<3);
        ids.push(vertex(args.map(Number),true));
      }
      if (type==='endfacet') { check(ids?.length===3); triangle(...ids); ids=null; }
    }
    check(!ids);
  }
}

function readGlb(bytes,out) {
  const u32=p=>bytes.readUInt32LE(p);
  check(bytes.length>=28 && u32(0)===0x46546c67 && u32(4)===2 && u32(8)===bytes.length && u32(16)===0x4e4f534a);
  const end=20+u32(12);
  check(end+8<=bytes.length && u32(end+4)===0x004e4942 && end+8+u32(end)<=bytes.length);
  const doc=JSON.parse(bytes.toString('utf8',20,end)), bin=bytes.subarray(end+8,end+8+u32(end));
  check(doc.asset?.version==='2.0' && doc.buffers?.length===1 && !doc.buffers[0].uri);
  check(!doc.skins?.length && !doc.animations?.length,'animated_model');
  function readAccessor(id,point) {
    const a=doc.accessors[id], view=doc.bufferViews[a.bufferView];
    const size=point ? 12 : ({5121:1,5123:2,5125:4})[a.componentType];
    check(size && (point ? a.componentType===5126 && a.type==='VEC3' : a.type==='SCALAR')
      && !a.sparse && view.buffer===0 && !view.extensions?.EXT_meshopt_compression,'unsupported_glb');
    const offset=view.byteOffset??0, start=a.byteOffset??0, stride=view.byteStride??size;
    check([offset,start,stride,view.byteLength,a.count].every(n=>Number.isSafeInteger(n)&&n>=0)
      && a.count>0 && stride>=size && offset+view.byteLength<=bin.length
      && start+(a.count-1)*stride+size<=view.byteLength);
    check(a.count<=maxFaces*3,'model_limit');
    return Array.from({length:a.count},(_,i)=>{
      const pos=offset+start+stride*i;
      return point ? new Vector3(bin.readFloatLE(pos),bin.readFloatLE(pos+4),bin.readFloatLE(pos+8))
        : bin.readUIntLE(pos,size);
    });
  }
  const visited=new Set();
  let total=0;
  function visit(id,parent,depth) {
    check(!visited.has(id) && depth<=128 && validIndex(id,doc.nodes.length));
    visited.add(id);
    const node=doc.nodes[id];
    check(!node.extensions?.EXT_mesh_gpu_instancing,'unsupported_glb');
    const local=node.matrix ? new Matrix4().fromArray(node.matrix)
      : new Matrix4().compose(new Vector3(...(node.translation??[0,0,0])),
        new Quaternion(...(node.rotation??[0,0,0,1])),new Vector3(...(node.scale??[1,1,1])));
    const world=parent.clone().multiply(local), flip=world.determinant()<0;
    if (node.mesh!==undefined) {
      out.welded.clear();
      for (const prim of doc.meshes[node.mesh].primitives) {
        check(!prim.targets?.length && (prim.mode??4)===4 && !prim.extensions?.KHR_draco_mesh_compression,'unsupported_glb');
        const p=readAccessor(prim.attributes.POSITION,true);
        const idx=prim.indices===undefined ? p.map((_,i)=>i) : readAccessor(prim.indices,false);
        check(idx.length%3===0 && idx.every(i=>validIndex(i,p.length)));
        total+=p.length+idx.length;
        check(total<=maxFaces*8,'model_limit');
        const ids=p.map(v=>out.vertex(v.applyMatrix4(world).toArray(),true));
        for (let i=0;i<idx.length;i+=3) {
          out.triangle(ids[idx[i]],ids[idx[i+(flip?2:1)]],ids[idx[i+(flip?1:2)]]);
        }
      }
    }
    for (const child of node.children??[]) visit(child,world,depth+1);
  }
  for (const id of doc.scenes[doc.scene??0].nodes) visit(id,new Matrix4(),0);
}

function transform([x,y,z],up,scale,inverse=false) {
  const p=up==='Y' ? [x,y,z] : inverse ? [x,-z,y] : [x,z,-y];
  return p.map(v=>inverse ? v/scale : v*scale);
}

export function importMesh(input) {
  const {name,data,unit,up,lockBoundary=false}=input??{};
  check(typeof name==='string' && name.length>0 && name.length<=512);
  const format=name.split('.').pop().toLowerCase();
  check(['obj','stl','glb'].includes(format),'unsupported_format');
  check(typeof unit==='string' && Object.hasOwn(units,unit) && ['Y','Z'].includes(up) && typeof lockBoundary==='boolean');
  check(format!=='glb' || (unit==='m' && up==='Y'));
  check(typeof data==='string' && data.length>0 && data.length<=64*1024*1024,'model_limit');
  const bytes=Buffer.from(data,'base64');
  check(bytes.toString('base64')===data);
  const out=builder();
  let obj;
  try {
    if (format==='obj') obj=readObj(bytes,out);
    if (format==='stl') readStl(bytes,out);
    if (format==='glb') readGlb(bytes,out);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError('invalid_model');
  }
  check(out.triangles.length>0 && out.positions.length>=3);
  const min=[Infinity,Infinity,Infinity], max=min.map(v=>-v);
  const positionsMm=out.positions.map(p=>{
    const q=transform(p,up,units[unit]);
    check(finite(q));
    q.forEach((v,i)=>{min[i]=Math.min(v,min[i]);max[i]=Math.max(v,max[i]);});
    return q;
  });
  const dimensions=max.map((v,i)=>v-min[i]);
  const diagonal=Math.hypot(...dimensions);
  check(diagonal>=.001 && diagonal<=1e7,'invalid_scale');
  const bounds={center:min.map((v,i)=>v+dimensions[i]/2),dimensions,diagonal};
  const model={name,unit,up,format,lockBoundary,bounds};
  const baseId=createHash('sha256').update(bytes).update(JSON.stringify([unit,up,lockBoundary])).digest('hex');
  const ref={sceneId:'mesh-'+baseId.slice(0,16),baseId,revision:0};
  const summary={...ref,units:'mm',up:'Y',handedness:'right',model,
    vertexCount:positionsMm.length,triangleCount:out.triangles.length};
  const mesh={...ref,model,positionsMm,triangles:out.triangles};
  return {scene:{ref,summary,mesh}, obj, original:{name,data,unit,up,lockBoundary}};
}

function faceNormal(points,[a,b,c]) {
  const p=points[a], q=points[b], r=points[c];
  return new Vector3(q[0]-p[0],q[1]-p[1],q[2]-p[2]).cross(new Vector3(r[0]-p[0],r[1]-p[1],r[2]-p[2]));
}

function writeObj(points,triangles,obj) {
  if (!obj) return Buffer.from(['# PetitMesh', ...points.map(p=>'v '+p.join(' ')),
    ...triangles.map(t=>'f '+t.map(i=>i+1).join(' ')),''].join('\n'));
  const {vertices,normals,faces}=obj, lines=obj.lines.slice();
  function replace(line,v) {
    lines[line]=lines[line].replace(/^(\s*\S+\s+)\S+\s+\S+\s+\S+/,(_,prefix)=>prefix+v.join(' '));
  }
  vertices.forEach((line,i)=>replace(line,points[i]));
  const sums=new Map();
  for (const {start,end,ns} of faces) {
    const normal=new Vector3();
    for (let i=start;i<end;i++) normal.add(faceNormal(points,triangles[i]));
    for (const n of new Set(ns)) if (validIndex(n,normals.length)) {
      if (!sums.has(n)) sums.set(n,new Vector3());
      sums.get(n).add(normal);
    }
  }
  for (const [n,sum] of sums) if (sum.lengthSq()) replace(normals[n],sum.normalize().toArray());
  return Buffer.from(lines.join('\n'));
}

function writeStl(points,triangles) {
  const bytes=Buffer.alloc(84+50*triangles.length);
  bytes.write('PetitMesh');
  bytes.writeUInt32LE(triangles.length,80);
  triangles.forEach((t,i)=>{
    const row=faceNormal(points,t).normalize().toArray().concat(...t.map(id=>points[id]));
    row.forEach((n,j)=>bytes.writeFloatLE(n,84+i*50+4*j));
  });
  return bytes;
}

function writeGlb(points,triangles) {
  const n=points.length, bytes=Buffer.alloc(24*n+12*triangles.length);
  const min=[Infinity,Infinity,Infinity], max=min.map(v=>-v);
  const normals=points.map(()=>new Vector3());
  triangles.forEach((t,i)=>{
    const normal=faceNormal(points,t);
    t.forEach((id,j)=>{
      normals[id].add(normal);
      bytes.writeUInt32LE(id,24*n+12*i+j*4);
    });
  });
  points.forEach((p,i)=>{
    p.forEach((value,k)=>{
      const v=Math.fround(value);
      min[k]=Math.min(min[k],v);max[k]=Math.max(max[k],v);
      bytes.writeFloatLE(v,12*i+4*k);
    });
    const a=normals[i];
    if (!a.lengthSq()) a.set(0,1,0);
    a.normalize().toArray().forEach((v,j)=>bytes.writeFloatLE(v,12*(n+i)+j*4));
  });
  const doc={asset:{version:'2.0',generator:'PetitMesh'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1},indices:2}]}],
    buffers:[{byteLength:bytes.length}],bufferViews:[
      {buffer:0,byteOffset:0,byteLength:n*12,target:34962},
      {buffer:0,byteOffset:12*n,byteLength:n*12,target:34962},
      {buffer:0,byteOffset:24*n,byteLength:triangles.length*12,target:34963}],
    accessors:[{bufferView:0,componentType:5126,count:n,type:'VEC3',min,max},
      {bufferView:1,componentType:5126,count:n,type:'VEC3'},
      {bufferView:2,componentType:5125,count:triangles.length*3,type:'SCALAR'}]};
  let json=JSON.stringify(doc);
  json=json.padEnd(Math.ceil(json.length/4)*4,' ');
  const head=Buffer.alloc(20), chunk=Buffer.alloc(8);
  [0x46546c67,2,28+json.length+bytes.length,json.length,0x4e4f534a].forEach((v,i)=>head.writeUInt32LE(v,i*4));
  chunk.writeUInt32LE(bytes.length,0);chunk.writeUInt32LE(0x004e4942,4);
  return Buffer.concat([head,Buffer.from(json),chunk,bytes]);
}

export function exportMesh(mesh,{format,unit,up},obj) {
  check(['obj','stl','glb'].includes(format),'unsupported_format');
  check(typeof unit==='string' && Object.hasOwn(units,unit) && ['Y','Z'].includes(up));
  check(format!=='glb' || (unit==='m' && up==='Y'));
  const points=mesh.positionsMm.map(p=>transform(p,up,units[unit],true));
  if (format==='obj') return writeObj(points,mesh.triangles,obj);
  if (format==='stl') return writeStl(points,mesh.triangles);
  return writeGlb(points,mesh.triangles);
}
