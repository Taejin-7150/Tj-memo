// 바로가기(앱 설치) 단추. 웹앱에만 들어간다. 설치 신호(beforeinstallprompt)를 놓치지 않게 head에서 맨 먼저 읽는다.
// 주소 뒤에 ?install을 붙인 링크로 열면 설치 창이 바로 나온다. 브라우저 규칙 때문에 사용자가 단추를 한 번은 눌러야 설치된다.
{
const FLAG = 'simple-memo.install'; // 'off' 안내 줄을 닫음, 'done' 설치함. 기기마다 따로 두는 값이라 계정과 관계없다
const get = () => { try { return localStorage.getItem(FLAG); } catch { return null; } }, put = v => { try { v ? localStorage.setItem(FLAG, v) : localStorage.removeItem(FLAG); } catch {} };
const UA = navigator.userAgent, alone = matchMedia('(display-mode:standalone)').matches || navigator.standalone === true;
const IPAD = /iPad/.test(UA) || /Macintosh/.test(UA) && navigator.maxTouchPoints > 1, IOS = IPAD || /iPhone|iPod/.test(UA), ANDROID = /Android/.test(UA);
const KAKAO = /KAKAOTALK/i.test(UA), INAPP = KAKAO || /NAVER\(inapp|Instagram|FBAN|FBAV|\bLine\/|DaumApps|; wv\)/i.test(UA);
const CHROME = /Chrome\//.test(UA) && !/SamsungBrowser|EdgA?\/|OPR\/|Whale\//.test(UA);
const PLACE = IOS || ANDROID ? '홈 화면' : /Macintosh/.test(UA) ? '앱 목록' : '바탕화면' /* 맥의 크롬은 바탕화면이 아니라 응용 프로그램에 만든다 */, URL_ = location.origin + location.pathname + '?install';
let ask = null, late = false, box = null;

addEventListener('beforeinstallprompt', e => { e.preventDefault(); ask = e; if (get() === 'done') put(null); draw(); });
addEventListener('appinstalled', () => { ask = null; put('done'); const a = window.memoApp; if (box && a?.dlg.open) a.dlg.close(); draw(); a?.toast?.('TJ 메모 바로가기를 만들었어요. ' + PLACE + '에서 찾아보세요'); });

const chromeApp = () => { location.href = 'intent://' + URL_.replace(/^https?:\/\//, '') + '#Intent;scheme=' + location.protocol.slice(0, -1) + ';package=com.android.chrome;end'; };
const outside = () => { location.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(URL_); };
async function install() {
  if (!ask) return open();
  const e = ask; ask = null; // 신호 하나는 한 번만 쓸 수 있다
  try { await e.prompt(); if ((await e.userChoice).outcome === 'accepted') { if (box) window.memoApp.dlg.close(); return; } } catch {}
  late = true; draw(); if (!box) open();
}
async function copy() {
  const a = window.memoApp;
  try { await navigator.clipboard.writeText(URL_); a.toast('주소를 복사했어요'); } catch { const i = box?.querySelector('#installUrl'); if (i) { i.hidden = false; i.focus(); i.select(); } }
}
function content() {
  const {h, btn} = window.memoApp, p = t => h('p', {}, t), ol = (...t) => h('ol', {className: 'steps'}, ...t.map(x => h('li', {}, ...x.split('**').map((s, i) => i % 2 ? h('b', {}, s) : s))));
  const go = (t, f) => btn(t, f, 'main wide'), url = () => h('input', {id: 'installUrl', readOnly: true, hidden: true, value: URL_, 'aria-label': '주소'}), link = () => [btn('주소 복사', copy, 'wide'), url()];
  if (alone) return [p('지금 바로가기로 열어서 쓰고 있어요. 더 할 일이 없어요.')];
  if (INAPP && ANDROID) return [p('지금 화면에서는 바로가기를 만들 수 없어요. 크롬에서 열면 만들 수 있어요.'), go('크롬에서 열기', chromeApp), p('열리지 않으면 주소를 복사해 크롬 주소창에 붙여넣으세요.'), ...link()];
  if (INAPP) return [p('지금 화면에서는 바로가기를 만들 수 없어요. ' + (KAKAO ? '사파리에서 열면 만들 수 있어요.' : '주소를 복사해 사파리 주소창에 붙여넣으세요.')), KAKAO ? go('사파리에서 열기', outside) : null, ...link()];
  if (ask) return [p('아래 단추를 누르고, 이어서 나오는 창에서 ‘설치’를 누르면 ' + PLACE + '에 TJ 메모 아이콘이 생겨요.'), go('바로가기 만들기', install)];
  if (IOS) return [p((IPAD ? '아이패드' : '아이폰') + '에서는 직접 추가해야 해요. 세 번만 누르면 돼요.'),
    ol('주소창 옆의 **공유** 단추(네모에서 화살표가 위로 나온 그림)를 누르세요. 안 보이면 **점 세 개**를 먼저 누르세요.', '목록을 아래로 내려 **홈 화면에 추가**를 누르세요.', '오른쪽 위의 **추가**를 누르세요.'),
    p('바로가기로 연 TJ 메모는 메모를 따로 저장해요. 여기서 쓴 메모가 있으면 양쪽에서 같은 계정으로 로그인하세요.')];
  if (!late) return [p('바로가기를 만들 준비를 하고 있어요. 잠시만 기다려 주세요.')];
  const had = p('이미 만들었다면 ' + (PLACE === '앱 목록' ? '' : PLACE + '이나 ') + '앱 목록에서 TJ 메모를 찾아보세요.');
  if (ANDROID) return CHROME
    ? [p('크롬 메뉴에서 만들 수 있어요.'), ol('오른쪽 위의 **점 세 개**를 누르세요.', '**홈 화면에 추가**를 누르세요.', '**설치**를 누르세요.'), had]
    : [p('크롬에서 열면 단추로 만들 수 있어요.'), go('크롬에서 열기', chromeApp), ...link(), had];
  if (/Edg\//.test(UA)) return [p('엣지 메뉴에서 만들 수 있어요.'), ol('오른쪽 위의 **점 세 개**를 누르세요.', '**앱**에서 **이 사이트를 앱으로 설치**를 누르세요.', '**설치**를 누르세요.'), had];
  if (CHROME) return [p('크롬 메뉴에서 만들 수 있어요.'), ol('오른쪽 위의 **점 세 개**를 누르세요.', '**전송, 저장 및 공유**에서 **페이지를 앱으로 설치**를 누르세요.', '**설치**를 누르세요.'), had];
  return [p('크롬이나 엣지에서 이 주소를 열면 단추로 만들 수 있어요.'), ...link(), had];
}
function open() {
  const {h, btn, show, dlg} = window.memoApp;
  box = h('div', {id: 'install'}); draw();
  show(h('h2', {}, 'TJ 메모 바로가기 만들기'), box, h('div', {className: 'end'}, btn('닫기', () => dlg.close())));
  dlg.addEventListener('close', () => { box = null; if (new URLSearchParams(location.search).has('install')) history.replaceState(history.state, '', location.pathname + location.hash); }, {once: true});
  if (!ask && !late) setTimeout(() => { late = true; draw(); }, 4000);
}
function draw() {
  const bar = document.getElementById('installBar'); if (bar) bar.hidden = alone || !!get();
  if (box) box.replaceChildren(...content().filter(Boolean));
}
document.addEventListener('DOMContentLoaded', () => {
  const a = window.memoApp, {h} = a;
  document.head.append(h('style', {}, '#install .wide{display:block;width:100%;margin-bottom:12px}#install .steps{margin:0 0 12px;padding-left:22px}#install .steps li{margin-bottom:8px}#install p:last-child{margin-bottom:4px}'));
  a.installRow = () => alone ? null : h('button', {type: 'button', id: 'installRow', onclick: open}, h('b', {}, '바로가기 만들기'), h('small', {}, PLACE + '에 아이콘 추가'));
  document.getElementById('warn').after(h('div', {className: 'note-bar', id: 'installBar', hidden: true}, h('span', {}, PLACE + '에 바로가기를 만들 수 있어요.'), h('button', {id: 'installGo', onclick: install}, '만들기'), h('button', {id: 'installOff', onclick() { put('off'); draw(); a.toast('설정에서 언제든 만들 수 있어요'); }}, '닫기')));
  draw(); if (new URLSearchParams(location.search).has('install')) open();
});
}
