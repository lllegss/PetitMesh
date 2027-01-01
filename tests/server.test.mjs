import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createStudio, runningStudio } from '../server/app.mjs';
import { makeScene } from '../server/sample.mjs';
import { workspace } from '../server/workspace.mjs';
import { beginStroke,topology } from '../core/brush.mjs';

test('起動確認は現行版と旧版を区別し、他のサービスやリダイレクトを再利用しない',async t=>{
  async function listen(server) {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    return server.address().port;
  }
  const current=await listen(createStudio());
  assert.equal(await runningStudio(current),'current');
  const {sceneId,baseId}=makeScene().ref;
  let response={sceneId,baseId,maskIds:[],positionsMm:[]};
  const previous=await listen(createServer((req,res)=>{
    if (response) res.end(JSON.stringify(response));
    else {
      res.writeHead(302,{Location:'http://127.0.0.1:'+current+'/api/v1/workspace'});
      res.end();
    }
  }));
  assert.equal(await runningStudio(previous),'legacy');
  response={ok:true};
  assert.equal(await runningStudio(previous),'other');
  response=null;
  assert.equal(await runningStudio(previous),'other');
});

test('直前の版だけに差分を返し、連続ブラシやカーブの履歴と依頼時の形を保つ',()=>{
  const source=makeScene(), s=workspace(source);
  const read=()=>s.read('workspace');
  const before=s.forClient(read(),'base');
  assert.equal(before.positionsMm,undefined);
  const at=n=>before.syncId+'.'+n;
  let rows=source.mesh.positionsMm;
  function edit(path,data) {
    const scene=s.read('scene'),from=at(scene.revision);
    const full=s.write(path,{...scene,...data});
    const patch=s.forClient(full,from);
    assert.equal(patch.from,from);
    assert.ok(!patch.positionsMm);
    const next=rows.slice();
    for (const [i,...p] of patch.moved) next[i]=p;
    assert.deepEqual(next,full.positionsMm);
    assert.deepEqual(s.forClient(read(),from),patch);
    rows=next;
    return patch;
  }
  const step=edit('stroke',{brush:'inflate',mirror:true,centers:[1589,1587,1610,1612],radiusMm:9,splits:[2]});
  assert.ok(step.moved.length>4 && !step.maskIds);
  const snapshot=rows;
  const request=s.write('requests',{...s.read('scene'),paintedVertexIds:[1589],intent:'rough_shape',note:'',
    camera:{projection:'orthographic',position:[0,0,5],target:[0,0,0],quaternion:[0,0,0,1],
      zoom:1,viewport:[100,100],frustum:[-1,1,1,-1,.1,2000]}});
  edit('stroke',{brush:'line',centers:[1589,1590],radiusMm:8,deltasMm:[[1,2,0],[0,1,0]]});
  const curve=rows;
  assert.deepEqual(s.forClient(read(),at(0)).positionsMm,curve);
  assert.deepEqual(s.forClient(read(),workspace(source).syncId+'.1').positionsMm,curve);
  const mask=edit('stroke',{brush:'mask',centers:[1588],radiusMm:10});
  assert.deepEqual(mask.moved,[]);
  assert.ok(mask.maskIds.includes(1588));
  edit('undo'); edit('undo');
  assert.deepEqual(rows,snapshot);
  edit('undo');
  assert.deepEqual(rows,source.mesh.positionsMm);
  edit('redo'); edit('redo'); edit('redo');
  assert.deepEqual(rows,curve);
  assert.deepEqual(read().maskIds,mask.maskIds);
  assert.deepEqual(s.read('snapshots/'+request.requestId).positionsMm,snapshot);
  assert.ok(!read().syncId);
});

