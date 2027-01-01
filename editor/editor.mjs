import { tr, language, localize, switchLanguage } from '/i18n.mjs';
import { setupHelp } from '/help.mjs';
import { topology, region, mirrorMap } from '/brush.mjs';
import { createViewer, viewCamera } from '/viewer.mjs';

localize();
setupHelp();
const $ = id => document.getElementById(id);
const views = [...document.querySelectorAll('[data-view]')];
const tools = [...document.querySelectorAll('[data-tool]')];
const guide = {
  grab:tr('ドラッグで自由移動 ・ Shift で縦横固定'),
  inflate:tr('膨らます ・ Ctrl でへこます ・ Shift でならす'),
  deflate:tr('へこます ・ Ctrl で膨らます ・ Shift でならす'),
  smooth:tr('長押しで徐々にならす'),
  restore:tr('なぞった部分を原型に近づける'),
  mask:tr('水色の面・金色の辺を固定 ・ Shift で消す'),
  target:tr('青く塗った部分を AI に依頼 ・ Shift で消す'),
  curve:tr('面をなぞり、白い点か手描きで調整')
};
const messages = {
  too_large:tr('画像データが大きすぎます。画像の数や大きさを減らしてください。'),
  bad_project:tr('保存した作業を読み込めません。データと原型を確認してください。'),
  invalid_views:tr('添付できる固定視点は 6 件までです。視点の設定を確認してください。'),
  invalid_blend:tr('反映率は 1〜100% にしてください。'),
  protected_vertex:tr('保護された点です。マスクを消すか別の場所を選んでください。'),
  nothing_to_redo:tr('やり直せる変更はありません。'),
  stale_scene: tr('作業版が変わりました。更新した形を確認してください。'),
  all_protected: tr('選択範囲がすべて保護されています。'),
  invalid_target:tr('AI に変えてほしい部分を塗ってください。'),
  invalid_regions:tr('場所ごとの範囲と指示を確認してください。'),
  invalid_screenshot:tr('スクショを撮り直してください。'),
  invalid_mask:tr('マスクの名前や選択を確認してください。'),
  duplicate_mask:tr('同じ名前のマスクがあります。別の名前にしてください。'),
  invalid_reference:tr('見本の画像を選び直してください。'),
  invalid_model:tr('形式や頂点・面の情報を確認してください。現在の作業は変わっていません。'),
  unsupported_format:tr('OBJ・STL・GLB のいずれかを選んでください。'),
  invalid_polygon:tr('三角形に分けられない面があります。面を三角形化してから読み込んでください。'),
  invalid_scale:tr('寸法を確認できません。単位や形状を確認してください。'),
  animated_model:tr('骨・アニメーション付きのファイルです。Blenderで静止形状を書き出してください。'),
  unsupported_glb:tr('圧縮・モーフ・三角形以外を含む GLB には対応していません。'),
  model_limit:tr('48 MiB、50万頂点、100万三角形以内のモデルを選んでください。'),
  missing_model:tr('この作業は終了しました。トップ画面の「保存・復元」から開き直してください。'),
  invalid_delta: tr('移動量を小さくしてください。'),
  already_decided: tr('この案はすでに処理されました。'),
  select_point: tr('曲面上の点を選び直してください。')
};
const query = new URLSearchParams(location.search);
const modelKey = query.get('model') ?? '';
const mobile=query.has('join');
let token;
async function api(resource, data, from) {
  const prefix = modelKey ? 'models/'+modelKey+'/' : '';
  const response = await fetch('/api/v1/' + prefix + resource, {
    redirect:'error', signal:mobile ? AbortSignal.timeout(20000) : undefined,
    headers:{...(from && {'X-Mesh-From':from}),...(resource.startsWith('ai-prompt/') && {'Accept-Language':language}),...(data && {'Content-Type':'application/json'}),...(token && {Authorization:'Bearer '+token})},
    ...(data && {
      method: resource === 'selection' ? 'PUT' : 'POST',
      body: JSON.stringify(data)
    })
  });
  if (resource==='export' && response.ok) return response.blob();
  const result = await response.json();
  if (!response.ok) throw new Error(messages[result.error] ?? tr('操作に失敗しました。接続と作業版を確認してください。'));
  return result;
}

