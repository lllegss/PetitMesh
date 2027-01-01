import { tr } from '/i18n.mjs';
import * as T from 'three';
import { OrbitControls } from '/OrbitControls.js';
import { beginStroke, flowBrushes, fitLine } from '/brush.mjs';

const $ = id => document.getElementById(id);

function triples(rows,Type=Float32Array) {
  const data=new Type(rows.length*3);
  for (let i=0;i<rows.length;i++) {
    const p=rows[i];
    data[i*3]=p[0]; data[i*3+1]=p[1]; data[i*3+2]=p[2];
  }
  return data;
}

// Relax the bend toward the chord. Weight by adjacent lengths so unevenly
// spaced points on an already straight segment don't slide along it.
function roundCorners(path, amount, passes, fixed) {
  if (!amount) return path;
  for (let pass=0;pass<passes;pass++) {
    path = path.map((p,i)=>{
      if (!i || i===path.length-1 || fixed?.[i]) return p;
      const a = path[i-1], b = path[i+1];
      const left = p.distanceTo(a), right = p.distanceTo(b);
      if (left+right<1e-9) return p;
      const chord = a.clone().lerp(b,left/(left+right));
      return p.clone().lerp(chord,.5*amount/100);
    });
  }
  return path;
}

// The spline interpolates offsets, so creating a guide never smooths away
// detail on the original surface. Knots stay tied to the same vertices in 3D.
class CurveDraft {
  constructor(ids, points, graph, mask) {
    this.ids = ids;
    this.regions = new Map();
    this.undo = [];
    this.redo = [];
    this.rounding = 0;
    this.distance = [0];
    for (let i=1;i<ids.length;i++) {
      const a = points[ids[i-1]], b = points[ids[i]];
      this.distance.push(this.distance[i-1]+Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]));
    }
    const total = this.distance.at(-1);
    const n = Math.min(ids.length,9,Math.max(3,Math.round(total/16)+1));
    this.knots = [0];
    for (let j=1;j<n-1;j++) {
      let i = this.knots.at(-1)+1;
      while (i<ids.length-(n-j) && (this.distance[i]+this.distance[i+1])/2 < total*j/(n-1)) i++;
      this.knots.push(i);
    }
    this.knots.push(ids.length-1);
    this.base = this.knots.map(i=>new T.Vector3(...points[ids[i]]));
    this.fixed = this.knots.map(i=>graph.boundary.has(ids[i]) || mask.has(ids[i]));
    this.offsets = this.knots.map(()=>new T.Vector3());
    this.params = this.distance.map((d,i)=>{
      let k = 1;
      while (i>this.knots[k]) k++;
      const a = this.distance[this.knots[k-1]], b = this.distance[this.knots[k]];
      return (k-1+(b>a ? (d-a)/(b-a) : 0))/(this.knots.length-1);
    });
  }
  snapshot() {
    return {offsets:this.offsets.slice(),rounding:this.rounding,drawing:this.drawing};
  }
  remember(before) {
    this.undo.push(before);
    this.redo.length = 0;
  }
  evaluate(config, graph) {
    const {radius, strength, mirror, points, mask} = config;
    if (this.input?.radiusMm !== radius) this.regions.clear();
    // Keep the editable handles separate from the smoothed target. Recompute
    // from the raw handle positions every time, including after undo or orbit.
    // Keep every sampled displacement in a freehand stroke. The sparse
    // spline then adjusts the drawing without discarding its fine detail.
    const drawn=this.drawing?.(this.rounding);
    const original=this.base.map((p,i)=>p.clone().add(this.offsets[i]));
    const offsets=drawn ? roundCorners(this.offsets,this.rounding,2,this.fixed)
      : roundCorners(original,this.rounding,2,this.fixed).map((p,i)=>p===original[i] ? this.offsets[i]
        : p.clone().sub(this.base[i]).clampLength(0,99));
    const curve=new T.CatmullRomCurve3(offsets,false,'catmullrom');
    const deltasMm=this.params.map((t,i)=>{
      const delta=curve.getPoint(t);
      if (drawn) delta.add(drawn[i]);
      return delta.clampLength(0,99).toArray();
    });
    this.handles=original.map((p,i)=>drawn && !this.fixed[i] ? p.add(drawn[this.knots[i]]) : p);
    this.drawnPath=drawn && this.ids.map((id,i)=>{
      const p=new T.Vector3(...points[id]);
      return mask.has(id) || graph.boundary.has(id) ? p : p.add(new T.Vector3(...deltasMm[i]));
    });
    this.target=drawn ? this.knots.map(i=>this.drawnPath[i])
      : this.base.map((p,i)=>p.clone().add(offsets[i]));
    this.input = {brush:'line', centers:this.ids, deltasMm, radiusMm:radius, strength, mirror};
    return fitLine(graph, points, mask, this.input, this.regions);
  }
}

// Local inspection settings never change the workspace, the reference camera or exported vertices.
// Directional lights aim at the origin. Rotate their directions with the view,
// without translating them when the camera pans or the model is off-centre.
function createViewLighting(scene) {
  const rig=new T.Group();
  const key=new T.DirectionalLight(0xfff5e8,2.1);
  key.position.set(0,0,1);
  const fill=new T.DirectionalLight(0xffe2c7,1.15);
  fill.position.set(-.85,1,.32);
  rig.add(key,fill,new T.HemisphereLight(0xe3eeff,0x867c94,1.15));
  scene.add(rig);
  return {rig,key};
}