test('複数のマスクは選択中だけ手と AI を保護し、旧保存や履歴も復元する',()=>{
  const source=makeScene(), studio=workspace(source);
  const read=()=>studio.read('workspace');
  const write=(path,data)=>studio.write(path,{...studio.read('scene'),...data});
  const mask=(action,params)=>write('masks',{action,...params});
  const paint=id=>write('stroke',{brush:'mask',centers:[id],radiusMm:10});
  const grab=id=>write('grab',{vertexId:id,radiusMm:10,deltaMm:[1,0,0]});
  const old=paint(1592);
  assert.ok(old.maskIds.includes(1592));
  assert.throws(()=>mask('delete'),/invalid_mask/);
  assert.throws(()=>mask('select',{index:-1}),/invalid_mask/);
  for (const name of [' ','a'.repeat(41),null]) assert.throws(()=>mask('create',{name}),/invalid_mask/);
  mask('rename',{name:'外側用'});
  assert.throws(()=>mask('create',{name:' 外側用 '}),/duplicate_mask/);
  assert.throws(()=>mask('create',{name:'内側用',revision:old.revision}),/stale_scene/);
  assert.deepEqual(mask('create',{name:'内側用'}).maskIds,[]);
  const second=paint(1600);
  assert.ok(second.maskIds.includes(1600) && !second.maskIds.includes(1592));
  assert.equal(second.maskList[0].id,old.maskList[0].id);
  assert.notEqual(second.maskList[1].id,old.maskList[0].id);
  assert.deepEqual(second.maskList.map(({name,count})=>({name,count})),[{name:'外側用',count:old.maskIds.length},{name:'内側用',count:second.maskIds.length}]);
  assert.throws(()=>grab(1600),/protected_vertex/);
  assert.notDeepEqual(grab(1592).positionsMm[1592],old.positionsMm[1592]);
  const request=()=>write('requests',{paintedVertexIds:[1592,1600],intent:'rough_shape',note:'',
    camera:{projection:'orthographic',position:[0,0,5],target:[0,0,0],quaternion:[0,0,0,1],
      zoom:1,viewport:[100,100],frustum:[-1,1,1,-1,.1,2000]}});
  assert.deepEqual(request().vertexIds,[1592]);
  const saved=JSON.parse(JSON.stringify(studio.savedState()));
  const opened=workspace(source,saved);
  assert.equal(opened.read('workspace').activeMask,1);
  assert.deepEqual(opened.read('workspace').maskIds,second.maskIds);
  assert.deepEqual(opened.write('masks',{...opened.read('scene'),action:'select',index:0}).maskIds,old.maskIds);
  write('clear-mask');
  assert.deepEqual(mask('select',{index:0}).maskIds,old.maskIds);
  assert.deepEqual(request().vertexIds,[1600]);
  assert.deepEqual(mask('delete').maskIds,[]);
  assert.deepEqual(write('undo').maskIds,old.maskIds);
  assert.deepEqual(write('redo').maskIds,[]);
  const restore=model=>studio.restore(studio.read('scene'),model);
  assert.throws(()=>restore({...saved,masks:[{name:'外側用',ids:[-1]},{name:'内側用'}]}),/invalid_vertex/);
  assert.equal(read().maskList.length,1);
  assert.deepEqual(restore(saved).maskList,second.maskList);
  const legacy=restore({baseId:old.baseId,sceneId:old.sceneId,positionsMm:old.positionsMm,maskIds:old.maskIds});
  assert.deepEqual(legacy.maskList,[{id:legacy.maskList[0].id,name:'マスク 1',count:old.maskIds.length}]);
  assert.deepEqual(legacy.maskIds,old.maskIds);
});

