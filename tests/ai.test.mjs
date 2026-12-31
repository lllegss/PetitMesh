import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createStudio } from '../server/app.mjs';
import { createServer } from 'node:http';
import edit from '../ai/edit.cjs';

test('AI依頼文と共通クライアントは固定IDで1件提出し、保護・再依頼・計算中の変更を守る',async t=>{
  const server=createStudio().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port, api=origin+'/api/v1/';
  const get=async url=>{
    const res=await fetch(url);
    assert.equal(res.status,200);
    return res.json();
  };
  const {url}=await get(api+'ai-link');
  const scene=await get(api+'scene');
  const post=async (path,body)=>{
    const res=await fetch(api+path,{method:'POST',headers:{origin,'Content-Type':'application/json'},
      body:JSON.stringify({...scene,...body})});
    assert.equal(res.status,200);
    return res.json();
  };
  const hand=await post('grab',{vertexId:1592,radiusMm:10,deltaMm:[0,1,0]});
  const camera={projection:'orthographic',position:[0,0,30],target:[0,0,0],
    quaternion:[0,0,0,1],zoom:1,viewport:[400,400],frustum:[-20,20,20,-20,1,100]};
  const make=note=>post('requests',{revision:hand.revision,camera,intent:'rough_shape',
    paintedVertexIds:[1590,1591,1592,1593,1594],protectedVertexIds:[1591],note});
  const {requestId}=await make('上に1 mm\n「青い範囲だけ」');
  const promptUrl=api+'ai-prompt/'+requestId;
  const {prompt}=await get(promptUrl);
  const english=async link=>(await fetch(link,{headers:{'Accept-Language':'en-GB,en;q=0.9'}})).json();
  const enPrompt=(await english(promptUrl)).prompt;
  assert.equal(enPrompt.split('Design input ').at(-1),prompt.split('造形資料 ').at(-1));
  const enLink=await english(url);
  assert.match(enLink.usage,/GET \/request/);
  assert.deepEqual(enLink.brief,(await get(url)).brief);
  const link=url+'/request/'+requestId;
  assert.equal((await get(link)).brief.requestId,requestId);
  assert.ok(prompt.includes(link) && prompt.includes('edit.cjs'));
  assert.ok(!prompt.includes('positionsMm') && !prompt.includes('vertexIds'));
  assert.equal(JSON.parse(prompt.split('造形資料 ').at(-1)).editable,4);
  assert.doesNotMatch(JSON.stringify(await get(url)),/edit\.cjs/);
  assert.equal((await fetch(promptUrl,{headers:{origin:'https://example.invalid'}})).status,403);
  for (const wrong of [url,link+'/extra',link+'?q=1',link.replace('127.0.0.1','example.invalid')]) {
    await assert.rejects(edit(wrong,'案',()=>{}),/pinned/);
  }
  const propose=fn=>edit(link,'調整',fn);
  await assert.rejects(propose(()=>{}),/No changes/);
  await assert.rejects(propose(({p})=>p.pop()),/vertex count/);
  await assert.rejects(propose(({p})=>p[1591][0]++),/Outside editable/);
  await assert.rejects(propose(({p})=>p[1601][0]++),/Outside editable/);
  await assert.rejects(propose(({p})=>p[1592][1]=NaN),/Non-finite/);
  await assert.rejects(propose(({p})=>p[1592][2]+=101),/exceeds/);
  let next;
  await assert.rejects(propose(async ({p})=>{
    p[1592][1]++;
    next=await make('別の案');
  }),/409/);
  assert.equal((await fetch(promptUrl)).status,409);
  assert.equal((await fetch(link)).status,409);
  await assert.rejects(propose(()=>assert.fail('古い依頼では計算しない')),/409/);
  assert.deepEqual((await get(api+'proposals')).proposals,[]);
  const current=url+'/request/'+next.requestId;
  const paths=[];
  server.on('request',r=>{if (r.url.startsWith('/ai/')) paths.push(r.method+' '+r.url.split('/')[3]);});
  const receipt=await edit(current,'上に調整',({p,ids,manualDeltaMm,triangles,request})=>{
    assert.deepEqual(ids,[1590,1592,1593,1594]);
    assert.equal(request.requestId,next.requestId);
    assert.ok(triangles.length>0);
    p[1592][1]+=3;
    assert.deepEqual(manualDeltaMm(1592),[0,1,0]);
  });
  assert.deepEqual(paths,['GET snapshots','POST proposal']);
  assert.equal(receipt.maxMm,3);
  assert.equal(receipt.changedCount,1);
  assert.equal(receipt.status,'pending');
  await assert.rejects(edit(current,'重複',()=>{}),/409/);
  assert.equal((await fetch(api+'ai-prompt/'+next.requestId)).status,409);
  assert.deepEqual((await get(api+'workspace')).positionsMm,hand.positionsMm);
});