async function init() {
  if (mobile) {
    document.body.classList.add('mobile');
    const {joinDevice}=await import('/devices.mjs');
    token=await joinDevice();
  }
  const [base, initial] = await Promise.all([api('base'), api('workspace',null,'base')]);
  if (initial.from==='base') initial.positionsMm=base.positionsMm;
  if (!initial.maskIds) {
    $('failure').hidden = false;
    $('status').textContent = tr('旧版');
    $('failure').textContent = tr('このサーバーは旧版です。');
    const link = document.createElement('a');
    link.href = 'http://127.0.0.1:9343/';
    link.textContent = tr('軽量版を開く');
    $('failure').append(link);
    return;
  }
  // A running older server may already be serving the new editor files.
  const geometryModule=initial.syncId && import('/geometry.mjs');
  const graph = topology(base.triangles, base.positionsMm.length,base.model);
  $('meshCounts').textContent = $('detailCounts').textContent =
    initial.vertexCount.toLocaleString(language) + tr(' 頂点　 /　') + initial.triangleCount.toLocaleString(language) + tr(' 面　 /　mm');
  graph.mirror = mirrorMap(base.positionsMm,base.model);
  if (base.model) {
    const label = document.querySelector('header .label');
    label.textContent = label.title = base.model.name;
    document.title = base.model.name+' · PetitMesh';
    $('model').setAttribute('aria-label',base.model.name+tr(' の3D表示'));
    const slider = $('radius');
    slider.min = graph.minRadius;
    slider.max = graph.maxRadius;
    slider.step = Math.min(1,10**Math.floor(Math.log10(graph.factor)));
    slider.value = graph.factor*16;
    $('mirror').title = graph.mirror ? tr('原型の中心から X 方向に対称な頂点を編集') : tr('左右の頂点が対応しないためオフ');
  }
  let state = initial, mode = 'grab', view = 'work', busy = false, detail = null;
  const smoothDialog=$('smoothDialog'), smoothPower=$('smoothPower');
  const smoothing=smoothDialog.querySelectorAll('[name=smoothing]');
  let sculptPower=$('strength').value;
  for (const radio of smoothing) {
    radio.closest('label').hidden=!(initial.smoothModes ?? ['normal']).includes(radio.value);
    radio.onchange=render;
  }
  $('smoothLegacy').hidden=!!initial.smoothModes;
  $('smoothSettings').onclick=()=>{
    if (!viewer.isDragging()) smoothDialog.showModal();
  };
  $('smoothReset').onclick=()=>{
    smoothing[0].checked=true;
    smoothPower.value=smoothPower.defaultValue;
    render();
  };
  smoothPower.oninput=render;
  let offers = [], chosen = null, lastPoll = 0;
  const protectedForAI = new Set();
  function newRegion(ids=[],note='') {
    return {ids:new Set(ids),note,undo:[],redo:[],shot:null};
  }
  let activeRegion=newRegion(), regions=[activeRegion], visibleRegions=[], reviewIndex=-1;
  let visibleTarget=new Set(), attachment=null;
  const grouped=()=>regions.length>1 || !!activeRegion.shot || !!$('commonNote').value.trim();
  function changedRegion() {
    if (copiedTarget) $('changedNote').hidden=false;
  }
  function changedPaint() {
    if (activeRegion.shot) activeRegion.stale=true;
    changedRegion();
    render();
  }
  let mirror = false, erase = false, whole = false, hideMask = false;
  let lastMaskList, lastActiveMask=initial.activeMask;
  const maskSelect=$('maskSelect'), maskDialog=$('maskDialog'), maskName=$('maskName');
  // The initial mask has a legacy name in saved projects. Only localize its label.
  const maskLabel=name=>language==='en' && name==='マスク 1' && !state.maskList?.some(m=>m.name==='Mask 1')
    ? 'Mask 1' : name;
  const activeName=()=>state.maskList?.[state.activeMask].name;
  const maskKey=()=>state.maskList?.[state.activeMask].id ?? activeName();
  const editRevision=()=>state.editRevision ?? state.revision;
  const main = document.querySelector('main');
  const inspector=$('inspector'), tabs=[...$('inspectTabs').querySelectorAll('[data-page]')];
  function inspect(page) {
    inspector.dataset.page=page;
    for (const tab of tabs) tab.setAttribute('aria-pressed',tab.dataset.page===page);
    inspector.scrollTop=0;
  }
  for (const tab of tabs) tab.onclick=()=>inspect(tab.dataset.page);
  $('closeInspector').onclick=()=>panel(false);
  $('requestShortcut').onclick=openRequest;
  $('modelName').textContent=base.model?.name ?? tr('サンプル曲面');
  $('modelStats').textContent=$('meshCounts').textContent;
  $('modelScale').textContent=base.model ? tr('原型の寸法　')+base.model.bounds.dimensions.map(v=>Number(v.toPrecision(5))).join(' × ')+' mm' : '';
  const narrow = matchMedia('(max-width:940px)');
  function panel(open) {
    if (open && narrow.matches && !$('pinned').hidden) $('pinHide').click();
    main.classList.toggle('folded', !open);
    $('panel').setAttribute('aria-expanded',open);
  }
  panel(!narrow.matches);
  narrow.onchange = () => panel($('references').hidden && !narrow.matches);
  $('panel').onclick = () => {
    if (main.classList.contains('folded') && (mode==='target' || offers.length || copiedTarget)) inspect('ai');
    if (!$('references').hidden) {
      references.close();
      panel(true);
    } else panel(main.classList.contains('folded'));
  };
  document.addEventListener('pointerdown',e=>{
    if (narrow.matches && e.target.closest('.viewer') && !e.target.closest('#regionPins') && !main.classList.contains('folded')
      && getComputedStyle($('inspector')).position==='absolute') {
      panel(false);
      if (e.target === $('model')) e.stopPropagation();
    }
  }, true);
  const viewer = createViewer(base, graph,
    vertexId => act(async () => Object.assign(state, await write('selection', { vertexId }))),
    input => act(async () => { state = await write('stroke', input); }),
    buttons, changeTarget, (await geometryModule)?.editGeometry
  );
  const references = setupReferences(initial.baseId, main, panel, narrow, attachReference, viewer.overlay);
  for (const button of [$('pinView'),$('showPins'),$('alignImage'),$('undoPins')]) {
    button.addEventListener('click',()=>{
      if (!$('references').hidden && narrow.matches) references.close();
    },true);
  }
  const selectedViews = new WeakSet();
  const pinned = viewer.overlay.views;
  function viewChoices() {
    $('viewChoices').replaceChildren();
    pinned.forEach((v,i)=>{
      const label = document.createElement('label'), input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = selectedViews.has(v);
      input.onchange = () => {
        if (input.checked) selectedViews.add(v);
        else selectedViews.delete(v);
        buttons();
      };
      label.append(input,viewer.overlay.viewName(v,i));
      $('viewChoices').append(label);
    });
    buttons();
  }
  $('pinList').addEventListener('viewschanged',viewChoices);
  $('language').disabled=false;
  $('language').onclick=()=>{
    if (busy || viewer.isDragging()) return;
    switchLanguage(viewer.curveHistory() || state.revision || regions.some(r=>r.ids.size || r.note || r.shot)
      || attachment || draftNote || $('note').value || $('commonNote').value || !$('references').hidden
      || !$('pinned').hidden || !$('viewShelf').hidden || !!document.querySelector('.align'));
  };
  let draftRadius = Number($('radius').value), draftNote = '';
  const radius = () => draftRadius;
  const selected = () => state.selection?.vertexId;
  const weights = () => state.selection ? region(graph, state.positionsMm, selected(), radius()) : null;
  const offer = () => offers.find(item => item.proposalId === chosen);
  async function update(path,data) {
    const previous=state;
    const from=previous.syncId && previous.syncId+'.'+previous.revision;
    const result=await api(path,data,from);
    if (!result.moved) return result;
    if (!from || result.from!==from || result.syncId!==previous.syncId ||
        result.baseId!==previous.baseId || result.sceneId!==previous.sceneId ||
        (result.revision!==previous.revision+1 && !(result.revision===previous.revision && !result.moved.length)))
      return api('workspace',null,'base').then(s=>s.from==='base' ? {...s,positionsMm:base.positionsMm} : s);
    const {moved,...next}=result;
    const before=previous.positionsMm;
    next.positionsMm=moved.length ? before.slice() : before;
    next.maskIds??=previous.maskIds;
    next.patch={base:before,ids:moved.map(([id,x,y,z])=>{
      next.positionsMm[id]=[x,y,z];
      return id;
    })};
    return next;
  }
  function write(path, data) {
    const { sceneId, baseId, revision } = state;
    const input={sceneId,baseId,revision,...data};
    return update(path,input);
  }

  function editableTarget(ids,mask=new Set(state.maskIds)) {
    return new Set([...ids].filter(id => !mask.has(id) && !protectedForAI.has(id) && !graph.boundary.has(id)));
  }
  function changeTarget(next,clear=false) {
    const updated = editableTarget(next);
    const target=activeRegion.ids;
    // A mask temporarily excludes vertices from a request. Keep those vertices
    // in the local draft and its history while painting elsewhere.
    if (!clear) for (const id of target) if (!visibleTarget.has(id)) updated.add(id);
    if (updated.size !== target.size || [...updated].some(id => !target.has(id))) {
      activeRegion.undo.push(target);
      if (activeRegion.undo.length > 80) activeRegion.undo.shift();
      activeRegion.redo.length = 0;
      activeRegion.ids = updated;
      return changedPaint();
    }
    render();
  }
  function openRequest() {
    if (!$('references').hidden) references.close();
    panel(true);
    inspect('ai');
  }
  function attachReference(crop) {
    if (busy || viewer.isDragging() || viewer.curveHistory()) return;
    attachment = crop;
    mode = 'target';
    erase = false;
    openRequest();
    switchView('work');
  }
  $('eraseTarget').onclick = () => { erase = !erase; render(); };
  $('clearTarget').onclick = () => changeTarget(new Set(),true);
  $('detach').onclick = () => { attachment = null; render(); };
  $('pickReference').onclick = $('chooseTargetRef').onclick = references.open;
  $('toRequest').onclick = openRequest;
  function chooseRegion(area) {
    activeRegion=area;
    erase=false;
    render();
  }
  $('addRegion').onclick=()=>{
    if (busy || viewer.isDragging() || regions.length>=initial.regionLimit || !visibleTarget.size) return;
    const next=newRegion();
    regions.push(next);
    changedRegion();
    chooseRegion(next);
    if (narrow.matches) panel(false);
  };
  $('removeRegion').onclick=()=>{
    if (busy || viewer.isDragging() || regions.length<2) return;
    const i=regions.indexOf(activeRegion);
    regions.splice(i,1);
    changedRegion();
    chooseRegion(regions[Math.min(i,regions.length-1)]);
  };
  $('captureRegion').onclick=()=>{
    if (busy || viewer.isDragging()) return;
    try {
      activeRegion.shot=viewer.captureRegion();
      activeRegion.shotRevision=editRevision();
      activeRegion.stale=false;
      $('failure').hidden=true;
      changedRegion();
      render();
    } catch (err) {
      $('failure').textContent=err.message;
      $('failure').hidden=false;
    }
  };
  $('clearShot').onclick=()=>{
    activeRegion.shot=null;
    activeRegion.stale=false;
    changedRegion();
    render();
  };
  $('commonNote').oninput=changedRegion;
  function regionSummary(row,note,count,image) {
    row.querySelector('span').textContent=note.trim() || (count ? tr('指示なし') : tr('範囲を塗る'));
    row.querySelector('small').textContent=count+tr(' 点')+(image?tr(' ・ 画像'):'');
    row.title=note;
  }
  function regionUI(painting,request) {
    const reviewing=request?.regions;
    const show=painting && !!initial.regionLimit;
    $('regionPanel').hidden=!show && !reviewing;
    $('regionOptions').hidden=!show;
    $('regionHeader').hidden=!show;
    $('note').hidden=!!reviewing && !request.note;
    if (!show && !reviewing) return;
    const list=$('regionList');
    list.classList.toggle('review',!!reviewing);
    const scroll=list.scrollTop;
    list.replaceChildren();
    const active=show ? regions.indexOf(activeRegion) : reviewIndex;
    if (reviewing || regions.length>1) (reviewing ?? regions).forEach((r,i)=>{
      const row=document.createElement('button'), num=document.createElement('b');
      num.textContent=i+1;
      row.append(num,document.createElement('span'),document.createElement('small'));
      row.setAttribute('aria-pressed',i===active);
      regionSummary(row,r.note,reviewing?r.vertexIds.length:visibleRegions[i].size,r.shot || r.screenshot);
      row.onclick=()=>{
        if (busy || viewer.isDragging()) return;
        if (!reviewing) return chooseRegion(r);
        reviewIndex=reviewIndex===i ? -1 : i;
        render();
      };
      list.append(row);
    });
    list.scrollTop=scroll;
    const item=list.children[active];
    if (item && item.offsetTop-list.offsetTop<scroll) list.scrollTop=item.offsetTop-list.offsetTop;
    else if (item && item.offsetTop-list.offsetTop+item.offsetHeight>scroll+list.clientHeight)
      list.scrollTop=item.offsetTop-list.offsetTop+item.offsetHeight-list.clientHeight;
    if (!show) return;
    const multi=regions.length>1;
    $('regionLabel').textContent=multi ? tr('場所 ')+(active+1)+tr(' への指示') : tr('この場所への指示');
    $('removeRegion').hidden=!multi;
    $('commonNote').hidden=!multi && !$('commonNote').value;
    $('clearTarget').textContent=multi ? tr('範囲を消去') : tr('全解除');
    $('captureRegion').textContent=activeRegion.shot?tr('撮り直す'):tr('スクショを添付');
    $('regionShot').hidden=!activeRegion.shot;
    if (activeRegion.shot) {
      const src='data:image/jpeg;base64,'+activeRegion.shot.jpeg;
      if ($('shotPreview').src!==src) $('shotPreview').src=src;
    } else $('shotPreview').removeAttribute('src');
    const invalid=regions.findIndex((r,i)=>!visibleRegions[i].size || r.stale);
    const status=$('regionStatus');
    status.classList.toggle('warn',invalid>=0 && (multi || activeRegion.stale));
    status.textContent=invalid>=0 && (multi || activeRegion.stale)
      ? tr('場所 ')+(invalid+1)+(regions[invalid].stale?tr(' の形か範囲が変わりました。画像を撮り直すか外してください。'):tr(' に変更できる範囲を塗ってください。'))
      : multi?tr('番号で場所を切り替えます。青は選択中、薄青はほかの場所です。')
      : activeRegion.shot?tr('3D 表示だけを添付します。'):'';
  }
  $('overlayCrop').onclick = () => {
    const comparison = view === 'proposal' || view === 'snapshot';
    const sample = comparison ? detail.request.reference : attachment;
    const vertices = comparison ? detail.request.vertexIds : [...visibleTarget];
    const positions = comparison ? detail.positionsMm : state.positionsMm;
    const [, , w, h] = sample.cropPx;
    if (narrow.matches) panel(false);
    viewer.overlay.show({src:$('cropPreview').src, name:sample.name, w, h, annotation:sample.mark,
      points:vertices.map(id=>positions[id])});
  };

  function targetInfo(request, count) {
    const sample = request ? request.reference : attachment;
    $('selectionTitle').textContent = tr('AI 範囲　') + count + tr(' 頂点');
    const target=activeRegion.ids;
    const excluded=request ? 0 : target.size-count;
    $('targetCount').textContent = 'AI ' + count + tr(' 点');
    $('targetCount').title=excluded ? tr('保護中 ')+excluded+tr(' 点は依頼から除外されます') : tr('依頼する頂点数');
    $('targetBar').classList.toggle('excluded',excluded>0);
    $('targetHint').textContent = request ? tr('依頼時に青く塗った範囲です。')
      : excluded ? tr('塗った ')+target.size+tr(' 点のうち ')+excluded+tr(' 点は保護中です。保護を外すと範囲に戻ります。')
      : count ? tr('青い部分だけを変更できます。水色と紫は固定です。')
        : tr('モデルをなぞって、変えてほしい部分を青く塗ります。');
    $('intent').textContent = sample || request?.views?.some(v=>v.reference) ? tr('見本の形に近づける') : tr('塗った範囲');
    $('refAttachment').hidden = $('detach').hidden = !sample;
    $('pickReference').textContent = sample ? tr('見本を変更') : tr('参照画像から見本を選ぶ');
    $('targetActions').hidden = !!request;
    $('attachedViews').hidden = !request?.views?.length;
    $('attachedViews').textContent = request?.views?.map(v=>v.label).join(' ／ ') ?? '';
    $('cropHint').textContent = sample ? (request ? tr('依頼時の見本') : tr('この切り抜きと箇所のメモを依頼に添えます。')) : '';
    if (sample) {
      const m = sample.mark;
      const jpeg = request ? detail.jpeg : sample.jpeg;
      $('overlayCrop').hidden = $('cropPreview').hidden = !jpeg;
      if (jpeg) {
        const src = 'data:image/jpeg;base64,' + jpeg;
        if ($('cropPreview').src !== src) $('cropPreview').src = src;
      }
      $('cropName').textContent = sample.name + '　#' + m.n + ' ' + (m.label || (m.w ? tr('範囲') : tr('点の周辺')));
      $('cropNote').textContent = m.note;
    }
  }

  function buttons() {
    const editing = view === 'work' && !busy;
    const draft = viewer.curveHistory();
    const painting = view === 'work' && mode === 'target';
    const painted = painting || (['snapshot','proposal'].includes(view) && detail?.request.painted);
    $('undo').title = painting ? tr('AI 範囲を戻す (Ctrl+Z)') : draft ? tr('カーブの調整を戻す (Ctrl+Z)') : tr('元に戻す (Ctrl+Z)');
    $('redo').title = painting ? tr('AI 範囲をやり直す (Ctrl+Y)') : draft ? tr('カーブの調整をやり直す (Ctrl+Y)') : tr('やり直す (Ctrl+Y)');
    $('curveHint').hidden = !draft;
    $('selectionInfo').hidden = !!draft || painted;
    $('targetInfo').hidden = !painted;
    $('clear').hidden = $('lockActions').hidden = $('wholeOption').hidden = !!painted;
    $('targetBar').hidden = !painting;
    $('project').hidden = mobile || !initial.studioV2;
    $('project').disabled = busy || !!draft;
    $('modelMenu').hidden = mobile || !initial.modelIO;
    $('modelMenu').disabled = busy || !!draft;
    $('sendViews').hidden = !initial.studioV2 || !painting || !pinned.length;
    if (painting) $('intent').textContent = attachment || pinned.some(v=>v.opacity && selectedViews.has(v))
      ? tr('見本の形に近づける') : tr('塗った範囲');
    $('eraseTarget').setAttribute('aria-pressed',erase);
    $('clearTarget').disabled = !editing || !activeRegion.ids.size;
    $('addRegion').disabled=!editing || !visibleTarget.size || regions.length>=initial.regionLimit;
    $('captureRegion').disabled=!editing || !visibleTarget.size;
    $('removeRegion').disabled=$('clearShot').disabled=$('commonNote').disabled=!editing;
    $('eraseTarget').disabled = !editing;
    $('useReference').disabled = busy || !!draft;
    const item = offer();
    const stale = item && item.revision < editRevision();
    for (const {id:name} of tools) {
      $(name).disabled = busy || !!draft || (name==='curve' && !state.flow);
      $(name).setAttribute('aria-pressed', view === 'work' && mode === name);
    }
    $('undo').disabled = !editing || !(painting ? activeRegion.undo.length : draft ? draft.undo : state.canUndo);
    $('redo').disabled = !editing || !(painting ? activeRegion.redo.length : draft ? draft.redo : state.canRedo);
    $('mirror').disabled = $('radius').disabled = $('note').disabled = !editing;
    if (!graph.mirror) $('mirror').disabled = true;
    $('whole').disabled = !editing || !!draft;
    $('strength').disabled = !editing || ['mask','target'].includes(mode);
    $('smoothSettings').disabled=busy || !!draft;
    $('mirror').setAttribute('aria-pressed',mirror);
    $('unmask').setAttribute('aria-pressed',erase);
    const list=state.maskList;
    $('maskManager').hidden=!list;
    $('newLayer').disabled=$('renameMask').disabled=!editing || !!draft;
    $('deleteMask').disabled=!editing || !!draft || !(list?.length>1);
    $('requestShortcut').disabled=!!draft;
    $('aiBadge').hidden=!offers.length && !copiedTarget;
    $('aiBadge').textContent=offers.length ? String(offers.length) : tr('依頼');
    $('maskBar').hidden = painting || view !== 'work' || (mode !== 'mask' && !state.maskIds.length && !(list?.length>1));
    maskSelect.hidden=$('addMask').hidden=!list;
    maskSelect.disabled=$('addMask').disabled=!editing || !!draft;
    if (list && list!==lastMaskList) {
      lastMaskList=list;
      const actions=document.createElement('optgroup');
      actions.label=tr('選択中のマスク');
      actions.append(new Option(tr('名前を変更…'),'rename'));
      if (list.length>1) actions.append(new Option(tr('削除…'),'delete'));
      maskSelect.replaceChildren(...list.map(({name},i)=>new Option(maskLabel(name),String(i))),actions);
      maskSelect.value=String(state.activeMask);
      maskSelect.title=maskLabel(activeName())+tr(' ・ 切り替え／名前を変更／削除');
      $('maskRows').replaceChildren(...list.map(({name,count},i)=>{
        const row=document.createElement('button'), label=document.createElement('span'), total=document.createElement('small');
        row.setAttribute('aria-pressed',i===state.activeMask);
        label.textContent=maskLabel(name);
        total.textContent=count.toLocaleString(language)+tr(' 点');
        row.append(label,total);
        row.onclick=()=>selectMask(i);
        return row;
      }));
    }
    for (const row of $('maskRows').children) row.disabled=!editing || !!draft;
    $('hiddenLayer').hidden=!hideMask;
    $('hiddenLayer').textContent=hideMask?tr('非表示　')+(maskLabel(hideMask.name) ?? tr('マスク')):'';
    $('maskCount').textContent = (list?'':tr('マスク ')) + state.maskIds.length + tr(' 点');
    $('unmask').hidden = mode !== 'mask';
    $('clearMask').disabled = !editing || !!draft || !state.maskIds.length;
    const toggle=$('hideMask'), bar=$(painting?'targetBar':'maskBar');
    if (toggle.parentElement!==bar) bar.insertBefore(toggle,painting?null:$('clearMask'));
    toggle.hidden=!hideMask && !state.maskIds.length;
    toggle.disabled=!editing || !!draft;
    toggle.setAttribute('aria-pressed',!!hideMask);
    const other=hideMask && hideMask.key!==maskKey();
    toggle.title=other ? maskLabel(hideMask.name)+tr(' を再表示（保護は選択中のマスクのみ）')
      : hideMask?tr('マスク部分を再表示（保護は維持）'):tr('マスク部分を隠す');
    toggle.setAttribute('aria-label',toggle.title);
    $('hiddenMaskName').hidden=!other;
    $('hiddenMaskName').textContent=other ? maskLabel(hideMask.name)+tr(' を') : '';
    $('hideMaskLabel').textContent=(painting && !other ? tr('マスクを') : '')+(hideMask?tr('再表示'):tr('隠す'));
    $('clear').disabled = $('protect').disabled = !editing || !!draft || !state.selection;
    $('request').disabled = !editing || !!draft || (painting ? regions.some((r,i)=>r.stale || !visibleRegions[i]?.size) : !whole && !state.selection);
    $('request').textContent=painting && regions.length>1 ? regions.length+tr(' か所を AI に渡す') : tr('AI に渡す');
    $('copyRequest').disabled=busy || checkingCopy;
    $('unlock').hidden = !protectedForAI.size;
    $('unlock').disabled = !editing;
    views.forEach(button => {
      button.setAttribute('aria-pressed', button.dataset.view === view);
      button.disabled = busy || !!draft || (!item && ['snapshot','proposal'].includes(button.dataset.view));
    });
    $('empty').hidden = Boolean(item);
    $('review').hidden = !item;
    $('count').textContent = offers.length;
    $('compare').textContent = view === 'proposal' ? tr('依頼時を見る') : tr('案を見る');
    $('proposals').disabled = $('reject').disabled = $('compare').disabled = busy || !!draft;
    $('blendControl').hidden = !initial.studioV2 || view !== 'proposal';
    $('blend').disabled = busy;
    $('blendValue').value = $('blend').value+'%';
    $('accept').disabled = busy || stale || view !== 'proposal' || !$('blend').valueAsNumber;
    $('accept').title = stale ? tr('現在の版で再依頼してください') : tr('案を表示してから採用できます');
    $('conflict').hidden = !stale;
    $('summary').textContent = item?.summary ?? '';
  }

  function render() {
    if (copiedTarget && copiedRevision<editRevision()) resetCopy();
    if (lastActiveMask!==state.activeMask) {
      lastActiveMask=state.activeMask;
      erase=false;
    }
    const editing = view === 'work';
    const compare = view === 'snapshot' || view === 'proposal';
    const request = compare ? detail.request : null;
    const painting = editing && mode === 'target';
    const mask=new Set(state.maskIds);
    if (painting) {
      visibleRegions=regions.map(r=>editableTarget(r.ids,mask));
      visibleTarget=visibleRegions[regions.indexOf(activeRegion)];
    }
    for (const r of regions) if (r.shot && r.shotRevision!==editRevision()) r.stale=true;
    regionUI(painting,request);
    if (painting || request?.painted) targetInfo(request, request?.vertexIds.length ?? visibleTarget.size);
    else {
      $('selectionTitle').textContent = tr('選択範囲');
      $('intent').textContent = tr('大まかな形');
    }
    const selection = request ? request.selection : painting ? null : state.selection;
    const displayedRadius = request?.selection?.radiusMm ?? draftRadius;
    $('whole').checked = request ? request.whole : whole;
    const choice=smoothDialog.querySelector('[name=smoothing]:checked');
    const smoothName=choice.closest('label').querySelector('strong').textContent;
    const smoothLabel=smoothName+' ・ '+smoothPower.value+'%';
    $('smoothPercent').textContent=smoothPower.value+'%';
    $('smoothSettings').classList.toggle('changed',choice.value!=='normal'||smoothPower.value!==smoothPower.defaultValue);
    $('smoothSettings').title=tr('ならすの設定　')+smoothLabel;
    $('smooth').title=tr('ならす (4)　')+smoothLabel;
    $('strength').value=mode==='smooth'?smoothPower.value:sculptPower;
    $('power').textContent = $('strength').value + '%';
    $('radius').value = displayedRadius;
    const note = request?.note ?? (mode === 'target' ? activeRegion.note : draftNote);
    if ($('note').value !== note) $('note').value = note;
    $('note').placeholder = compare ? tr('メモなし') : painting && attachment
      ? tr('例　見本の輪郭に近づけて、境目はなめらかに') : tr('例　丸みを残し、縁だけなだらかに');
    const area = painting ? null : weights();
    const locked = new Set([...graph.boundary, ...state.maskIds, ...protectedForAI]);
    $('revision').textContent = tr('作業版 ') + state.revision;
    $('size').textContent = Number(displayedRadius.toPrecision(4)) + ' mm';
    $('vertex').textContent = selection?.vertexId ?? '—';
    ['x','y','z'].forEach((axis,i) => {
      $(axis).textContent = selection ? selection.positionMm[i].toFixed(4) + ' mm' : '—';
    });
    $('hint').textContent = compare ? (request.whole ? tr('曲面全体') : tr('依頼時の選択範囲')) + ' ・ ' + request.vertexIds.length + tr(' 頂点')
      : !editing ? tr('作業中の選択点を表示しています。')
      : area ? tr('選択 ') + area.size + tr(' 頂点　・　半径 ')+displayedRadius+' mm' : tr('モデルに触れると範囲を選べます。');
    const extra = (request?.protectedVertexIds.length ?? locked.size) - graph.boundary.size;
    $('locked').textContent = graph.boundary.size ? tr('外周を固定') + (extra ? ' ＋ ' + extra + tr(' 点') : '') : tr('固定 ')+extra+tr(' 点');
    $('guide').textContent = !state.flow ? tr('旧版 ・ 長押しとカーブは更新版で利用できます') : !editing ? tr('比較中 ・ 左ドラッグで回転')
      : mode === 'mask' && erase ? tr('なぞって保護を消す ・ Shift で塗る')
      : painting && erase ? tr('青い範囲を消す ・ Shift で塗る')
      : mode==='smooth' ? tr('ならす ・ ')+smoothLabel : guide[mode];
    if (mobile || matchMedia('(pointer:coarse)').matches) {
      $('guide').textContent=(!editing ? tr('1 本指で回転') : tr('背景で回転'))+tr('　2 本指で移動・拡縮 → 1 本残して回転');
    }
    const labels = { work: tr('作業中'), base: tr('原型'), snapshot: tr('依頼時'), proposal: tr('AI 案') };
    $('viewLabel').textContent = labels[view] + (compare ? tr('（版 ') + detail.revision + tr('）') : '');
    $('toolName').textContent=editing ? $(mode).textContent.trim() : labels[view];
    $('toolHelp').textContent=!editing ? tr('作業中に戻ると編集できます。')
      : mode==='smooth' ? smoothName+tr(' ・ 設定ボタンでならし方と強さを変更できます。')
      : mode==='inflate'||mode==='deflate' ? guide[mode]+tr('（')+smoothLabel+tr('）')
      : mode==='curve' ? tr('面をなぞってから、白い点を動かすか、仕上がりの線を描きます。')
      : mode==='mask' ? tr('固定したい部分を塗ります。水色の面と金色のワイヤーが目印です。')
      : mode==='target' ? tr('変えたい部分を青く塗り、AI パネルで見本と指示を添えます。')
      : guide[mode].split(/ [・·] /)[0]+(language==='en'?'.':'。');
    $('toolSize').textContent=editing ? $('size').textContent+($('strength').disabled?'':'　'+$('strength').value+'%') : '';
    let points = { work: state.positionsMm, base: base.positionsMm,
      snapshot: detail?.positionsMm, proposal: detail?.proposedPositionsMm }[view];
    if (view==='proposal' && $('blend').valueAsNumber!==100) {
      const t = $('blend').valueAsNumber/100;
      points = detail.positionsMm.slice();
      for (const [id,...delta] of detail.deltasMm)
        points[id] = points[id].map((v,i)=>v+delta[i]*t);
    }
    // Keep an opening on this screen while painting a different mask behind it.
    if (hideMask) {
      if (hideMask.key===maskKey()) hideMask=mask.size ? {key:maskKey(),name:activeName(),ids:mask} : false;
      else {
        const hidden=state.maskList?.find(m=>(m.id ?? m.name)===hideMask.key);
        if (hidden?.count) hideMask.name=hidden.name;
        else hideMask=false;
      }
    }
    const review=request?.regions?.[reviewIndex];
    const otherRegions=new Set();
    if (painting) for (const ids of visibleRegions) if (ids!==visibleTarget)
      for (const id of ids) otherRegions.add(id);
    if (painting && otherRegions.size && !$('regionStatus').classList.contains('warn')) {
      let overlap=0;
      for (const id of visibleTarget) if (otherRegions.has(id)) overlap++;
      if (overlap) $('regionStatus').textContent=tr('ほかの場所と ')+overlap+tr(' 点が重なります。重なった点もまとめて依頼します。');
    }
    viewer.show({
      onRegion:i=>{
        if (busy || viewer.isDragging()) return;
        if (painting) chooseRegion(regions[i]);
        else { reviewIndex=i; render(); }
        openRequest();
        $('regionPanel').scrollIntoView({block:'nearest'});
      },
      regions:painting ? visibleRegions : review ? request.regions.map(r=>new Set(r.vertexIds)) : null,
      regionIndex:painting ? regions.indexOf(activeRegion) : reviewIndex,
      otherRegions, reviewTarget:review ? new Set(review.vertexIds) : null,
      hideMask:editing && hideMask?.ids,
      reference:view==='proposal' ? detail.positionsMm : base.positionsMm,
      target: painting ? visibleTarget : null, editRevision:editRevision(),
      points, patch:editing && state.patch, weights: editing ? area : null, locked: editing ? locked : null,
      selected: editing ? selected() : null, radius: radius(), editable: editing && !busy,
      smoothMode:choice.value, smoothStrength:smoothPower.valueAsNumber/100,
      mode, mirror, erase, revision:state.revision, advanced: !!state.flow, aiLocks: protectedForAI, strength: Number($('strength').value)/100, mask
    });
    buttons();
  }

  async function act(fn) {
    if (busy || viewer.isDragging()) return;
    lastPoll++;
    busy = true;
    viewer.suspend();
    buttons();
    $('failure').hidden = true;
    try {
      await fn();
    } catch (error) {
      $('failure').hidden = false;
      $('failure').textContent = error.message;
      try { state = await update('workspace'); } catch { connection(false); }
    } finally {
      busy = false;
      render();
    }
  }

  function connection(ok) {
    const text=ok ? (mobile ? tr('PC 接続中') : tr('起動中')+' '+location.port) : tr('再接続中');
    if ($('status').textContent!==text) $('status').textContent=text;
    if (!mobile) $('status').title=text+'  '+location.origin;
    $('status').classList.toggle('online', ok);
    if (mobile) {
      $('status').title=$('status').textContent;
      if (!ok) {
        $('failure').hidden=false;
        $('failure').dataset.disconnect='true';
        $('failure').textContent=tr('PC と接続できません。Wi-Fi を確認し、共有終了後は新しい QR を読み取ってください。');
      } else if ($('failure').dataset.disconnect) {
        delete $('failure').dataset.disconnect;
        $('failure').hidden=true;
      }
    }
  }

  // Poll metadata only. A new proposal must never interrupt a stroke or change the view.
  function updateOffers(list) {
    if (copiedTarget && !$('aiQuick').hidden && list.some(p=>p.requestId===copiedTarget)) showQuick(false);
    const next = list.filter(p => p.status === 'pending');
    if (next.length === offers.length && next.every((p,i) => p.proposalId === offers[i].proposalId)) return;
    const arrived = next.some(p => !offers.some(old => old.proposalId === p.proposalId));
    offers = next;
    if (!offer()) {
      chosen = offers.at(-1)?.proposalId ?? null;
      detail = null;
      if (view === 'proposal' || view === 'snapshot') { view = 'work'; render(); }
    }
    $('proposals').replaceChildren(...offers.map((item,i) =>
      new Option(tr('案 ') + (i+1) + tr('　版 ') + item.revision + '　/　' + item.requestId.slice(0, 12), item.proposalId)));
    $('proposals').value = chosen ?? '';
    $('arrival').textContent = arrived ? tr('新着あり') : '';
    $('dot').hidden = !offers.length;
    buttons();
  }
  let legacyRequestInfo;
  async function statusUpdate() {
    const data=await api('proposals',null,state.syncId && state.syncId+'.'+state.revision);
    if ('currentRequest' in data) return data;
    // Previous servers did not distinguish a historical request from a live one.
    if (!mobile && initial.modelIO && !('latestRequestId' in data))
      data.latestRequestId=(await api('scene')).latestRequestId;
    if (data.latestRequestId && !mobile) {
      // Request IDs refer to immutable snapshots. Avoid polling the full vertex list.
      if (legacyRequestInfo?.requestId!==data.latestRequestId) {
        const r=await api('requests/'+data.latestRequestId);
        legacyRequestInfo={requestId:r.requestId,revision:r.revision,count:r.vertexIds.length};
      }
      if (legacyRequestInfo.revision===data.revision) data.currentRequest=legacyRequestInfo;
    }
    return data;
  }
  let polling=false;
  async function poll() {
    if (polling) return;
    polling=true;
    const seq = ++lastPoll;
    try {
      const data = await statusUpdate();
      if (seq !== lastPoll) return;
      if (!busy && !viewer.isDragging() && (data.revision !== state.revision || (data.syncId && data.syncId!==state.syncId))) {
        const current = await update('workspace');
        if (busy || viewer.isDragging() || seq !== lastPoll) return;
        if (current.revision!==data.revision) return;
        state = current;
        render();
      } else if (!busy && !viewer.isDragging() && 'selection' in data && data.selection?.vertexId!==selected()) {
        state.selection=data.selection;
        render();
      }
      const r=data.currentRequest;
      if (!busy && data.revision===state.revision && r && r.requestId!==copiedTarget)
        notice(r.requestId,r.revision,tr('（')+r.count+tr(' 頂点）'));
      if (!busy) updateOffers(data.proposals);
      connection(true);
    } catch { connection(false); }
    finally { polling=false; }
  }

  function switchView(next) {
    return act(async () => {
      if (['snapshot','proposal'].includes(next)) {
        if (detail?.proposalId !== chosen) {
          const data = await api('proposals/' + chosen);
          if (data.request.reference) data.jpeg = (await api('references/' + data.requestId)).jpeg;
          detail = data;
          reviewIndex=-1;
          $('blend').value = 100;
        }
        $('arrival').textContent = '';
      }
      view = next;
      if (next==='snapshot'||next==='proposal') inspect('ai');
    });
  }
  for (const {id:name} of tools) {
    $(name).onclick = () => {
      if (viewer.isDragging()) return;
      mode = name;
      erase = false;
      if (mode==='target') inspect('ai');
      else if (mode==='curve'||mode==='mask') inspect('edit');
      switchView('work');
    };
  }
  views.forEach(button => { button.onclick = () => switchView(button.dataset.view); });
  $('radius').oninput = () => { draftRadius = Number($('radius').value); render(); };
  $('mirror').onclick = () => { mirror = !mirror; render(); };
  $('unmask').onclick = () => { erase = !erase; if (erase && hideMask?.key===maskKey()) hideMask=false; render(); };
  $('hideMask').onclick = () => {
    if (viewer.isDragging()) return;
    hideMask=hideMask ? false : {key:maskKey(),name:activeName(),ids:new Set(state.maskIds)};
    if (hideMask && mode==='mask') erase=false;
    render();
  };
  $('resetLook').addEventListener('click',()=>{
    if (hideMask) { hideMask=false; render(); }
  });
  $('clearMask').onclick = () => act(async () => { state = await write('clear-mask'); });
  function maskAction(action) {
    if (busy || viewer.isDragging()) return;
    const {maskList,revision}=state;
    const current=activeName(), deleting=action==='delete', creating=action==='create';
    $('maskHeading').textContent=creating?tr('新しいマスク'):deleting?tr('マスクを削除'):tr('名前を変更');
    $('maskInfo').textContent=deleting ? tr('「')+maskLabel(current)+tr('」を削除します。形状は変わりません。')
      : creating ? tr('空のマスクに切り替えます。保護が効くのは選択中のマスクだけです。')
      : tr('マスク名を入力してください。');
    $('maskConfirm').textContent=creating?tr('作成'):deleting?tr('削除'):tr('変更');
    let n=maskList.length+1;
    while (maskList.some(m=>maskLabel(m.name)===tr('マスク ')+n)) n++;
    maskName.value=creating?tr('マスク ')+n:maskLabel(current);
    maskName.hidden=maskName.disabled=deleting;
    maskName.setCustomValidity('');
    maskName.oninput=()=>maskName.setCustomValidity('');
    $('maskForm').onsubmit=e=>{
      e.preventDefault();
      const typed=maskName.value.trim();
      const name=!creating && typed===maskLabel(current) ? current : typed;
      if (!deleting) {
        if (!name) maskName.setCustomValidity(tr('名前を入力してください。'));
        else if ((creating || current!==name) && maskList.some(m=>maskLabel(m.name)===name || m.name===name))
          maskName.setCustomValidity(messages.duplicate_mask);
        if (!maskName.reportValidity()) return;
      }
      maskDialog.close();
      act(async()=>{
        if (revision!==state.revision) throw new Error(messages.stale_scene);
        state=await write('masks',{action,name});
        if (creating) { mode='mask'; inspect('edit'); }
      });
    };
    maskDialog.showModal();
    if (!deleting) { maskName.focus(); maskName.select(); }
  }
  $('newLayer').onclick=$('addMask').onclick=()=>maskAction('create');
  $('renameMask').onclick=()=>maskAction('rename');
  $('deleteMask').onclick=()=>maskAction('delete');
  $('maskCancel').onclick=()=>maskDialog.close();
  function selectMask(index) {
    if (index===state.activeMask) return;
    act(async()=>{ state=await write('masks',{action:'select',index}); });
  }
  maskSelect.onchange=()=>{
    const value=maskSelect.value;
    maskSelect.value=String(state.activeMask);
    if (value==='rename' || value==='delete') return maskAction(value);
    selectMask(Number(value));
  };
  $('strength').oninput = () => {
    if (mode==='smooth') smoothPower.value=$('strength').value;
    else sculptPower=$('strength').value;
    render();
  };
  $('blend').oninput = render;
  for (const [id, output, step] of [['radius','size',Number($('radius').step)||1],['strength','power',5],['smoothPower','smoothPercent',5]]) {
    const input = $(id);
    const hint = tr('ホイールで調整') + (id!=='radius' ? tr(' ・ Shift で 1% ずつ') : ' ・ '+step+tr(' mm ずつ'));
    for (const part of [input.labels[0], input, $(output)]) {
      part.title = hint;
      part.addEventListener('wheel', e => {
        if (e.ctrlKey || e.metaKey || !e.deltaY || input.disabled || viewer.isDragging()) return;
        e.preventDefault();
        const before = input.value;
        input.valueAsNumber -= Math.sign(e.deltaY) * (e.shiftKey && id!=='radius' ? 1 : step);
        if (before !== input.value) input.dispatchEvent(new Event('input', {bubbles:true}));
      }, {passive:false});
    }
  }
  $('whole').onchange = () => { whole = $('whole').checked; buttons(); };
  $('note').oninput = () => {
    if (mode === 'target') {
      activeRegion.note=$('note').value;
      const row=$('regionList').children[regions.indexOf(activeRegion)];
      if (row) regionSummary(row,activeRegion.note,visibleTarget.size,activeRegion.shot);
    }
    else draftNote = $('note').value;
    if (copiedTarget) $('changedNote').hidden=false;
  };
  $('clear').onclick = () => act(async () => Object.assign(state, await write('selection', { vertexId: null })));
  $('protect').onclick = () => {
    for (const id of weights().keys()) if (!graph.boundary.has(id)) protectedForAI.add(id);
    for (const r of regions) if (r.shot) r.stale=true;
    render();
  };
  $('unlock').onclick = () => {
    protectedForAI.clear();
    for (const r of regions) if (r.shot) r.stale=true;
    render();
  };
  for (const op of ['undo','redo']) {
    $(op).onclick = () => {
      if (viewer.curveHistory()) return viewer.curveTravel(op);
      if (view === 'work' && mode === 'target') {
        if (viewer.isDragging() || !activeRegion[op].length) return;
        activeRegion[op === 'undo' ? 'redo' : 'undo'].push(activeRegion.ids);
        activeRegion.ids = activeRegion[op].pop();
        return changedPaint();
      }
      act(async () => { state = await write(op); });
    };
  }
  document.addEventListener('keydown', e => {
    if (smoothDialog.open || maskDialog.open || $('projects').open || $('modelDialog').open || $('devices').open) return;
    if (e.isComposing || e.target.matches('textarea,select,[contenteditable=true]') || viewer.isDragging()) return;
    if (!$('lookPanel').hidden && e.key==='Enter') return;
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key==='z' || key==='y') {
        e.preventDefault();
        $(key==='y' || e.shiftKey ? 'redo' : 'undo').click();
      }
      return;
    }
    if (e.altKey) return;
    if (/^[1-6]$/.test(key)) tools[Number(key)-1].click();
    if (key==='8' || key==='9') $('curve').click();
    if (key==='0') $('target').click();
    if (key==='enter' && viewer.curveHistory() && !e.target.matches('#cancelCurve,#roundMore')) {
      e.preventDefault();
      $('applyCurve').click();
    }
    if (key==='w') viewer.toggleWire();
    if (key==='home' && e.target.tagName!=='INPUT') $('home').click();
    if (key==='escape' && narrow.matches) panel(false);
    if (view==='work' && (key==='[' || key===']')) {
      $('radius').valueAsNumber = draftRadius+(key==='[' ? -2 : 2)*(Number($('radius').step)||1);
      draftRadius = $('radius').valueAsNumber;
      render();
    }
  });
  let copiedTarget=null, copiedRevision, checkingCopy=false;
  function clearBrief() {
    $('briefPanel').open=false;
    $('briefPanel').hidden=mobile || !copiedTarget;
    $('briefBody').replaceChildren();
    $('changedNote').hidden=true;
  }
  // Read the immutable request, not the draft currently shown in the editor.
  $('briefPanel').ontoggle=async () => {
    const id=copiedTarget, body=$('briefBody');
    if (!id || !$('briefPanel').open || body.children.length) return;
    body.textContent=tr('確認中…');
    try {
      const b=await api((initial.requestBrief?'briefs/':'requests/')+id);
      if (id!==copiedTarget || b.requestId!==id) return;
      body.replaceChildren();
      const row=(label,text)=>{
        const heading=document.createElement('strong');
        heading.textContent=label;
        body.append(heading,document.createTextNode(text));
      };
      if (!b.regions || b.note) row(tr('版 ')+b.revision+tr(' の指示'),b.note || tr('メモなし'));
      for (const r of b.regions ?? []) {
        row(tr('場所 ')+r.n+' ・ '+r.editable+tr(' 点'),r.note || tr('メモなし'));
        if (!r.screenshot) continue;
        const button=document.createElement('button'), img=document.createElement('img');
        button.textContent=tr('スクショを確認');
        img.alt=tr('場所 ')+r.n+tr(' の依頼時の3D表示');
        img.hidden=true;
        button.onclick=async()=>{
          button.disabled=true;
          try {
            if (!img.src) img.src='data:image/jpeg;base64,'+(await api('screenshots/'+id+'/'+r.n)).jpeg;
            img.hidden=!img.hidden;
            button.textContent=img.hidden?tr('スクショを確認'):tr('スクショを閉じる');
          } catch { button.textContent=tr('画像を再取得'); }
          finally { button.disabled=false; }
        };
        body.append(button,img);
      }
      const scope=b.target?.type ?? (b.painted?'painted':b.whole?'whole':'brush');
      const locked=new Set(b.protectedVertexIds);
      const editable=b.target?.editable ?? b.vertexIds.filter(i=>!locked.has(i)).length;
      row({painted:tr('青く塗った範囲'),whole:tr('モデル全体'),brush:tr('選択点の周辺')}[scope],
        tr('変更可 ')+editable+tr(' 点 ・ 全体の保護 ')+(b.target?.protectedTotal ?? locked.size)+tr(' 点'));
      if (b.manual) {
        const {since,inTarget,changed,peakInTarget:peak}=b.manual;
        const start={load:tr('読込'),resume:tr('再開'),restore:tr('復元'),accept:tr('AI 案の採用')}[since];
        row(start+tr('後の手動編集'), tr('移動した ')+changed+tr(' 点のうち対象内 ')+inTarget+tr(' 点')+
          (peak?tr('\n対象内の最大移動 ')+peak.distanceMm+tr(' mm\nXYZ の変位 (')+peak.deltaMm.join(', ')+') mm':''));
      } else row(tr('旧サーバー'),tr('手動編集と採用済みの変更は区別できません。'));
      function annotation(label,ref) {
        const mark=ref?.mark ?? ref;
        row(label,mark ? ['#'+mark.n,mark.label,mark.note].filter(Boolean).join('  ') : tr('視点のみ'));
      }
      if (b.reference) annotation(tr('見本'),b.reference);
      b.views?.forEach((v,i)=>annotation(tr('固定視点 ')+(i+1),b.target?v:v.reference));
    } catch {
      if (id===copiedTarget) body.textContent=tr('依頼を確認できません。閉じてもう一度開いてください。');
    }
  };
  const canLink=initial.aiLink && !mobile;
  function showQuick(show) {
    const visible=show && canLink && initial.aiPrompt;
    $('aiQuick').hidden=!visible;
    $('aiPromptText').hidden=true;
    $('aiPromptText').value='';
    $('aiPromptHint').textContent=visible?tr('固定したメモ、範囲の要約、依頼URL、補助ファイルの場所を含みます。'):'';
    $('aiUrlHint').hidden=!!visible;
    $('aiUrlText').hidden=true;
    $('copyAiUrl').textContent=visible?tr('接続URLだけをコピー'):tr('AI 接続URLをコピー');
  }
  if (canLink) {
    $('aiConnection').hidden=false;
    $('copyRequest').textContent=tr('この依頼だけをコピー（CLI）');
    $('empty').textContent=tr('案が届くとここで比較できます。採用するまで形は変わりません。');
    $('copyAiPrompt').onclick=async ()=>{
      const id=copiedTarget, button=$('copyAiPrompt'), field=$('aiPromptText'), hint=$('aiPromptHint');
      if (!id || busy || $('aiQuick').hidden) return;
      const current=()=>id===copiedTarget && !$('aiQuick').hidden;
      button.disabled=true;
      field.hidden=$('aiUrlText').hidden=$('aiUrlHint').hidden=true;
      try {
        const {requestId,prompt}=await api('ai-prompt/'+id);
        if (!current() || requestId!==id) return;
        try {
          await navigator.clipboard.writeText(prompt);
          if (current()) hint.textContent=tr('依頼文をコピーしました。同じ PC の AI チャットに貼り付けてください。');
        } catch {
          if (!current()) return;
          hint.textContent=tr('下の依頼文をコピーして AI に貼り付けてください。');
          field.value=prompt;
          field.hidden=false;
          field.select();
        }
      } catch {
        if (current()) hint.textContent=tr('未回答の依頼を確認できません。接続や届いた案を確認してください。');
        await poll();
      } finally {
        button.disabled=false;
      }
    };
    const shortcut=$('aiLinkCopy'), copyUrl=$('copyAiUrl'), message=$('aiCopyMessage');
    shortcut.hidden=false;
    let clearMessage;
    function showMessage(text) {
      clearTimeout(clearMessage);
      message.textContent=text;
      clearMessage=setTimeout(()=>{ message.textContent=''; },4000);
    }
    shortcut.onclick=copyUrl.onclick=async event=>{
      const fromHeader=event.currentTarget===shortcut;
      const hint=$('aiUrlHint'), field=$('aiUrlText');
      if (!fromHeader) {
        hint.hidden=false;
        $('aiPromptText').hidden=true;
      }
      shortcut.disabled=copyUrl.disabled=true;
      field.hidden=true;
      field.value='';
      try {
        const {url}=await api('ai-link');
        try {
          await navigator.clipboard.writeText(url);
          if (fromHeader) showMessage(tr('AI接続URLをコピーしました。同じPCのAIチャットに貼り付けてください。'));
          else hint.textContent=tr('URL をコピーしました。同じ PC の AI に貼り付け、案が必要なら「比較案を返して」と添えてください。');
        } catch {
          if (fromHeader) openRequest();
          hint.hidden=false;
          $('aiPromptText').hidden=true;
          hint.textContent=tr('下のURLをコピーして、同じ PC の AI に貼り付けてください。');
          field.value=url;
          field.hidden=false;
          field.focus();
          field.select();
          field.scrollIntoView({block:'center'});
        }
      } catch {
        const error=tr('URLを取得できません。サーバーの接続を確認してください。');
        if (fromHeader) showMessage(error);
        else hint.textContent=error;
      } finally {
        shortcut.disabled=copyUrl.disabled=false;
      }
    };
  } else if (mobile) {
    $('empty').textContent=tr('PC 側のチャットから AI に依頼してください。届いた案はここで比較できます。');
  }
  function resetCopy() {
    copiedTarget=null;
    showQuick(false);
    clearBrief();
    $('copyRequest').hidden=$('requestText').hidden=true;
    $('requestText').value='';
    $('notice').textContent=tr('作業内容が変わりました。現在の形で依頼を作り直してください。');
  }
  function notice(id, revision, description = '') {
    $('changedNote').hidden=true;
    copiedTarget=id;
    showQuick(true);
    copiedRevision=revision;
    clearBrief();
    if (!mobile && !busy && inspector.dataset.page!=='ai') {
      $('aiBadge').hidden=false;
      $('aiBadge').textContent=offers.length ? String(offers.length) : tr('依頼');
    }
    $('requestText').value='';
    $('requestText').hidden=true;
    $('copyRequest').hidden=mobile;
    $('notice').textContent=tr('依頼 ')+id.slice(0,12)+tr(' ・ 版 ')+revision+' '+description+tr('を用意しました。')+
      (mobile?tr('PC のチャットで AI に知らせてください。'):canLink?'':tr('接続先と依頼 ID をチャットに渡せます。'));
  }
  $('copyRequest').onclick=async ()=>{
    const id=copiedTarget;
    if (!id || mobile || checkingCopy || busy) return;
    checkingCopy=$('copyRequest').disabled=true;
    try {
      const data=await statusUpdate();
      if (id!==copiedTarget) return;
      if (data.currentRequest?.requestId!==id || data.revision!==state.revision) {
        resetCopy();
        await poll();
        return;
      }
    } catch {
      if (id===copiedTarget) $('notice').textContent=tr('最新の依頼を確認できません。接続を確認してもう一度コピーしてください。');
      return;
    } finally {
      checkingCopy=false;
      $('copyRequest').disabled=busy;
    }
    const ref=['mesh-studio','v1',location.port||80,modelKey||'sample',id].join(':');
    const prompt=tr('PetitMesh で次の依頼に比較用の案を返してください。採用は私が決めます。\n')+
      ref+tr('\nまず node ai/cli.mjs get_brief で上のIDを確認。頂点配列はローカルで処理し、チャットには要点だけ返してください。手順は docs/AI.md。');
    try {
      await navigator.clipboard.writeText(prompt);
      if (id!==copiedTarget) return;
      $('requestText').hidden=true;
      $('notice').textContent=tr('依頼 ')+id.slice(0,12)+tr(' をコピーしました。AI のチャットに貼り付けてください。');
    } catch {
      if (id!==copiedTarget) return;
      $('notice').textContent=tr('下の文章をコピーして、AI のチャットに貼り付けてください。');
      const field=$('requestText');
      field.value=prompt;
      field.hidden=false;
      field.select();
    }
  };
  $('request').onclick = () => act(async () => {
    const painting = mode === 'target';
    const sample = painting && attachment;
    const extra = painting && initial.studioV2 ? pinned.filter(v=>selectedViews.has(v)) : [];
    if (extra.length>6) throw new Error(messages.invalid_views);
    const match = sample || extra.some(v=>v.opacity);
    const separate=painting && grouped();
    const scope=separate ? {regions:regions.map((r,i)=>({
      vertexIds:[...visibleRegions[i]],note:r.note.trim(),...(r.shot && {screenshot:r.shot})
    }))} : painting ? {paintedVertexIds:[...visibleTarget]} : {vertexId:selected(),radiusMm:radius(),whole};
    if (painting && !state.paintRequests) throw new Error(tr('AI 範囲に対応したサーバーで開いてください。'));
    const input = {
      ...scope,
      ...(sample && {reference:sample}), intent:match ? 'match_reference' : 'rough_shape',
      note: (separate ? $('commonNote') : $('note')).value.trim() || (match ? tr('青く塗った範囲を見本の形に近づけてください。') : ''),
      protectedVertexIds: [...protectedForAI], camera: viewer.cameraState()
    };
    if (extra.length) input.views = await Promise.all(extra.map(v=>requestView(v,viewer.overlay.viewName(v,pinned.indexOf(v)))));
    const request = await write('requests', input);
    lastPoll++;
    notice(request.requestId, request.revision, painting ? '(' + (separate ? regions.length+tr(' か所・') : '') + request.vertexIds.length + tr(' 頂点') + (match ? tr('・見本付き') : '') +
      (extra.length ? '・'+extra.length+tr(' 視点') : '') + ') ' : '');
  });
  $('proposals').onchange = () => {
    chosen = $('proposals').value;
    detail = null;
    view = 'work';
    switchView('proposal');
  };
  $('compare').onclick = () => switchView(view === 'proposal' ? 'snapshot' : 'proposal');
  for (const action of ['accept', 'reject']) {
    $(action).onclick = () => act(async () => {
      const percent = $('blend').valueAsNumber;
      state = await write(action, { proposalId: chosen,
        ...(action==='accept' && initial.studioV2 && {blendPercent:percent}) });
      // After acceptance Ctrl+Z must undo the model edit, not a paint stroke.
      if (action === 'accept' && mode === 'target') { mode = 'grab'; erase = false; }
      lastPoll++;
      view = 'work';
      updateOffers(offers.filter(p => p.proposalId !== chosen));
      if (action==='accept') resetCopy();
      $('notice').textContent = action === 'accept' ? tr('案を採用しました（')+percent+tr('%）。元に戻す操作で取り消せます。') : tr('案を却下しました。作業中の形は変わりません。');
    });
  }
  const projects = $('projects'), projectList = $('projectList');
  let saves = [], saving = false;
  function projectInfo() {
    const item = saves[projectList.selectedIndex];
    $('loadProject').disabled = saving || !item;
    $('projectDetail').textContent = item ? (item.modelName ?? tr('サンプル曲面'))+tr(' ・ 作業版 ')+item.revision+tr(' ・ 画像 ')+item.images+tr(' 枚 ・ ')+item.views+tr(' 視点') : tr('保存した作業はありません。');
  }
  async function projectAction(fn) {
    if (busy || saving || viewer.isDragging() || viewer.curveHistory()) return;
    busy = saving = true;
    buttons();
    $('projectStatus').classList.remove('warning');
    $('projectStatus').textContent = tr('処理中…');
    $('saveProject').disabled = projectList.disabled = $('projectClose').disabled = true;
    projectInfo();
    try {
      await fn();
    } catch (error) {
      $('projectStatus').classList.add('warning');
      $('projectStatus').textContent = messages[error.message] ?? error.message;
    } finally {
      busy = saving = false;
      $('saveProject').disabled = projectList.disabled = $('projectClose').disabled = false;
      projectInfo();
      render();
    }
  }
  function setSaves(records) {
    saves = records;
    projectList.replaceChildren(...saves.map(p=>new Option(
      p.title+'　'+new Date(p.savedAt).toLocaleString(language),p.id)));
    projectList.selectedIndex = saves.length ? 0 : -1;
  }
  $('project').onclick = () => projectAction(async()=>{
    projects.showModal();
    $('projectTitle').value = (base.model ? base.model.name.slice(0,58)+' ・ ' : '')+tr('作業版 ')+state.revision;
    setSaves((await api('projects')).projects);
    $('projectStatus').textContent = '';
    $('projectTitle').select();
  });
  $('projectClose').onclick = () => projects.close();
  projects.oncancel = e => { if (saving) e.preventDefault(); };
  projectList.onchange = projectInfo;
  $('saveProject').onclick = () => projectAction(async()=>{
    const title = $('projectTitle').value.trim() || tr('作業版 ')+state.revision;
    const session = {camera:viewer.cameraState(),overlay:viewer.overlay.session(),
      images:await references.serialize(), target:[...activeRegion.ids],locks:[...protectedForAI],
      note:draftNote,targetNote:activeRegion.note,attachment,
      ...(grouped() && {regions:regions.map(r=>({vertexIds:[...r.ids],note:r.note,shot:r.shot,stale:!!r.stale})),
        activeRegion:regions.indexOf(activeRegion),commonNote:$('commonNote').value})};
    const info = await write('projects',{title,session});
    setSaves([info,...saves]);
    $('projectStatus').textContent = tr('「')+title+tr('」を保存しました。');
  });
  $('loadProject').onclick = () => projectAction(async()=>{
    const id = projectList.value;
    if (saves[projectList.selectedIndex].baseId !== state.baseId) {
      const opened = await api('models',{projectId:id});
      location.assign('/?model='+opened.key+'&project='+id);
      return;
    }
    await loadProject(id,false);
  });
  async function loadProject(id,alreadyOpened) {
    const {session,info} = await api('projects/'+id);
    const images = await references.prepare(session.images);
    const restore = viewer.overlay.prepare(session.overlay,images,session.camera);
    if (session.regions && (!Array.isArray(session.regions) || session.regions.length>initial.regionLimit ||
        !Number.isInteger(session.activeRegion) || !session.regions[session.activeRegion] ||
        typeof session.commonNote!=='string' || session.commonNote.length>500 ||
        session.regions.some(r=>typeof r?.note!=='string' || r.note.length>500 ||
          (r.shot && (!/^\/9j\/[A-Za-z0-9+/]+=*$/.test(r.shot.jpeg) || r.shot.jpeg.length>400000)))))
      throw new Error('bad_project');
    for (const ids of [session.locks,session.target,...(session.regions??[]).map(r=>r.vertexIds)]) {
      if (!Array.isArray(ids) || !ids.every(i=>Number.isInteger(i)&&i>=0&&i<state.vertexCount)) throw new Error('bad_project');
    }
    if (session.attachment && !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(session.attachment.jpeg)) throw new Error('bad_project');
    if (alreadyOpened) {
      if (info.baseId!==state.baseId) throw new Error('bad_project');
    } else state = await write('restore',{id});
    lastPoll++;
    view = 'work';
    mode = 'grab';
    hideMask=false;
    erase = whole = false;
    protectedForAI.clear();
    session.locks.forEach(i=>protectedForAI.add(i));
    regions=session.regions?.map(r=>({...newRegion(r.vertexIds,r.note),shot:r.shot,
      stale:!!r.stale,shotRevision:editRevision()})) ?? [newRegion(session.target,session.targetNote)];
    activeRegion=regions[session.activeRegion ?? 0];
    $('commonNote').value=session.commonNote ?? '';
    draftNote = session.note;
    attachment = session.attachment;
    references.restore(images);
    restore();
    resetCopy();
    $('notice').textContent = tr('「')+info.title+tr('」を復元しました。');
    projects.close();
  }
  if (initial.modelIO && !mobile) {
    // Older local sessions can still serve these editor files without the pairing API.
    fetch('/api/v1/devices').then(async response=>{
      if (!response.ok) return;
      const {setupDevices}=await import('/devices.mjs');
      setupDevices(await response.json(),modelKey,base.model?.name??tr('サンプル曲面'));
    }).catch(()=>{});
    setupModels(initial,()=>state,()=>busy || viewer.isDragging() || viewer.curveHistory());
    if (query.has('project')) {
      await loadProject(query.get('project'),true);
      history.replaceState(null,'','/?model='+modelKey);
    }
  }
  render();
  await poll();
  setInterval(poll, 1200);
}