test('マスクの改名とその履歴は案を維持し、保護変更後は以前の依頼を無効にする',()=>{
  const studio=workspace(makeScene());
  const write=(path,data)=>studio.write(path,{...studio.read('scene'),...data});
  const status=()=>studio.read('proposals');
  const req=()=>write('requests',{paintedVertexIds:[1592],intent:'rough_shape',note:'',
    camera:{projection:'orthographic',position:[0,0,5],target:[0,0,0],quaternion:[0,0,0,1],
      zoom:1,viewport:[100,100],frustum:[-1,1,1,-1,.1,2000]}});
  const offer=()=>write('proposals',{...req(),summary:'調整',deltasMm:[[1592,0,1,0]]});
  const first=offer();
  const original=studio.read('workspace').maskList[0].id;
  const rename=write('masks',{action:'rename',name:'外側'});
  assert.equal(rename.maskList[0].id,original);
  assert.equal(rename.revision,1);
  write('undo');write('redo');
  assert.equal(status().editRevision,0);
  assert.equal(status().currentRequest.requestId,first.requestId);
  const accepted=write('accept',{proposalId:first.proposalId});
  assert.equal(accepted.editRevision,4);
  assert.equal(status().currentRequest,null);
  const second=offer();
  write('stroke',{centers:[1592],brush:'mask',radiusMm:10});
  write('undo');
  assert.equal(status().currentRequest,null);
  assert.throws(()=>write('accept',{proposalId:second.proposalId}),/stale_scene/);
  assert.equal(studio.read('requests/'+second.requestId).requestId,second.requestId);
});

test('要約は依頼時の手動変位と対象の重なりを固定し、採用・復元・Undo の基準を区別する',()=>{
  const source=makeScene(),s=workspace(source);
  const write=(path,data)=>s.write(path,{...s.read('scene'),...data});
  const camera={projection:'orthographic',position:[0,0,5],target:[0,0,0],quaternion:[0,0,0,1],
    zoom:1,viewport:[100,100],frustum:[-1,1,1,-1,.1,2000]};
  function request(extra={}) {
    const r=write('requests',{vertexId:1592,radiusMm:10,intent:'rough_shape',note:'丸みを残す',camera,...extra});
    return s.read('briefs/'+r.requestId);
  }
  write('grab',{vertexId:1592,deltaMm:[0,3,4],radiusMm:10});
  const first=request();
  const {peakInTarget}=first.manual;
  assert.equal(first.target.type,'brush');
  assert.equal(first.manual.since,'load');
  assert.deepEqual(peakInTarget.deltaMm,[0,3,4]);
  assert.equal(peakInTarget.distanceMm,5);
  assert.equal(peakInTarget.id,1592);
  const saved=s.savedState();
  const locked=request({paintedVertexIds:[1592,1800],protectedVertexIds:[1592]});
  assert.equal(locked.manual.inTarget,0);
  assert.ok(!locked.manual.peakInTarget && locked.manual.changed>0);
  const offer=write('proposals',{requestId:first.requestId,deltasMm:[[1592,0,1,0]],summary:'比較'});
  write('accept',{proposalId:offer.proposalId});
  const after=request();
  assert.deepEqual(after.manual,{since:'accept',changed:0,inTarget:0});
  assert.deepEqual(after.fromOriginal.peakInTarget.deltaMm,[0,4,4]);
  write('undo');
  assert.deepEqual(request().manual,first.manual);
  write('redo');
  assert.deepEqual(request().manual,after.manual);
  write('grab',{vertexId:1592,deltaMm:[-1,2,0],radiusMm:10});
  write('masks',{action:'rename',name:'テスト'});
  const last=request();
  assert.deepEqual(last.manual.peakInTarget.deltaMm,[-1,2,0]);
  assert.deepEqual(s.read('briefs'),last);
  s.restore(s.read('scene'),saved);
  assert.deepEqual(request().manual,{since:'restore',changed:0,inTarget:0});
  assert.deepEqual(s.read('briefs/'+first.requestId),first);
  assert.equal(s.read('snapshots/'+last.requestId).manualSince,'accept');
  assert.ok(!('manualBase' in s.read('proposals/'+offer.proposalId)));
  const reopened=workspace(source,saved);
  reopened.write('requests',{...reopened.read('scene'),camera,note:'',intent:'rough_shape',whole:true});
  assert.deepEqual(reopened.read('briefs').manual,{since:'resume',changed:0,inTarget:0});
});

