import { randomUUID } from 'node:crypto';
import { requestBrief } from '../core/brief.mjs';
import { beginStroke, brushNames, fitLine, flowBrushes, mirrorMap, region, smoothModes, topology } from '../core/brush.mjs';

export class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function check(ok, code, status) {
  if (!ok) throw new ApiError(code, status);
}

function vector(v, n) {
  return Array.isArray(v) && v.length === n && v.every(Number.isFinite);
}

function cameraState(c) {
  check(c?.projection === 'orthographic' && vector(c.position, 3) && vector(c.target, 3)
    && vector(c.quaternion, 4) && Number.isFinite(c.zoom) && c.zoom > 0
    && vector(c.viewport, 2) && c.viewport.every(v => v > 0)
    && vector(c.frustum, 6), 'invalid_camera');
  const { projection, position, target, quaternion, zoom, viewport, frustum } = c;
  return { projection, position, target, quaternion, zoom, viewport, frustum };
}

function match(input, ref) {
  check(input?.sceneId === ref.sceneId && input.baseId === ref.baseId
    && input.revision === ref.revision, 'stale_scene', 409);
}

function lookup(map, id) {
  const item = map.get(id);
  check(item, 'not_found', 404);
  return item;
}

const regionLimit=8;
function checkJpeg(jpeg, error) {
  check(typeof jpeg==='string' && jpeg.length<=400000 && jpeg.length%4===0 && /^\/9j\/[A-Za-z0-9+/]+=*$/.test(jpeg),error);
  const bytes=Buffer.from(jpeg,'base64');
  check(bytes.length>128 && bytes.at(-2)===255 && bytes.at(-1)===217 && bytes.toString('base64')===jpeg,error);
}

// The request contains only a description. Keep the cropped JPEG out of
// snapshots, proposal lists and normal CLI output.
function readReference(value) {
  const { name, mark, sourceSize, cropPx, jpeg } = value ?? {};
  const { n, label, note, x, y, w, h } = mark ?? {};
  const text = (s, limit) => typeof s === 'string' && s.length <= limit;
  check(text(name, 512) && text(label, 52) && text(note, 500) && Number.isSafeInteger(n) && n > 0
    && [x,y,w,h].every(v => Number.isFinite(v) && v >= 0 && v <= 1)
    && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9 && (w === 0) === (h === 0), 'invalid_reference');
  check(vector(sourceSize, 2) && sourceSize.every(v => Number.isSafeInteger(v) && v > 0)
    && vector(cropPx, 4) && cropPx.every(Number.isSafeInteger), 'invalid_reference');
  for (const axis of [0,1]) {
    const size = sourceSize[axis], from = cropPx[axis], length = cropPx[axis+2];
    const point = (axis ? y : x) * size;
    check(from >= 0 && length > 0 && from + length <= size && from <= point + 1e-6
      && point + (axis ? h : w) * size <= from + length + 1e-6, 'invalid_reference');
  }
  checkJpeg(jpeg,'invalid_reference');
  return { meta: { name, mark: { n, label, note, x, y, w, h }, sourceSize, cropPx }, jpeg };
}

function readViews(views) {
  check(Array.isArray(views) && views.length <= 6, 'invalid_views');
  return views.map(view => {
    const camera = cameraState(view?.camera);
    const { label, reference, placement } = view;
    check(typeof label === 'string' && label.length <= 600, 'invalid_views');
    if (!reference) {
      check(!placement,'invalid_views');
      return { meta:{ label,camera } };
    }
    const {anchorMm,widthMm,heightMm,rotationDeg,opacityPct} = placement ?? {};
    check(vector(anchorMm,3) && [widthMm,heightMm].every(n=>Number.isFinite(n)&&n>0)
      && Number.isFinite(rotationDeg) && Math.abs(rotationDeg)<=180
      && Number.isInteger(opacityPct) && opacityPct>=1 && opacityPct<=100,'invalid_views');
    const crop = readReference(reference);
    return { meta:{ label,camera,reference:crop.meta,
      placement:{anchorMm,widthMm,heightMm,rotationDeg,opacityPct} },jpeg:crop.jpeg };
  });
}