function setupModels(initial,getState,blocked) {
  const dialog=$('modelDialog'), message=$('modelMessage'), file=$('meshFile');
  const model=initial.model, name=model?.name ?? tr('サンプル曲面');
  const inputs=['pickMesh','importMesh','exportMesh','switchMesh','closeModel','modelList',
    'readTab','writeTab','switchTab','exportType','exportUp','exportUnit','importLock','importUnit','importUp'];
  let chosen, working=false;
  $('modelName').textContent=name;
  function formatOptions(key,format) {
    const unit=$(key+'Unit'),up=$(key+'Up');
    unit.disabled=up.disabled=format==='glb';
    if (key==='export' && model?.format===format) {
      unit.value=model.unit;
      up.value=model.up;
    } else {
      unit.value=format==='stl' ? 'mm' : 'm';
      up.value=format==='stl' ? 'Z' : 'Y';
    }
  }
  function exportType() {
    const format=$('exportType').value;
    formatOptions('export',format);
    $('exportHint').textContent=(format==='obj' && model?.format==='obj')
      ? tr('元の頂点順、面、UV、材質名を保持し、法線を再計算します。MTL・画像ファイルは元のものをお使いください。')
      : tr('静止形状を三角形で出力します。元のパーツ構成、材質、UV は含みません。');
  }
  $('exportType').value=model?.format ?? 'obj';
  $('exportType').onchange=exportType;
  exportType();
  function status(text,err=false) {
    message.textContent=text;
    message.classList.toggle('warning',err);
  }
  async function run(fn) {
    if (working || blocked()) return;
    working=true;
    const disabled=inputs.map(id=>$(id).disabled);
    for (const id of inputs) $(id).disabled=true;
    try { await fn(); }
    catch (e) { status(e.message,true); }
    finally {
      inputs.forEach((id,i)=>$(id).disabled=disabled[i]);
      working=false;
    }
  }
  function tab(i) {
    ['readTab','writeTab','switchTab'].forEach((id,j)=>$(id).setAttribute('aria-pressed',i===j));
    ['importTools','exportTools','switchTools'].forEach((id,j)=>$(id).hidden=i!==j);
    $('switchHint').hidden=i===1;
    status('');
    if (i===2) run(async()=>{
      const {models}=await api('models');
      $('modelList').replaceChildren(...models.map(m=>new Option(
        (m.key?m.name:tr('サンプル曲面'))+tr('　作業版 ')+m.revision+(m.key===modelKey?tr('（現在）'):''),m.key)));
      $('modelList').value=modelKey;
    });
  }
  function open() {
    if (blocked() || working) return;
    const s=getState();
    const dims=model ? tr('原型 ')+model.bounds.dimensions.map(n=>Number(n.toPrecision(5))).join(' × ')+' mm　' : '';
    $('modelDetails').textContent=dims+s.vertexCount.toLocaleString(language)+tr(' 頂点 ・ 作業版 ')+s.revision;
    tab(0);
    if (!dialog.open) dialog.showModal();
  }
  $('modelMenu').onclick=open;
  $('closeModel').onclick=()=>dialog.close();
  dialog.oncancel=e=>{ if (working) e.preventDefault(); };
  ['readTab','writeTab','switchTab'].forEach((id,i)=>$(id).onclick=()=>tab(i));
  $('pickMesh').onclick=()=>file.click();
  function choose(f) {
    if (!f || blocked() || working) return;
    open();
    chosen=null;
    $('fileLabel').textContent=f.name;
    $('importMesh').disabled=true;
    const format=f.name.split('.').pop().toLowerCase();
    if (!['obj','glb','stl'].includes(format)) return status(messages.unsupported_format,true);
    if (f.size>48*1024*1024) return status(messages.model_limit,true);
    formatOptions('import',format);
    chosen=f;
    $('importMesh').disabled=false;
  }
  file.onchange=()=>{ choose(file.files[0]); file.value=''; };
  document.addEventListener('drop',e=>{
    const files=[...e.dataTransfer.files];
    if (!dialog.open && !files.some(f=>/\.(obj|stl|glb|fbx|gltf|vrm|ply|blend)$/i.test(f.name))) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if ($('projects').open || $('refConfirm').open || working || blocked()) return;
    if (files.length!==1) { open(); status(tr('モデルは 1 つずつ選択してください。'),true); return; }
    choose(files[0]);
  },true);
  $('importMesh').onclick=()=>run(async()=>{
    if (!chosen) return;
    status(tr('モデルを読み込んでいます…'));
    const data=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=()=>reject(new Error(tr('ファイルを開けませんでした。')));
      reader.readAsDataURL(chosen);
    });
    const result=await api('models',{name:chosen.name,data,unit:$('importUnit').value,
      up:$('importUp').value,lockBoundary:$('importLock').checked});
    location.assign('/?model='+result.key);
  });
  $('switchMesh').onclick=()=>{
    const key=$('modelList').value;
    if (key===modelKey) dialog.close();
    else location.assign(key?'/?model='+key:'/');
  };
  $('exportMesh').onclick=()=>run(async()=>{
    const {baseId,sceneId,revision}=getState();
    const format=$('exportType').value;
    status(tr('書き出しています…'));
    const blob=await api('export',{baseId,sceneId,revision,format,
      unit:$('exportUnit').value,up:$('exportUp').value});
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download=name.replace(/\.[^.]+$/,'').slice(0,120)+'-v'+revision+'.'+format;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    status(tr('「')+link.download+tr('」のダウンロードを開始しました。'));
  });
}