function displaySettings({scene,renderer,surface,wire,grid,marker,light,colors,camera,controls,draw,base}) {
  const panel=$('lookPanel'),menu=$('displayMenu'),geometry=surface.geometry,solid=surface.material;
  const flat=new T.MeshBasicMaterial({color:0xf5eee2,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
  const depth=new T.MeshBasicMaterial({side:T.DoubleSide,colorWrite:false,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
  const heat=new T.MeshMatcapMaterial({vertexColors:true,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1});
  const pointGeometry=new T.BufferGeometry().setAttribute('position',geometry.attributes.position);
  const dots=new T.Points(pointGeometry,new T.PointsMaterial({color:0xffebb0,size:3,sizeAttenuation:false,depthWrite:false,transparent:true}));
  dots.frustumCulled=false;
  surface.renderOrder=1;
  wire.renderOrder=2;
  dots.renderOrder=3;
  marker.renderOrder=4;
  scene.add(dots);
  const plane=new T.Plane();
  const hints={
    solid:tr('ワイヤーもオンにすると、面に辺を重ねます。'),
    overlay:tr('金色の辺はマスクです。通常をオフにすると、ワイヤーだけが残ります。'),
    wire:tr('金色の辺はマスクです。透過で裏側の辺も見えます。'),
    silhouette:tr('陰影を消して輪郭を確認します。'),
    change:tr('基準面の法線方向の変化です。青は内側、オレンジは外側、灰色は変化なし。')
  };
  const layers=$('layers'), modes=$('stage').querySelectorAll('[data-look]'), axes=panel.querySelectorAll('[data-slice]');
  const check=id=>$(id).checked;
  const value=id=>$(id).valueAsNumber;
  let mode='solid',axis='off',bounds,cut,cutVersion,cutLevel;
  // Keep the full mesh for normals, brush distances, comparison and export.
  // Only the main view and its raycaster use this compact list of visible faces.
  let trimmed,trimmedPoints,shown,hiddenRevision,maskRim;
  function maskVisibility(config) {
    const revision=config?.hideMask ? config.revision : undefined;
    if (revision===hiddenRevision) return;
    hiddenRevision=revision;
    cutVersion=paintVersion=undefined;
    if (revision===undefined) {
      surface.geometry=geometry;
      dots.geometry=pointGeometry;
      maskRim.visible=false;
      return;
    }
    const ids=geometry.index.array;
    if (!trimmed) {
      trimmed=new T.BufferGeometry();
      trimmed.setAttribute('position',geometry.attributes.position);
      trimmed.setAttribute('normal',geometry.attributes.normal);
      trimmed.setIndex(new T.BufferAttribute(new ids.constructor(ids.length),1));
      trimmedPoints=new T.BufferGeometry().setAttribute('position',geometry.attributes.position);
      trimmedPoints.setIndex(new T.BufferAttribute(new Uint32Array(colors.count),1));
      shown=new Uint8Array(colors.count);
      const rim=new T.BufferGeometry().setAttribute('position',geometry.attributes.position);
      // A rim segment consumes one edge on each side of the boundary.
      rim.setIndex(new T.BufferAttribute(new ids.constructor(ids.length),1));
      maskRim=new T.LineSegments(rim,new T.LineBasicMaterial({color:0x5cede0,depthWrite:false,transparent:true}));
      maskRim.frustumCulled=false;
      maskRim.renderOrder=5;
      scene.add(maskRim);
    }
    shown.fill(0);
    const out=trimmed.index.array,mask=config.hideMask;
    const border=new Set();
    const edge=(a,b)=>Math.min(a,b)*shown.length+Math.max(a,b);
    let count=0,vertices=0;
    for (let k=0;k<ids.length;k+=3) {
      const a=ids[k],b=ids[k+1],c=ids[k+2];
      const ma=mask.has(a),mb=mask.has(b),mc=mask.has(c);
      if (ma||mb||mc) {
        if (!ma&&!mb) border.add(edge(a,b));
        if (!mb&&!mc) border.add(edge(b,c));
        if (!mc&&!ma) border.add(edge(c,a));
        continue;
      }
      out[count++]=a; out[count++]=b; out[count++]=c;
      shown[a]=shown[b]=shown[c]=1;
    }
    // Only outline edges shared by a visible and a removed triangle.
    const rim=maskRim.geometry;
    let length=0;
    for (let i=0;i<count && border.size;i+=3) {
      for (let j=0;j<3;j++) {
        const a=out[i+j],b=out[i+(j+1)%3];
        if (border.delete(edge(a,b))) {
          rim.index.array[length++]=a;
          rim.index.array[length++]=b;
        }
      }
    }
    rim.index.needsUpdate=true;
    rim.setDrawRange(0,length);
    maskRim.visible=length>0;
    for (let i=0;i<shown.length;i++) if (shown[i]) trimmedPoints.index.array[vertices++]=i;
    trimmed.index.needsUpdate=trimmedPoints.index.needsUpdate=true;
    trimmed.setDrawRange(0,count);
    trimmedPoints.setDrawRange(0,vertices);
    surface.geometry=trimmed;
    dots.geometry=trimmedPoints;
  }
  // Keep protection separate from hover, selection and displacement colors.
  // Only a visible mask needs a second color buffer. Positions and faces are shared.
  const plainWire=wire.material, gold=new T.Color(0xffbd32);
  let tinted,tintedTrim,ink,previousMask,previousSize,previousMode;
  function showWire(mask) {
    if (!wire.visible) return;
    if (!mask?.size) {
      wire.geometry=surface.geometry;
      wire.material=plainWire;
      return;
    }
    if (!tinted) {
      tinted=new T.BufferGeometry().setIndex(geometry.index)
        .setAttribute('position',geometry.attributes.position)
        .setAttribute('color',new T.BufferAttribute(new Float32Array(colors.count*4),4));
      ink=plainWire.clone();
      ink.vertexColors=true;
      ink.color.setHex(0xffffff);
    }
    if (surface.geometry===trimmed) {
      tintedTrim??=new T.BufferGeometry().setIndex(trimmed.index)
        .setAttribute('position',geometry.attributes.position)
        .setAttribute('color',tinted.attributes.color);
      tintedTrim.setDrawRange(0,trimmed.drawRange.count);
      wire.geometry=tintedTrim;
    } else wire.geometry=tinted;
    wire.geometry.boundingSphere=geometry.boundingSphere;
    wire.material=ink;
    ink.opacity=dots.material.opacity;
    ink.clippingPlanes=plainWire.clippingPlanes;
    if (previousMask===mask && previousSize===mask.size && previousMode===mode) return;
    previousMask=mask;
    previousSize=mask.size;
    previousMode=mode;
    const attr=tinted.attributes.color;
    for (let i=0;i<attr.count;i++) {
      const fixed=mask.has(i), c=fixed ? gold : plainWire.color;
      attr.setXYZW(i,c.r,c.g,c.b,fixed ? 1 : mode==='wire' ? .88 : .46);
    }
    attr.needsUpdate=true;
  }
  let heatValues,heatColors,normals,reference,heatVersion;
  function updateHeat(points,ref) {
    const version=geometry.attributes.position.version;
    if (reference===ref && heatVersion===version) return;
    heatVersion=version;
    if (reference!==ref) {
      const source=new T.BufferGeometry();
      source.setAttribute('position',new T.BufferAttribute(triples(ref),3));
      source.setIndex(geometry.index);
      source.computeVertexNormals();
      normals=source.attributes.normal.array;
      reference=ref;
    }
    heatValues??=new Float32Array(points.length);
    heatColors??=new T.BufferAttribute(new Float32Array(points.length*3),3);
    let max=0;
    for (let i=0;i<points.length;i++) {
      const p=points[i],b=ref[i],j=i*3;
      const d=(p[0]-b[0])*normals[j]+(p[1]-b[1])*normals[j+1]+(p[2]-b[2])*normals[j+2];
      heatValues[i]=d;
      max=Math.max(max,Math.abs(d));
    }
    const neutral=new T.Color(0xb8bec5),inside=new T.Color(0x1683ff),outside=new T.Color(0xff7017);
    const col=new T.Color();
    for (let i=0;i<points.length;i++) {
      const d=heatValues[i];
      col.copy(neutral).lerp(d<0?inside:outside,max ? Math.abs(d)/max : 0);
      heatColors.setXYZ(i,col.r,col.g,col.b);
    }
    heatColors.needsUpdate=true;
    $('changeBase').textContent=ref===base?tr('原型比'):tr('依頼時比');
    const mm=Number(max.toPrecision(3));
    $('changeMin').textContent=max?'−'+mm:'';
    $('changeMax').textContent=(max?'+'+mm:'0')+' mm';
  }
  // Each intersected triangle contributes one segment. Cache the 3D contour
  // while the camera moves, and never cut the actual triangles.
  function drawSection() {
    const attr=geometry.attributes.position;
    const pos=axis+':'+plane.constant+':'+plane.normal[axis];
    if (cutVersion===attr.version && cutLevel===pos) return;
    cutLevel=pos;
    cutVersion=attr.version;
    if (!cut) {
      const edges=new T.BufferGeometry();
      edges.setAttribute('position',new T.BufferAttribute(new Float32Array(geometry.index.count*2),3));
      cut=new T.LineSegments(edges,new T.LineBasicMaterial({color:0x5bffe1,depthWrite:false,transparent:true}));
      cut.frustumCulled=false;
      cut.renderOrder=5;
      scene.add(cut);
    }
    const visible=surface.geometry;
    const ids=visible.index.array,points=attr.array,out=cut.geometry.attributes.position;
    const end=Math.min(ids.length,visible.drawRange.count);
    const k='xyz'.indexOf(axis),offset=-plane.constant/plane.normal[axis];
    let count=0;
    for (let i=0;i<end;i+=3) {
      for (let j=0;j<3;j++) {
        const a=3*ids[i+j],b=3*ids[i+(j+1)%3],p=points[a+k]-offset,q=points[b+k]-offset;
        if ((p<0)===(q<0)) continue;
        const t=p/(p-q);
        out.setXYZ(count++,points[a]+(points[b]-points[a])*t,
          points[a+1]+(points[b+1]-points[a+1])*t,points[a+2]+(points[b+2]-points[a+2])*t);
      }
    }
    out.needsUpdate=true;
    cut.geometry.setDrawRange(0,count);
  }
  let marks,paintVersion;
  function showPaint(painting,clay,mask) {
    // Inspection materials don't use the usual brush colors. Show painted
    // vertices explicitly while masking or selecting the AI region.
    if (!painting || mode==='solid' || mode==='overlay') {
      if (marks) marks.visible=false;
      return;
    }
    if (!marks) {
      const selected=new T.BufferGeometry().setAttribute('position',geometry.attributes.position).setAttribute('color',colors);
      selected.setIndex(new T.BufferAttribute(new Uint32Array(colors.count),1));
      marks=new T.Points(selected,new T.PointsMaterial({vertexColors:true,size:5,sizeAttenuation:false,
        depthWrite:false,transparent:true}));
      marks.renderOrder=4;
      marks.frustumCulled=false;
      scene.add(marks);
    }
    marks.visible=true;
    marks.material.clippingPlanes=dots.material.clippingPlanes;
    if (paintVersion===colors.version) return;
    paintVersion=colors.version;
    let count=0;
    for (let i=0;i<colors.count;i++) {
      if (hiddenRevision!==undefined && !shown[i]) continue;
      if (mode==='wire' && mask?.has(i)) continue;
      if (Math.abs(colors.getX(i)-clay.r)+Math.abs(colors.getY(i)-clay.g)+Math.abs(colors.getZ(i)-clay.b)>.001)
        marks.geometry.index.array[count++]=i;
    }
    marks.geometry.index.needsUpdate=true;
    marks.geometry.setDrawRange(0,count);
  }
  function prepare(points,config,clay,mask) {
    const ref=config?.reference??base;
    maskVisibility(config);
    if (surface.geometry===trimmed) trimmed.boundingSphere=geometry.boundingSphere;
    if (maskRim) maskRim.material.clippingPlanes=dots.material.clippingPlanes;
    showWire(mask);
    showPaint(config?.reviewTarget || (config?.editable && (config.mode==='target'||config.mode==='mask')),clay,mask);
    if (mode==='change') updateHeat(points,ref);
    const active=mode==='change'?heatColors:colors;
    if (surface.geometry.attributes.color!==active) surface.geometry.setAttribute('color',active);
    if (axis!=='off') drawSection();
  }
  function sync() {
    const only=mode==='wire', sliced=axis!=='off', xray=check('seeThrough');
    const alpha=xray?1-value('transparency')/100:1;
    const shaded=mode==='solid'||mode==='overlay';
    for (const b of modes) {
      const name=b.dataset.look;
      b.setAttribute('aria-pressed',name==='solid'?shaded:name==='wire'?only||mode==='overlay':name===mode);
    }
    for (const b of axes) b.setAttribute('aria-pressed',b.dataset.slice===axis);
    for (const input of panel.querySelectorAll('input[type=range]'))
      input.nextElementSibling.value=input.value+(input.id.startsWith('light')?'°':'%');
    $('lookHint').textContent=hints[mode];
    $('lightHint').textContent=shaded?tr('光は視点に追従します。角度は画面の正面が基準です。'):tr('通常をオンにすると光源を調整できます。');
    $('lightAngle').disabled=$('lightHeight').disabled=!shaded;
    $('changeLegend').hidden=mode!=='change';
    $('alphaRow').hidden=!xray;
    $('slicePosition').disabled=$('flipCut').disabled=!sliced;
    $('floorGrid').disabled=mode==='silhouette'||only;
    const moved=value('lightAngle')!==0 || value('lightHeight')!==0;
    $('resetLight').disabled=!shaded || !moved;
    menu.classList.toggle('changed',mode==='silhouette'||mode==='change'||xray||sliced||check('vertices')||!check('floorGrid')||moved);
    const rotate=T.MathUtils.degToRad(value('lightAngle'));
    const height=T.MathUtils.degToRad(value('lightHeight'));
    light.position.setFromSphericalCoords(1,Math.PI/2-height,rotate);
    if (sliced) {
      bounds??=new T.Box3().setFromBufferAttribute(new T.BufferAttribute(triples(base),3));
      const normal=check('flipCut')?1:-1;
      plane.normal.set(0,0,0)[axis]=normal;
      plane.constant=-normal*T.MathUtils.lerp(bounds.min[axis],bounds.max[axis],value('slicePosition')/100);
    }
    if (cut) cut.visible=sliced;
    renderer.localClippingEnabled=sliced;
    surface.material=only ? depth : mode==='silhouette'?flat:mode==='change'?heat:solid;
    const mat=surface.material;
    if (mat.transparent!==(xray && !only)) mat.needsUpdate=true;
    mat.transparent=xray && !only;
    mat.depthWrite=!xray;
    mat.opacity=alpha;
    wire.visible=only||mode==='overlay';
    plainWire.color.setHex(only?0x91e1db:0x3b2926);
    plainWire.opacity=only ? .88*alpha : .46*alpha;
    plainWire.depthWrite=false;
    dots.visible=check('vertices');
    dots.material.color.setHex(mode==='silhouette'?0x25323b:0xffebaa);
    dots.material.opacity=alpha;
    grid.visible=!$('floorGrid').disabled && check('floorGrid');
    for (const m of [mat,plainWire,dots.material,marker.material]) m.clippingPlanes=sliced?[plane]:null;
  }
  function apply() { sync(); draw(); }
  function selectMode(next) { mode=next; paintVersion=undefined; apply(); }
  function toggleLayer(name) {
    // Keep a visible model when the last layer is switched off.
    const other=name==='solid'?'wire':'solid';
    if (mode==='overlay'||mode===name) selectMode(other);
    else selectMode(mode===other?'overlay':name);
  }
  function toggleWire() { toggleLayer('wire'); }
  function open(show) {
    menu.setAttribute('aria-expanded',show);
    panel.hidden=!show;
    if (show) panel.scrollTop=0;
  }
  menu.onclick=()=>open(panel.hidden);
  $('closeLook').onclick=$('doneLook').onclick=()=>open(false);
  for (const b of modes) b.onclick=()=>{
    const name=b.dataset.look;
    if (name==='wire'||name==='solid') toggleLayer(name);
    else selectMode(name);
  };
  for (const b of axes) b.onclick=()=>{ axis=b.dataset.slice; apply(); };
  for (const input of panel.querySelectorAll('input')) input.oninput=apply;
  for (const b of panel.querySelectorAll('[data-pane]')) b.onclick=()=>{
    for (const tab of panel.querySelectorAll('[data-pane]')) {
      $(tab.dataset.pane).hidden=tab!==b;
      tab.setAttribute('aria-pressed',tab===b);
    }
  };
  for (const b of panel.querySelectorAll('[data-side]')) b.onclick=()=>{
    const side=b.dataset.side, dir=new T.Vector3();
    dir[side.at(-1)]=side.startsWith('-')?-1:1;
    const radius=camera.position.distanceTo(controls.target);
    camera.position.copy(controls.target).addScaledVector(dir,radius);
    controls.update();
  };
  $('resetLight').onclick=()=>{
    $('lightAngle').value=$('lightHeight').value=0;
    apply();
  };
  $('resetLook').onclick=()=>{
    for (const input of panel.querySelectorAll('input')) {
      if (input.type==='checkbox') input.checked=input.defaultChecked;
      else input.value=input.defaultValue;
    }
    axis='off';
    selectMode('solid');
    controls.reset();
  };
  document.addEventListener('pointerdown',e=>{
    if (panel.hidden || menu.contains(e.target) || layers.contains(e.target) || panel.contains(e.target)) return;
    open(false);
    if (e.target===renderer.domElement) e.stopPropagation();
  },true);
  document.addEventListener('keydown',e=>{
    if (e.key!=='Escape' || panel.hidden) return;
    open(false);
    menu.focus({preventScroll:true});
    e.stopPropagation();
  },true);
  sync();
  return {prepare,toggleWire,visible:p=>axis==='off'||plane.distanceToPoint(p)>=0,
    hideMarker:id=>mode==='silhouette'||mode==='change'||mode==='wire'||
      (hiddenRevision!==undefined && id!=null && !shown[id])};
}

export function createViewer({ positionsMm, triangles, model }, graph, onSelect, onStroke, onDraftChange, onTarget, editGeometry) {
  const canvas = $('model');
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 2000);
  camera.position.set(115, 154, 205);
  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 13, 0);
  const bounds = model?.bounds;
  if (bounds) {
    controls.target.fromArray(bounds.center);
    camera.position.set(.45,.31,1).normalize().multiplyScalar(bounds.diagonal*2).add(controls.target);
    camera.near = bounds.diagonal*.001;
    camera.far = bounds.diagonal*12+500;
  }
  controls.minZoom = .4;
  controls.maxZoom = 12;
  controls.update();
  controls.saveState();

  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.BufferAttribute(triples(positionsMm),3));
  geometry.setIndex(new T.BufferAttribute(triples(triangles,positionsMm.length>65535 ? Uint32Array : Uint16Array),1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const accelerated=editGeometry?.(geometry,graph);
  const surface = new T.Mesh(geometry, new T.MeshStandardMaterial({
    vertexColors: true, side: T.DoubleSide, roughness: .7, polygonOffset: true,
    polygonOffsetFactor: 1, polygonOffsetUnits: 1
  }));
  const wire = new T.Mesh(geometry, new T.MeshBasicMaterial({
    wireframe: true, color: 0x3b2926, opacity: .46, transparent: true, side: T.DoubleSide
  }));
  wire.visible = false;
  const grid = new T.GridHelper(500, 50, 0x526576, 0x536171);
  grid.position.y = -1;
  if (bounds) {
    const [x,y,z]=bounds.center;
    grid.position.set(x,y-bounds.dimensions[1]/2-bounds.diagonal*.006,z);
    grid.scale.setScalar(graph.factor);
  }
  grid.material.transparent = true;
  grid.material.opacity = .23;
  const {rig,key:light}=createViewLighting(scene);
  const marker = new T.Mesh(new T.SphereGeometry(1.5, 24, 16), new T.MeshBasicMaterial({ color: 0xff6329 }));
  if (bounds) marker.scale.setScalar(graph.factor);
  scene.add(surface, wire, marker, grid);

  const overlay = createImageOverlay(canvas, camera, controls, scale, draw);
  const pins=$('regionPins');
  let anchors=[];
  // Anchor the number on a painted vertex near the center. Only reproject
  // these few points while orbiting, without picking or changing the mesh.
  function setPins(groups,active,points) {
    anchors=[];
    pins.replaceChildren();
    if (!groups || groups.length<2) return;
    groups.forEach((ids,i)=>{
      if (!ids.size) return;
      const center=new T.Vector3(),p=new T.Vector3();
      for (const id of ids) center.add(p.fromArray(points[id]));
      center.divideScalar(ids.size);
      let closest=Infinity, anchor;
      for (const id of ids) {
        const d=p.fromArray(points[id]).distanceToSquared(center);
        if (d<closest) { closest=d; anchor=id; }
      }
      const pin=document.createElement('button');
      pin.textContent=i+1;
      pin.setAttribute('aria-label',tr('場所 ')+(i+1)+tr(' の指示'));
      pin.disabled=i===active;
      pin.onclick=()=>config.onRegion(i);
      pin.classList.toggle('active',i===active);
      pins.append(pin);
      anchors.push({pin,p:p.fromArray(points[anchor])});
    });
  }
  let paintedMask;
  function draw(updatePin = true) {
    display.prepare(currentPoints,config,clay,paintedMask);
    if (updatePin) overlay.drawPinned(renderer, light.position, geometry, wire, clay);
    rig.quaternion.copy(camera.quaternion);
    const showMarker=marker.visible;
    if (display.hideMarker(drag?.id??config?.selected)) marker.visible=false;
    renderer.render(scene, camera);
    marker.visible=showMarker;
    const placed=[];
    for (const {pin,p} of anchors) {
      const v=p.clone().project(camera);
      pin.hidden=!display.visible(p) || Math.abs(v.z)>1 || Math.abs(v.x)>1 || Math.abs(v.y)>1;
      if (pin.hidden) continue;
      // Leave the point itself available to the brush, even when painting
      // a new region over an existing one. Stack coincident labels.
      const x=(1+v.x)*canvas.clientWidth/2, y=(1-v.y)*canvas.clientHeight/2;
      let line=16;
      while (placed.some(q=>Math.abs(q.x-x)<28 && Math.abs(q.y-y+line)<28)) line+=29;
      placed.push({x,y:y-line});
      pin.style.left=x+'px';
      pin.style.top=(y-line)+'px';
      pin.style.setProperty('--pin-line',line+'px');
    }
    if (draft) drawCurve();
  };
  function updateView() {
    draw(false);
    overlay.layout();
  }
  controls.addEventListener('change', updateView);
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    const scale = bounds ? 1.06*bounds.diagonal/Math.min(w,h) : Math.max(239 / w, 180 / h);
    camera.left = -w * scale / 2;
    camera.right = -camera.left;
    camera.top = h * scale / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    overlay.fitPinned();
    draw();
    overlay.layout();
  }).observe(canvas);
  $('home').onclick = () => controls.reset();
  const colors = new T.BufferAttribute(new Float32Array(positionsMm.length * 3), 3);
  geometry.setAttribute('color', colors);
  const display=displaySettings({scene,renderer,surface,wire,grid,marker,light,colors,camera,controls,draw,base:positionsMm});
  let currentPoints=positionsMm;
  const clay = new T.Color(0xebb48e), highlight = new T.Color(0xff863c), fixed = new T.Color(0x51bdb3);
  const color = new T.Color();
  const blue = new T.Color(0x378bff);
  let previousPaint;
  function paint(weights, protectedIds, mask = config.mask, target = config.target ?? config.reviewTarget, others = config.otherRegions) {
    paintedMask=protectedIds ? mask : null;
    // Restore the old highlight as well as drawing the new one. Use a full
    // pass for dense selections instead of building a mesh-sized Set.
    const sets=[weights,protectedIds,paintedMask,target,others].filter(Boolean);
    const sparse=sets.reduce((n,s)=>n+s.size,0)<colors.count/4;
    const active=sparse ? new Set() : null;
    if (active) for (const group of sets) for (const i of group.keys()) active.add(i);
    const ids=active && previousPaint;
    if (ids) for (const i of active) ids.add(i);
    previousPaint=active;
    let lo=colors.count,hi=-1;
    for (const id of ids ?? positionsMm.keys()) {
      color.copy(clay);
      if (target?.has(id)) color.copy(blue);
      else if (others?.has(id)) color.setHex(0x899ec8);
      if (weights?.has(id)) color.lerp(target ? (config.erase ? clay : blue) : highlight, .38 + .5 * weights.get(id));
      if (protectedIds?.has(id)) {
        if (graph.boundary.has(id) || mask.has(id)) color.copy(fixed);
        else if (config.aiLocks.has(id)) color.setHex(0xaca2e9);
      } else if (protectedIds && mask.has(id)) color.copy(fixed);
      colors.setXYZ(id, color.r, color.g, color.b);
      lo=Math.min(lo,id); hi=Math.max(hi,id);
    }
    if (hi<0) return;
    if (accelerated) accelerated.upload(colors,lo,hi);
    else colors.needsUpdate = true;
  }
  function shape(points,ids) {
    currentPoints=points;
    if (accelerated) return accelerated.update(points,ids);
    const position = geometry.attributes.position;
    points.forEach(([x,y,z], i) => position.setXYZ(i,x,y,z));
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
  }
  // Keep the committed basis separate from a transient stroke or curve.
  // Cancellation and a smaller curve radius must undo old preview vertices.
  let config, drag, start, hover, displayed=positionsMm, draft, previewIds;
  function show(next = config) {
    if (draft && next.editRevision !== config.editRevision) {
      draft = null;
      $('failure').hidden = false;
      $('failure').textContent = tr('別の編集で作業版が変わったため、未確定のカーブを解除しました。');
    }
    const changed=config!==next;
    config = next;
    if (drag) return;
    indicateBrush();
    const { points, weights, locked, selected, editable, mode } = config;
    if (changed) setPins(config.regions,config.regionIndex,points);
    hover = null;
    curveUI();
    roundUI();
    const guiding = mode==='curve' || mode==='target';
    paint(guiding ? null : weights, locked);
    marker.visible = !guiding && selected != null;
    if (marker.visible) marker.position.fromArray(points[selected]);
    if (draft) return previewCurve();
    if (points!==displayed || previewIds) {
      const ids=points===displayed ? previewIds
        : config.patch?.base===displayed ? new Set(config.patch.ids) : null;
      if (ids && previewIds && ids!==previewIds) for (const i of previewIds) ids.add(i);
      shape(points,ids);
      previewIds=null;
    }
    displayed = points;
    canvas.style.cursor = editable ? (mode === 'grab' ? 'grab' : 'crosshair') : 'move';
    draw();
  }

  const ray = new T.Raycaster();
  function pick(e) {
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera({
      x: 2 * (e.clientX - box.left) / box.width - 1,
      y: 1 - 2 * (e.clientY - box.top) / box.height
    }, camera);
    const hit = accelerated ? accelerated.pick(ray.ray,display.visible,config.hideMask)
      : ray.intersectObject(surface).find(h=>display.visible(h.point));
    if (!hit) return null;
    const { a, b, c } = hit.face;
    const distance = i => new T.Vector3().fromBufferAttribute(geometry.attributes.position, i).distanceToSquared(hit.point);
    return [a,b,c].filter(i=>display.visible(new T.Vector3().fromBufferAttribute(geometry.attributes.position,i)))
      .sort((u,v)=>distance(u)-distance(v))[0] ?? null;
  }
  function resetHover() {
    if (hover != null && !drag) show();
  }
  canvas.addEventListener('pointerleave', resetHover);
  function options({shiftKey,ctrlKey}) {
    let brush = config.mode;
    if (brush === 'target') brush = 'mask';
    if (brush === 'mask' && shiftKey !== config.erase) brush = 'erase';
    if (brush==='inflate' || brush==='deflate') {
      if (shiftKey) brush='smooth';
      else if (ctrlKey) brush=brush==='inflate'?'deflate':'inflate';
    }
    const opts={brush,radiusMm:config.radius,strength:config.strength,mirror:config.mirror};
    if (brush==='smooth') {
      opts.strength=config.smoothStrength;
      if (config.smoothMode!=='normal') opts.smoothMode=config.smoothMode;
    }
    return opts;
  }
  let modifiers={},temporary;
  function indicateBrush() {
    const active=config?.editable && (config.mode==='inflate'||config.mode==='deflate');
    const name=active && (drag?.opts?.brush ?? options(modifiers).brush);
    const next=name && name!==config.mode ? $(name) : null;
    if (next===temporary) return;
    temporary?.classList.remove('temporary');
    next?.classList.add('temporary');
    temporary=next;
  }
  function updateModifiers(e) {
    modifiers=e && !e.altKey && !e.target?.closest?.('dialog,textarea,[contenteditable=true]')
      ? {ctrlKey:e.ctrlKey,shiftKey:e.shiftKey} : {};
    indicateBrush();
  }
  window.addEventListener('keydown',updateModifiers);
  window.addEventListener('keyup',updateModifiers);
  window.addEventListener('blur',()=>updateModifiers());
  function makeStroke(opts) {
    return beginStroke(graph, positionsMm, config.points, config.target ?? config.mask, opts);
  }
  function scale() {
    return (camera.top - camera.bottom) / (canvas.clientHeight * camera.zoom);
  }
  // First stroke picks surface anchors. The second stroke is a screen-space
  // guide, so it may pass outside the silhouette without losing depth.
  const project = p => {
    const v = new T.Vector3(...p).project(camera);
    return [(1+v.x)*canvas.clientWidth/2,(1-v.y)*canvas.clientHeight/2];
  };
  const length = (p,q) => Math.hypot(p[0]-q[0],p[1]-q[1]);
  const polyline = (name,points) => $(name).setAttribute('points',points.join(' '));
  $('curveBar').insertBefore($('roundControl'),$('cancelCurve'));
  function roundUI() {
    $('roundControl').hidden=!draft;
    if (!draft) return;
    const value=draft.rounding;
    $('rounding').value = value;
    $('roundValue').value = value+'%';
    $('roundMore').disabled = value===100;
  }
  function setRounding(value) {
    if (drag || !draft) return;
    draft.beforeRound ??= draft.snapshot();
    draft.rounding = value;
    previewCurve();
    roundUI();
  }
  function endRounding() {
    if (!draft?.beforeRound) return;
    if (draft.beforeRound.rounding!==draft.rounding) draft.remember(draft.beforeRound);
    draft.beforeRound = null;
    onDraftChange();
  }
  $('rounding').oninput = e=>setRounding(e.target.valueAsNumber);
  $('rounding').onchange = endRounding;
  $('roundMore').onclick = e=>{
    setRounding(Math.min(100,$('rounding').valueAsNumber+25));
    endRounding();
    if (e.detail) $('rounding').focus({preventScroll:true});
  };
  function curveUI() {
    const enabled = config.editable && config.mode==='curve';
    $('curveBar').hidden = !enabled;
    $('curveOverlay').toggleAttribute('hidden',!enabled);
    $('views').hidden = enabled;
    $('cancelCurve').hidden = $('applyCurve').hidden = !draft;
    if (!draft) {
      $('curveStep').textContent = tr('動かす部分をなぞる');
      $('handles').replaceChildren();
      $('curveLinks').removeAttribute('d');
      polyline('curveBase',[]);
      polyline('curveShape',[]);
    }
  }
  function drawCurve() {
    const path = points=>new T.CatmullRomCurve3(points,false,'catmullrom')
      .getPoints(points.length*10).map(p=>project(p.toArray()));
    const source=draft.ids.map(id=>project(config.points[id]));
    $('handles').toggleAttribute('hidden',!!drag?.path);
    $('curveLinks').toggleAttribute('hidden',!!drag?.path);
    polyline('curveBase',source);
    const target=draft.drawnPath ? draft.drawnPath.map(p=>project(p.toArray())) : path(draft.target);
    polyline('curveShape',drag?.path ? roundedLine(drag.path,draft.rounding) : target);
    draft.screen = draft.handles.map(p=>project(p.toArray()));
    const links = draft.screen.map((p,i)=>{
      const q = project(draft.target[i].toArray());
      return length(p,q)>6 ? 'M'+p+'L'+q : '';
    });
    $('curveLinks').setAttribute('d',links.join(' '));
    const nodes = $('handles');
    draft.screen.forEach(([x,y],i)=>{
      const dot = nodes.children[i] ?? nodes.appendChild(document.createElementNS('http://www.w3.org/2000/svg','circle'));
      dot.setAttribute('cx',x);
      dot.setAttribute('cy',y);
      dot.setAttribute('r',drag?.knot===i ? 8 : 6);
      dot.setAttribute('class',draft.fixed[i] ? 'fixed' : drag?.knot===i ? 'active' : '');
    });
  }
  function previewCurve() {
    const result = draft.evaluate(config,graph);
    const ids=new Set(result.weights.keys());
    if (previewIds) for (const i of ids) previewIds.add(i);
    shape(result.points,displayed===config.points ? previewIds ?? ids : null);
    displayed=config.points;
    previewIds=ids;
    $('applyCurve').disabled = !result.changed;
    $('curveStep').textContent = drag?.path ? tr('仕上がり線を描画中')
      : result.changed ? tr('目標まで ')+Math.round(config.strength*100)+'%' : tr('白い点を動かす・線を描き直す');
    canvas.style.cursor = drag ? 'grabbing' : 'crosshair';
    draw();
  }
  function curveTravel(op) {
    if (drag || !draft?.[op].length) return;
    draft[op==='undo' ? 'redo' : 'undo'].push(draft.snapshot());
    Object.assign(draft,draft[op].pop());
    roundUI();
    previewCurve();
    onDraftChange();
  }
  function finishCurve(commit) {
    if (!draft || drag) return;
    const input = draft.input;
    draft = null;
    curveUI();
    roundUI();
    if (commit) onStroke(input);
    else { show(); onDraftChange(); }
  }
  $('applyCurve').onclick = ()=>finishCurve(true);
  $('cancelCurve').onclick = ()=>finishCurve(false);
  function knotAt(e) {
    const box = canvas.getBoundingClientRect();
    const p = [e.clientX-box.left,e.clientY-box.top];
    let found = -1, best = e.pointerType==='touch' ? 15 : 10;
    draft.screen.forEach((q,i)=>{
      const d = length(p,q);
      if (!draft.fixed[i] && d<best) { best=d; found=i; }
    });
    return found;
  }
  function dragCurve(e) {
    if (!draft) {
      const {ids} = drag;
      visit(drag.last ?? e,e,Math.max(2,2/scale()),id=>{
        if (id!==null && ids.length<128 && !ids.includes(id)) ids.push(id);
      });
      drag.last = e;
      polyline('curveShape',ids.map(id=>project(config.points[id])));
      return;
    }
    if (drag.path) {
      const rect=canvas.getBoundingClientRect();
      const p=[e.clientX-rect.left,e.clientY-rect.top];
      if (drag.path.length && length(drag.path.at(-1),p)<1) return;
      drag.path.push(p);
      const drawing=captureDrawing(drag.path);
      if (drawing) {
        draft.drawing=drawing;
        draft.offsets=draft.knots.map(()=>new T.Vector3());
        previewCurve();
      }
      return;
    }
    const {knot,before} = drag;
    const dx = e.clientX-start.clientX, dy = start.clientY-e.clientY;
    const motion = new T.Vector3(dx,dy,0).applyQuaternion(camera.quaternion).multiplyScalar(scale());
    draft.offsets[knot] = before.offsets[knot].clone().add(motion).clampLength(0,99);
    previewCurve();
  }
  function endCurveDrag() {
    const {ids,knot,before,path} = drag;
    drag = start = null;
    controls.enabled = true;
    if (ids) {
      if (ids.length<3) {
        curveUI();
        $('curveStep').textContent = tr('もう少し長くなぞってください');
        return;
      }
      draft = new CurveDraft(ids,config.points,graph,config.mask);
    } else if (path) {
      if (draft.drawing!==before.drawing) {
        draft.remember(before);
      }
    } else if (before.offsets[knot].distanceTo(draft.offsets[knot])>1e-9) {
      draft.remember(before);
    }
    show();
    onDraftChange();
  }
  function samplePath(path) {
    const distance = [0];
    for (let i=1;i<path.length;i++) distance.push(distance[i-1]+length(path[i-1],path[i]));
    return distance;
  }
  // Sample in ascending arc-length order, skipping coincident positions.
  function alongPath(path,distances) {
    let j = 1;
    return fraction=>{
      if (fraction<=0) return new T.Vector2(...path[0]);
      if (fraction>=1) return new T.Vector2(...path.at(-1));
      const d = distances.at(-1)*fraction;
      while (j<path.length-1 && distances[j]<=d) j++;
      const t = (d-distances[j-1])/(distances[j]-distances[j-1]);
      const a = path[j-1], b = path[j];
      return new T.Vector2(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t);
    };
  }
  function roundedLine(path,rounding) {
    if (!rounding || path.length<3) return path;
    // Equal arc-length spacing makes the corner width independent of pointer speed.
    const sample = alongPath(path,samplePath(path));
    const samples = Array.from({length:33},(_,i)=>sample(i/32));
    return roundCorners(samples,rounding,12).map(p=>p.toArray());
  }
  function captureDrawing(path) {
    const source=draft.ids.map(id=>project(config.points[id]));
    const travel=samplePath(source);
    if (travel.at(-1)<1 || samplePath(path).at(-1)<4) return null;
    const cost=(a,b)=>length(source[0],a)+length(source.at(-1),b);
    const reverse=cost(path[0],path.at(-1))>cost(path.at(-1),path[0]);
    // Freeze the drawing plane. Orbiting afterwards must not change the result.
    const orientation=camera.quaternion.clone(),mmPerPixel=scale();
    return rounding=>{
      const target=roundedLine(path,rounding);
      const sample=alongPath(target,samplePath(target));
      return source.map(([x,y],i)=>{
        const t=travel[i]/travel.at(-1);
        const p=sample(reverse ? 1-t : t);
        return new T.Vector3(p.x-x,y-p.y,0).applyQuaternion(orientation)
          .multiplyScalar(mmPerPixel).clampLength(0,99);
      });
    };
  }
  function visit(from,to,spacing,fn) {
    const dx = to.clientX-from.clientX, dy = to.clientY-from.clientY;
    const count = Math.max(1,Math.min(64,Math.ceil(Math.hypot(dx,dy)/spacing)));
    for (let i=1;i<=count;i++) {
      fn(pick({clientX:from.clientX+dx*i/count,clientY:from.clientY+dy*i/count}));
    }
  }

  function repeat() {
    if (!drag || !drag.timer || drag.hit === null || drag.centers.length>=512) return;
    const {action,opts,centers,hit} = drag;
    opts.splits.push(centers.length);
    action.advance();
    action.add(hit);
    centers.push(hit);
    drag.visited = new Set([hit]);
    showStroke();
  }
  function preview(e) {
    if (drag.curve) return dragCurve(e);
    const { action, opts, centers, last, id } = drag;
    let delta;
    if (opts.brush === 'grab') {
      const dx = e.clientX - start.clientX, dy = start.clientY - e.clientY;
      const move = new T.Vector3(dx,dy,0);
      if (e.shiftKey && (drag.axis || move.length()>2)) {
        drag.axis ??= Math.abs(dx)>Math.abs(dy) ? 'x' : 'y';
        move[drag.axis==='x' ? 'y' : 'x'] = 0;
        $('guide').textContent = drag.axis==='x' ? tr('左右に固定 ・ Shift を離すと自由移動') : tr('上下に固定 ・ Shift を離すと自由移動');
      } else if (!e.shiftKey) {
        drag.axis = null;
        $('guide').textContent = drag.guide;
      }
      move.applyQuaternion(camera.quaternion);
      if (move.length() <= 2 || graph.boundary.has(id) || config.mask.has(id)) move.set(0,0,0);
      delta = move.multiplyScalar(scale()).clampLength(0,99).toArray();
      opts.deltaMm = delta;
    } else if (last) {
      if (e.clientX===last.clientX && e.clientY===last.clientY) return;
      const before = centers.length;
      visit(last,e,Math.max(3, opts.radiusMm*.3/scale()),hit=>{
        drag.hit = hit;
        if (hit===null || centers.length>=512 || drag.visited.has(hit)) return;
        drag.visited.add(hit);
        if (centers.at(-1)===hit) return;
        centers.push(hit);
        action.add(hit);
      });
      drag.last = e;
      if (before === centers.length) return;
    }
    drag.last = e;
    showStroke(delta);
  }
  function showStroke(delta) {
    const {action,opts,id} = drag;
    const result = action.preview(delta);
    const masking=opts.brush==='mask'||opts.brush==='erase';
    if (!masking) {
      shape(result.points,action.weights);
      previewIds=action.affected;
    }
    if (config.target) paint(null, config.locked, config.mask, result.mask);
    else if (masking || !drag.painted) paint(delta ? action.weights : null, config.locked, result.mask);
    drag.painted=true;
    marker.visible = Boolean(delta);
    if (marker.visible) marker.position.fromArray(result.points[id]);
    draw();
  }
  // A brush captures its first pointer before OrbitControls sees it. When a
  // second finger lands, cancel the preview and navigate until both lift.
  const fingers=new Map();
  const notice=$('brushNotice');
  let noticeTimer;
  function explainProtection(e,id) {
    clearTimeout(noticeTimer);
    notice.hidden=true;
    const {mode,mask,target,aiLocks}=config;
    if (mode==='mask' || mode==='curve' || (target && config.erase)) return;
    const reason=mask.has(id) ? tr('マスクで保護中') : graph.boundary.has(id) ? tr('外周を固定中')
      : target && aiLocks.has(id) ? tr('AI 案の変更を保護中') : '';
    if (!reason) return;
    const rect=canvas.getBoundingClientRect();
    notice.textContent=reason;
    notice.hidden=false;
    const x=e.clientX-rect.left, y=e.clientY-rect.top;
    notice.style.left=T.MathUtils.clamp(x-notice.offsetWidth/2,4,rect.width-notice.offsetWidth-4)+'px';
    notice.style.top=(y<56 ? y+20 : y-52)+'px';
    noticeTimer=setTimeout(()=>{notice.hidden=true;},1450);
  }
  let pinch=null;
  function span() {
    const [a,b]=fingers.values();
    return {x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,
      distance:Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY))};
  }
  canvas.addEventListener('pointerdown',e=>{
    if (e.pointerType!=='touch') return;
    fingers.set(e.pointerId,e);
    if (!pinch && fingers.size===2 && drag && start?.pointerType==='touch') {
      cancel();
      pinch=span();
    }
    if (pinch) {
      canvas.setPointerCapture(e.pointerId);
      e.stopImmediatePropagation();
      if (fingers.size===2) pinch=span();
    } else if (fingers.size>1) start=null;
  },true);
  canvas.addEventListener('pointermove',e=>{
    const prev=fingers.get(e.pointerId);
    if (!prev) return;
    fingers.set(e.pointerId,e);
    if (!pinch) return;
    e.stopImmediatePropagation();
    if (fingers.size===1) {
      // Continue orbiting after a pinch, even when the mesh fills the screen.
      const offset=camera.position.clone().sub(controls.target);
      const polar=new T.Spherical().setFromVector3(offset);
      const radians=2*Math.PI/canvas.clientHeight;
      polar.theta-=(e.clientX-prev.clientX)*radians;
      polar.phi-=(e.clientY-prev.clientY)*radians;
      camera.position.setFromSpherical(polar.makeSafe()).add(controls.target);
      controls.update();
      return;
    }
    if (fingers.size!==2) return;
    const next=span(), rect=canvas.getBoundingClientRect();
    const x=rect.left+rect.width/2, y=rect.top+rect.height/2;
    const before=scale();
    camera.zoom=T.MathUtils.clamp(camera.zoom*next.distance/pinch.distance,controls.minZoom,controls.maxZoom);
    camera.updateProjectionMatrix();
    const after=scale();
    const shift=new T.Vector3((pinch.x-x)*before-(next.x-x)*after,
      (y-pinch.y)*before-(y-next.y)*after,0).applyQuaternion(camera.quaternion);
    controls.target.add(shift);
    camera.position.add(shift);
    pinch=next;
    controls.update();
    updateView();
  },true);
  function lift(e) {
    if (!fingers.delete(e.pointerId) || !pinch) return;
    e.stopImmediatePropagation();
    if (fingers.size===2) pinch=span();
    if (!fingers.size) pinch=null;
  }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(event,lift,true);
  window.addEventListener('blur',()=>{ fingers.clear(); pinch=null; });
  canvas.addEventListener('pointerdown', e => {
    if (drag) { e.stopImmediatePropagation(); return; }
    start = null;
    if (!config?.editable || !e.isPrimary || e.button !== 0 || e.altKey) return;
    start = e;
    const knot = draft ? knotAt(e) : -1;
    const id = knot<0 ? pick(e) : null;
    // A new outline can start just outside the surface. Keep the rest of
    // the background available for orbiting, even with a draft in progress.
    if (id===null && knot<0) {
      const box=canvas.getBoundingClientRect();
      const p=[e.clientX-box.left,e.clientY-box.top];
      if (!draft || !draft.screen.some(q=>length(p,q)<56)) { start=null; return; }
    }
    e.stopImmediatePropagation();
    canvas.setPointerCapture(e.pointerId);
    controls.enabled = false;
    explainProtection(e,id);
    const opts = options(e);
    updateModifiers(e);
    if (opts.brush==='curve') {
      drag = draft ? {curve:true,knot,before:draft.snapshot(),path:knot<0 ? [] : null} : {curve:true,ids:[id]};
      dragCurve(e);
      return;
    }
    const action = makeStroke(opts);
    action.add(id);
    drag = { id, action, opts, centers:[id], visited:new Set([id]), hit:id, guide:$('guide').textContent };
    if (config.advanced && flowBrushes.includes(opts.brush)) {
      opts.splits = [];
      drag.timer = setInterval(repeat,120);
    }
    if (opts.brush === 'grab') canvas.style.cursor = 'grabbing';
    preview(e);
  }, true);
  canvas.addEventListener('pointermove', e => {
    if (drag && start?.pointerId === e.pointerId) return preview(e);
    if (e.buttons || !config?.editable) return;
    if (config.mode==='curve') {
      canvas.style.cursor = draft && knotAt(e)>=0 ? 'grab' : 'crosshair';
      return;
    }
    const id = e.altKey ? null : pick(e);
    if (id === hover) return;
    if (id === null) return resetHover();
    hover = id;
    const opts = options(e);
    const action = makeStroke(opts);
    action.add(id);
    if (config.target && opts.brush === 'erase') paint(null, config.locked, config.mask, action.preview().mask);
    else paint(action.weights, config.locked);
    marker.visible = false;
    draw(false);
  });
  function cancel() {
    start = null;
    if (!drag) return;
    if (drag.curve && draft) Object.assign(draft,drag.before);
    clearInterval(drag.timer);
    if (drag.guide) $('guide').textContent = drag.guide;
    drag = null;
    controls.enabled = true;
    show();
  }
  window.addEventListener('keydown', e => {
    if (e.key!=='Escape' || $('smoothDialog').open) return;
    if (drag) cancel();
    else if (draft) finishCurve(false);
  });
  window.addEventListener('blur', cancel);
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('lostpointercapture', cancel);
  canvas.addEventListener('pointerup', e => {
    if (start?.pointerId !== e.pointerId) return;
    if (drag) {
      preview(e);
      if (drag.curve) return endCurveDrag();
      const { action, opts, centers } = drag;
      clearInterval(drag.timer);
      $('guide').textContent = drag.guide;
      drag = start = null;
      updateModifiers(e);
      controls.enabled = true;
      if (config.target) onTarget(action.preview().mask);
      else if (action.changed()) onStroke({ ...opts, centers });
      else onSelect(centers.at(-1));
    } else {
      if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) <= 4) {
        const id = pick(e);
        if (id !== null) onSelect(id);
      }
      start = null;
    }
  });
  function cameraState() {
    return {
      projection: 'orthographic', position: camera.position.toArray(), target: controls.target.toArray(),
      quaternion: camera.quaternion.toArray(), zoom: camera.zoom,
      viewport: [canvas.clientWidth, canvas.clientHeight],
      frustum: [camera.left, camera.right, camera.top, camera.bottom, camera.near, camera.far]
    };
  }
  function curveHistory() {
    return draft && {undo:draft.undo.length>0, redo:draft.redo.length>0};
  }
  function captureRegion() {
    if (drag || pinch || !config?.target?.size || !canvas.clientWidth || !canvas.clientHeight)
      throw new Error(tr('3D 表示で範囲を塗ってから撮影してください。'));
    // Read only our WebGL canvas, immediately after rendering without hover.
    // No browser chrome, reference overlays or other windows are captured.
    const image=document.createElement('canvas');
    const ratio=Math.min(1,640/Math.max(canvas.width,canvas.height));
    image.width=Math.max(1,Math.round(canvas.width*ratio));
    image.height=Math.max(1,Math.round(canvas.height*ratio));
    const ctx=image.getContext('2d');
    ctx.fillStyle='#222a32';
    ctx.fillRect(0,0,image.width,image.height);
    paint(null,config.locked,config.mask,config.target,null);
    draw(false);
    ctx.drawImage(canvas,0,0,image.width,image.height);
    paint(null,config.locked);
    draw(false);
    const jpeg=image.toDataURL('image/jpeg',.85).split(',')[1];
    if (!jpeg || jpeg.length>400000) throw new Error(tr('撮影できませんでした。表示を調整して再度お試しください。'));
    return {camera:cameraState(),jpeg};
  }
  return { show, cameraState, captureRegion, curveHistory, curveTravel, overlay, toggleWire:display.toggleWire,
    isDragging: () => Boolean(drag || pinch), suspend: () => { config.editable = false; } };
}

