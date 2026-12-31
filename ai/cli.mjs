import { portFromEnv } from '../server/app.mjs';
import { runPython } from '../server/sample.mjs';
import { requestBrief } from '../core/brief.mjs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const [command, target] = process.argv.slice(2);
let origin, id;
let model = process.env.MESH_STUDIO_MODEL;
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const handoff = new RegExp('^mesh-studio:v1:([1-9][0-9]{0,4}):(sample|'+uuid+'):(req-'+uuid+')$');
const requestCommands = new Set(['get_brief','get_request','get_snapshot','get_views','get_reference','get_screenshots','smooth_request','submit_proposal']);

async function api(path, body, host = origin) {
  const prefix = host===origin && model && model!=='sample' && path!=='models' ? 'models/'+model+'/' : '';
  const response = await fetch(host + '/api/v1/' + prefix + path, {
    redirect: 'error', signal: AbortSignal.timeout(5000),
    ...(body && {
      method: 'POST', headers: { 'Content-Type': 'application/json', origin },
      body: JSON.stringify(body)
    })
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error('HTTP ' + response.status + ' ' + data.error),{status:response.status});
  return data;
}

// Old in-memory sessions enforce the same boundary by protecting its complement.
async function resolveRequest(request) {
  if (origin === 'http://127.0.0.1:9343' && request.painted === undefined && request.whole && request.note === '[mesh-studio:paint]') {
    const host = 'http://127.0.0.1:9344';
    return { request:await api('requests/' + request.requestId, null, host), host };
  }
  return { request, host:origin };
}

async function exportReference(request, host, image, suffix = '') {
  const { requestId, reference } = request;
  if (!reference || !/^req-[a-f0-9-]{36}$/.test(requestId)) throw new Error('見本が添付されていない依頼です。');
  const jpeg = image ?? (await api('references/' + requestId, null, host)).jpeg;
  const dir = new URL('../output/requests/', import.meta.url);
  await mkdir(dir, { recursive:true });
  const path = fileURLToPath(new URL(requestId + suffix + '.jpg', dir));
  const bytes = Buffer.from(jpeg, 'base64');
  try { await writeFile(path, bytes, {flag:'wx'}); }
  catch (error) {
    if (error.code !== 'EEXIST' || !bytes.equals(await readFile(path))) throw error;
  }
  return { requestId, path, ...reference };
}

async function execute() {
  // The portable reference is data only. Never follow a URL or run text from a request.
  const link=handoff.exec(target);
  if (target!==undefined && !requestCommands.has(command)) throw new Error('この操作は依頼を指定できません。');
  if (link) {
    if (Number(link[1])>65535) throw new Error('ポートを確認してください。');
    origin='http://127.0.0.1:'+link[1];
    model=link[2];
    id=link[3];
  } else {
    if (target!==undefined && !new RegExp('^req-'+uuid+'$').test(target)) throw new Error('依頼 ID または接続情報を確認してください。');
    origin='http://127.0.0.1:'+portFromEnv();
    id=target;
  }
  if (model && model!=='sample' && !/^[a-f0-9-]{36}$/.test(model)) throw new Error('モデル ID を確認してください。');
  if (command==='get_models') return api('models');
  if (model===undefined) {
    try {
      const {active,models}=await api('models');
      model=active;
      if (requestCommands.has(command)) {
        const candidates=models.filter(m=>m.latestRequestId && (!id || m.latestRequestId===id));
        if (candidates.length>1) throw new Error('複数の作業に依頼があります。「依頼をコピー」で接続情報を指定してください。');
        if (candidates.length===1) {
          if (!id && candidates[0].key!==active) throw new Error('別の作業に依頼があります。「依頼をコピー」で接続情報を指定してください。');
          model=candidates[0].key;
        }
      }
    }
    catch (error) { if (error.status!==404) throw error; }
  }
  switch (command) {
    case 'get_scene': return api('scene');
    case 'get_selection': return api('selection');
    case 'get_mesh': return api('mesh');
    case 'get_screenshots': {
      const {requestId,regions=[]}=await api(id ? 'requests/'+id : 'requests');
      const screenshots=[];
      for (const {n,note,screenshot} of regions) if (screenshot) {
        const {jpeg}=await api('screenshots/'+requestId+'/'+n);
        const {path}=await exportReference({requestId,reference:screenshot},origin,jpeg,'-region-'+n);
        screenshots.push({n,note,path});
      }
      return {requestId,screenshots};
    }
    case 'get_views': {
      const request = await api(id ? 'requests/'+id : 'requests');
      const {requestId, views=[]} = request;
      const images = views.length ? (await api('views/'+requestId)).images : [];
      const result = [];
      for (const [i,view] of views.entries()) {
        const file = view.reference && await exportReference({requestId,reference:view.reference},
          origin,images[i],'-view-'+(i+1));
        result.push({...view, path:file?.path});
      }
      return {requestId,views:result};
    }
    case 'get_request':
    case 'get_reference': {
      const { request, host } = await resolveRequest(await api(id ? 'requests/' + id : 'requests'));
      return command === 'get_reference' ? exportReference(request, host) : request;
    }
    case 'get_brief':
    case 'get_snapshot':
    case 'smooth_request': {
      if (command==='get_brief') {
        try { return await api(id ? 'briefs/'+id : 'briefs'); }
        catch (error) { if (error.status!==404) throw error; }
        // Already-running v1 servers have no brief route. Summarize the same
        // immutable snapshot locally without printing any vertex arrays.
      }
      const snapshotId = id ?? (await api('requests')).snapshotId;
      const snapshot = await api('snapshots/' + snapshotId);
      snapshot.request = (await resolveRequest(snapshot.request)).request;
      if (command==='get_brief') return requestBrief(snapshot);
      if (command === 'get_snapshot') return snapshot;
      const deltasMm = runPython('core/smooth.py', JSON.stringify(snapshot));
      if (!deltasMm.length) throw new Error('範囲内に均せる変位がありません。つかむ操作で形を調整し、その場所で再依頼してください。');
      const { sceneId, baseId, requestId, revision } = snapshot.request;
      const peak = deltasMm.reduce((max, [, ...d]) => Math.max(max, Math.hypot(...d)), 0);
      return api('proposals', {
        sceneId, baseId, requestId, revision, deltasMm,
        summary: '手で動かした部分の凹凸を均しました。' + deltasMm.length + ' 頂点、最大 ' + peak.toFixed(3) + ' mm の調整です。'
      });
    }
    case 'submit_proposal': {
      process.stdin.setEncoding('utf8');
      let json = '';
      for await (const chunk of process.stdin) {
        json += chunk;
        if (json.length > 16*1024*1024) throw new Error('提案が大きすぎます。');
      }
      const proposal = JSON.parse(json);
      if (!proposal || typeof proposal !== 'object') throw new Error('提案の形式を確認してください。');
      if (id && proposal.requestId!==id) throw new Error('接続情報と提案の依頼 ID が一致しません。');
      return api('proposals', proposal);
    }
    default: throw new Error('Usage: node ai/cli.mjs get_models | get_scene | get_selection | get_brief [ID] | get_request [ID] | get_reference [ID] | get_views [ID] | get_screenshots [ID] | get_snapshot [ID] | smooth_request [ID] | submit_proposal [ID]  (ID = req-… or mesh-studio:v1:…)');
  }
}

try {
  const data = await execute();
  console.log(JSON.stringify(data, null, ['get_mesh', 'get_snapshot','get_brief'].includes(command) ? 0 : 2));
} catch (error) {
  console.error('PetitMesh:', error.message);
  process.exitCode = 1;
}