test('複数の場所の和集合だけを許可し、重複・保護・画像の有無を区別する',async t=>{
  const server=createStudio().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port, api=origin+'/api/v1/';
  const get=async url=>(await fetch(url)).json();
  const {url}=await get(api+'ai-link'), scene=await get(api+'scene');
  const camera={projection:'orthographic',position:[0,0,30],target:[0,0,0],
    quaternion:[0,0,0,1],zoom:1,viewport:[400,400],frustum:[-20,20,20,-20,1,100]};
  const post=async (body,status=400)=>{
    const res=await fetch(api+'requests',{method:'POST',headers:{origin,'Content-Type':'application/json'},
      body:JSON.stringify({...scene,camera,note:'共通',intent:'rough_shape',protectedVertexIds:[1591],...body})});
    assert.equal(res.status,status);
    return res.json();
  };
  const a={vertexIds:[1590,1591,1592],note:'左を上げる'}, b={vertexIds:[1592,1593],note:'右を下げる'};
  for (const regions of [[],Array(9).fill(a),[a,null],[{...a,note:'x'.repeat(501)}],
    [a,{...b,vertexIds:[1591]}],[{...a,vertexIds:[1590,1590]}],[{...a,screenshot:{camera,jpeg:'bad'}}]]) {
    await post({regions});
  }
  await post({regions:[a],whole:true});
  await post({regions:[a],paintedVertexIds:[1596]});
  const r=await post({regions:[a,b]},200);
  assert.deepEqual(r.vertexIds,[1590,1592,1593]);
  assert.deepEqual(r.regions.map(v=>v.vertexIds),[[1590,1592],[1592,1593]]);
  const state=await get(url+'/request');
  assert.deepEqual(state.brief.regions,[{n:1,note:a.note,editable:2},{n:2,note:b.note,editable:2}]);
  assert.equal(state.brief.target.editable,3);
  assert.ok(!state.screenshots);
  const {prompt}=await get(api+'ai-prompt/'+r.requestId);
  assert.ok(!prompt.includes('screenshots'));
  assert.equal((await fetch(url+'/screenshots/'+r.requestId+'/1')).status,404);
  const link=url+'/request/'+r.requestId;
  for (const i of [1591,1596]) await assert.rejects(edit(link,'不可',({p})=>p[i][1]++),/Outside editable/);
  const result=await edit(link,'左右の調整',({p,ids,request})=>{
    const [left,right]=request.regions.map(r=>new Set(r.vertexIds));
    for (const i of ids) p[i][1]+=Number(left.has(i))-Number(right.has(i));
  });
  assert.equal(result.changedCount,2);
  assert.deepEqual((await get(api+'proposals/'+result.proposalId)).deltasMm,[[1590,0,1,0],[1593,0,-1,0]]);
});

