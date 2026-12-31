import { tr } from '/i18n.mjs';
const $=id=>document.getElementById(id);

export async function joinDevice() {
  const secret=location.hash.slice(1);
  history.replaceState(null,'','/?join');
  const dialog=$('joinDevice'), input=$('joinCode'), message=$('joinMessage');
  let stored;
  try { stored=sessionStorage.getItem('mesh-token'); } catch { /* Private browsing may disable storage. */ }
  if (!secret && stored) {
    const res=await fetch('/api/v1/proposals',{headers:{Authorization:'Bearer '+stored}});
    if (res.ok) return stored;
    sessionStorage.removeItem('mesh-token');
  }
  dialog.oncancel=e=>e.preventDefault();
  dialog.showModal();
  return new Promise(resolve=>{
    async function join(code) {
      $('joinSubmit').disabled=true;
      message.textContent=tr('接続中…');
      try {
        const res=await fetch('/join',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
        const data=await res.json();
        if (!res.ok || !data.token) {
          message.textContent=data.error==='wrong_code' ? tr('コードを確認してください。')
            : tr('PC で共有を終了して、新しい QR を作成してください。');
          return;
        }
        try { sessionStorage.setItem('mesh-token',data.token); } catch { /* This tab can still edit. */ }
        dialog.close();
        resolve(data.token);
      } catch { message.textContent=tr('PC の共有と Wi-Fi を確認してください。'); }
      finally { $('joinSubmit').disabled=false; }
    }
    $('joinForm').onsubmit=e=>{ e.preventDefault(); join(input.value.trim()); };
    if (secret) join(secret);
  });
}

export function setupDevices(initial,key,modelName) {
  const dialog=$('devices'), button=$('pairMenu'), network=$('network');
  let state=initial, pending=false, timer;
  function display(data) {
    clearTimeout(timer);
    state=data;
    const active=state.active;
    button.hidden=false;
    button.classList.toggle('sharing',active);
    button.querySelector('span').textContent=active ? (data.online ? tr('端末接続中') : tr('共有中')) : tr('端末連携');
    $('deviceSetup').hidden=active;
    $('deviceLive').hidden=!active;
    $('shareName').textContent=modelName;
    if (!active) {
      const chosen=network.value;
      network.replaceChildren(...data.networks.map(n=>new Option(n.name+' ・ '+n.address,n.address)));
      if (data.networks.some(n=>n.address===chosen)) network.value=chosen;
      $('startDevice').disabled=!network.value;
      if (!network.value) $('deviceError').textContent=tr('家庭内ネットワークが見つかりません。接続を確認し、開き直してください。');
      $('deviceQr').removeAttribute('src');
      $('deviceCode').textContent='';
      return;
    }
    $('sharedName').textContent=(data.modelKey?data.name:tr('サンプル曲面'))+(data.modelKey===key?'':tr('（別の作業を共有中）'));
    $('deviceState').textContent=!data.paired ? tr('接続待ち ・ 1 台まで') : data.online ? tr('接続中 ・ 編集を同期しています') : tr('再接続待ち ・ 端末で画面を開いてください');
    $('scanDevice').hidden=data.paired;
    if (!data.paired) {
      if ($('deviceQr').getAttribute('src')!==data.qr) $('deviceQr').src=data.qr;
      $('deviceUrl').textContent=data.address;
      $('deviceCode').textContent=data.code.slice(0,4)+' '+data.code.slice(4);
    } else {
      $('deviceQr').removeAttribute('src');
      $('deviceCode').textContent='';
    }
    $('deviceLimit').textContent=data.paired
      ? tr('通信が 15 分間途切れるか、共有開始から 4 時間で終了します。')
      : tr('接続期限まで ')+Math.max(0,Math.ceil((data.expires-Date.now())/1000))+tr(' 秒。共有はこの画面を閉じても続きます。');
    timer=setTimeout(()=>refresh(),dialog.open?1500:4000);
  }
  async function refresh(action) {
    if (pending) return;
    clearTimeout(timer);
    pending=true;
    $('startDevice').disabled=$('stopDevice').disabled=true;
    $('deviceError').textContent='';
    try {
      const r=await fetch('/api/v1/devices',action ? {
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,modelKey:key,address:network.value})
      } : {});
      const data=await r.json();
      if (!r.ok) throw new Error(data.error);
      display(data);
    } catch {
      $('deviceError').textContent=tr('接続状況を確認できません。PC のネットワークとサーバーを確認してください。');
      if (state.active || action) timer=setTimeout(()=>refresh(),3000);
    } finally {
      pending=false;
      $('startDevice').disabled=!network.value;
      $('stopDevice').disabled=false;
    }
  }
  button.onclick=()=>{ dialog.showModal(); refresh(); };
  $('closeDevices').onclick=()=>dialog.close();
  $('startDevice').onclick=()=>refresh('start');
  $('stopDevice').onclick=()=>refresh('stop');
  display(initial);
}