async function requestView(view,label) {
  const out = {label,camera:viewCamera(view)};
  const {source,opacity,anchor,angle} = view;
  if (!opacity) return out;
  const widthMm=view.width*view.zoom;
  out.placement = {anchorMm:anchor.toArray(),widthMm,heightMm:widthMm*source.aspect,
    rotationDeg:angle,opacityPct:opacity};
  const {w,h,crop,name,blob,annotation} = source;
  const [x,y,cw,ch] = crop;
  const img = new Image();
  img.src = blob ? URL.createObjectURL(blob) : source.src;
  try {
    await img.decode();
    const jpeg = encodeCrop(img,[x*img.naturalWidth/w,y*img.naturalHeight/h,
      cw*img.naturalWidth/w,ch*img.naturalHeight/h]);
    if (!jpeg) throw new Error(messages.too_large);
    out.reference = {name,sourceSize:[w,h],cropPx:crop,jpeg,mark:{
      n:annotation?.n??1,label:annotation?.label??'',note:annotation?.note??'',
      x:x/w,y:y/h,w:cw/w,h:ch/h}};
    return out;
  } finally { if (blob) URL.revokeObjectURL(img.src); }
}

function encodeCrop(img,[x,y,width,height]) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1,640/Math.max(width,height));
  canvas.width = Math.max(1,Math.round(width*scale));
  canvas.height = Math.max(1,Math.round(height*scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(img,x,y,width,height,0,0,canvas.width,canvas.height);
  for (const quality of [.9,.75,.55]) {
    const jpeg = canvas.toDataURL('image/jpeg',quality).split(',')[1];
    if (jpeg && jpeg.length<=400000) return jpeg;
  }
}

// Only an explicit project save or attachment copies images to the local server.
function setupReferences(baseId, main, panel, narrow, attach, overlay) {
  const pane = $('references'), viewport = $('refViewport'), paper = $('refPaper');
  const gallery = $('refGallery'), list = $('refList'), marks = $('refMarks');
  const message = $('refMessage'), files = $('refFiles');
  const viewsByImage = new WeakMap();
  let opened, restorePanel, db, images = [], current, selected, imageUrl;
  let zoom = 1, cx = .5, cy = .5, moving = false, drag = null;
  const clamp = (n, lo = 0, hi = 1) => Math.max(lo, Math.min(n, hi));

  function storageError() {
    $('refStorage').textContent = tr('保存できません。再読み込みで変更が失われます');
    $('refStorage').classList.add('warning');
  }
  // 原画像と登録箇所を分け、メモを打つたびに画像を書き直さない。
  function save(item, action = 'marks') {
    if (!db) return;
    try {
      const tx = db.transaction(action === 'marks' ? ['marks'] : ['images', 'marks'], 'readwrite');
      tx.onabort = storageError;
      if (action === 'delete') {
        tx.objectStore('images').delete(item.id);
        tx.objectStore('marks').delete(item.id);
      } else {
        const { marks, seq, ...image } = item;
        if (action === 'add') tx.objectStore('images').put(image);
        tx.objectStore('marks').put({ id: item.id, marks, seq });
      }
    } catch { storageError(); }
  }
  async function load() {
    message.textContent = tr('読み込み中…');
    try {
      const records = await new Promise((resolve, reject) => {
        const request = indexedDB.open('mesh-studio-refs-' + baseId, 1);
        request.onupgradeneeded = () => {
          for (const name of ['images', 'marks']) request.result.createObjectStore(name, { keyPath: 'id' });
        };
        request.onerror = request.onblocked = reject;
        request.onsuccess = () => {
          db = request.result;
          db.onversionchange = () => { db.close(); db = null; storageError(); };
          const tx = db.transaction(['images','marks']);
          const photos = tx.objectStore('images').getAll(), notes = tx.objectStore('marks').getAll();
          tx.onabort = reject;
          tx.oncomplete = () => resolve([photos.result, notes.result]);
        };
      });
      const notes = new Map(records[1].map(n => [n.id, n]));
      images = records[0].map(img => ({...img, marks: [], seq: 0, ...notes.get(img.id)}))
        .sort((a,b) => a.order - b.order);
    } catch { storageError(); }
    message.textContent = '';
    showImage(images[0]);
  }
  function expand(large) {
    main.classList.toggle('refLarge', large);
    $('refExpand').setAttribute('aria-pressed', large);
    $('refExpand').title = large ? tr('モデルと並べる') : tr('大きく表示');
    $('refExpand').setAttribute('aria-label', large ? tr('モデルと並べる') : tr('参照画像を大きく表示'));
  }
  function open() {
    if (pane.hidden) {
      if (narrow.matches && !$('pinned').hidden) $('pinHide').click();
      restorePanel = !main.classList.contains('folded');
      panel(false);
      pane.hidden = false;
      main.classList.add('withRefs');
      $('refToggle').setAttribute('aria-expanded', true);
    }
    return opened ??= load();
  }
  function close() {
    cancelDrag();
    expand(false);
    pane.hidden = true;
    main.classList.remove('withRefs');
    $('refToggle').setAttribute('aria-expanded', false);
    panel(restorePanel && !narrow.matches);
  }
  $('refToggle').disabled = false;
  $('refToggle').onclick = () => pane.hidden ? open() : close();
  $('refClose').onclick = close;
  $('refExpand').onclick = () => expand(!main.classList.contains('refLarge'));
  pane.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape' && !$('refConfirm').open && !e.isComposing) {
      if (drag) cancelDrag();
      else if (main.classList.contains('refLarge')) expand(false);
    }
  });

  async function readImage(file) {
    if (!files.accept.split(',').includes(file.type)) throw new Error('unsupported type');
    const img = new Image(), url = URL.createObjectURL(file);
    try {
      img.src = url;
      await img.decode();
      const w = img.naturalWidth, h = img.naturalHeight;
      const thumb = document.createElement('canvas'), scale = Math.min(1, 144 / Math.max(w, h));
      thumb.width = Math.max(1, Math.round(w * scale));
      thumb.height = Math.max(1, Math.round(h * scale));
      thumb.getContext('2d').drawImage(img, 0, 0, thumb.width, thumb.height);
      const id=crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
      return { id, name: file.name, w, h, blob: file, thumb: thumb.toDataURL(),
        order: Math.max(Date.now(), (images.at(-1)?.order ?? 0) + 1), marks: [], seq: 0 };
    } finally { URL.revokeObjectURL(url); }
  }
  async function addFiles(batch) {
    if (!batch.length) return;
    await open();
    let first, skipped = 0;
    for (const file of batch) {
      message.textContent = tr('画像を追加中…');
      try {
        const img = await readImage(file);
        images.push(img);
        save(img, 'add');
        first ??= img;
      } catch { skipped++; }
    }
    if (first) showImage(first);
    message.textContent = skipped ? skipped + tr(' 枚を読み込めませんでした') : '';
  }
  $('refAdd').onclick = $('refChoose').onclick = () => files.click();
  files.onchange = () => { addFiles([...files.files]); files.value = ''; };
  document.addEventListener('paste', e => {
    if (e.target.closest('input,textarea,[contenteditable=true]') || $('refConfirm').open) return;
    const images = [...e.clipboardData.files].filter(file => file.type.startsWith('image/'));
    if (images.length) { e.preventDefault(); addFiles(images); }
  });
  document.addEventListener('dragover', e => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  });
  document.addEventListener('drop', e => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!$('refConfirm').open && !$('modelDialog').open) addFiles([...e.dataTransfer.files]);
  });

  function itemButton(parent, text, active, onClick) {
    const btn = document.createElement('button');
    btn.textContent = text;
    btn.setAttribute('aria-pressed', active);
    btn.onclick = onClick;
    parent.append(btn);
    return btn;
  }
  function revealActive(row) {
    const btn = row.querySelector('[aria-pressed=true]');
    if (!btn) return;
    if (btn.offsetLeft < row.scrollLeft) row.scrollLeft = btn.offsetLeft;
    if (btn.offsetLeft + btn.offsetWidth > row.scrollLeft + row.clientWidth)
      row.scrollLeft = btn.offsetLeft + btn.offsetWidth - row.clientWidth;
  }
  function showImage(image) {
    cancelDrag();
    if (current) viewsByImage.set(current, { zoom, cx, cy, selected });
    current = image;
    if (imageUrl) {
      URL.revokeObjectURL(imageUrl);
      imageUrl = null;
    }
    $('refImage').removeAttribute('src');
    message.textContent = '';
    $('refCount').textContent = images.length + tr(' 枚');
    $('refContent').hidden = gallery.hidden = !image;
    $('refEmpty').hidden = Boolean(image);
    gallery.replaceChildren();
    if (!image) return;
    for (const entry of images) {
      const btn = itemButton(gallery, '', entry === current, () => showImage(entry));
      const thumb = new Image();
      thumb.alt = entry.name;
      thumb.src = entry.thumb;
      btn.title = entry.name;
      btn.append(thumb);
    }
    revealActive(gallery);
    $('refName').textContent = $('refName').title = image.name;
    $('refImage').alt = image.name;
    $('refImage').src = imageUrl = URL.createObjectURL(image.blob);
    setMode(false);
    hideMarks(false);
    const last = viewsByImage.get(image);
    zoom = last?.zoom ?? 1;
    cx = last?.cx ?? .5;
    cy = last?.cy ?? .5;
    select(last?.selected ?? image.marks[0]);
  }
  function setMode(move) {
    moving = move;
    $('refMark').setAttribute('aria-pressed', !move);
    $('refMove').setAttribute('aria-pressed', move);
    viewport.classList.toggle('pan', move);
    $('refTip').textContent = move ? tr('拡大してドラッグで移動') : tr('クリックで点 ・ ドラッグで範囲');
  }
  function hideMarks(hide) {
    marks.hidden = hide;
    $('refEye').setAttribute('aria-pressed', hide);
    $('refEye').title = hide ? tr('印を表示') : tr('印を隠す');
    $('refEye').setAttribute('aria-label', $('refEye').title);
  }
  $('refMark').onclick = () => { setMode(false); hideMarks(false); };
  $('refMove').onclick = () => setMode(true);
  $('refEye').onclick = () => hideMarks(!marks.hidden);

  // 座標は表示サイズに依存しない画像内の比率。左上を (0,0) とする。
  function place(el, { x, y, w, h }) {
    el.style.left = x * 100 + '%';
    el.style.top = y * 100 + '%';
    if (w) {
      el.style.width = w * 100 + '%';
      el.style.height = h * 100 + '%';
    }
  }
  function label(mark) {
    return mark.n + '　' + (mark.label.trim() || (mark.w ? tr('範囲') : tr('点')));
  }
  function select(mark) {
    selected = mark;
    list.replaceChildren();
    marks.replaceChildren();
    $('refMarkCount').textContent = current.marks.length;
    $('refEdit').hidden = !mark;
    list.hidden = !current.marks.length;
    for (const m of current.marks) {
      const active = m === mark;
      if (m.w) {
        const rect = document.createElement('div');
        rect.className = 'refRect' + (active ? ' active' : '');
        place(rect, m);
        marks.append(rect);
      }
      const pin = itemButton(marks, m.n, active, () => select(m));
      pin.title = label(m);
      pin.setAttribute('aria-label', label(m));
      if (!m.w) {
        pin.className = 'refPoint';
        pin.style.setProperty('--dx', m.x > .5 ? '-17px' : '17px');
        pin.style.setProperty('--dy', m.y > .5 ? '-17px' : '17px');
        pin.style.setProperty('--angle', (m.x > .5) === (m.y > .5) ? '45deg' : '-45deg');
      }
      place(pin, { x: m.x, y: m.y });
      const btn = itemButton(list, label(m), active, () => { select(m); focusMark(); });
      btn.title = label(m);
    }
    revealActive(list);
    $('refLabel').value = mark?.label ?? '';
    $('refNote').value = mark?.note ?? '';
    layout();
  }
  $('refLabel').oninput = () => {
    selected.label = $('refLabel').value;
    const btn = list.querySelector('[aria-pressed=true]');
    const pin = marks.querySelector('[aria-pressed=true]');
    btn.title = btn.textContent = pin.title = label(selected);
    pin.setAttribute('aria-label', label(selected));
    revealActive(list);
    save(current);
  };
  $('refNote').oninput = () => { selected.note = $('refNote').value; save(current); };
  function confirmDelete(mark) {
    const dialog = $('refConfirm'), image = current;
    $('refQuestion').textContent = mark ? tr('この箇所を削除しますか？') : tr('画像を削除しますか？');
    $('refExplain').textContent = mark ? label(mark) + tr(' とメモを削除します。')
      : image.name + tr(' と登録した箇所・メモをこのブラウザから削除します。元のファイルは残ります。');
    dialog.returnValue = '';
    dialog.onclose = () => {
      if (dialog.returnValue !== 'remove') return;
      overlay.forget(image.id, mark?.n);
      if (mark) {
        const index = image.marks.indexOf(mark);
        image.marks.splice(index, 1);
        save(image);
        if (image === current) select(image.marks[index] ?? image.marks.at(-1));
      } else {
        const index = images.indexOf(image);
        images.splice(index, 1);
        save(image, 'delete');
        showImage(images[index] ?? images.at(-1));
      }
    };
    dialog.showModal();
  }
  $('refDelete').onclick = () => confirmDelete();
  $('refRemove').onclick = () => confirmDelete(selected);
  function cropRect() {
    const { w, h } = current, m = selected;
    // A point has no extent. Include a square of context around it, clipped
    // to the original. A rectangle gets no additional surrounding pixels.
    const radius = m.w ? 0 : Math.min(w, h) / 6;
    const x = clamp(Math.floor(m.x * w - radius), 0, w - 1);
    const y = clamp(Math.floor(m.y * h - radius), 0, h - 1);
    const width = clamp(Math.ceil((m.x + m.w) * w + radius) - x, 1, w - x);
    const height = clamp(Math.ceil((m.y + m.h) * h + radius) - y, 1, h - y);
    return [x,y,width,height];
  }
  function superimpose(part) {
    const {blob, id, name, w, h} = current;
    expand(false);
    if (narrow.matches) close();
    overlay.show({blob,id,name,w,h,...(part && {mark:selected.n,crop:cropRect(),annotation:{...selected}})});
  }
  $('overlayFull').onclick = () => superimpose(false);
  $('overlayPart').onclick = () => superimpose(true);
  $('useReference').onclick = () => {
    const img = $('refImage');
    if (!img.complete || !img.naturalWidth) {
      message.textContent = tr('画像の読み込み後にもう一度選んでください。');
      return;
    }
    const { w, h, name } = current, m = selected;
    const [x,y,width,height] = cropRect();
    const jpeg = encodeCrop(img,[x,y,width,height]);
    if (jpeg) attach({ name, mark:{...m}, sourceSize:[w,h], cropPx:[x,y,width,height], jpeg });
    else message.textContent = tr('見本の範囲を狭めてください。');
  };

  function fitScale() {
    return Math.min((viewport.clientWidth - 28) / current.w, (viewport.clientHeight - 28) / current.h);
  }
  function layout() {
    if (!current || !viewport.clientWidth || !viewport.clientHeight) return;
    const scale = fitScale() * zoom, w = current.w * scale, h = current.h * scale;
    const dx = Math.min(.5, (viewport.clientWidth / 2 - 14) / w);
    const dy = Math.min(.5, (viewport.clientHeight / 2 - 14) / h);
    cx = clamp(cx, dx, 1 - dx);
    cy = clamp(cy, dy, 1 - dy);
    paper.style.width = w + 'px';
    paper.style.height = h + 'px';
    paper.style.left = viewport.clientWidth / 2 - cx * w + 'px';
    paper.style.top = viewport.clientHeight / 2 - cy * h + 'px';
    $('refOut').disabled = zoom <= 1;
    $('refIn').disabled = zoom >= 16;
  }
  function fit() { zoom = 1; cx = cy = .5; layout(); }
  function focusMark() {
    const { x, y, w, h } = selected;
    const scale = fitScale();
    zoom = w ? clamp(.8 * Math.min(viewport.clientWidth / (current.w * w * scale),
      viewport.clientHeight / (current.h * h * scale)), 1, 16) : 3;
    cx = x + w / 2;
    cy = y + h / 2;
    hideMarks(false);
    layout();
  }
  function zoomBy(factor, e) {
    const next = clamp(zoom * factor, 1, 16);
    if (e) {
      const r = paper.getBoundingClientRect();
      cx += ((e.clientX - r.left) / r.width - cx) * (1 - zoom / next);
      cy += ((e.clientY - r.top) / r.height - cy) * (1 - zoom / next);
    }
    zoom = next;
    layout();
  }
  new ResizeObserver(layout).observe(viewport);
  $('refFit').onclick = fit;
  $('refFocus').onclick = focusMark;
  $('refIn').onclick = () => zoomBy(1.5);
  $('refOut').onclick = () => zoomBy(1 / 1.5);
  viewport.addEventListener('wheel', e => {
    e.preventDefault();
    if (!drag) zoomBy(Math.exp(-clamp(e.deltaY, -200, 200) * .0025), e);
  }, { passive: false });

  function cancelDrag() {
    if (drag && viewport.hasPointerCapture(drag.id)) viewport.releasePointerCapture(drag.id);
    drag = null;
    $('refBox').hidden = true;
  }
  function rectangle(e) {
    const { x, y, r } = drag;
    const ex = clamp((e.clientX - r.left) / r.width), ey = clamp((e.clientY - r.top) / r.height);
    const w = Math.abs(ex - x), h = Math.abs(ey - y);
    if (w * r.width < 5 || h * r.height < 5) return { x, y, w: 0, h: 0 };
    return { x: Math.min(x, ex), y: Math.min(y, ey), w, h };
  }
  viewport.onpointerdown = e => {
    if (!e.isPrimary) { cancelDrag(); return; }
    if (e.target.closest('button') || e.button > 1 || drag) return;
    const pan = moving || e.button === 1 || e.shiftKey;
    layout();
    const r = paper.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (!pan && (x < 0 || y < 0 || x > 1 || y > 1)) return;
    e.preventDefault();
    viewport.focus({ preventScroll:true });
    viewport.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, pan, x, y, r, cx, cy };
  };
  viewport.onpointermove = e => {
    if (e.pointerId !== drag?.id) return;
    const { r, x, y } = drag;
    if (drag.pan) {
      cx = drag.cx + x - (e.clientX - r.left) / r.width;
      cy = drag.cy + y - (e.clientY - r.top) / r.height;
      layout();
    } else {
      const rect = rectangle(e);
      $('refBox').hidden = !rect.w;
      place($('refBox'), rect);
    }
  };
  viewport.onpointerup = e => {
    if (e.pointerId !== drag?.id) return;
    if (!drag.pan) {
      const mark = { ...rectangle(e), n: ++current.seq, label: '', note: '' };
      current.marks.push(mark);
      hideMarks(false);
      select(mark);
      save(current);
    }
    cancelDrag();
  };
  viewport.onlostpointercapture = viewport.onpointercancel = e => {
    if (e.pointerId === drag?.id) cancelDrag();
  };
  window.addEventListener('blur', cancelDrag);
  async function serialize() {
    await (opened ??= load());
    if (images.reduce((n,img)=>n+img.blob.size,0)>69*1024*1024) throw new Error('too_large');
    return Promise.all(images.map(async ({id,name,seq,marks,blob})=>{
      const data = await new Promise((resolve,reject)=>{
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return {id,name,seq,marks,data};
    }));
  }
  async function prepare(records) {
    const result = [];
    for (const {id,name,seq,marks,data} of records) {
      const comma = data.indexOf(',');
      const type = data.slice(5,comma).split(';')[0];
      if (!files.accept.split(',').includes(type) || !Array.isArray(marks) || !Number.isInteger(seq)
        || !marks.every(m=>typeof m.label==='string' && typeof m.note==='string' && [m.x,m.y,m.w,m.h].every(Number.isFinite))) {
        throw new Error('bad_project');
      }
      const raw = atob(data.slice(comma+1)), bytes = new Uint8Array(raw.length);
      for (let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
      const img = await readImage(new File([bytes],name,{type}));
      result.push({...img,id,seq,marks});
    }
    return result;
  }
  function restore(records) {
    if (!pane.hidden) close();
    db?.close();
    db = null;
    opened = Promise.resolve();
    images = records;
    $('refStorage').textContent = tr('復元した画像です。変更は「保存・復元」で保存できます');
    showImage(images[0]);
  }
  return {open, close, serialize, prepare, restore};
}

init().catch(error => {
  console.error(error);
  $('status').textContent = tr('接続・表示を確認');
  $('failure').hidden = false;
  $('failure').textContent = tr('サーバーと WebGL 2 の状態を確認し、再読み込みしてください。');
  if (modelKey) {
    const link=document.createElement('a');
    link.href='/';
    link.textContent=tr('トップへ戻る');
    $('failure').replaceChildren(error.message+'　',link);
  }
});
