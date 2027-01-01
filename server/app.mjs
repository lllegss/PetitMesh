import { createGzip } from 'node:zlib';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { ApiError, workspace } from './workspace.mjs';
import { makeScene } from './sample.mjs';
import { projectStore } from './projects.mjs';
import { randomUUID } from 'node:crypto';
import { deviceHost } from './devices.mjs';
import { aiPrompt, readAiLink, proposeViaLink } from './ai-link.mjs';

const files = new Map([
  ['/', 'editor/index.html'],
  ['/i18n.mjs','editor/i18n.mjs'],
  ['/help.mjs','editor/help.mjs'],
  ['/en.mjs','editor/en.mjs'],
  ['/editor.mjs', 'editor/editor.mjs'],
  ['/devices.mjs', 'editor/devices.mjs'],
  ['/brush.mjs', 'core/brush.mjs'],
  ['/viewer.mjs', 'editor/viewer.mjs'],
  ['/geometry.mjs', 'editor/geometry.mjs'],
  ['/style.css', 'editor/style.css'],
  ['/three.module.js', 'node_modules/three/build/three.module.min.js'],
  ['/three.core.min.js', 'node_modules/three/build/three.core.min.js'],
  ['/OrbitControls.js', 'node_modules/three/examples/jsm/controls/OrbitControls.js']
]);
const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript' };

export function portFromEnv() {
  const port = Number(process.env.MESH_STUDIO_PORT ?? 9343);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('MESH_STUDIO_PORT が不正です。');
  return port;
}

// Older processes serve today's editor files with yesterday's route table.
// Only reuse a server that speaks the current workspace protocol.
export async function runningStudio(port) {
  try {
    const response=await fetch('http://127.0.0.1:'+port+'/api/v1/workspace',{
      headers:{'X-Mesh-From':'base'},redirect:'manual',signal:AbortSignal.timeout(3000)
    });
    if (!response.ok) return 'other';
    const state=await response.json();
    if (state?.sceneId!=='surface-sample' || !Array.isArray(state.maskIds) ||
        !/^[a-f0-9]{64}$/.test(state.baseId)) return 'other';
    return state.modelIO && state.syncId ? 'current' : 'legacy';
  } catch (error) {
    return error.cause?.code==='ECONNREFUSED' ? 'offline' : 'unknown';
  }
}

