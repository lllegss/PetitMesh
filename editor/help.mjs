import { tr } from '/i18n.mjs';

const $ = id => document.getElementById(id);

// The brush list and hover tips share the same shortcuts and instructions.
const brushes = {
  grab: ['1', tr('ドラッグで形を動かします。'), ['Shift', tr('縦か横に固定')]],
  inflate: ['2', tr('長押しやドラッグで膨らませます。'), ['Ctrl', tr('へこます')], ['Shift', tr('ならす')]],
  deflate: ['3', tr('長押しやドラッグでへこませます。'), ['Ctrl', tr('膨らます')], ['Shift', tr('ならす')]],
  smooth: ['4', tr('長押しで凹凸を弱めます。右隣の設定で丸みを保つ方法や平らにする方法を選べます。')],
  restore: ['5', tr('なぞった範囲だけ元の形に戻します。')],
  mask: ['6', tr('塗った面を手動編集とAIの変更から守ります。'), ['Shift', tr('消す')]],
  curve: ['9 / 8', tr('面をなぞり、白い点を動かすか仕上がり線を描きます。'), ['Enter', tr('確定')], ['Esc', tr('キャンセル')]],
  target: ['0', tr('AIに変えてほしい範囲を青く塗ります。'), ['Shift', tr('消す')]]
};

function topics() {
  return {
    basics: [tr('基本操作'), [
      [tr('視点を動かす'), tr('背景をドラッグして回転、右ドラッグで移動、ホイールで拡大縮小します。モデル上では Alt＋左ドラッグで回転できます。')],
      [tr('ブラシを調整'), tr('角括弧キーで半径を変更できます。半径や強さの上でホイールを回して調整し、強さは Shift を押すと 1% 刻みです。'), '[  ]'],
      [tr('元に戻す・やり直す'), tr('矢印ボタンでも操作できます。カーブやAI範囲の調整中はその操作を戻します。'), 'Ctrl+Z / Ctrl+Y'],
      [tr('表示を切り替える'), tr('W でワイヤーを切り替えます。通常もオンにすると面に辺が重なります。Home で視点を戻せます。'), 'W'],
      [tr('開く・保存する'), tr('PCに OBJ・STL・GLB をドロップします。終了前に「保存・復元」で作業を保存し、形状だけを出すときは「モデル」から書き出します。')]
    ]],
    brushes: [tr('ブラシ'), Object.entries(brushes).map(([id,[key,description,...modifiers]])=>
      [$(id).textContent.trim(),description,key,modifiers,id])],
    shape: [tr('形の調整'), [
      [tr('マスクで内側を編集'), tr('外側をマスクで塗り「隠す」を押します。内側を編集したら「再表示」で戻します。保護されるのは選択中のマスクだけです。')],
      [tr('カーブを整える'), tr('面をなぞったら、白い点をドラッグして微調整します。「角を丸める」で両端を残して折れを弱め、最後に「確定」を押します。')],
      [tr('見本を登録する'), tr('参照画像に画像を追加し、クリックで点、ドラッグで範囲を登録します。画像や登録箇所は切り替えて使えます。')],
      [tr('画像を重ねて比べる'), tr('「画像を重ねる」から位置を合わせ、R で表示を切り替えます。「小窓に固定」すると別の向きから編集しながら比べられます。'), 'R']
    ]],
    ai: [tr('AI連携'), [
      [tr('PCでAI接続URLをコピー'), tr('対象モデルを開き、上部のスマホアイコンの左にある「AI接続URL」を押します。')],
      [tr('同じPCのAIに貼り付ける'), tr('Codexなどに「このURLを見て」と伝えます。依頼を作る前は接続確認だけできます。')],
      [tr('範囲を塗る'), tr('「AI範囲」で青く塗り「依頼へ」を押します。変更したくない部分はマスクで保護できます。')],
      [tr('変更内容を書く'), tr('メモを書き、必要なら見本やスクショを添えて「AI に渡す」を押します。これで依頼がPCに固定されます。')],
      [tr('チャットで案を頼む'), tr('自動通知はありません。同じチャットで「比較案を1件お願い」と伝えます。別のモデルや再起動後はURLをコピーし直します。')],
      [tr('比べてから決める'), tr('「届いた案」で「案を見る」を押し、反映率を調整して「採用」か「却下」を選びます。')]
    ], tr('AIは形状全体と添付資料を参照できます。変更できるのは指定範囲のうち保護されていない頂点です。')],
    devices: [tr('端末連携'), [
      [tr('PCで共有を開始'), tr('PCと端末を同じネットワークにつなぎ、上部の「端末連携」から共有を開始します。接続できるのは1台です。')],
      [tr('QRコードを読み取る'), tr('スマホやタブレットのカメラで読み取ります。手動なら表示されたアドレスを開き、8桁のコードを入力します。')],
      [tr('指で操作する'), tr('1本指で編集し、背景をなぞって回転します。2本指で移動・拡大縮小します。視点は端末ごとに独立しています。')],
      [tr('PCで終了する'), tr('保存と書き出しはPCで行います。「端末連携」から「共有を終了」を押してください。')]
    ], tr('通信は暗号化されません。信頼できるネットワークだけで使い、QRコードや接続コードを公開しないでください。')]
  };
}