// The two visible images own their object URLs. Saved views retain the Blob
// or the attached JPEG, never an object URL owned by another view.
function referenceImage(img, source) {
  if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  if (!source) {
    img.removeAttribute('src');
    img.alt = '';
    return;
  }
  const {blob,src,w,h,crop:[left,top,cw,ch],name} = source;
  img.style.width = w / cw * 100 + '%';
  img.style.height = h / ch * 100 + '%';
  img.style.left = -left / cw * 100 + '%';
  img.style.top = -top / ch * 100 + '%';
  img.alt = name;
  img.src = src || URL.createObjectURL(blob);
}

// A screen-facing reference plane. Its anchor and size are in model units,
// so panning, zooming and panel resizes keep a tracing registered.
function createImageOverlay(canvas, camera, controls, scale, draw) {
  const bar = $('overlayBar'), layer = $('overlayLayer'), frame = $('overlayFrame'), img = $('overlayImage');
  const anchor = new T.Vector3(), pointers = new Map();
  const pinned = createPinnedView(draw, restorePin, snapshot, () => visible(false));
  let source, alignedView, width, zoom = 1, angle = 0, aligning = false;
  const pixels = () => width * zoom / scale();
  function layout() {
    if (!source || layer.hidden || !canvas.clientHeight) return;
    const point = anchor.clone().project(camera);
    frame.style.left = (1 + point.x) * 50 + '%';
    frame.style.top = (1 - point.y) * 50 + '%';
    frame.style.width = pixels() + 'px';
    frame.style.height = pixels() * source.aspect + 'px';
    frame.style.transform = 'translate(-50%,-50%) rotate(' + angle + 'deg)';
    $('overlayScale').textContent = Math.round(zoom * 100) + '%';
    $('overlayDegrees').value = angle + '°';
    $('overlayAngle').value = angle;
    $('overlayOut').disabled = zoom <= .05;
    $('overlayIn').disabled = zoom >= 8;
  }
  function remember() {
    alignedView = { position:camera.position.clone(), target:controls.target.clone(), zoom:camera.zoom };
  }
  function reset() {
    if (!source) return;
    anchor.copy(controls.target);
    width = Math.min(2*camera.right*.8, 2*camera.top*.8/source.aspect) / camera.zoom;
    if (source.points?.length) {
      const bounds = new T.Box3(), inverse = camera.quaternion.clone().invert();
      for (const p of source.points) bounds.expandByPoint(new T.Vector3(...p).applyQuaternion(inverse));
      bounds.getCenter(anchor).applyQuaternion(camera.quaternion);
      const span = bounds.getSize(new T.Vector3());
      width = Math.max(12, Math.max(span.x, span.y / source.aspect) * 1.06);
    }
    zoom = 1;
    angle = 0;
    remember();
    layout();
  }
  function align(on) {
    if (aligning && !on) remember();
    pointers.clear();
    aligning = on;
    layer.classList.toggle('align', on);
    $('alignTools').hidden = !on;
    $('alignImage').setAttribute('aria-pressed', on);
    $('alignImage').textContent = on ? tr('位置を確定') : tr('位置合わせ');
    $('restoreImageView').disabled = on;
  }
  function visible(on) {
    if (!on) align(false);
    if (on) {
      bar.hidden=false;
      $('viewShelf').hidden=true;
    }
    layer.hidden = !on;
    $('overlayEye').setAttribute('aria-pressed', on);
    $('opacity').disabled = !on;
    pinned.buttons(source);
    layout();
  }
  function remove() {
    removedPins=null;
    $('viewShelf').hidden=true;
    source = alignedView = null;
    pinned.clear();
    visible(false);
    referenceImage(img,null);
    bar.hidden = true;
  }
  function setSource(next) {
    if (source === next) return;
    source = next;
    referenceImage(img,source);
    $('overlayEye').title = source.name + tr(' ・ 表示切り替え (R)');
  }
  function show({blob, src, name, w, h, crop = [0,0,w,h], points, id, mark, annotation}) {
    removedPins=null;
    align(false);
    setSource({blob,src,name,w,h,crop,id,mark,annotation,points,aspect:crop[3]/crop[2]});
    bar.hidden = false;
    reset();
    visible(true);
    opacity();
  }
  function opacity() {
    img.style.opacity = $('opacity').valueAsNumber / 100;
    $('opacityValue').value = $('opacity').value + '%';
  }
  $('opacity').oninput = opacity;
  $('overlayEye').onclick = () => visible(layer.hidden);
  $('alignImage').onclick = () => { visible(true); align(!aligning); };
  $('overlayReset').onclick = reset;
  $('axisView').onchange = e => {
    const distance = camera.position.distanceTo(controls.target);
    camera.position.copy(controls.target);
    camera.position[e.target.value] += distance;
    controls.update();
    e.target.value = '';
    $('alignImage').focus();
  };
  // Closing the overlay keeps the pins (including any selected for an AI request).
  // Clearing all pins has its own undo, separate from model history.
  let removedPins=null;
  function shelf() {
    const n=pinned.views.length;
    $('viewShelf').hidden=!n && !removedPins;
    $('showPins').textContent=tr('固定視点を開く（')+n+tr('）');
    $('showPins').hidden=$('clearPins').hidden=!n;
    $('undoPins').hidden=$('dismissPins').hidden=!removedPins;
  }
  function minimize() {
    if (!pinned.views.length) return remove();
    visible(false);
    pinned.show(false);
    bar.hidden=true;
    shelf();
  }
  $('removeOverlay').onclick=minimize;
  $('showPins').onclick=()=>{
    $('viewShelf').hidden=true;
    bar.hidden=false;
    pinned.show(true);
  };
  $('clearPins').onclick=()=>{
    removedPins={views:[...pinned.views],settings:pinned.settings()};
    pinned.clear();
    shelf();
  };
  $('undoPins').onclick=()=>{
    pinned.load(removedPins.views,removedPins.settings);
    removedPins=null;
    $('showPins').click();
  };
  $('dismissPins').onclick=remove;
  function snapshot() {
    return {camera:camera.clone(), target:controls.target.clone(), anchor:anchor.clone(),
      width, zoom, angle, source, viewport:[canvas.clientWidth,canvas.clientHeight],
      opacity:layer.hidden ? 0 : $('opacity').valueAsNumber,
      level:$('opacity').valueAsNumber};
  }
  $('pinView').onclick = () => {
    if (pinned.toggle()) return;
    remember();
    pinned.save(snapshot());
    visible(false);
  };
  function restorePin(pin, exchange = false) {
    align(false);
    setSource(pin.source);
    $('opacity').value = pin.opacity || pin.level;
    opacity();
    angle = pin.angle;
    zoom = pin.zoom;
    width = pin.width;
    anchor.copy(pin.anchor);
    alignedView = {position:pin.camera.position, target:pin.target, zoom:pin.camera.zoom};
    restoreView();
    if (exchange && !pin.opacity) visible(false);
  }
  $('restoreImageView').onclick = restoreView;
  function restoreView() {
    camera.position.copy(alignedView.position);
    controls.target.copy(alignedView.target);
    camera.zoom = alignedView.zoom;
    camera.updateProjectionMatrix();
    controls.update();
    camera.updateMatrixWorld();
    controls.dispatchEvent({type:'change'});
    visible(true);
  };
  function translate(dx, dy) {
    anchor.add(new T.Vector3(dx, -dy, 0).multiplyScalar(scale()).applyQuaternion(camera.quaternion));
  }
  function resize(factor, at) {
    const next = T.MathUtils.clamp(zoom * factor, .05, 8);
    if (at) {
      const box = frame.getBoundingClientRect();
      const k = 1 - next / zoom;
      translate((at.x - box.x - box.width/2) * k, (at.y - box.y - box.height/2) * k);
    }
    zoom = next;
  }
  $('overlayAngle').oninput = e => { angle = e.target.valueAsNumber; layout(); };
  $('overlayScale').onclick = () => { zoom = 1; layout(); };
  $('overlayIn').onclick = () => { resize(1.15); layout(); };
  $('overlayOut').onclick = () => { resize(1/1.15); layout(); };
  layer.addEventListener('wheel', e => {
    if (!aligning || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    resize(Math.exp(-T.MathUtils.clamp(e.deltaY,-180,180) * (e.shiftKey ? .00025 : .0015)),e);
    layout();
  }, {passive:false});
  layer.onpointerdown = e => {
    if (!aligning || e.button !== 0 || pointers.size > 1) return;
    e.preventDefault();
    layer.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,new T.Vector2(e.clientX,e.clientY));
  };
  layer.onpointermove = e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const next = new T.Vector2(e.clientX,e.clientY);
    const other = [...pointers.values()].find(v=>v !== p);
    if (other) {
      const d = p.distanceTo(other);
      if (d > 5) resize(next.distanceTo(other)/d,p.clone().lerp(other,.5));
      translate((next.x-p.x)/2,(next.y-p.y)/2);
    } else translate(next.x-p.x,next.y-p.y);
    p.copy(next);
    layout();
  };
  layer.onpointerup = layer.onpointercancel = layer.onlostpointercapture = e => pointers.delete(e.pointerId);
  window.addEventListener('blur',()=>pointers.clear());
  window.addEventListener('keydown',e=>{
    if (!source || removedPins || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
      e.target.closest('textarea,select,#refLabel,[contenteditable=true],dialog')) return;
    if (e.key.toLowerCase() === 'r' && !e.repeat) visible(layer.hidden);
    else if (aligning && e.key === 'Escape') align(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  },true);
  function session() {
    const sources = [];
    function pack(v) {
      if (!sources.includes(v.source)) sources.push(v.source);
      return {camera:viewCamera(v), source:sources.indexOf(v.source), anchor:v.anchor.toArray(),
        width:v.width,zoom:v.zoom,angle:v.angle,opacity:v.opacity,level:v.level,
        diff:v.diff,threshold:v.threshold};
    }
    const main = source && !removedPins ? pack(snapshot()) : null;
    const views = pinned.views.map(pack);
    return {main,views,minimized:bar.hidden && views.length>0,...pinned.settings(),sources:sources.map(({blob,points,...s})=>s)};
  }
  function prepare(data,images,mainCamera) {
    const sources = data.sources.map(s=>{
      const entry = images.find(i=>i.id===s.id);
      if (!entry && !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(s.src)) throw new Error('bad_project');
      if (![s.w,s.h,...s.crop.slice(2)].every(n=>Number.isFinite(n)&&n>0)) throw new Error('bad_project');
      return {...s,blob:entry?.blob,src:entry?undefined:s.src};
    });
    function unpack(v) {
      const c = v.camera;
      const cam = new T.OrthographicCamera(...c.frustum);
      cam.position.fromArray(c.position);
      cam.quaternion.fromArray(c.quaternion);
      cam.zoom = c.zoom;
      cam.updateProjectionMatrix();
      const target = new T.Vector3(...c.target);
      if (v.source!=null && !sources[v.source]) throw new Error('bad_project');
      return {...v,camera:cam,viewport:c.viewport,target,anchor:new T.Vector3(...(v.anchor??[])),source:sources[v.source]};
    }
    const views = data.views.map(unpack), main = unpack(data.main ?? {camera:mainCamera});
    if (views.length && !views[data.index]) throw new Error('bad_project');
    return () => {
      remove();
      if (data.main) {
        bar.hidden = false;
        restorePin(main,true);
      } else {
        camera.position.copy(main.camera.position);
        controls.target.copy(main.target);
        camera.zoom = main.camera.zoom;
        camera.updateProjectionMatrix();
        controls.update();
      }
      pinned.load(views,data);
      if (data.minimized) minimize();
    };
  }
  return {show, layout, session, prepare, views:pinned.views, viewName:pinned.viewName,
    drawPinned:pinned.render, fitPinned:pinned.fit, forget(id,mark) {
    const matches = s => id === s?.id && (!mark || mark === s.mark);
    if (removedPins?.views.some(v=>matches(v.source))) return remove();
    const remaining = pinned.forget(matches);
    if (matches(source)) {
      if (remaining) restorePin(remaining,true);
      else remove();
    }
    if (bar.hidden) shelf();
  }};
}

