// Use fresh HTTP and browser contexts for each sample. Chrome launch is excluded.
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createStudio } from '../server/app.mjs';

const browser = await chromium.launch({
  channel: process.env.MESH_STUDIO_BROWSER || 'chrome', headless: true,
  args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader']
});
try {
  const results = [];
  for (let i=0; i<5; i++) {
    const page = await browser.newPage({viewport:{width:1120,height:720}});
    const start = performance.now();
    const server = createStudio().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const launch = performance.now()-start;
    try {
      await page.goto('http://127.0.0.1:'+server.address().port, {waitUntil:'commit'});
      await page.waitForFunction(()=>document.querySelector('#status.online') && document.querySelector('#model').width>300);
      const ready = performance.now()-start;
      const bytes = await page.evaluate(()=>[...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
        .reduce((sum,r)=> sum + r.encodedBodySize,0));
      results.push({listenMs:Math.round(launch),readyMs:Math.round(ready),bytes});
    } finally {
      await page.close();
      server.close();
    }
  }
  console.log(JSON.stringify({runs:results,median:Object.fromEntries(Object.keys(results[0])
    .map(k=>[k,results.map(r=>r[k]).sort((a,b)=>a-b)[2]]))},null,2));
} finally { await browser.close(); }