function element(tag,text) {
  const node=document.createElement(tag);
  if (text) node.textContent=text;
  return node;
}

function addModifiers(parent,modifiers) {
  if (!modifiers.length) return;
  const keys=element('div');
  keys.className='helpKeys';
  for (const [key,action] of modifiers) keys.append(element('kbd',key),action);
  parent.append(keys);
}

export function setupHelp() {
  const dialog=$('helpDialog'), menu=$('helpTopics'), body=$('helpBody');
  let pages;
  function select(id) {
    const [name,rows,note]=pages[id];
    for (const button of menu.children) button.setAttribute('aria-pressed',button.dataset.topic===id);
    body.setAttribute('aria-label',name);
    const list=element(id==='ai'||id==='devices'?'ol':'ul');
    for (const [title,description,key,modifiers=[],tool] of rows) {
      const item=element('li'), heading=element('h3',title);
      if (tool) {
        const icon=$(tool).querySelector('svg').cloneNode(true);
        icon.setAttribute('aria-hidden','true');
        heading.prepend(icon);
      }
      if (key) heading.append(element('kbd',key));
      item.append(heading,element('p',description));
      addModifiers(item,modifiers);
      list.append(item);
    }
    body.replaceChildren(list);
    if (note) body.append(element('p',note));
    body.scrollTop=0;
  }
  function open(id) {
    if (!pages) {
      pages=topics();
      for (const [topic,[label]] of Object.entries(pages)) {
        const button=element('button',label);
        button.dataset.topic=topic;
        button.setAttribute('aria-controls','helpBody');
        button.onclick=()=>select(topic);
        menu.append(button);
      }
    }
    select(id);
    dialog.showModal();
  }
  $('help').onclick=()=>open('basics');
  $('aiHelp').onclick=()=>open('ai');
  $('closeHelp').onclick=()=>dialog.close();
  // Keep the browser's Escape-to-close behavior without editing the canvas behind it.
  dialog.addEventListener('keydown',event=>event.stopPropagation());
  setupTips();
}

function setupTips() {
  const tip=$('toolTip');
  const extras={
    smoothSettings: tr('変更した設定は Shift でならすときにも使います。'),
    pairMenu: tr('スマホ・タブレット1台と同じ形状を編集します。'),
    aiLinkCopy: tr('モデル専用のURLをコピーし、同じPCのAIに貼り付けます。'),
    project: tr('作業中の形状、マスク、画像、視点を保存・復元します。'),
    modelMenu: tr('モデルの読み込み・書き出し・切り替え'),
    refToggle: tr('画像を登録して、3Dモデルに重ねて比較できます。'),
    panel: tr('編集、AIへの依頼、頂点の詳細を開閉します。'),
    displayMenu: tr('表示・視点・光・断面の詳細設定'),
    wire: tr('通常もオンにすると、面に辺を重ねます。'),
    home: tr('モデル全体が見える位置に視点を戻します。')
  };
  let active,timer,title;
  function hide() {
    clearTimeout(timer);
    if (!active) return;
    if (title && !active.hasAttribute('title')) active.title=title;
    active=null;
    tip.hidden=true;
  }
  function schedule(button,delay) {
    hide();
    if (button.disabled) return;
    active=button;
    title=button.title;
    button.removeAttribute('title');
    timer=setTimeout(()=>{
      if (button.disabled || !button.getClientRects().length) return hide();
      const [key,description,...modifiers]=brushes[button.id] || [button.id==='wire'?'W':button.id==='home'?'Home':'',extras[button.id]];
      const heading=element('strong',button.getAttribute('aria-label') || button.textContent.trim());
      if (key) heading.append(element('kbd',key));
      tip.replaceChildren(heading,element('p',description));
      addModifiers(tip,modifiers);
      tip.hidden=false;
      const rect=button.getBoundingClientRect();
      const left=rect.left+(rect.width-tip.offsetWidth)/2;
      const top=rect.bottom+8+tip.offsetHeight<=innerHeight ? rect.bottom+8 : rect.top-tip.offsetHeight-8;
      tip.style.left=Math.max(8,Math.min(left,innerWidth-tip.offsetWidth-8))+'px';
      tip.style.top=Math.max(8,top)+'px';
    },delay);
  }
  for (const id of [...Object.keys(brushes),...Object.keys(extras)]) {
    const button=$(id);
    const [,description,...keys]=brushes[id] || ['',extras[id]];
    button.setAttribute('aria-description',[description,...keys.map(pair=>pair.join(' '))].join(' · '));
    button.addEventListener('pointerenter',e=>{
      if (e.pointerType==='mouse' && !e.buttons) schedule(button,420);
    });
    button.addEventListener('focus',()=>{ if (button.matches(':focus-visible')) schedule(button,180); });
    for (const event of ['pointerleave','blur']) button.addEventListener(event,()=>{if (active===button) hide();});
  }
  window.addEventListener('keydown',event=>{
    if (!active) return;
    if (event.key==='Escape' && !tip.hidden) event.stopPropagation();
    hide();
  },true);
  for (const event of ['pointerdown','resize','blur','scroll']) window.addEventListener(event,hide,true);
}
