const key = 'petitmesh-language';
let saved;
try { saved = localStorage.getItem(key); } catch {}
export const language = ['ja','en'].includes(saved) ? saved :
  (navigator.language.split('-')[0] === 'ja' ? 'ja' : 'en');
const labels = language === 'en' ? (await import('./en.mjs')).default : null;
export const tr = text => labels?.[text] ?? text;

// Run once, before loading the user's model, references or notes.
export function localize() {
  document.documentElement.lang = language;
  if (labels) {
    const nodes = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
    for (let node; (node = nodes.nextNode());) {
      const key = node.data.trim();
      if (Object.hasOwn(labels,key)) node.data = node.data.replace(key,labels[key]);
    }
    for (const attr of ['title','aria-label','placeholder','alt']) {
      for (const element of document.querySelectorAll('['+attr+']')) {
        element.setAttribute(attr,tr(element.getAttribute(attr)));
      }
    }
    document.querySelector('[name=smoothing][value=normal] + span strong').textContent = 'Standard';
  }
  const button = document.getElementById('language');
  button.textContent = labels ? 'JA' : 'EN';
  button.title = labels ? '日本語に切り替え' : 'Switch to English';
  button.setAttribute('aria-label',button.title);
}

export function switchLanguage(hasDraft) {
  if (hasDraft && !confirm(labels
    ? 'Reload in Japanese? Save your draft, camera and reference alignment first. Unfinished changes to them will be lost.'
    : '英語で再読み込みしますか？ 未保存の依頼下書き、視点、画像の位置合わせ、未確定のカーブは失われます。')) return;
  try {
    localStorage.setItem(key,labels ? 'ja' : 'en');
  } catch {
    alert(labels ? 'Allow site storage to change languages.' : '言語を切り替えるにはサイトデータの保存を許可してください。');
    return;
  }
  location.reload();
}
