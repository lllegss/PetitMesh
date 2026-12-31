import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile,mkdir} from 'node:fs/promises';
import {createStudio} from '../server/app.mjs';
import {chromium} from 'playwright-core';
import decodeQR from 'jsqr';

test('English phone pairing loads the local translation and preserves the session on language switch',async t=>{
  const address='127.0.0.1';
  const options={interfaces:()=>[{name:'Test',address,netmask:'255.0.0.0'}]};
  const server=createStudio(undefined,undefined,options).listen(0,address);
  t.after(()=>server.close());
  await once(server,'listening');
  const origin='http://'+address+':'+server.address().port;
  const sharing=await fetch(origin+'/api/v1/devices',{
    method:'POST',headers:{origin,'Content-Type':'application/json'},
    body:JSON.stringify({action:'start',address,modelKey:''})
  }).then(r=>r.json());
  const browser=await chromium.launch({channel:process.env.MESH_STUDIO_BROWSER||'chrome',headless:true,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const phone=await browser.newPage({locale:'en-GB',viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  await phone.goto(sharing.address);
  await phone.waitForSelector('#joinDevice[open]');
  assert.equal(await phone.textContent('#joinTitle'),'Connect to PetitMesh');
  await phone.fill('#joinCode',sharing.code);
  await phone.click('#joinSubmit');
  await phone.waitForSelector('#status.online');
  assert.equal(await phone.textContent('#grab'),'Grab');
  await phone.tap('#help');
  await phone.tap('[data-topic=devices]');
  assert.match(await phone.textContent('#helpBody'),/Scan the QR code/);
  await phone.tap('#closeHelp');
  assert.ok(await phone.isHidden('#toolTip'));
  assert.ok(await phone.isHidden('#aiLinkCopy'));
  assert.ok(await phone.evaluate(()=>document.body.scrollWidth<=innerWidth));
  await Promise.all([phone.waitForEvent('load'),phone.tap('#language')]);
  await phone.waitForSelector('#status.online');
  assert.equal(await phone.textContent('#grab'),'つかむ');
  await phone.tap('#help');
  await phone.tap('[data-topic=ai]');
  assert.equal(await phone.locator('#helpBody ol li').count(),6);
  await phone.tap('#closeHelp');
  assert.ok(await phone.isHidden('#joinDevice'));
});

test('PC とタッチ端末でつかむ・ピンチ・Undo・AI 案の採用を同期し、共有を終了できる',async t=>{
  const options={interfaces:()=>[{name:'Test',address:'127.0.0.1',netmask:'255.0.0.0'}]};
  const server=createStudio(undefined,undefined,options).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const pc='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({channel:process.env.MESH_STUDIO_BROWSER||'chrome',headless:true,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const desktop=await browser.newPage({locale:'ja-JP',viewport:{width:1280,height:800}});
  const tablet=await browser.newPage({locale:'ja-JP',viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const errors=[];
  for (const page of [desktop,tablet]) {
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(12000);
  }
  const shot=async (page,name)=>{
    if (process.env.MESH_CAPTURE!=='1') return;
    await mkdir('output/mobile-trial',{recursive:true});
    await page.screenshot({path:'output/mobile-trial/'+name+'.png'});
  };
  const api=async (path,data)=>{
    const res=await fetch(pc+'/api/v1/'+path,data?{method:'POST',headers:{origin:pc,'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
    assert.equal(res.status,200,path);
    return res.json();
  };
  let model='';
  if (process.env.MESH_TEST_OBJ) {
    const data=(await readFile(process.env.MESH_TEST_OBJ)).toString('base64');
    model=(await api('models',{name:'test.obj',unit:'m',up:'Y',data})).key;
  }
  const prefix=model?'models/'+model+'/':'';
  if (process.env.MESH_OLD_SERVER==='1') {
    await desktop.route(pc+'/api/v1/'+prefix+'proposals',async route=>{
      const response=await route.fetch();
      const json=await response.json();
      delete json.latestRequestId;
      await route.fulfill({response,json});
    });
  }
  const version=(page,n)=>page.waitForFunction(n=>document.querySelector('#revision').textContent==='作業版 '+n,n);
  await desktop.goto(pc+(model?'/?model='+model:'/'));
  await desktop.click('#pairMenu');
  await desktop.waitForSelector('#startDevice:enabled');
  await shot(desktop,'setup');
  await desktop.click('#startDevice');
  await desktop.waitForSelector('#deviceQr');
  await desktop.waitForFunction(()=>document.querySelector('#deviceQr').naturalWidth>0);
  await shot(desktop,'pair');
  const address=await desktop.textContent('#deviceUrl'), code=await desktop.textContent('#deviceCode');
  await tablet.goto(address);
  await tablet.fill('#joinCode',code.replace(' ',''));
  await tablet.click('#joinSubmit');
  await tablet.waitForSelector('#status.online');
  await desktop.waitForFunction(()=>document.querySelector('#deviceState').textContent.startsWith('接続中'));
  await desktop.click('#closeDevices');
  assert.ok(await tablet.isHidden('#modelMenu'));
  assert.ok(await tablet.isHidden('#project'));
  await shot(tablet,'phone');
  const cdp=await tablet.context().newCDPSession(tablet);
  const touch=(type,...points)=>cdp.send('Input.dispatchTouchEvent',{type:'touch'+type,
    touchPoints:points.map(([x,y],id)=>({x,y,id}))});
  const box=await tablet.locator('#model').boundingBox();
  const x=Math.floor(box.x+box.width/2), y=Math.floor(box.y+box.height/2);
  const canvas=()=>tablet.locator('#model').screenshot();
  const before=await canvas();
  await tablet.evaluate(()=>{
    window.touches=[];
    document.querySelector('#model').addEventListener('pointerdown',e=>window.touches.push(e.pointerId),true);
  });
  await touch('Start',[x-25,y]);
  await touch('Move',[x-28,y+7]);
  await touch('Start',[x-28,y+7],[x+25,y]);
  await touch('Move',[x-43,y+12],[x+47,y+12]);
  const zoomed=await canvas();
  assert.ok(!before.equals(zoomed),'ピンチによって視点だけが変化する');
  // CDP touchEnd ends all contacts at once. Release just the second pointer
  // on the canvas first, then move the remaining finger.
  await tablet.evaluate(()=>{
    const model=document.querySelector('#model');
    model.dispatchEvent(new PointerEvent('pointerup',{pointerType:'touch',pointerId:window.touches[1],bubbles:true}));
  });
  await touch('Move',[x-4,y+24]);
  assert.ok(!zoomed.equals(await canvas()),'残した 1 本指で視点が回転する');
  await touch('End');
  assert.equal((await api(prefix+'scene')).revision,0);
  await tablet.tap('#home');
  await desktop.click('#model');
  await desktop.click('#aiTab');
  await desktop.waitForSelector('#request:enabled');
  const first=await desktop.textContent('#vertex');
  await tablet.touchscreen.tap(x+38,y);
  await tablet.waitForFunction(first=>!['—',first].includes(document.querySelector('#vertex').textContent),first);
  await desktop.waitForFunction(id=>document.querySelector('#vertex').textContent===id,await tablet.textContent('#vertex'));
  await desktop.click('#request');
  await desktop.waitForSelector('#copyRequest:visible');
  assert.equal(String((await api(prefix+'requests')).selection.vertexId),await tablet.textContent('#vertex'));
  await touch('Start',[x,y]);
  await touch('Move',[x+18,y-28]);
  await touch('End');
  await version(tablet,1);
  await version(desktop,1);
  await desktop.click('#undo');
  await version(tablet,2);
  await tablet.setViewportSize({width:820,height:1024});
  await tablet.tap('#target');
  await tablet.locator('#model').tap();
  await tablet.tap('#toRequest');
  await tablet.fill('#note','ここを少し上へ');
  await tablet.tap('#captureRegion');
  await tablet.tap('#addRegion');
  await tablet.locator('#model').tap();
  await tablet.tap('#toRequest');
  await tablet.fill('#note','重なったところは滑らかに');
  await tablet.locator('#regionList button').first().tap();
  assert.equal(await tablet.inputValue('#note'),'ここを少し上へ');
  await tablet.locator('#regionList button').last().tap();
  assert.match(await tablet.textContent('#regionStatus'),/重な/);
  await tablet.tap('#request');
  await tablet.waitForFunction(()=>document.querySelector('#notice').textContent.includes('頂点'));
  const {requestId,vertexIds,sceneId,baseId,revision,regions}=await api(prefix+'requests');
  assert.equal(regions.length,2);
  assert.equal(regions[1].note,'重なったところは滑らかに');
  assert.ok(regions[0].screenshot && !regions[1].screenshot);
  assert.equal(await tablet.isHidden('#copyRequest'),true);
  assert.equal(await tablet.isHidden('#copyAiUrl'),true);
  assert.equal(await tablet.isHidden('#aiLinkCopy'),true);
  assert.equal(await tablet.isHidden('#copyAiPrompt'),true);
  const {url:aiUrl}=await api(prefix+'ai-link');
  assert.equal((await (await fetch(aiUrl+'/request')).json()).brief.requestId,requestId);
  await desktop.waitForSelector('#copyRequest:visible');
  await desktop.waitForSelector('#copyAiPrompt:visible');
  assert.ok((await desktop.textContent('#notice')).includes(requestId.slice(0,12)));
  assert.ok(vertexIds.length>0);
  await api(prefix+'proposals',{requestId,sceneId,baseId,revision,deltasMm:[[vertexIds[0],0,2,0]],summary:'少し上へ'});
  await tablet.tap('#compare');
  await tablet.waitForSelector('#accept:enabled');
  await shot(tablet,'tablet');
  await tablet.tap('#accept');
  await version(desktop,3);
  await tablet.reload();
  await version(tablet,3);
  assert.equal(await tablet.isVisible('#joinDevice'),false);
  await desktop.click('#pairMenu');
  await desktop.click('#stopDevice');
  await desktop.waitForSelector('#deviceSetup');
  await tablet.waitForSelector('#failure[data-disconnect]');
  await desktop.click('#startDevice');
  await desktop.waitForFunction(()=>document.querySelector('#deviceQr').naturalWidth>0);
  const qr=await desktop.locator('#deviceQr').evaluate(img=>{
    const canvas=document.createElement('canvas');
    const size=canvas.width=canvas.height=img.clientWidth;
    const ctx=canvas.getContext('2d');
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(img,0,0,size,size);
    return {size,pixels:Array.from(ctx.getImageData(0,0,size,size).data)};
  });
  const decoded=decodeQR(new Uint8ClampedArray(qr.pixels),qr.size,qr.size);
  const newAddress=await desktop.textContent('#deviceUrl');
  assert.ok(decoded.data.startsWith(newAddress+'?join#'));
  await tablet.goto(decoded.data);
  await tablet.waitForSelector('#status.online');
  await version(tablet,3);
  assert.equal(tablet.url(),newAddress+'?join');
  await tablet.setViewportSize({width:390,height:844});
  await tablet.tap('#curve');
  await touch('Start',[x-55,y]);
  await touch('Move',[x+55,y]);
  await touch('End');
  assert.equal(await tablet.locator('#freehand,#controlMode').count(),0);
  await touch('Start',[x-55,y-24]);
  await touch('Move',[x,y-35]);
  await touch('Move',[x+55,y-24]);
  await touch('End');
  await tablet.waitForSelector('#applyCurve:enabled');
  await tablet.tap('#roundMore');
  assert.ok(await tablet.isVisible('#handles circle'));
  assert.equal((await api(prefix+'scene')).revision,3);
  await shot(tablet,'touch-curve');
  for (const width of [320,390,768]) {
    await tablet.setViewportSize({width,height:844});
    assert.ok(await tablet.evaluate(()=>['.toolbar','#curveBar','#roundControl'].every(id=>{
      const node=document.querySelector(id);
      return node.scrollWidth<=node.clientWidth+1 && node.getBoundingClientRect().right<=innerWidth;
    })), 'カーブ操作欄の幅 '+width);
  }
  await tablet.tap('#applyCurve');
  await version(desktop,4);
  await desktop.click('#closeDevices');
  await desktop.click('#curve');
  const b=await desktop.locator('#model').boundingBox(),mx=b.x+b.width/2,my=b.y+b.height/2;
  await desktop.mouse.move(mx-75,my);await desktop.mouse.down();
  await desktop.mouse.move(mx+75,my,{steps:10});await desktop.mouse.up();
  await desktop.waitForSelector('#cancelCurve');
  await tablet.tap('#mask');
  await tablet.selectOption('#maskSelect','rename');
  await tablet.fill('#maskName','外側用');
  await tablet.tap('#maskConfirm');
  await version(desktop,5);
  assert.ok(await desktop.isVisible('#cancelCurve'));
  assert.ok(await desktop.isHidden('#failure'));
  await desktop.click('#cancelCurve');
  await tablet.tap('#addMask');
  await tablet.fill('#maskName','内側用');
  await tablet.tap('#maskConfirm');
  await version(desktop,6);
  assert.equal(await desktop.inputValue('#maskSelect'),'1');
  await tablet.tap('#model');
  await version(desktop,7);
  assert.ok((await api(prefix+'workspace')).maskIds.length>0);
  await desktop.selectOption('#maskSelect','0');
  await version(tablet,8);
  assert.equal(await tablet.inputValue('#maskSelect'),'0');
  assert.ok(await tablet.isDisabled('#clearMask'));
  await tablet.setViewportSize({width:390,height:844});
  await tablet.tap('#target');await tablet.tap('#toRequest');
  assert.equal(await tablet.getAttribute('#aiTab','aria-pressed'),'true');
  const inspector=await tablet.locator('#inspector').boundingBox();
  const modelBox=await tablet.locator('#model').boundingBox();
  assert.ok(inspector.y>=modelBox.y+modelBox.height-1,'AI 依頼パネルはモデルの下に配置する');
  await tablet.tap('#closeInspector');
  const image=await desktop.screenshot({clip:{x:230,y:220,width:362,height:294}});
  await tablet.tap('#refToggle');
  await tablet.setInputFiles('#refFiles',{name:'正面.png',mimeType:'image/png',buffer:image});
  await tablet.tap('#overlayFull');await tablet.tap('#pinView');
  const accessible=()=>tablet.waitForFunction(()=>{
    const root=document.documentElement;
    if (root.scrollWidth>innerWidth+1 || root.scrollHeight>innerHeight+1) return false;
    return [...document.querySelectorAll('#stage button:not(:disabled),#stage select')].every(b=>{
      if (!b.offsetWidth) return true;
      const r=b.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight && b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    });
  });
  for (const references of [false,true]) {
    if (references) await tablet.tap('#refToggle');
    for (const [width,height] of [[320,568],[390,844],[667,375],[844,390]]) {
      await tablet.setViewportSize({width,height});
      await accessible();
      assert.equal(await tablet.isVisible('#pinned'),!references);
    }
  }
  await tablet.tap('#pinView');
  await accessible();
  assert.ok(await tablet.isVisible('#pinned'));
  assert.ok(await tablet.isHidden('#references'));
  await desktop.click('#pairMenu');
  await desktop.click('#stopDevice');
  await desktop.waitForSelector('#deviceSetup');
  assert.deepEqual(errors,[]);
});