test('共有用のサンプルは固定され、選択だけが変わる', async t => {
  const server = createStudio().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = path => fetch(origin + '/api/v1/' + path).then(res => res.json());
  const scene = await get('scene');
  const mesh = await get('mesh');
  assert.equal(scene.selection, null);
  assert.equal(scene.units, 'mm');
  assert.equal(scene.revision, 0);
  assert.equal(scene.baseId, mesh.baseId);
  assert.equal(scene.vertexCount, mesh.positionsMm.length);
  assert.equal(scene.triangleCount, mesh.triangles.length);
  assert.ok(mesh.positionsMm.every(p => p.length === 3 && p.every(Number.isFinite)));
  assert.ok(mesh.triangles.every(f => f.length === 3 && f.every(i => mesh.positionsMm[i])));
  const input = { sceneId: scene.sceneId, baseId: scene.baseId, revision: scene.revision, vertexId: 0 };
  const put = (data, from = origin) => fetch(origin + '/api/v1/selection', {
    method: 'PUT', headers: { 'Content-Type': 'application/json', origin: from },
    body: JSON.stringify({ ...input, ...data })
  });
  assert.equal((await put({})).status, 200);
  const chosen = { vertexId: 0, positionMm: mesh.positionsMm[0] };
  assert.deepEqual((await get('selection')).selection, chosen);
  assert.equal((await put({ vertexId: null }, 'https://example.invalid')).status, 403);
  assert.equal((await put({ revision: 1 })).status, 409);
  assert.equal((await put({ baseId: 'unknown' })).status, 409);
  assert.equal((await put({ sceneId: 'unknown' })).status, 409);
  assert.equal((await put({ vertexId: scene.vertexCount })).status, 400);
  assert.equal((await put({ vertexId: 0.5 })).status, 400);
  assert.deepEqual((await get('scene')).selection, chosen);
  assert.equal((await put({ vertexId: null })).status, 200);
  assert.equal((await get('selection')).selection, null);
  assert.deepEqual(await get('mesh'), mesh);
  for (const path of ['/projects/', '/server/app.mjs', '/package.json', '/output/']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
});

test('依頼時の形・範囲・保護を固定し、不正な案と古い版の採用を拒否する', async t => {
  const server = createStudio().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const url = origin + '/api/v1/';
  const get = path => fetch(url + path).then(res => res.json());
  const { sceneId, baseId } = await get('scene');
  const base = await get('base');
  async function post(path, data, status = 200) {
    const res = await fetch(url + path, {
      method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sceneId, baseId, revision: 1, ...data })
    });
    const result = await res.json();
    assert.equal(res.status, status, path + ' ' + result.error);
    return result;
  }
  const edit = { vertexId: 1592, radiusMm: 20, deltaMm: [0,5,0] };
  await post('grab', { ...edit, revision: 0, vertexId: 0 }, 400);
  await post('grab', { ...edit, revision: 0, deltaMm: [0, null, 1] }, 400);
  const hand = await post('grab', { ...edit, revision: 0 });
  assert.equal(hand.revision, 1);
  assert.deepEqual(hand.selection.positionMm, hand.positionsMm[1592]);
  const camera = {
    projection: 'orthographic', position: [10,10,10], target: [0,0,0], quaternion: [0,0,0,1],
    zoom: 1, viewport: [800,600], frustum: [-40,40,30,-30,.1,2000]
  };
  const input = {
    vertexId: 1592, radiusMm: 20, intent: 'rough_shape',
    note: '形状を保つ', protectedVertexIds: [1593], camera
  };
  await post('requests', { ...input, camera: {} }, 400);
  const req = await post('requests', input);
  assert.ok(req.vertexIds.includes(1593));
  assert.ok(req.protectedVertexIds.includes(0));
  assert.ok(req.protectedVertexIds.includes(1593));
  const valid = [1592,0,1,0];
  const proposal = { requestId: req.requestId, deltasMm: [valid], summary: '中央を 1 mm 上げる' };
  for (const row of [valid, [1593,0,1,0], [0,0,1,0], [1000,0,1,0], [-1,0,1,0],
    [3185,0,1,0], [1591.5,0,1,0], [1591,0,null,0], [1591,0,1], [1591,0,0,0]]) {
    await post('proposals', { ...proposal, deltasMm: [valid, row] }, 400);
  }
  for (const wrong of [{ sceneId: 'other' }, { baseId: 'other' }, { revision: 0 }]) {
    await post('proposals', { ...proposal, ...wrong }, 409);
  }
  assert.deepEqual((await get('proposals')).proposals, []);
  assert.deepEqual(await get('workspace'), { ...hand, latestRequestId: req.requestId });
  const later = await post('grab', { ...edit, vertexId: 1600 });
  const snapshot = await get('snapshots/' + req.snapshotId);
  assert.deepEqual(snapshot.positionsMm, hand.positionsMm);
  assert.deepEqual(snapshot.request, req);
  assert.deepEqual(snapshot.basePositionsMm, base.positionsMm);
  const { proposalId } = await post('proposals', proposal);
  const view = await get('proposals/' + proposalId);
  assert.deepEqual(view.positionsMm, hand.positionsMm);
  assert.equal(view.proposedPositionsMm[1592][1], hand.positionsMm[1592][1] + 1);
  await post('accept', { proposalId, revision: 1 }, 409);
  await post('accept', { proposalId, revision: 2 }, 409);
  assert.deepEqual(await get('workspace'), later);
  await post('reject', { proposalId, revision: 2 });
  assert.deepEqual(await get('workspace'), later);
  assert.equal((await get('proposals/' + proposalId)).status, 'rejected');
  const restored = await post('undo', { revision: 2 });
  assert.equal(restored.revision, 3);
  assert.deepEqual(restored.positionsMm, hand.positionsMm);
  const fresh = await post('requests', { ...input, vertexId: 1600, radiusMm: 40, revision: 3 });
  const item = await post('proposals', { ...proposal, requestId: fresh.requestId, revision: 3 });
  const accepted = await post('accept', { proposalId: item.proposalId, revision: 3 });
  assert.deepEqual(accepted.positionsMm, view.proposedPositionsMm);
  await post('accept', { proposalId: item.proposalId, revision: 4 }, 409);
  assert.deepEqual((await post('undo', { revision: 4 })).positionsMm, hand.positionsMm);
  assert.deepEqual((await post('undo', { revision: 5 })).positionsMm, base.positionsMm);
  await post('undo', { revision: 6 }, 409);
  assert.deepEqual(await get('base'), base);
  assert.deepEqual(await get('snapshots/' + req.snapshotId), snapshot);
});

