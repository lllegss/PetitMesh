import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile,readdir,rename} from 'node:fs/promises';
import {ApiError} from './workspace.mjs';

const validId = /^studio-[0-9a-f-]{36}$/;
const read = async url => JSON.parse(await readFile(url,'utf8'));

export function projectStore(studio, root = new URL('../projects/',import.meta.url), original) {
  async function list() {
    await mkdir(root,{recursive:true});
    const projects = [];
    for (const entry of await readdir(root,{withFileTypes:true})) {
      if (!entry.isDirectory() || !validId.test(entry.name)) continue;
      try {
        const info = await read(new URL(entry.name+'/info.json',root));
        if (info.id === entry.name) projects.push(info);
      } catch { /* Incomplete saves are never offered. */ }
    }
    return {projects:projects.sort((a,b)=>b.savedAt-a.savedAt)};
  }
  async function load(id) {
    if (typeof id!=='string' || !validId.test(id)) throw new ApiError('not_found',404);
    try {
      const project = await read(new URL(id+'/project.json',root));
      if (project.info.id !== id || project.info.format !== 1) throw new Error();
      return project;
    } catch { throw new ApiError('bad_project'); }
  }
  async function save(input) {
    const model=studio.savedState();
    const {sceneId,baseId,revision}=model;
    if (input?.revision!==revision || input.sceneId!==sceneId || input.baseId!==baseId) throw new ApiError('stale_scene',409);
    const {title,session} = input;
    if (typeof title!=='string'||!title.trim()||title.length>80||!Array.isArray(session?.images)
      ||!Array.isArray(session?.overlay?.views)) throw new ApiError('bad_project');
    const id='studio-'+randomUUID();
    const info={id,title:title.trim(),savedAt:Date.now(),baseId,revision,format:1,modelName:original?.name,
      images:session.images.length,views:session.overlay.views.length};
    const dir=new URL(id+'/',root);
    await mkdir(dir,{recursive:true});
    for (const [file,data] of [['project',{info,model,session,original}],['info',info]]) {
      const temp=new URL(file+'.tmp',dir);
      await writeFile(temp,JSON.stringify(data),{flag:'wx',flush:true});
      await rename(temp,new URL(file+'.json',dir));
    }
    return info;
  }
  return {list,load,save};
}