export function workspace({ ref, summary, mesh }, resume) {
  const graph = topology(mesh.triangles, summary.vertexCount, mesh.model);
  graph.mirror = mirrorMap(mesh.positionsMm,mesh.model);
  const requests = new Map(), proposals = new Map(), crops = new Map(), viewImages = new Map();
  const undo = [], redo = [];
  const syncId=randomUUID();
  let lastChange;
  let latest = null, vertexId = null, revision = 0;
  let points = mesh.positionsMm;
  let masks=readMasks(resume ?? {});
  const currentMask=()=>masks.slots[masks.active].ids;
  if (resume) {
    check(Number.isSafeInteger(resume.revision) && resume.revision >= 0, 'invalid_revision');
    match(resume, { ...ref, revision: resume.revision });
    check(resume.positionsMm.length === points.length && resume.positionsMm.every(p=>vector(p,3)), 'bad_mesh');
    if (resume.selection) vertex(resume.selection.vertexId);
    vertexId = resume.selection?.vertexId ?? null;
    points = resume.positionsMm;
    revision = resume.revision;
  }
  const reference = () => ({ ...ref, revision });
  // The most recent non-manual shape on this undo branch. Share the immutable
  // positions array so recording history doesn't copy the mesh.
  let manualBase={since:resume?'resume':'load',points};
  // revision orders every write. A rename changes history, but doesn't change
  // the geometry or the protection used to compute a draft or proposal.
  let editRevision=revision;
  function currentRequest() {
    const b=requests.get(latest)?.brief;
    return b && b.revision>=editRevision
      ? {requestId:b.requestId,revision:b.revision,count:b.target.editable} : null;
  }
  const selection = () => vertexId === null ? null : { vertexId, positionMm: points[vertexId] };
  const scene = () => ({
    ...summary, ...reference(), flow:true, paintRequests:true, studioV2:true, modelIO:true, selection: selection(), canUndo: undo.length > 0, canRedo: redo.length > 0,
    latestRequestId: latest, requestBrief:true, aiLink:true, aiPrompt:true, smoothModes, regionLimit
  });
  // Send only the active vertices with each stroke. Inactive sets stay on the server.
  const state = () => ({ ...scene(), editRevision, positionsMm:points, maskIds:[...currentMask()],
    activeMask:masks.active, maskList:masks.slots.map(({id,name,ids})=>({id,name,count:ids.size})) });
  // Only a client with the exact predecessor in this session can apply a
  // patch. A missed revision, a restart or a large edit gets a full state.
  function forClient(value,from) {
    if (!from || value?.positionsMm!==points || !value.maskList) return value;
    const {positionsMm,...rest}=value;
    rest.syncId=syncId;
    if (from==='base' && points===mesh.positionsMm) return {...rest,from,moved:[]};
    if (from===syncId+'.'+revision) return {...rest,from,moved:[]};
    if (!lastChange?.ids || from!==syncId+'.'+(revision-1)) return {...rest,positionsMm};
    if (lastChange.sameMask) delete rest.maskIds;
    return {...rest,from,moved:lastChange.ids.map(i=>[i,...positionsMm[i]])};
  }
  function savedState() {
    const {sceneId,baseId,revision,positionsMm,selection,maskIds,activeMask}=state();
    return {sceneId,baseId,revision,positionsMm,selection,maskIds,activeMask,
      masks:masks.slots.map(({id,name,ids},i)=>i===activeMask ? {id,name} : {id,name,ids:[...ids]})};
  }
  function maskName(name) {
    check(typeof name==='string' && name.trim() && name.length<=40 && !/[\x00-\x1f]/.test(name),'invalid_mask');
    return name.trim();
  }
  function readMasks(saved) {
    const active=saved.activeMask ?? 0;
    // The one-time resume path can supply a workspace instead of a saved project.
    // A list with multiple masks needs the complete saved vertex sets.
    const slots=saved.masks ?? saved.maskList ?? [{name:'マスク 1'}];
    check(Array.isArray(slots) && Number.isInteger(active) && active>=0 && active<slots.length,'bad_project');
    const names=new Set(), keys=new Set();
    return {active,slots:slots.map((slot,i)=>{
      const name=maskName(slot?.name);
      check(!names.has(name),'bad_project');
      names.add(name);
      const ids=i===active ? (saved.maskIds ?? []) : slot.ids;
      check(Array.isArray(ids) && ids.length<=points.length,'invalid_protection');
      ids.forEach(vertex);
      const id=slot.id ?? randomUUID();
      check(typeof id==='string' && /^[a-f0-9-]{36}$/.test(id) && !keys.has(id),'bad_project');
      keys.add(id);
      return {id,name,ids:new Set(ids)};
    })};
  }
  function vertex(id) {
    check(Number.isInteger(id) && id >= 0 && id < points.length, 'invalid_vertex');
  }
  function area(id, radius) {
    vertex(id);
    check(Number.isFinite(radius) && radius >= graph.minRadius && radius <= graph.maxRadius, 'invalid_radius');
    return region(graph, points, id, radius);
  }

  // Keep only the rows that will need replacing on undo. Dense edits and
  // restores can share the immutable full array more cheaply.
  function history(ids) {
    return {ids,rows:ids ? ids.map(i=>points[i]) : points,masks,manualBase};
  }
  function commit(next, nextMasks = masks, baseline = manualBase, affected) {
    const ids=next===points ? [] : affected && affected.size<=points.length/3 ? [...affected.keys()] : null;
    undo.push(history(ids));
    redo.length = 0;
    return advance(next,nextMasks,baseline,ids);
  }
  function advance(next,nextMasks,baseline,ids) {
    lastChange={ids,sameMask:currentMask()===nextMasks.slots[nextMasks.active].ids};
    revision++;
    if (points!==next || !lastChange.sameMask) editRevision=revision;
    points = next;
    masks = nextMasks;
    manualBase = baseline;
    return state();
  }

  function replaceMask(next,ids) {
    const {active,slots}=masks;
    const updated=slots.slice();
    updated[active]={...slots[active],ids};
    return commit(next,{active,slots:updated});
  }

  function editMasks({action,name,index}) {
    const slots=masks.slots.slice();
    let active=masks.active;
    if (action==='select') {
      check(Number.isInteger(index) && index>=0 && index<slots.length,'invalid_mask');
      if (index===active) return state();
      active=index;
    } else if (action==='create' || action==='rename') {
      name=maskName(name);
      if (action==='rename' && slots[active].name===name) return state();
      check(!slots.some(s=>s.name===name),'duplicate_mask');
      if (action==='create') {
        active=slots.length;
        slots.push({id:randomUUID(),name,ids:new Set()});
      } else slots[active]={...slots[active],name};
    } else if (action==='delete') {
      check(slots.length>1,'invalid_mask');
      slots.splice(active,1);
      active=Math.min(active,slots.length-1);
    } else throw new ApiError('invalid_mask');
    return commit(points,{active,slots});
  }

  function travel(from, to, code) {
    check(from.length, code, 409);
    const {ids,rows,masks,manualBase}=from.pop();
    to.push(history(ids));
    const next=!ids ? rows : ids.length ? points.slice() : points;
    ids?.forEach((id,k)=>{ next[id]=rows[k]; });
    return advance(next,masks,manualBase,ids);
  }

  function stroke(input) {
    const mask=currentMask();
    const { brush, centers, radiusMm, strength = 1, mirror = false, deltaMm } = input;
    check(brushNames.includes(brush) && typeof mirror === 'boolean', 'invalid_brush');
    if (input.smoothMode!==undefined) check(brush==='smooth' && smoothModes.includes(input.smoothMode),'invalid_brush');
    check(Number.isFinite(strength) && strength > 0 && strength <= 1, 'invalid_strength');
    check(Number.isFinite(radiusMm) && radiusMm >= graph.minRadius && radiusMm <= graph.maxRadius, 'invalid_radius');
    check(!mirror || graph.mirror,'mirror_unavailable');
    check(Array.isArray(centers) && centers.length > 0 && centers.length <= 512, 'invalid_stroke');
    centers.forEach(vertex);
    const splits = input.splits ?? [];
    check(Array.isArray(splits) && (!splits.length || flowBrushes.includes(brush)) &&
      splits.every((n,i)=>Number.isInteger(n) && n > (splits[i-1] ?? 0) && n < centers.length), 'invalid_stroke');
    if (brush === 'line') {
      const { deltasMm } = input;
      check(centers.length >= 2 && centers.length <= 128 && new Set(centers).size === centers.length, 'invalid_stroke');
      check(Array.isArray(deltasMm) && deltasMm.length === centers.length &&
        deltasMm.every(d=>vector(d,3) && Math.hypot(...d)<=100), 'invalid_delta');
      const result = fitLine(graph,points,mask,{centers,deltasMm,strength,mirror,radiusMm});
      vertexId = centers.at(-1);
      return result.changed ? commit(result.points,masks,manualBase,result.weights) : state();
    }
    if (brush === 'grab') {
      check(centers.length === 1 && !graph.boundary.has(centers[0]) && !mask.has(centers[0]), 'protected_vertex');
      check(vector(deltaMm,3) && Math.hypot(...deltaMm) > 0 && Math.hypot(...deltaMm) <= 100, 'invalid_delta');
    }
    const action = beginStroke(graph, mesh.positionsMm, points, mask, { brush, radiusMm, strength, mirror, smoothMode:input.smoothMode });
    let split = 0;
    centers.forEach((id,i)=>{
      if (i === splits[split]) {
        action.advance();
        split++;
      }
      action.add(id);
    });
    const next = action.preview(deltaMm);
    vertexId = centers.at(-1);
    if (!action.changed()) return state();
    return brush==='mask'||brush==='erase' ? replaceMask(next.points,next.mask) : commit(next.points,masks,manualBase,action.affected);
  }

  function createRequest(input) {
    const { radiusMm, note, intent, protectedVertexIds = [] } = input;
    const whole = input.whole === true;
    const grouped = 'regions' in input;
    const painted = grouped || 'paintedVertexIds' in input;
    const crop = 'reference' in input ? readReference(input.reference) : null;
    const views = readViews(input.views ?? []);
    const hasImages = crop || views.some(v=>v.jpeg);
    check((!(crop || views.length) || painted) && intent === (hasImages ? 'match_reference' : 'rough_shape')
      && typeof note === 'string' && note.length <= 500, 'invalid_request');
    check(Array.isArray(protectedVertexIds), 'invalid_protection');
    protectedVertexIds.forEach(vertex);
    const locked = new Set([...graph.boundary, ...currentMask(), ...protectedVertexIds]);
    const editable = target => {
      check(!whole && Array.isArray(target) && target.length && target.length <= points.length
        && new Set(target).size === target.length, 'invalid_target');
      target.forEach(vertex);
      const result=target.filter(id => !locked.has(id));
      check(result.length,'all_protected');
      return result;
    };
    let ids, regions;
    const screenshots=new Map();
    if (grouped) {
      check(!('paintedVertexIds' in input) && Array.isArray(input.regions) &&
        input.regions.length && input.regions.length<=regionLimit,'invalid_regions');
      const union=new Set();
      regions=input.regions.map((part,index)=>{
        check(typeof part?.note==='string' && part.note.length<=500,'invalid_regions');
        const n=index+1, vertexIds=editable(part.vertexIds);
        for (const id of vertexIds) union.add(id);
        const region={n,note:part.note.trim(),vertexIds};
        if ('screenshot' in part) {
          checkJpeg(part.screenshot?.jpeg,'invalid_screenshot');
          region.screenshot={camera:cameraState(part.screenshot.camera)};
          screenshots.set(n,part.screenshot.jpeg);
        }
        return region;
      });
      ids=[...union];
    } else if (painted) {
      ids=editable(input.paintedVertexIds);
    } else {
      check(whole || (vertexId !== null && input.vertexId === vertexId), 'select_point', 409);
      ids = whole ? [...points.keys()] : [...area(vertexId, radiusMm).keys()];
    }
    check(ids.some(id => !locked.has(id)), 'all_protected');
    const requestId = 'req-' + randomUUID();
    const request = {
      ...reference(), requestId, snapshotId: requestId, intent, note,
      whole, painted, selection: whole || painted ? null : { ...selection(), radiusMm }, vertexIds: ids,
      ...(regions && {regions}),
      ...(crop && { reference: crop.meta }),
      ...(views.length && { views:views.map(v=>v.meta) }),
      protectedVertexIds: [...locked], camera: cameraState(input.camera)
    };
    const brief=requestBrief({request,positionsMm:points,basePositionsMm:mesh.positionsMm},manualBase);
    requests.set(requestId,{request,positionsMm:points,manualBase,brief,screenshots});
    if (crop) crops.set(requestId, crop.jpeg);
    if (views.length) viewImages.set(requestId,views.map(v=>v.jpeg ?? null));
    latest = requestId;
    return request;
  }

  function proposedShape({ request, positionsMm }, proposal, percent = 100) {
    match(proposal, request);
    const { deltasMm } = proposal;
    check(Array.isArray(deltasMm) && deltasMm.length > 0 && deltasMm.length <= points.length, 'invalid_deltas');
    const allowed = new Set(request.vertexIds), locked = new Set(request.protectedVertexIds);
    const seen = new Set(), result = positionsMm.slice();
    for (const row of deltasMm) {
      check(vector(row, 4), 'invalid_delta');
      const [id, ...delta] = row;
      vertex(id);
      check(!seen.has(id), 'duplicate_vertex');
      seen.add(id);
      check(!locked.has(id), 'protected_vertex');
      check(allowed.has(id), 'outside_region');
      check(Math.hypot(...delta) > 0 && Math.hypot(...delta) <= 100, 'invalid_delta');
      result[id] = positionsMm[id].map((v, i) => v + delta[i] * (percent/100));
    }
    return result;
  }

  function submit(input) {
    const snapshot = lookup(requests, input?.requestId);
    proposedShape(snapshot, input);
    const { requestId, deltasMm, summary } = input;
    check(typeof summary === 'string' && summary.trim() && summary.length <= 500, 'invalid_summary');
    const proposalId = 'proposal-' + randomUUID();
    const proposal = {
      ...ref, revision: snapshot.request.revision, requestId, proposalId,
      summary, status: 'pending', changedCount: deltasMm.length
    };
    proposals.set(proposalId, { ...proposal, deltasMm });
    return proposal;
  }

  function read(path) {
    const [resource, id, ...rest] = path.split('/');
    if (resource==='screenshots' && rest.length===1 && /^[1-9]$/.test(rest[0])) {
      const n=Number(rest[0]);
      return {requestId:id,n,jpeg:lookup(lookup(requests,id).screenshots,n)};
    }
    if (rest.length) throw new ApiError('not_found', 404);
    if (resource === 'briefs') return lookup(requests,id ?? latest).brief;
    if (id) {
      if (resource === 'references') return { requestId:id, jpeg:lookup(crops,id) };
      if (resource === 'views') return { requestId:id, images:lookup(viewImages,id) };
      if (resource === 'requests') return lookup(requests, id).request;
      if (resource === 'snapshots') {
        const {request,positionsMm,manualBase:base}=lookup(requests,id);
        return {request,positionsMm,basePositionsMm:mesh.positionsMm,triangles:mesh.triangles,
          manualSince:base.since,...(base.points!==mesh.positionsMm && {manualBasePositionsMm:base.points})};
      }
      if (resource === 'proposals') {
        const proposal = lookup(proposals, id);
        const snapshot = requests.get(proposal.requestId);
        return { ...proposal, request:snapshot.request, positionsMm:snapshot.positionsMm,
          proposedPositionsMm: proposedShape(snapshot, proposal) };
      }
    } else {
      if (resource === 'mesh') return { ...mesh, ...reference(), positionsMm: points };
      if (resource === 'base') return mesh;
      if (resource === 'scene') return scene();
      if (resource === 'selection') return { ...reference(), selection: selection() };
      if (resource === 'workspace') return state();
      if (resource === 'requests') return lookup(requests, latest).request;
      if (resource === 'proposals') return {
        ...reference(), editRevision, selection:selection(), latestRequestId:latest, currentRequest:currentRequest(),
        proposals: [...proposals.values()].map(({ deltasMm, ...item }) => item)
      };
    }
    throw new ApiError('not_found', 404);
  }

  function write(path, input) {
    // An incoming proposal may target an older snapshot. Only acceptance must match live work.
    if (path === 'proposals') return submit(input);
    match(input, reference());
    switch (path) {
      case 'selection':
        if (input.vertexId !== null) vertex(input.vertexId);
        vertexId = input.vertexId;
        return { ...reference(), selection: selection() };
      case 'grab': return stroke({ ...input, brush:'grab', centers:[input.vertexId] });
      case 'stroke': return stroke(input);
      case 'masks': return editMasks(input);
      case 'clear-mask': return currentMask().size ? replaceMask(points, new Set()) : state();
      case 'undo': return travel(undo, redo, 'nothing_to_undo');
      case 'redo': return travel(redo, undo, 'nothing_to_redo');
      case 'requests': return createRequest(input);
      case 'accept':
      case 'reject': {
        const proposal = lookup(proposals, input.proposalId);
        check(proposal.status === 'pending', 'already_decided', 409);
        if (path === 'reject') {
          proposal.status = 'rejected';
          return state();
        }
        // Only proposals validated against this workspace's immutable snapshots enter the map.
        check(proposal.revision>=editRevision,'stale_scene',409);
        const percent = input.blendPercent === undefined ? 100 : input.blendPercent;
        check(Number.isInteger(percent) && percent>=1 && percent<=100,'invalid_blend');
        const next = proposedShape(lookup(requests, proposal.requestId), proposal, percent);
        proposal.status = 'accepted';
        proposal.blendPercent = percent;
        return commit(next,masks,{since:'accept',points:next});
      }
      default: throw new ApiError('not_found', 404);
    }
  }
  // Only load geometry held by the local project store, never client-supplied vertices.
  function restore(input, saved) {
    match(input,reference());
    check(saved?.baseId === ref.baseId && saved.sceneId === ref.sceneId && Array.isArray(saved.positionsMm)
      && saved.positionsMm.length === points.length && saved.positionsMm.every(p=>vector(p,3))
      && Array.isArray(saved.maskIds),'bad_project');
    const restoredMasks=readMasks(saved);
    if (saved.selection) vertex(saved.selection.vertexId);
    vertexId = saved.selection?.vertexId ?? null;
    return commit(saved.positionsMm,restoredMasks,{since:'restore',points:saved.positionsMm});
  }
  return { read, write, restore, savedState, forClient, syncId };
}
