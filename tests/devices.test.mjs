import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createStudio} from '../server/app.mjs';

const address='127.0.0.1';
const options={interfaces:()=>[{name:'Test',address,netmask:'255.0.0.0'}]};
const post=(url,input,origin=new URL(url).origin,token)=>fetch(url,{
  method:'POST',headers:{origin,'Content-Type':'application/json',...(token&&{authorization:'Bearer '+token})},
  body:JSON.stringify(input)
});

test('端末連携は PC で開始、1 台と 1 作業だけを許可し、終了後は再接続不可',async t=>{
  const server=createStudio(undefined,undefined,options).listen(0,address);
  t.after(()=>server.close());
  await once(server,'listening');
  const pc='http://'+address+':'+server.address().port+'/api/v1/';
  const manage=pc+'devices';
  const status=()=>fetch(manage).then(r=>r.json());
  assert.equal((await status()).active,false);
  const {key}=await (await post(pc+'models',{name:'test.obj',unit:'mm',up:'Y',
    data:Buffer.from('v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n').toString('base64')})).json();
  const start={action:'start',address,modelKey:key};
  assert.equal((await post(manage,start,'http://example.invalid')).status,403);
  assert.equal((await post(manage,{...start,address:'0.0.0.0'})).status,400);
  assert.equal((await post(manage,{...start,modelKey:'../projects'})).status,400);
  const info=await (await post(manage,start)).json();
  assert.ok(info.active);
  assert.equal(info.name,'test.obj');
  assert.match(info.qr,/^data:image\/gif;base64,/);
  assert.match(info.code,/^\d{8}$/);
  const url=info.address;
  assert.equal((await post(manage,start)).status,409);
  assert.equal((await fetch(url+'api/v1/base')).status,401);
  assert.equal((await post(url+'join',{code:'00000000'})).status,401);
  assert.equal((await post(url+'join',{code:info.code},'http://example.invalid')).status,403);
  const {token}=await (await post(url+'join',{code:info.code})).json();
  assert.ok(token);
  assert.equal((await post(url+'join',{code:info.code})).status,409);
  const state=await status();
  assert.equal(state.online,true);
  assert.ok(!state.qr && !state.code && !state.token);
  const get=path=>fetch(url+'api/v1/'+path,{headers:{authorization:'Bearer '+token}});
  for (const path of ['projects','devices','models','models/'+key+'/base','requests','snapshots','ai-link','ai-prompt/req-'+key]) {
    assert.equal((await get(path)).status,403,path);
  }
  for (const path of ['models','export','restore','devices','projects','proposals']) {
    assert.equal((await post(url+'api/v1/'+path,{},undefined,token)).status,403,path);
  }
  const {url:aiUrl}=await (await fetch(pc+'models/'+key+'/ai-link')).json();
  assert.equal((await fetch(url+new URL(aiUrl).pathname.slice(1),{headers:{authorization:'Bearer '+token}})).status,403);
  const {sceneId,baseId,revision,vertexCount}=await (await get('workspace')).json();
  assert.equal(vertexCount,3);
  const sync=from=>fetch(url+'api/v1/workspace',{headers:{authorization:'Bearer '+token,'X-Mesh-From':from}}).then(r=>r.json());
  const initial=await sync('base');
  assert.ok(initial.syncId && !initial.positionsMm);
  const stroke={sceneId,baseId,revision,centers:[0],strength:1,radiusMm:1,brush:'grab',deltaMm:[1,2,3]};
  const edit=()=>post(url+'api/v1/stroke',stroke,undefined,token);
  assert.equal((await edit()).status,200);
  assert.equal((await edit()).status,409);
  const change=await sync(initial.syncId+'.0');
  assert.deepEqual(change.moved,[[0,1,2,3]]);
  assert.equal(change.positionsMm,undefined);
  assert.deepEqual((await sync(initial.syncId+'.2')).positionsMm[0],[1,2,3]);
  assert.deepEqual((await (await fetch(pc+'models/'+key+'/workspace')).json()).positionsMm[0],[1,2,3]);
  assert.equal((await (await fetch(pc+'scene')).json()).revision,0);
  assert.equal((await (await post(manage,{action:'stop'})).json()).active,false);
  await assert.rejects(get('workspace'));
});

test('連携コードの繰り返し入力を制限し、PC 停止時に待ち受けも終了する',async t=>{
  const server=createStudio(undefined,undefined,options).listen(0,address);
  t.after(()=>server.close());
  await once(server,'listening');
  const pc='http://'+address+':'+server.address().port+'/api/v1/devices';
  const info=await (await post(pc,{action:'start',address,modelKey:''})).json();
  for(let i=0;i<5;i++) assert.equal((await post(info.address+'join',{code:'wrong'})).status,401);
  assert.equal((await post(info.address+'join',{code:info.code})).status,429);
  server.close();
  await once(server,'close');
  await assert.rejects(fetch(info.address));
});
