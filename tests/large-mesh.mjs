// Optional high-memory integration test. Generate the fixture locally.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {test} from 'node:test';
import {chromium} from 'playwright-core';
import {createStudio} from '../server/app.mjs';
import {exportMesh} from '../server/model-io.mjs';

function grid() {
  const positionsMm=[], triangles=[];
  for (let y=0;y<500;y++) for (let x=0;x<1000;x++) {
    const k=positionsMm.length;
    positionsMm.push([x/5,y/5,2*Math.sin(x/23)*Math.cos(y/37)]);
    if (x && y) triangles.push([k-1001,k-1000,k],[k-1001,k,k-1]);
  }
  return exportMesh({positionsMm,triangles},{format:'glb',unit:'m',up:'Y'});
}

test('50万頂点のGLBを読み、つかむ・取り消し・やり直し・GLB書き出しを確認',async t=>{
  const fixture=grid();
  const server=createStudio().listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,channel:process.env.MESH_STUDIO_BROWSER||'chrome',
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({locale:'ja-JP',viewport:{width:1120,height:720}});
  page.setDefaultTimeout(90000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);
  await page.waitForSelector('#status.online');
  await page.setInputFiles('#meshFile',{name:'grid.glb',mimeType:'model/gltf-binary',buffer:fixture});
  const start=performance.now();
  await page.click('#importMesh');
  await page.waitForURL('**/?model=*');
  await page.waitForSelector('#status.online');
  const readyMs=Math.round(performance.now()-start);
  const api=origin+'/api/v1/models/'+new URL(page.url()).searchParams.get('model')+'/';
  const scene=await (await fetch(api+'scene')).json();
  assert.equal(scene.vertexCount,500000);
  assert.equal(scene.triangleCount,997002);
  await page.fill('#radius','6');
  const box=await page.locator('#model').boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  async function edit(path,n,action) {
    const response=page.waitForResponse(r=>r.url()===api+path);
    await action();
    const data=await (await response).json();
    assert.ok(!data.positionsMm && data.moved.length>0 && data.moved.length<5000);
    await page.waitForFunction(n=>document.querySelector('#revision').textContent==='作業版 '+n,n);
    return data;
  }
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+8,y-6,{steps:3});
  const result=await edit('stroke',1,()=>page.mouse.up());
  const before=await edit('undo',2,()=>page.click('#undo'));
  const again=await edit('redo',3,()=>page.click('#redo'));
  assert.deepEqual(again.moved,result.moved);
  const {vertexId:id,positionMm:p}=result.selection;
  assert.notDeepEqual(before.selection.positionMm,p);
  assert.equal(before.selection.positionMm[0],fixture.readFloatLE(28+fixture.readUInt32LE(12)+id*12)*1000);
  await page.click('#modelMenu');
  await page.click('#writeTab');
  const download=page.waitForEvent('download');
  await page.click('#exportMesh');
  const chunks=[];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  const bytes=Buffer.concat(chunks), header=bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.toString('utf8',20,20+header));
  assert.equal(doc.accessors[0].count,scene.vertexCount);
  assert.equal(doc.accessors[2].count,scene.triangleCount*3);
  for (let j=0;j<3;j++) assert.equal(bytes.readFloatLE(28+header+id*12+4*j),Math.fround(p[j]/1000));
  assert.deepEqual(errors,[]);
  console.log({readyMs,vertices:scene.vertexCount,faces:scene.triangleCount,moved:result.moved.length,
    responseBytes:Buffer.byteLength(JSON.stringify(result)),exportBytes:bytes.length});
});