test('モデル別URLは作業中の依頼だけを案内し、同じ版での差し替えや二重投稿も検出する',async t=>{
  const server=createStudio().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port, api=origin+'/api/v1/';
  const get=async url=>{
    const res=await fetch(url);
    assert.equal(res.status,200,url);
    return res.json();
  };
  const post=async (url,data,status=200,headers={origin,'Content-Type':'application/json'})=>{
    const res=await fetch(url,{method:'POST',headers,body:JSON.stringify(data)});
    const body=await res.json();
    assert.equal(res.status,status,url+' '+body.error);
    return body;
  };
  const {url}=await get(api+'ai-link');
  const read=()=>get(url+'/request'), write=(...args)=>post(url+'/proposal',...args);
  assert.equal((await get(url)).status,'waiting');
  assert.deepEqual(await read(),{status:'waiting'});
  assert.equal((await fetch(url,{headers:{origin:'https://example.invalid'}})).status,403);
  assert.equal((await fetch(origin+'/ai/'+crypto.randomUUID())).status,404);
  assert.equal((await fetch(url+'/workspace')).status,404);
  await post(url+'/accept',{},405);
  const camera={projection:'orthographic',position:[0,0,30],target:[0,0,0],
    quaternion:[0,0,0,1],zoom:1,viewport:[400,400],frustum:[-20,20,20,-20,1,100]};
  const scene=await get(api+'scene');
  const hand=await post(api+'grab',{...scene,vertexId:1592,radiusMm:10,deltaMm:[0,1,0]});
  const create=note=>post(api+'requests',{...scene,revision:hand.revision,camera,intent:'rough_shape',
    paintedVertexIds:[1592,1593,1594],protectedVertexIds:[1593],note});
  const first=await create('旧メモ'), req=await create('角だけをならす');
  const {requestId}=req;
  const source={name:'sample.obj',unit:'mm',up:'Y',data:Buffer.from('v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n').toString('base64')};
  const {key}=await post(api+'models',source);
  const other=api+'models/'+key+'/';
  const {url:otherUrl}=await get(other+'ai-link');
  assert.notEqual(url,otherUrl);
  assert.equal((await get(otherUrl)).status,'waiting');
  const ready=await get(url);
  assert.equal(ready.status,'ready');
  assert.equal(ready.brief.note,req.note);
  assert.equal(ready.brief.manual.peakInTarget.id,1592);
  assert.equal(ready.brief.target.editable,2);
  assert.deepEqual(await read(),{status:'ready',brief:ready.brief});
  assert.doesNotMatch(JSON.stringify(ready.brief),/positionsMm|vertexIds|triangles|jpeg/i);
  assert.deepEqual((await get(url+'/snapshots/'+requestId)).request,req);
  assert.equal((await fetch(url+'/snapshots/'+first.requestId)).status,409);
  const proposal={requestId,summary:'上に移動',offsetMm:[0,2,0]};
  await post(otherUrl+'/proposal',proposal,409);
  await write({...proposal,requestId:first.requestId},409);
  await write(proposal,403,{'Content-Type':'application/json'});
  await write(proposal,415,{origin});
  await write({...proposal,deltasMm:[]},400);
  await write({...proposal,offsetMm:[0,101,0]},400);
  for (const [id,error] of [[1593,'protected_vertex'],[1600,'outside_region']]) {
    assert.equal((await write({requestId,summary:'移動',deltasMm:[[id,0,1,0]]},400)).error,error);
  }
  const replies=await Promise.all([1,2].map(()=>fetch(url+'/proposal',{method:'POST',
    headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(proposal)})));
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  const {status,proposalId}=await read();
  assert.equal(status,'pending');
  const detail=await get(api+'proposals/'+proposalId);
  assert.deepEqual(detail.deltasMm,[[1592,0,2,0],[1594,0,2,0]]);
  assert.deepEqual((await get(api+'workspace')).positionsMm,hand.positionsMm);
  assert.equal((await get(other+'proposals')).proposals.length,0);
  await post(api+'reject',{...scene,revision:hand.revision,proposalId});
  assert.equal((await read()).status,'rejected');
  await write(proposal,409);
  const fresh=await create('次の案');
  assert.equal((await read()).brief.requestId,fresh.requestId);
  const next={requestId:fresh.requestId,summary:'一点だけ',deltasMm:[[1592,0,1,0]]};
  assert.equal((await write(next)).changedCount,1);
  const last=await create('別依頼');
  await post(api+'undo',{...scene,revision:hand.revision});
  assert.deepEqual(await read(),{status:'stale'});
  await write({...next,requestId:last.requestId},409);
  assert.equal((await get(api+'ai-link')).url,url);
});