test('ならし方を変えても頂点数・保護領域・外周を守り、曲率と局所的な突起を区別する',()=>{
  const p=[], triangles=[];
  for (let z=0;z<9;z++) for (let x=0;x<9;x++) {
    const i=p.length;
    p.push([x,-.05*((x-4)**2+(z-4)**2),z]);
    if (x && z) triangles.push([i-10,i-1,i],[i-10,i,i-9]);
  }
  const graph=topology(triangles,p.length);
  function apply(points,smoothMode) {
    const mask=new Set([41]);
    const stroke=beginStroke(graph,points,points,mask,{brush:'smooth',radiusMm:6,strength:1,smoothMode});
    stroke.add(40);
    const out=stroke.preview().points;
    assert.equal(out.length,points.length);
    for (const id of [...mask,...graph.boundary]) assert.deepEqual(out[id],points[id]);
    assert.ok(out.every(q=>q.every(Number.isFinite)));
    return out;
  }
  const normal=apply(p,'normal'),surface=apply(p,'surface');
  assert.ok(normal[40][1]<-.05);
  assert.ok(Math.abs(surface[40][1])<1e-10);
  const spike=p.slice();
  spike[40]=[4,.6,4];
  const lowered=apply(spike,'surface')[40];
  assert.ok(lowered[1]>.05 && lowered[1]<.5);
  const flat=p.map(([x,,z])=>[x,0,z]);
  flat[40]=[4,.6,4];
  assert.ok(Math.abs(apply(flat,'flatten')[40][1])<.1);
  flat[40]=[4.3,0,4];
  assert.deepEqual(apply(flat,'relax')[40],[4,0,4]);
});

