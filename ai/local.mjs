// Use from a local script. Only log derived numbers or the proposal receipt.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli=fileURLToPath(new URL('./cli.mjs',import.meta.url));
export function readEdit(ref) {
  if (typeof ref!=='string' || !ref.startsWith('mesh-studio:v1:')) throw new Error('依頼の識別子が必要です。');
  function run(command,input) {
    return JSON.parse(execFileSync(process.execPath,[cli,command,ref],{
      windowsHide:true,encoding:'utf8',maxBuffer:128*1024*1024,
      input:input && JSON.stringify(input)
    }));
  }
  const {request,positionsMm,basePositionsMm,triangles,manualSince,manualBasePositionsMm}=run('get_snapshot');
  const {sceneId,baseId,revision,requestId,vertexIds,protectedVertexIds}=request;
  const locked=new Set(protectedVertexIds);
  const editable=vertexIds.filter(i=>!locked.has(i));
  const before=manualBasePositionsMm ?? basePositionsMm;
  function manualDeltaMm(i) {
    if (!manualSince) return null;
    return positionsMm[i].map((v,axis)=>v-before[i][axis]);
  }
  function propose(deltasMm,summary) {
    return run('submit_proposal',{sceneId,baseId,revision,requestId,deltasMm,summary});
  }
  return {request,positionsMm,basePositionsMm,triangles,editable,manualSince,manualDeltaMm,propose};
}
