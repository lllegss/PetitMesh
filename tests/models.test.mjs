import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {createStudio} from '../server/app.mjs';
import {importMesh,exportMesh} from '../server/model-io.mjs';
import * as T from 'three';
import {topology} from '../core/brush.mjs';
import {editGeometry} from '../editor/geometry.mjs';

const obj='o Test\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvn 0 0 1\nusemtl clay\nf -4/1/1 -3/1/1 -2/1/1 -1/1/1\n';
const encode=data=>Buffer.from(data).toString('base64');
const original={name:'四角.obj',unit:'cm',up:'Z',data:encode(obj)};

test('局所更新は全面再計算と一致し、動いた面・裏面・マスク・断面を拾い分ける',()=>{
  const points=[],faces=[];
  for (const z of [1,-1]) for (let y=0;y<17;y++) for (let x=0;x<17;x++) {
    const i=points.length;
    points.push([x,y,z+.1*Math.sin(x)*Math.cos(y)]);
    if (x && y) faces.push([i-18,i-17,i],[i-18,i,i-1]);
  }
  const graph=topology(faces,points.length);
  function build(rows) {
    const geo=new T.BufferGeometry().setIndex(faces.flat());
    geo.setAttribute('position',new T.Float32BufferAttribute(rows.flat(),3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }
  const geometry=build(points),fast=editGeometry(geometry,graph);
  function compare(rows,ids) {
    fast.update(rows,ids);
    const expected=build(rows);
    assert.deepEqual(geometry.attributes.position.array,expected.attributes.position.array);
    assert.deepEqual(geometry.attributes.normal.array,expected.attributes.normal.array);
    assert.deepEqual(geometry.index.array,expected.index.array);
    const mesh=new T.Mesh(expected,new T.MeshBasicMaterial({side:T.DoubleSide}));
    const hidden=new Set([144,145,161,162]);
    for (const sign of [1,-1]) for (const mask of [null,hidden]) for (const cut of [false,true]) {
      const visible=p=>!cut || p.z<0;
      for (const x of [0,2.17,8.11,11.3,15.5,22.7]) {
        const ray=new T.Raycaster(new T.Vector3(x,8.17,10*sign),new T.Vector3(0,0,-sign));
        const hit=fast.pick(ray.ray,visible,mask);
        const reference=ray.intersectObject(mesh).find(h=>visible(h.point) && !faces[h.faceIndex].some(id=>mask?.has(id)));
        assert.deepEqual(hit?.point,reference?.point);
        if (reference) assert.deepEqual(Object.values(hit.face),faces[reference.faceIndex]);
      }
    }
  }
  const next=points.slice();
  next[144]=[25.6,8.23,3.1];
  next[40]=[3,4.1,-1.7];
  compare(next,new Map([[144,1],[40,.2]]));
  compare(points,new Set([144,40]));
  compare(next,null);
  compare(points,new Set(points.keys()));
});

test('OBJの負のインデックス、元の面、UV、軸、倍率を保って編集を戻す',()=>{
  const model=importMesh(original);
  const mesh=model.scene.mesh;
  assert.equal(mesh.triangles.length,2);
  assert.deepEqual(mesh.positionsMm[2],[10,0,-10]);
  mesh.positionsMm[2][1]=5;
  const exported=exportMesh(mesh,{format:'obj',unit:'cm',up:'Z'},model.obj).toString();
  assert.ok(exported.includes('v 1 1 0.5\n'));
  for (const line of ['vt 0 0','usemtl clay','f -4/1/1 -3/1/1 -2/1/1 -1/1/1']) assert.ok(exported.includes(line));
  assert.deepEqual(importMesh({...original,data:encode(exported)}).scene.mesh.positionsMm,mesh.positionsMm);
});

test('ASCII STL の共有辺をつなぎ、バイナリSTLとGLBを往復する',()=>{
  const triangle = points=>'facet normal 0 0 1\nouter loop\n'+points.map(p=>'vertex '+p+'\n').join('')+'endloop\nendfacet\n';
  const data=encode('solid test\n'+triangle(['0 0 0','1 0 0','1 1 0'])+triangle(['0 0 0','1 1 0','0 1 0'])+'endsolid test');
  const mesh=importMesh({name:'a.stl',unit:'cm',up:'Y',data}).scene.mesh;
  assert.equal(mesh.positionsMm.length,4);
  assert.deepEqual(mesh.triangles,[[0,1,2],[0,2,3]]);
  for (const format of ['glb','stl']) {
    const options={format,unit:format==='glb'?'m':'mm',up:format==='glb'?'Y':'Z'};
    const bytes=exportMesh(mesh,options);
    const parsed=importMesh({...options,name:'a.'+format,data:encode(bytes)}).scene.mesh;
    assert.deepEqual(parsed.triangles,mesh.triangles);
    assert.ok(parsed.positionsMm.every((p,i)=>p.every((v,j)=>Math.abs(v-mesh.positionsMm[i][j])<1e-5)));
  }
});

test('GLB の階層と反転スケールを反映し、未対応のスキンと外部参照を拒否する',()=>{
  const opts={format:'glb',name:'a.glb',unit:'m',up:'Y'};
  const bytes=exportMesh(importMesh(original).scene.mesh,opts);
  const end=20+bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.toString('utf8',20,end));
  function parse() {
    const body=JSON.stringify(doc);
    const buffer=Buffer.concat([bytes.subarray(0,20),Buffer.from(body.padEnd(4*Math.ceil(body.length/4))),bytes.subarray(end)]);
    buffer.writeUInt32LE(buffer.length,8);buffer.writeUInt32LE(4*Math.ceil(body.length/4),12);
    return importMesh({...opts,data:encode(buffer)}).scene.mesh;
  }
  const first=parse();
  doc.nodes=[{translation:[1,0,0],children:[1]},{mesh:0,scale:[-2,1,1]}];
  const mesh=parse();
  assert.ok(Math.abs(mesh.positionsMm[1][0]-980)<1e-5);
  assert.deepEqual(mesh.triangles[0],[first.triangles[0][0],first.triangles[0][2],first.triangles[0][1]]);
  doc.skins=[{}];assert.throws(parse,/animated_model/);
  delete doc.skins; doc.buffers[0].uri='other.bin';assert.throws(parse,/invalid_model/);
});

test('別のサーバーでOBJ原型を復元し、編集中の版・外周保護・書き出しを分離する',async t=>{
  const root=new URL('../output/light/models-'+Date.now()+'/',import.meta.url);
  async function open(resume,source){
    const s=createStudio(resume,root,undefined,source).listen(0,'127.0.0.1');
    t.after(()=>s.close());await once(s,'listening');
    const origin='http://127.0.0.1:'+s.address().port;
    return async(path,body,status=200)=>{
      const res=await fetch(origin+'/api/v1/'+path,body?{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
      assert.equal(res.status,status,path);
      return path.endsWith('/export')&&res.ok ? res.text() : res.json();
    };
  }
  const a=await open();
  const sample=await a('scene');
  for (const input of [{data:encode('v 0 0 0')},{name:'a.glb',unit:'m',up:'Y'},{unit:'bad'},
    {data:encode('v 0 0 0\nv 0 1 0\nv nan 0 0\nf 1 2 3')},{data:encode(obj+'f 1 2 9')}]){
    await a('models',{...original,...input},400);
  }
  assert.equal((await a('models')).models.length,1);
  const p='models/'+(await a('models',original)).key+'/';
  const scene=await a(p+'scene');
  const {baseId,sceneId,revision}=scene;
  const ref={baseId,sceneId,revision};
  const edit={...ref,vertexId:0,radiusMm:6,deltaMm:[0,4,0]};
  const changed=await a(p+'grab',edit);
  assert.equal(changed.positionsMm[0][1],4);
  assert.deepEqual(await a('scene'),sample);
  const opts={...ref,format:'obj',unit:'cm',up:'Z'};
  await a(p+'export',opts,409);
  const saved=await a(p+'projects',{...ref,revision:1,title:'OBJ',session:{images:[],overlay:{views:[]}}});
  const layer=await a(p+'stroke',{...ref,revision:1,brush:'mask',radiusMm:6,centers:[1]});
  const switched=await a(p+'masks',{...ref,revision:2,action:'create',name:'内側用'});
  const multi=await a(p+'projects',{...ref,revision:3,title:'マスク',session:{images:[],overlay:{views:[]}}});
  const locked='models/'+(await a('models',{...original,lockBoundary:true})).key+'/';
  await a(locked+'grab',{...edit,...await a(locked+'scene')},400);
  const b=await open(changed,importMesh(original));
  const current=(await b('models')).active;
  assert.ok(current);
  assert.deepEqual((await b('models/'+current+'/workspace')).positionsMm,changed.positionsMm);
  const restored='models/'+(await b('models',{projectId:multi.id})).key+'/';
  const masks=await b(restored+'workspace');
  assert.equal(masks.activeMask,1);
  assert.deepEqual(masks.maskList,switched.maskList);
  assert.ok(layer.maskIds.includes(1));
  assert.deepEqual((await b(restored+'masks',{...ref,revision:3,action:'select',index:0})).maskIds,layer.maskIds);
  const newPath='models/'+(await b('models',{projectId:saved.id})).key+'/';
  assert.deepEqual((await b(newPath+'workspace')).positionsMm,changed.positionsMm);
  assert.equal((await b(newPath+'base')).positionsMm[0][1],0);
  const file=await b(newPath+'export',{...opts,revision:1});
  assert.ok(file.includes('v 0 0 0.4\n') && file.includes('f -4/1/1'));
});