test('別プロセスの連携は依頼とモデルを固定し、取り違えや範囲外の案を拒否する', async t=>{
  const server=createStudio().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const port=server.address().port;
  const origin='http://127.0.0.1:'+port;
  async function api(path,body) {
    const res=await fetch(origin+'/api/v1/'+path,body?{
      method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)
    }:{});
    const data=await res.json();
    assert.equal(res.status,200,path+' '+data.error);
    return data;
  }
  async function cli(command,target,input) {
    const env={...process.env,MESH_STUDIO_PORT:target?'invalid':String(port)};
    delete env.MESH_STUDIO_MODEL;
    if (target) env.MESH_STUDIO_MODEL='sample';
    const task=promisify(execFile)(process.execPath,['ai/cli.mjs',command,...(target?[target]:[])],
      {env,windowsHide:true,maxBuffer:4*1024*1024});
    if (input) task.child.stdin.end(JSON.stringify(input));
    return JSON.parse((await task).stdout);
  }
  const data=Buffer.from('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n').toString('base64');
  const {key}=await api('models',{name:'test.obj',unit:'cm',up:'Y',data});
  const prefix='models/'+key+'/';
  const camera={projection:'orthographic',position:[0,0,30],target:[0,0,0],
    quaternion:[0,0,0,1],zoom:1,viewport:[400,400],frustum:[-20,20,20,-20,1,100]};
  const params={...await api(prefix+'scene'),camera,intent:'rough_shape',paintedVertexIds:[1,2],protectedVertexIds:[2]};
  const first=await api(prefix+'requests',{...params,note:'最初の依頼'});
  const second=await api(prefix+'requests',{...params,note:'次の依頼'});
  const sample=await api('requests',{...await api('scene'),camera,intent:'rough_shape',whole:true,note:'内蔵曲面'});
  await assert.rejects(cli('get_request'),/複数の作業/);
  await assert.rejects(cli('get_brief'),/複数の作業/);
  const ref='mesh-studio:v1:'+port+':'+key+':'+first.requestId;
  const other='mesh-studio:v1:'+port+':sample:'+sample.requestId;
  assert.deepEqual(await cli('get_request',other),sample);
  assert.deepEqual(await cli('get_request',ref),first);
  const brief=await cli('get_brief',ref), whole=await cli('get_brief',other);
  assert.equal(brief.requestId,first.requestId);
  assert.equal(brief.note,'最初の依頼');
  assert.equal(brief.target.editable,1);
  assert.equal(brief.target.protectedTotal,1);
  assert.equal(whole.target.type,'whole');
  assert.equal(whole.target.editable,sample.vertexIds.length-sample.protectedVertexIds.length);
  assert.ok(JSON.stringify(whole).length<700);
  assert.doesNotMatch(JSON.stringify(whole),/vertexIds|protectedVertexIds|positionsMm|triangles/);
  await assert.rejects(cli('get_brief',ref.replace(first.requestId,sample.requestId)),/404/);
  const snapshot=await cli('get_snapshot',ref);
  assert.equal(snapshot.positionsMm.length,4);
  assert.deepEqual(snapshot.request.vertexIds,[1]);
  const {requestId,sceneId,baseId,revision}=snapshot.request;
  const proposal={requestId,sceneId,baseId,revision,summary:'局所的な調整',deltasMm:[[1,0,0.5,0]]};
  await assert.rejects(cli('submit_proposal',ref,{...proposal,requestId:second.requestId}),/一致しません/);
  await assert.rejects(cli('submit_proposal',ref,{...proposal,deltasMm:[[0,0,1,0]]}),/outside_region/);
  await assert.rejects(cli('submit_proposal',ref,{...proposal,deltasMm:[[2,0,1,0]]}),/protected_vertex/);
  await assert.rejects(cli('get_request',ref.replace(':v1:',':v2:')),/接続情報/);
  await assert.rejects(cli('get_request',ref.replace(':'+port+':',':65536:')),/ポート/);
  await assert.rejects(cli('get_request',ref+'/extra'),/接続情報/);
  const result=await cli('submit_proposal',ref,proposal);
  assert.equal(result.status,'pending');
  assert.equal((await api(prefix+'proposals')).proposals.length,1);
  assert.equal((await api('proposals')).proposals.length,0);
  assert.deepEqual((await api(prefix+'workspace')).positionsMm,snapshot.positionsMm);
  await api(prefix+'accept',{sceneId,baseId,revision,proposalId:result.proposalId});
  const hand=await api(prefix+'grab',{sceneId,baseId,revision:1,vertexId:1,radiusMm:5,deltaMm:[0,0,2]});
  const next=await api(prefix+'requests',{...params,revision:hand.revision,note:'仕上げ'});
  const nextRef=ref.replace(first.requestId,next.requestId);
  // The script runs outside the server so its synchronous CLI calls never block the server.
  const script=`
    import {readEdit} from './ai/local.mjs';
    const {editable,manualDeltaMm,propose}=readEdit(process.argv[1]);
    const delta=manualDeltaMm(editable[0]);
    const receipt=propose(editable.map(i=>[i,0,0,-0.25]),'境目の調整');
    console.log(JSON.stringify({editable,delta,status:receipt.status}));`;
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',script,nextRef],{windowsHide:true});
  assert.deepEqual(JSON.parse(stdout),{editable:[1],delta:[0,0,2],status:'pending'});
  assert.deepEqual((await api(prefix+'workspace')).positionsMm,hand.positionsMm);
  assert.deepEqual(await cli('get_brief',ref),brief);
});

test('旧サーバーの依頼を同じIDで要約し、原型との差を手作業と混同しない',async t=>{
  const id='req-'+crypto.randomUUID();
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push(req.url);
    if (req.url!=='/api/v1/snapshots/'+id) {
      res.writeHead(404);return res.end('{"error":"not_found"}');
    }
    res.end(JSON.stringify({
      request:{requestId:id,revision:12,intent:'rough_shape',whole:true,note:'原文',vertexIds:[0,1],protectedVertexIds:[1]},
      positionsMm:[[1,0,0],[10,0,0]],basePositionsMm:[[0,0,0],[0,0,0]],triangles:[]
    }));
  }).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const ref='mesh-studio:v1:'+server.address().port+':sample:'+id;
  const {stdout}=await promisify(execFile)(process.execPath,['ai/cli.mjs','get_brief',ref],{windowsHide:true});
  const b=JSON.parse(stdout);
  assert.equal(b.manual,null);
  assert.equal(b.note,'原文');
  assert.equal(b.fromOriginal.changed,2);
  assert.equal(b.fromOriginal.inTarget,1);
  assert.equal(b.fromOriginal.peakInTarget.distanceMm,1);
  assert.deepEqual(calls,['/api/v1/briefs/'+id,'/api/v1/snapshots/'+id]);
});
