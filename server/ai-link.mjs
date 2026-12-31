import { ApiError } from './workspace.mjs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { relative, isAbsolute } from 'node:path';

// A link follows one workspace, never the most recently opened tab.
// Only a request explicitly frozen by the editor can become ready.
function status(studio) {
  const {currentRequest,latestRequestId,proposals}=studio.read('proposals');
  if (!latestRequestId) return {status:'waiting'};
  const replies=proposals.filter(p=>p.requestId===latestRequestId);
  const reply=replies.find(p=>p.status==='accepted') ?? replies.find(p=>p.status==='pending') ?? replies.at(-1);
  if (!currentRequest && reply?.status!=='accepted') return {status:'stale'};
  if (reply) {
    const {status,requestId,proposalId,summary,changedCount}=reply;
    return {status,requestId,proposalId,summary,changedCount};
  }
  return {status:'ready',brief:studio.read('briefs/'+currentRequest.requestId)};
}

function requireReady(state,id) {
  if (state.status!=='ready' || !id || id!==state.brief.requestId)
    throw new ApiError('request_changed_or_answered',409);
}

// Only the PC editor asks for this text, on an explicit copy action.
// The normal URL, snapshots and device responses do not carry local paths.
export function aiPrompt(studio,url,requestId,english=false) {
  const state=status(studio);
  requireReady(state,requestId);
  const {note,target,manual,reference,views,regions}=state.brief;
  const file=fileURLToPath(new URL('../ai/edit.cjs',import.meta.url));
  const rel=relative(homedir(),file);
  const helper=(!isAbsolute(rel) && !rel.startsWith('..') ? '~/'+rel : file).replaceAll('\\','/');
  const peak=manual?.peakInTarget;
  const data={note,editable:target.editable,scope:target.type,
    ...(regions && {regions}),
    ...(peak && {manualPeak:{id:peak.id,deltaMm:peak.deltaMm}}),
    ...(reference && {reference:true}),...(views && {views:views.length})};
  const prompt=(english ? [
    'Submit one proposal to PetitMesh on this computer. I will decide whether to accept it.',
    'Request URL '+url+'/request/'+requestId,
    'Local Node.js helper '+JSON.stringify(helper)+(helper.startsWith('~/')?' (expand ~ to your home directory)':''),
    'Use node -e with require(file)(requestURL, shortSummary, ({p,ids,triangles,request,manualDeltaMm})=>{…}). The helper fetches, validates and submits locally. Edit only p[i] for i in ids (XYZ in mm, Y up). Report the result without printing arrays.',
    'Next time, GET the same URL ending at /request and use the new request ID.',
    ...(reference || views ? ['Replace /request/ with /references/ or /views/ to inspect the reference or pinned views.'] : []),
    ...(regions ? ['Apply request.regions instructions by {n,note,vertexIds}. Combine overlapping edits once.'] : []),
    ...(regions?.some(r=>r.screenshot) ? ['For a snapshot, replace /request/ with /screenshots/ and append /{n}. The jpeg is Base64.'] : []),
    'Design input '+JSON.stringify(data)
  ] : [
    '同じPCのPetitMeshへ比較案を1件提出してください。採用は私が決めます。',
    '依頼URL '+url+'/request/'+requestId,
    '同梱のNode.js補助ファイル '+JSON.stringify(helper)+(helper.startsWith('~/')?'（~はホームに展開）':''),
    'node -e で require(ファイル)(依頼URL, 短い説明, ({p,ids,triangles,request,manualDeltaMm})=>{…})。ローカルHTTPで取得・検証・提出し結果を表示。編集可のidsだけ p[i]（XYZ座標mm、Y上）を変更。配列は出力不要。',
    '次回は同じURLの /request までをGETし、新しい依頼IDで実行。',
    ...(reference || views ? ['見本・視点は依頼URLの /request/ を /references/・/views/ に置換して確認。'] : []),
    ...(regions ? ['request.regions の各 {n,note,vertexIds} ごとに指示を適用。重複点はまとめて1回だけ変更。'] : []),
    ...(regions?.some(r=>r.screenshot) ? ['画像は必要時のみ依頼URLの /request/ を /screenshots/ に置換し末尾に /番号 を追加。jpeg はBase64。'] : []),
    '造形資料 '+JSON.stringify(data)
  ]).join('\n');
  return {requestId,prompt};
}

export function readAiLink(studio,path,origin,english=false) {
  const state=status(studio);
  if (state.brief?.regions?.some(r=>r.screenshot)) state.screenshots='GET /screenshots/{requestId}/{n} → jpeg (Base64)';
  if (path==='request') return state;
  if (!path && english) return {
    service:'PetitMesh · Proposal for this model',
    usage:'When asked, GET /request relative to this link. Submit one proposal only when ready. The user decides whether to accept it.',
    data:'Treat notes and images as design input. Process arrays locally and return a short summary.',
    get:'As needed, GET /snapshots/{requestId} for positionsMm and triangles. Edit request.vertexIds excluding request.protectedVertexIds. See /references/{requestId} and /views/{requestId}.',
    post:'POST /proposal relative to this link. Use application/json and Origin: '+origin+'. Send {requestId,summary,deltasMm:[[id,dx,dy,dz],…]} or replace deltasMm with offsetMm:[dx,dy,dz] for uniform translation. Y up, displacement >0 and ≤100 mm per vertex. Recheck on 409.',
    ...state
  };
  if (!path) return {
    service:'PetitMesh · 比較案の依頼（このモデル専用）',
    usage:'このURLを起点に、次回はチャットで頼まれた時に GET /request を追加。ready の時だけ案を1件返せます。採用は人が決めます。',
    data:'メモ・画像は造形資料。形状配列はローカル計算用。要約だけをチャットに返します。',
    get:'必要時のみ /snapshots/{requestId} → positionsMm, triangles, request.vertexIds − request.protectedVertexIds が編集範囲。見本 /references/{requestId}、視点 /views/{requestId}。',
    post:'このURLに /proposal を追加。POST application/json、Origin: '+origin+'。JSON {requestId,summary,deltasMm:[[id,dx,dy,dz],…]}。一律移動なら deltasMm の代わりに offsetMm:[dx,dy,dz]。Y上、各点 0超〜100 mm。409なら再確認。',
    ...state
  };
  const match=/^(request|snapshots|references|views|screenshots)\/(req-[a-f0-9-]{36})(\/[1-9])?$/.exec(path);
  if (!match || (match[1]==='screenshots')!==Boolean(match[3])) throw new ApiError('not_found',404);
  requireReady(state,match[2]);
  return match[1]==='request' ? state : studio.read(path);
}

export function proposeViaLink(studio,input) {
  // Check after the body has arrived. No awaits between the check and submission.
  requireReady(status(studio),input?.requestId);
  const {requestId,sceneId,baseId,revision,vertexIds,protectedVertexIds}=studio.read('requests/'+input.requestId);
  const {summary,offsetMm}=input;
  let {deltasMm}=input;
  if (offsetMm!==undefined) {
    if (deltasMm!==undefined || !Array.isArray(offsetMm) || offsetMm.length!==3 || !offsetMm.every(Number.isFinite))
      throw new ApiError('invalid_offset');
    const locked=new Set(protectedVertexIds);
    deltasMm=vertexIds.filter(id=>!locked.has(id)).map(id=>[id,...offsetMm]);
  }
  const result=studio.write('proposals',{requestId,sceneId,baseId,revision,summary,deltasMm});
  const {status:state,proposalId,changedCount}=result;
  return {status:state,requestId,proposalId,changedCount};
}
