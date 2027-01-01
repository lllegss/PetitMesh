import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createStudio, portFromEnv, runningStudio } from './app.mjs';

const port = portFromEnv();
const open = process.argv.includes('--open') && process.platform === 'win32';
const japanese=process.argv.includes('--ja') || Intl.DateTimeFormat().resolvedOptions().locale.startsWith('ja');
const label=(ja,en)=>japanese ? ja : en;
const running=label('起動中','Running');

if (process.argv.includes('--status')) {
  const state=await runningStudio(port);
  const labels={
    current:running, legacy:label('旧版が起動中','Older version running'),
    other:label('別のサービスが使用中','Used by another service'),
    offline:label('停止中','Stopped'), unknown:label('応答を確認できません','No response')
  };
  console.log('\n  PetitMesh\n');
  const address=state==='current' ? 'http://127.0.0.1:'+port+'/' : String(port);
  console.log('  '+labels[state]+'   '+address);
  if (state==='offline') console.log(label('\n  起動するには START.cmd を開いてください。','\n  Open START.cmd to launch PetitMesh.'));
  console.log();
  process.exit(0);
}

function openBrowser(url) {
  const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' });
  child.on('error', () => console.log('Open ' + url));
  child.unref();
}

async function readState(origin) {
  const response = await fetch(origin + 'api/v1/workspace', {
    redirect: 'error', signal: AbortSignal.timeout(3000)
  });
  if (!response.ok) throw new Error('PetitMesh HTTP ' + response.status);
  return response.json();
}

// One-time opt-in transfer from the previous in-memory editor. Leave it running.
const source = process.argv.find(arg=>arg.startsWith('--resume-'))?.slice('--resume-'.length);
if (source !== undefined && (!/^\d{1,5}$/.test(source) || +source<1 || +source>65535 || +source===port)) {
  throw new Error('Invalid source port');
}
const resume = source ? await readState('http://127.0.0.1:'+source+'/') : undefined;
const server = createStudio(resume);
async function launch(candidate) {
  const url='http://127.0.0.1:'+candidate+'/';
  try {
    server.listen(candidate,'127.0.0.1');
    await once(server,'listening');
    if (open) process.title='PetitMesh | '+running+' | '+candidate;
    console.log('\n  PetitMesh   '+running+'   '+url+'\n');
    console.log(label('  作業中はこのウィンドウを開いたままにしてください。最小化できます。',
      '  Keep this window open while editing. You can minimize it.'));
    console.log(label('  終了するには作業を保存してから Ctrl+C を押してください。',
      '  Save your work before stopping the server with Ctrl+C.'));
  } catch (error) {
    const busy=error.code==='EADDRINUSE';
    const existing=busy && !resume && await runningStudio(candidate);
    if (existing==='legacy') {
      console.error(label('旧版が起動中です。旧版の作業を保存し、終了してから起動してください。',
        'Save your work and close the older PetitMesh before starting this version.'));
      process.exitCode=1;
      return;
    }
    if (existing!=='current') {
      console.error(busy ? 'Port '+candidate+' is in use. Check the running PetitMesh instance or set MESH_STUDIO_PORT.' : error.message);
      process.exitCode=1;
      return;
    }
    console.log('PetitMesh already running   ' + url);
  }
  if (open) openBrowser(url);
}
await launch(port);
