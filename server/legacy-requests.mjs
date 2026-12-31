// Temporary adapter for the already-running 9343 build. It keeps the live
// mesh, undo and all decisions in that process. Fresh starts do not use it.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { makeScene } from './sample.mjs';
import { ApiError, workspace } from './workspace.mjs';

export function createAdapter(port) {
  const origin = 'http://127.0.0.1:' + port;
  const scene = makeScene(), entries = new Map();
  async function live(path, data) {
    const response = await fetch(origin + '/api/v1/' + path, {
      signal: AbortSignal.timeout(5000), redirect:'error',
      ...(data && { method:'POST', headers:{origin,'Content-Type':'application/json'}, body:JSON.stringify(data) })
    });
    const value = await response.json();
    if (!response.ok) throw new ApiError(value.error, response.status);
    return value;
  }
  async function add(input) {
    if (!input?.paintedVertexIds) throw new ApiError('invalid_target');
    const state = await live('workspace');
    const draft = workspace(scene, state);
    const request = draft.write('requests', input);
    const allowed = new Set(request.vertexIds);
    const saved = await live('requests', {
      sceneId:request.sceneId, baseId:request.baseId, revision:request.revision, camera:request.camera,
      intent:'rough_shape', whole:true, note:'[mesh-studio:paint]',
      protectedVertexIds:state.positionsMm.map((_,i)=>i).filter(id=>!allowed.has(id))
    });
    const { requestId, snapshotId } = saved;
    const entry = { requests:{ ...request, requestId, snapshotId } };
    if (request.reference) entry.references = {requestId, jpeg:input.reference.jpeg};
    entries.set(requestId, entry);
    return entry.requests;
  }
  const server = createServer(async (req,res) => {
    const reply = (status,body) => {
      res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(body));
    };
    if (req.headers.host !== '127.0.0.1:' + server.address().port || (req.headers.origin && req.headers.origin !== origin)) {
      return reply(403,{error:'local_only'});
    }
    if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin',origin);
    try {
      if (req.method === 'GET' && req.url === '/api/v1/paint-status') {
        return reply(200,{source:origin,baseId:scene.ref.baseId});
      }
      if (req.url === '/api/v1/requests' && req.headers.origin === origin) {
        if (req.method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods','POST');
          res.setHeader('Access-Control-Allow-Headers','content-type');
          return reply(204);
        }
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return reply(405,{error:'invalid_request'});
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 524288) return reply(413,{error:'too_large'});
          chunks.push(chunk);
        }
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        return reply(200,await add(input));
      }
      const match = /^\/api\/v1\/(requests|references)\/(req-[a-f0-9-]+)$/.exec(req.url);
      const data = match && entries.get(match[2])?.[match[1]];
      if (req.method === 'GET' && data) return reply(200,data);
      return reply(404,{error:'not_found'});
    } catch (error) {
      if (error instanceof SyntaxError) return reply(400,{error:'invalid_json'});
      if (error instanceof ApiError) return reply(error.status,{error:error.message});
      reply(503,{error:'unavailable'});
    }
  });
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = async () => {
    const res = await fetch('http://127.0.0.1:9343/api/v1/scene', {redirect:'error',signal:AbortSignal.timeout(3000)});
    const scene = await res.json();
    return scene.sceneId === 'surface-sample' && !scene.paintRequests;
  };
  if (await check()) {
    const server = createAdapter(9343).listen(9344,'127.0.0.1');
    const timer = setInterval(async () => {
      if (!(await check().catch(()=>false))) {
        clearInterval(timer);
        server.close();
      }
    }, 15000);
  }
}