test('各ならし方でプレビューと確定の座標が一致し、長押しも一度で取り消せる',()=>{
  const src=makeScene(),studio=workspace(src);
  const write=(path,data)=>studio.write(path,{...studio.read('scene'),...data});
  const points=src.mesh.positionsMm, graph=topology(src.mesh.triangles,points.length);
  const input={centers:[1592,1594,1594],radiusMm:15,strength:.53,splits:[2],brush:'smooth'};
  assert.throws(()=>write('stroke',{...input,smoothMode:'unknown'}),/invalid_brush/);
  assert.throws(()=>write('stroke',{...input,smoothMode:'relax',brush:'inflate'}),/invalid_brush/);
  for (const smoothMode of studio.read('scene').smoothModes) {
    const opts={...input,smoothMode};
    const preview=beginStroke(graph,points,points,new Set(),opts);
    preview.add(1592);preview.preview();
    preview.add(1594);preview.preview();preview.advance();
    preview.add(1594);
    const actual=write('stroke',opts).positionsMm;
    assert.deepEqual(actual,preview.preview().points);
    assert.notDeepEqual(actual[1592],points[1592],smoothMode);
    assert.deepEqual(write('undo').positionsMm,points);
  }
});

test('ひとなぞりの強さ、ミラー、固定、復元と Redo の分岐', async t => {
  const server = createStudio().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  const url = origin+'/api/v1/';
  const {sceneId,baseId,positionsMm:base} = await fetch(url+'base').then(r=>r.json());
  assert.equal(baseId,'0ca9725cf2defe95a446ad8d13a8cd91da1c7e05ecdd9cfd743c2f64a1ae31a8');
  let revision = 0;
  async function write(path, data = {}, status = 200) {
    const response = await fetch(url+path,{method:'POST',headers:{origin,'Content-Type':'application/json'},
      body:JSON.stringify({sceneId,baseId,revision,...data})});
    const result = await response.json();
    assert.equal(response.status,status,JSON.stringify(result.error));
    if (response.ok) revision = result.revision;
    return result;
  }
  const id = 1602, other = 1582;
  const stroke = (brush,params={},status)=>write('stroke',{brush,radiusMm:12,centers:[id],...params},status);
  for (const params of [{strength:0},{strength:1.1},{centers:[]},{centers:[-1]},
    {centers:[1.2]},{centers:Array(513).fill(id)},{mirror:'true'},{radiusMm:51},{brush:'other'}]) {
    await stroke('inflate',params,400);
  }
  const raised = await stroke('inflate',{centers:[id,id,id],strength:.5,mirror:true});
  assert.equal(revision,1);
  const delta = i => raised.positionsMm[i].map((v,k)=>v-base[i][k]);
  const [dx,dy,dz] = delta(id);
  assert.ok(dy>0 && Math.abs(Math.hypot(dx,dy,dz)-.75)<1e-10);
  assert.ok(delta(other).every((v,k)=>Math.abs(v-[-dx,dy,dz][k])<1e-10));
  assert.deepEqual(raised.positionsMm[1592],base[1592]);
  const restored = await stroke('restore');
  assert.deepEqual(restored.positionsMm[id],base[id]);
  assert.deepEqual(restored.positionsMm[other],raised.positionsMm[other]);
  assert.deepEqual((await write('undo')).positionsMm,raised.positionsMm);
  assert.deepEqual((await write('redo')).positionsMm,restored.positionsMm);
  await write('undo');
  const mask = await stroke('mask');
  assert.equal(mask.canRedo,false);
  await write('redo',{},409);
  await stroke('grab',{deltaMm:[1,1,1]},400);
  const edited = await stroke('deflate',{radiusMm:22,mirror:true});
  for (const i of mask.maskIds) assert.deepEqual(edited.positionsMm[i],raised.positionsMm[i]);
  assert.ok(edited.positionsMm[other][1]<base[other][1]);
  const clear = await write('clear-mask');
  assert.deepEqual(clear.maskIds,[]);
  assert.deepEqual((await write('undo')).maskIds,mask.maskIds);
  assert.deepEqual((await stroke('erase')).maskIds,[]);
  const center = await stroke('grab',{centers:[1592],mirror:true,deltaMm:[2,4,0]});
  assert.equal(center.positionsMm[1592][0],0);
  assert.equal(center.positionsMm[1592][1],base[1592][1]+4);
  const repeat = await stroke('inflate',{centers:[id,id,id],splits:[1,2]});
  assert.equal(repeat.revision,center.revision+1);
  assert.ok(repeat.positionsMm[id][1]>center.positionsMm[id][1]+2);
  assert.deepEqual((await write('undo')).positionsMm,center.positionsMm);
  await stroke('inflate',{centers:[id,id],splits:[0]},400);
  await stroke('smooth',{centers:[id,id],splits:[1,1]},400);
  await stroke('mask',{centers:[id,id],splits:[1]},400);
  await stroke('line',{centers:[id,id+1],deltasMm:[[0,1,0],[0,101,0]]},400);
  await stroke('line',{centers:[id,id+1],deltasMm:[[0,1,0]]},400);
  const locked = await stroke('mask',{radiusMm:5});
  const line = await stroke('line',{centers:[id,id+4],deltasMm:[[0,1,0],[1,2,3]],mirror:true});
  for (const i of locked.maskIds) assert.deepEqual(line.positionsMm[i],locked.positionsMm[i]);
  assert.deepEqual(line.positionsMm[id+4],locked.positionsMm[id+4].map((v,k)=>v+[1,2,3][k]));
  assert.deepEqual(line.positionsMm[other-4],locked.positionsMm[other-4].map((v,k)=>v+[-1,2,3][k]));
  assert.deepEqual((await write('undo')).positionsMm,locked.positionsMm);
  const resumed = createStudio(center).listen(0,'127.0.0.1');
  t.after(()=>resumed.close());
  await once(resumed,'listening');
  const state = await fetch('http://127.0.0.1:'+resumed.address().port+'/api/v1/workspace').then(r=>r.json());
  assert.deepEqual(state,{...center,canUndo:false});
  assert.throws(()=>createStudio({...center,baseId:'different'}),/stale_scene/);
});