export function viewCamera({camera:c,target,viewport}) {
  return {projection:'orthographic',position:c.position.toArray(),target:target.toArray(),
    quaternion:c.quaternion.toArray(), zoom:c.zoom,frustum:[c.left,c.right,c.top,c.bottom,c.near,c.far],
    viewport};
}

// Reuse the main WebGL context. Draw the small view first and copy just its
// pixels before the normal scene replaces them. No animation loop is needed.
function createPinnedView(draw, restore, snapshot, hideMain) {
  const box = $('pinned'), stage = $('stage'), preview = $('pinPreview');
  const canvas = $('pinModel'), image = $('pinImage'), frame = $('pinFrame');
  const button = $('pinView'), label = button.querySelector('span');
  const views = [], list = $('pinList');
  let pin, mainSource, size, left, top, drag, modelScene, outline, lighting;
  const changedViews = () => list.dispatchEvent(new Event('viewschanged'));
  const clamp = T.MathUtils.clamp;

  function buttons(source = mainSource) {
    mainSource = source;
    const hidden = $('overlayLayer').hidden;
    const toggle = pin && (box.hidden || hidden);
    label.textContent = toggle ? (box.hidden ? tr('小窓を表示') : tr('小窓を隠す'))
      : !pin ? tr('小窓に固定') : pin.source === mainSource ? tr('小窓を更新') : tr('小窓に追加');
    button.title = toggle ? label.textContent : tr('この視点を小窓に固定してメインの画像を隠す');
    button.disabled = hidden && !pin;
  }
  function fit() {
    if (!pin || box.hidden) return;
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    const landscape=matchMedia('(max-height:500px) and (orientation:landscape)').matches;
    if (!$('references').hidden && (landscape || w<480 && h<475)) {
      show(false);
      return;
    }
    const bars = $('pinHead').offsetHeight + $('pinSwitch').offsetHeight + $('pinSettings').offsetHeight + $('diffTools').offsetHeight;
    const ratio = pin.camera.right / pin.camera.top;
    const compact=!landscape && w<530;
    const lower=compact ? 58 : 6;
    const upper=compact ? Math.max(52,...['maskBar','targetBar'].map(id=>{
      const node=$(id);
      return node.hidden ? 0 : node.offsetTop+node.offsetHeight+5;
    })) : 6;
    const max = Math.min(w-12, Math.max(1,h-bars-upper-lower)*ratio, landscape?168:640);
    const autoWidth = clamp(Math.round(w*.34),168,340);
    const width = Math.max(1,Math.floor(clamp(size ?? autoWidth,Math.min(168,max),max)));
    const height = Math.max(1,Math.round(width/ratio));
    pin.viewport = [width,height];
    const panelWidth = Math.max(compact && w<355 ? 146 : 168,width);
    const margin = h > height+bars+118 ? 64 : 8;
    box.style.width = panelWidth+'px';
    preview.style.width = width+'px';
    preview.style.height = height+'px';
    box.style.left = clamp(left ?? w-panelWidth-(compact?7:14),6,w-panelWidth-6)+'px';
    box.style.top = clamp(top ?? h-height-bars-margin,upper,Math.max(upper,h-height-bars-lower))+'px';
  }
  function show(on) {
    box.hidden = !on;
    buttons();
    if (on) {
      fit();
      draw();
    } else drag = null;
  }
  function toggle() {
    if (!pin || (!box.hidden && !$('overlayLayer').hidden)) return false;
    show(box.hidden);
    return true;
  }
  function clear() {
    views.length = 0;
    list.replaceChildren();
    pin = null;
    show(false);
    referenceImage(image,null);
    canvas.width = canvas.height = 0;
    changedViews();
  }
  function opacity() {
    const value = $('pinOpacity').valueAsNumber;
    const changed = Boolean(pin.opacity) !== Boolean(value);
    pin.opacity = value;
    if (changed) {
      const text = viewName(pin,list.selectedIndex);
      list.selectedOptions[0].text = list.title = text;
      changedViews();
    }
    image.style.opacity = value/100;
    $('pinValue').value = value+'%';
    diffUI();
  }
  function viewName({camera,target,source,opacity},index) {
    const {x,y,z} = camera.position.clone().sub(target).normalize();
    const name = Math.abs(y)>.999 ? (y>0?tr('真上'):tr('真下')) : Math.abs(z)>.999 ? (z>0?tr('正面'):tr('背面'))
      : Math.abs(x)>.999 ? (x>0?tr('右側'):tr('左側')) : tr('斜め');
    const description = opacity ? source.name+(source.mark ? ' #'+source.mark : '') : tr('モデルのみ');
    return (index+1)+' '+name+'　'+description;
  }
  function save(view, add = !pin || pin.source !== view.source) {
    if (add) views.push(view);
    else views[views.indexOf(pin)] = view;
    select(view);
  }
  function forget(matches) {
    const index = views.indexOf(pin);
    for (let i=views.length-1;i>=0;i--) if (matches(views[i].source,views[i])) views.splice(i,1);
    if (!views.length) clear();
    else select(views.includes(pin) ? pin : views[Math.min(index,views.length-1)],!box.hidden);
    return pin;
  }
  function select(view, open = true) {
    pin = view;
    pin.version = null;
    list.replaceChildren(...views.map((v,i)=>new Option(viewName(v,i),String(i))));
    list.value = String(views.indexOf(pin));
    list.title = list.selectedOptions[0].text;
    const {camera,anchor,width,zoom,angle,source} = pin;
    // For very tall or wide stages extend only the shorter dimension.
    const ratio = clamp(camera.right/camera.top,1.25,2.1);
    camera.right = Math.max(camera.right,camera.top*ratio);
    camera.top = camera.right/ratio;
    camera.left = -camera.right;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const point = anchor.clone().project(camera);
    const fraction = width*zoom*camera.zoom/(camera.right*2);
    frame.style.left = (1+point.x)*50+'%';
    frame.style.top = (1-point.y)*50+'%';
    frame.style.width = fraction*100+'%';
    frame.style.height = fraction*source.aspect*ratio*100+'%';
    frame.style.transform = 'translate(-50%,-50%) rotate('+angle+'deg)';
    referenceImage(image,source);
    $('pinOpacity').value = pin.opacity;
    opacity();
    show(open);
    changedViews();
  }
  function render(renderer, lightDirection, geometry, wire, clay) {
    if (!pin || box.hidden || !preview.clientWidth) return;
    // Keep the silhouette legible: share live positions and normals, but leave
    // selection colors, the brush marker and grid in the editing view.
    if (!modelScene) {
      modelScene = new T.Scene();
      const model = new T.Mesh(geometry,new T.MeshStandardMaterial({color:clay,side:T.DoubleSide,roughness:.7,
        polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1}));
      outline = new T.Mesh(geometry,new T.MeshBasicMaterial({wireframe:true,color:0x3b2926,opacity:.46,
        transparent:true,side:T.DoubleSide}));
      modelScene.add(model,outline);
      lighting=createViewLighting(modelScene);
    }
    const w = preview.clientWidth, h = preview.clientHeight;
    const pixelRatio = renderer.getPixelRatio();
    const pw = Math.floor(w*pixelRatio), ph = Math.floor(h*pixelRatio);
    const version = geometry.attributes.position.version;
    if (pin.version === version && outline.visible === wire.visible && canvas.width === pw && canvas.height === ph
      && lighting.key.position.equals(lightDirection)) return;
    lighting.key.position.copy(lightDirection);
    lighting.rig.quaternion.copy(pin.camera.quaternion);
    outline.visible = wire.visible;
    pin.version = version;
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    renderer.setViewport(0,0,w,h);
    renderer.setScissor(0,0,w,h);
    renderer.setScissorTest(true);
    try {
      renderer.render(modelScene,pin.camera);
      const ctx = canvas.getContext('2d');
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(renderer.domElement,0,renderer.domElement.height-ph,pw,ph,0,0,pw,ph);
      scheduleDiff();
    } finally {
      renderer.setScissorTest(false);
      renderer.setViewport(0,0,stage.clientWidth,stage.clientHeight);
    }
  }
  let queued = false;
  function scheduleDiff() {
    if (queued || !pin?.diff || !pin.opacity) return;
    queued = true;
    requestAnimationFrame(()=>{
      queued = false;
      if (box.hidden || !pin?.diff || !pin.opacity || !image.complete || !image.naturalWidth) return;
      drawContours(pin,image,canvas);
    });
  }
  function diffUI() {
    const on = !!(pin.diff && pin.opacity);
    $('pinDiff').disabled = !pin.opacity;
    $('pinDiff').setAttribute('aria-pressed',on);
    $('contours').hidden = $('diffTools').hidden = !on;
    $('diffLevel').value = pin.threshold ?? 52;
    fit();
    scheduleDiff();
  }
  image.onload = scheduleDiff;
  $('pinDiff').onclick = () => { pin.diff = !pin.diff; diffUI(); draw(); };
  $('diffLevel').oninput = () => { pin.threshold = $('diffLevel').valueAsNumber; scheduleDiff(); };
  $('pinOpacity').oninput = opacity;
  $('pinHide').onclick = () => show(false);
  $('pinClose').onclick = () => forget((_,v) => v === pin);
  list.onchange = () => select(views[list.selectedIndex]);
  $('pinAdd').onclick = () => {
    save(snapshot(),true);
    hideMain();
  };
  $('pinSwap').onclick = () => {
    const old = pin;
    save(snapshot(),false);
    restore(old,true);
  };
  $('pinRestore').onclick = () => restore(pin);
  $('pinResize').onkeydown = e => {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    size = box.offsetWidth + (['ArrowRight','ArrowDown'].includes(e.key) ? 16 : -16);
    fit();
    draw();
  };
  box.onpointerdown = e => {
    if (drag || e.button !== 0 || !e.target.closest('#pinDrag,#pinPreview,#pinResize')) return;
    e.preventDefault();
    box.setPointerCapture(e.pointerId);
    drag = {id:e.pointerId, x:e.clientX, y:e.clientY, left:box.offsetLeft, top:box.offsetTop,
      width:box.offsetWidth, resize:!!e.target.closest('#pinResize')};
  };
  box.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    const dx = e.clientX-drag.x, dy = e.clientY-drag.y;
    if (drag.resize) {
      size = drag.width + (Math.abs(dx)>=Math.abs(dy) ? dx : dy*pin.camera.right/pin.camera.top);
    } else {
      left = drag.left+dx;
      top = drag.top+dy;
    }
    fit();
    if (drag.resize) draw();
  };
  box.onpointerup = box.onpointercancel = box.onlostpointercapture = e => {
    if (drag?.id === e.pointerId) drag = null;
  };
  function settings() { return {index:views.indexOf(pin),hidden:box.hidden,size,left,top}; }
  function load(records,data) {
    ({size,left,top}=data);
    views.push(...records);
    if (views.length) select(views[data.index],!data.hidden);
  }
  return {buttons, save, show, toggle, clear, forget, render, fit, views, viewName, settings, load};
}