async function readJson(req, host, limit) {
  if (req.headers.origin !== 'http://' + host) throw new ApiError('origin_required',403);
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new ApiError('json_required',415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new ApiError('too_large',413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new ApiError('invalid_json'); }
}

export function createStudio(resume, projectRoot, deviceOptions, importedSource) {
  const sessions = new Map();
  const aiLinks = new Map();
  let active = '';
  function register(key,source,initial) {
    const studio = workspace(source?.scene ?? makeScene(),initial);
    const projects = projectStore(studio,projectRoot,source?.original);
    const link=randomUUID();
    aiLinks.set(link,studio);
    sessions.set(key,{studio,projects,obj:source?.obj,link});
    active = key;
  }
  register('',null,importedSource ? undefined : resume);
  if (importedSource) register(randomUUID(),importedSource,resume);
  function models() {
    return {active,models:[...sessions].map(([key,{studio}])=>{
      const {model,revision,vertexCount,latestRequestId}=studio.read('scene');
      return {key,name:model?.name ?? 'サンプル曲面',revision,vertexCount,latestRequestId};
    })};
  }
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + server.address().port;
    const english=/^en(?:[-,;]|$)/i.test(req.headers['accept-language'] ?? '');
    const path = /^\/\?model=[a-f0-9-]{36}(&project=studio-[a-f0-9-]{36})?$/.test(req.url) ? '/' : req.url;
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      return json(403, { error: 'local_only' });
    }
    try {
      if (path.startsWith('/ai/')) {
        const [,link,resource='']=/^\/ai\/([a-f0-9-]{36})(?:\/(.*))?$/.exec(path) ?? [];
        const studio=aiLinks.get(link);
        if (!studio) throw new ApiError('missing_ai_link',404);
        if (req.method==='GET') return json(200,readAiLink(studio,resource,'http://'+host,english));
        if (req.method!=='POST' || resource!=='proposal') throw new ApiError('method_not_allowed',405);
        return json(200,proposeViaLink(studio,await readJson(req,host,16*1024*1024)));
      }
      if (path==='/api/v1/devices') return await devices(req,res);
      if (path.startsWith('/api/v1/')) {
        let resource = path.slice('/api/v1/'.length);
        const route = resource.match(/^models\/([a-f0-9-]{36})\//);
        const key = route?.[1] ?? '';
        if (route) resource = resource.slice(route[0].length);
        const context = sessions.get(key);
        if (!context) throw new ApiError('missing_model',404);
        const {studio,projects,obj} = context;
        const from=req.headers['x-mesh-from'];
        if (req.method==='GET' && resource==='workspace') return json(200,studio.forClient(studio.read(resource),from));
        if (from && req.method==='GET' && resource==='proposals') return json(200,{...studio.read(resource),syncId:studio.syncId});
        if (req.method==='GET' && resource==='ai-link') return json(200,{url:'http://'+host+'/ai/'+context.link});
        if (req.method==='GET' && resource.startsWith('ai-prompt/'))
          return json(200,aiPrompt(studio,'http://'+host+'/ai/'+context.link,resource.slice('ai-prompt/'.length),english));
        if (req.method==='GET' && resource==='models') return json(200,models());
        if (req.method==='GET' && resource==='base') active=key;
        if (req.method === 'GET' && resource==='projects') return json(200,await projects.list());
        if (req.method === 'GET' && resource.startsWith('projects/')) {
          const {info,session} = await projects.load(resource.slice(9));
          return json(200,{info,session});
        }
        if (req.method === 'GET') return json(200, studio.read(resource));
        if (req.method !== (resource === 'selection' ? 'PUT' : 'POST')) {
          return json(405, { error: 'method_not_allowed' });
        }
        const limit = (resource==='selection' ? 1 : resource==='projects' ? 96*1024 : resource==='models' ? 65*1024 :
          resource==='requests' ? 8192 : resource==='proposals' ? 16384 : 512)*1024;
        const input=await readJson(req,host,limit);
        if (resource==='models') {
          const {importMesh} = await import('./model-io.mjs');
          const saved = input?.projectId ? await projects.load(input.projectId) : null;
          const source = saved ? (saved.original && importMesh(saved.original)) : importMesh(input);
          const id = randomUUID();
          register(id,source,saved?.model);
          return json(200,{key:id});
        }
        if (resource==='export') {
          const {exportMesh}=await import('./model-io.mjs');
          const mesh=studio.read('mesh');
          if (mesh.revision!==input?.revision || mesh.baseId!==input.baseId || mesh.sceneId!==input.sceneId)
            throw new ApiError('stale_scene',409);
          const file=exportMesh(mesh,input,obj);
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':file.length,
            'Content-Disposition':'attachment; filename="mesh.'+input.format+'"'});
          return res.end(file);
        }
        if (resource==='projects') return json(200,await projects.save(input));
        if (resource==='restore') {
          const {model} = await projects.load(input?.id);
          return json(200,studio.forClient(studio.restore(input,model),from));
        }
        const result=studio.write(resource, input);
        if (resource==='requests') active=key;
        return json(200,studio.forClient(result,from));
      }
      if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
      const file = files.get(path);
      if (!file) return json(404, { error: 'not_found' });
      const content = await readFile(new URL('../' + file, import.meta.url));
      res.setHeader('Content-Type', mime[file.split('.').at(-1)] + '; charset=utf-8');
      if (file.startsWith('node_modules/')) res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('Vary', 'Accept-Encoding');
      if (content.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'])) {
        res.setHeader('Content-Encoding', 'gzip');
        const stream = createGzip({ level: 1 });
        stream.pipe(res);
        stream.end(content);
      } else res.end(content);
    } catch (error) {
      if (error instanceof ApiError) return json(error.status, { error: error.message });
      console.error(error);
      if (!res.headersSent) json(500, { error: 'server_error' });
    }
  });
  const devices=deviceHost(server,deviceOptions);
  return server;
}