test('塗った範囲だけを固定し、空の範囲・重複・不正な見本・全体との併用を拒否する', async t => {
  const server = createStudio().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const url = origin + '/api/v1/';
  const {sceneId,baseId,revision} = await fetch(url + 'scene').then(r=>r.json());
  const camera = {
    projection:'orthographic', position:[1,2,3],target:[0,0,0],quaternion:[0,0,0,1],
    zoom:1,viewport:[100,100],frustum:[-1,1,1,-1,.1,2000]
  };
  const post = data => fetch(url+'requests',{
    method:'POST',headers:{origin,'Content-Type':'application/json'},
    body:JSON.stringify({sceneId,baseId,revision,camera,note:'範囲',intent:'rough_shape',
      paintedVertexIds:[0,1592,1593,1700],protectedVertexIds:[1593],...data})
  });
  const request = await (await post({})).json();
  assert.deepEqual(request.vertexIds,[1592,1700]);
  assert.equal((await fetch(url+'references/'+request.requestId)).status,404);
  for (const paintedVertexIds of [null,[],[0],[1593],[1592,1592],[-2],[3185],[2.3]]) {
    assert.equal((await post({paintedVertexIds})).status,400);
  }
  for (const bad of [{whole:true},{reference:{}},{intent:'match_reference'},
    {reference:null,intent:'match_reference'}, {intent:'match_reference',reference:{
      name:'foo',mark:{n:1,label:'',note:'',x:.1,y:.2,w:.9,h:.7},sourceSize:[100,100],
      cropPx:[10,20,90,70],jpeg:'invalid'
    }}]) assert.equal((await post(bad)).status,400);
  assert.deepEqual(await fetch(url+'requests').then(r=>r.json()),request);
});