// Extract silhouettes in the same projection as the visible thumbnail.
// Use alpha when the background is clear, otherwise compare to corner colors.
function drawContours(pin,img,model) {
  const output = $('contours'), w = output.width = Math.min(480,model.clientWidth*2);
  const h = output.height = Math.round(w * model.height/model.width);
  if (!w || !h) return;
  const ctx = output.getContext('2d',{willReadFrequently:true});
  const pixels = () => ctx.getImageData(0,0,w,h).data;
  ctx.drawImage(model,0,0,w,h);
  const mesh = pixels();
  const {source,camera,anchor,angle} = pin;
  const [x,y,cw,ch] = source.crop;
  const crop = [x*img.naturalWidth/source.w,y*img.naturalHeight/source.h,
    cw*img.naturalWidth/source.w,ch*img.naturalHeight/source.h];
  ctx.clearRect(0,0,w,h);
  ctx.drawImage(img,...crop,0,0,16,16);
  const sample = ctx.getImageData(0,0,16,16).data;
  const corners = [0,15,240,255].map(i=>sample.slice(4*i,4*i+4));
  const transparent = corners.filter(c=>c[3]<128).length>=2;
  const bg = [0,1,2].map(k=>corners.map(c=>c[k]).sort((a,b)=>a-b)[1]);
  const center = anchor.clone().project(camera);
  const width = w*pin.width*pin.zoom*camera.zoom/(2*camera.right);
  const height = width*ch/cw;
  ctx.clearRect(0,0,w,h);
  ctx.save();
  ctx.translate((1+center.x)*w/2,(1-center.y)*h/2);
  ctx.rotate(angle*Math.PI/180);
  ctx.drawImage(img,...crop,-width/2,-height/2,width,height);
  ctx.restore();
  const image = pixels(), mask = new Uint8Array(w*h), edge = new Uint8Array(w*h);
  const threshold = (pin.threshold ?? 52)**2;
  for (let i=0;i<mask.length;i++) {
    const p=i*4;
    if (mesh[p+3]>=128) mask[i]=1;
    if (image[p+3]>=128 && (transparent || (image[p]-bg[0])**2+
      (image[p+1]-bg[1])**2+(image[p+2]-bg[2])**2>threshold)) mask[i]|=2;
  }
  const out=ctx.createImageData(w,h);
  let count=0;
  for (let y=1;y<h-1;y++) for (let i=y*w+1;i<(y+1)*w-1;i++) {
    edge[i]=mask[i]&~(mask[i-1]&mask[i+1]&mask[i-w]&mask[i+w]);
    if (edge[i]&2) count++;
  }
  // Give edges within one output pixel the same highlight.
  for (let y=1;y<h-1;y++) for (let i=y*w+1;i<(y+1)*w-1;i++) {
    let code=edge[i]|edge[i-1]|edge[i+1]|edge[i-w]|edge[i+w];
    if (!code) continue;
    const j=i*4;
    out.data[j]=code===2?45:255;
    out.data[j+1]=code===1?130:244;
    out.data[j+2]=code===1?42:255;
    out.data[j+3]=255;
  }
  ctx.putImageData(out,0,0);
  $('diffLevel').disabled=transparent;
  $('diffHint').textContent=count<5?tr('見本を検出できません'):transparent?tr('透過画像の輪郭'):'';
}
