import { spawn } from 'node:child_process';
import { createStudio, portFromEnv } from './app.mjs';

const port = portFromEnv();
const url = 'http://127.0.0.1:' + port + '/';
const open = process.argv.includes('--open') && process.platform === 'win32';

function openBrowser() {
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
server.on('error', async error => {
  if (open && !resume && error.code === 'EADDRINUSE') {
    const current = await readState(url).catch(()=>null);
    if (current?.sceneId === 'surface-sample' && Array.isArray(current.maskIds)) {
      console.log('PetitMesh already running   ' + url);
      return openBrowser();
    }
  }
  console.error(error.code === 'EADDRINUSE'
    ? 'Port ' + port + ' is in use. Check the running PetitMesh instance or set MESH_STUDIO_PORT.'
    : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log('PetitMesh   ' + url + '   Ctrl+C to stop');
  if (open) openBrowser();
});