test('別サーバーで保存済み作業を開き、版・保護と反映率の検証を保つ',async t=>{
  const root = new URL('../output/light/restart-'+Date.now()+'/',import.meta.url);
  async function start() {
    const server=createStudio(undefined,root).listen(0,'127.0.0.1');
    t.after(()=>server.close());
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    const get=async path=>(await fetch(origin+'/api/v1/'+path)).json();
    const {sceneId,baseId}=await get('scene');
    async function post(path,revision,data,status=200) {
      const res=await fetch(origin+'/api/v1/'+path,{
        method:'POST',headers:{origin,'Content-Type':'application/json'},
        body:JSON.stringify({sceneId,baseId,revision,...data})
      });
      const json=await res.json();
      assert.equal(res.status,status,JSON.stringify(json.error));
      return json;
    }
    return {get,post,server};
  }
  const first=await start();
  const edited=await first.post('grab',0,{vertexId:1592,radiusMm:20,deltaMm:[0,5,0]});
  const input={title:'複製',session:{images:[],overlay:{views:[]}}};
  await first.post('projects',0,input,409);
  const saved=await first.post('projects',1,input);
  assert.notEqual((await first.post('projects',1,input)).id,saved.id);
  first.server.close();
  const {get,post}=await start();
  assert.equal((await get('projects')).projects.length,2);
  await post('restore',0,{id:'../bad'},404);
  await post('restore',1,{id:saved.id},409);
  const restored=await post('restore',0,{id:saved.id});
  assert.deepEqual(restored.positionsMm,edited.positionsMm);
  const camera={projection:'orthographic',position:[0,0,5],target:[0,0,0],quaternion:[0,0,0,1],
    zoom:1,viewport:[100,100],frustum:[-1,1,1,-1,.1,2000]};
  const draft={paintedVertexIds:[1592,1593],protectedVertexIds:[1593],note:'複数視点',camera,intent:'rough_shape'};
  const view={camera,label:'正面'};
  for (const views of [[{}],[{...view,camera:null}],[{...view,placement:{}}],Array(7).fill(view)])
    await post('requests',1,{...draft,views},400);
  const req=await post('requests',1,{...draft,views:[view]});
  assert.deepEqual(req.vertexIds,[1592]);
  const offer={summary:'試作',requestId:req.requestId,deltasMm:[[1592,0,5,0]]};
  await post('proposals',1,{...offer,deltasMm:[[1593,0,1,0]]},400);
  const {proposalId}=await post('proposals',1,offer);
  for (const blendPercent of [-1,0,.1,101,'20',null]) await post('accept',1,{proposalId,blendPercent},400);
  assert.deepEqual((await get('workspace')).positionsMm,restored.positionsMm);
  const result=await post('accept',1,{proposalId,blendPercent:40});
  assert.equal(result.positionsMm[1592][1],edited.positionsMm[1592][1]+2);
  assert.equal((await get('proposals/'+proposalId)).blendPercent,40);
  assert.deepEqual((await post('undo',2,{})).positionsMm,edited.positionsMm);
});
