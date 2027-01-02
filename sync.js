// 기기 간 동기화. 웹앱에서만 쓰고, 로그인해야 움직인다. 앱과는 window.memoApp으로만 이어진다.
//
// 메모의 원본은 늘 이 기기의 localStorage다. 서버(Firestore users/{uid}/items)에는 항목마다 문서 하나를 둔다.
//   k-잠금id(폴더 암호. 지우지 않는다), n-메모id, f-폴더id, t-메모id(휴지통에 있는 메모), order(메모 순서 전체), look(색)   문서: {v: 내용 JSON, rev: 고칠 때마다 +1, del: 지움, at: 서버 시각}
// st.b에는 항목마다 마지막으로 맞춘 모습(rev, 글의 해시, 나머지 칸)을 적어 둔다. 그래서 이 기기에서 바뀐 것과
// 다른 기기에서 바뀐 것을 구분할 수 있고, 글이 양쪽에서 바뀌었으면 밀린 쪽을 새 메모로 남긴다.
// 올릴 때는 서버의 rev가 내가 아는 값일 때만 쓴다. 다르면 먼저 받아서 합친 뒤 다시 올린다.
// 한 기기를 여러 사람이 함께 써도 서로의 메모가 섞이거나 보이지 않게, 기기의 메모에는 주인(OWNER)이 있다.
// 주인이 바뀌면 앞사람 것은 치우고(아직 못 올린 것이 있으면 따로 보관) 화면을 새로 연다. '계정별 보관' 참고.
import CONFIG from './sync-config.js';
const app = window.memoApp, {h, btn, show, dlg} = app;
const KEY = 'simple-memo.v1', BIN = 'simple-memo.trash', LOCKS = 'simple-memo.locks', STATE = 'simple-memo.sync', OWNER = 'simple-memo.who', BOX = 'simple-memo.box.', UI = 'simple-memo.ui', NEWS = 'simple-memo.news', MAX = 1e6, MIN = 6e4;

/* ---------- 상태 ---------- */
let F, auth, db, user = null, ready = false; // F: Firebase 함수들
let st = null, run = 0, live = false, stop = null, release = null; // live: 이 창이 동기화를 맡고 있음
let pending = new Map(), problem = '', left = 0, synced = false, first = false, sent = 0, pushing = false, timer, retry, again, wait = 2e3;
const blankState = uid => ({uid, b: {}, want: {}, cursor: 0, paper: 2});
const load = uid => { try { const s = JSON.parse(localStorage.getItem(STATE)); if (s?.uid === uid && s.b) return relearn({...blankState(uid), ...s, paper: s.paper}); } catch {} return blankState(uid); };
// 템플릿(note.paper)이나 대학 노트(2)를 모르던 버전이 이미 받아 둔 메모는 템플릿이 빠져 있다. 새 버전에서 한 번만 메모를 다시 받아 채운다
const relearn = s => { if (!(s.paper >= 2)) { for (const [k, b] of Object.entries(s.b)) if (k.startsWith('n-') && !b.del) b.r -= .5; s.cursor = 0; s.paper = 2; } return s; };
const persist = () => { try { localStorage.setItem(STATE, JSON.stringify(st)); return true; } catch { return false; } };
const hash = s => { let a = 0xdeadbeef, b = 0x41c6ce57; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909); return (b >>> 0).toString(36) + '.' + (a >>> 0).toString(36); };
const same = (a, b) => { const k = Object.keys(a), m = Object.keys(b); return k.length === m.length && k.every(x => a[x] === b[x]); };

/* ---------- 계정별 보관 ---------- */
// OWNER: '계정 id|바뀐 표시'. 계정 id가 비면 로그인 없이 쓰는 메모다. 이 값이 없던 예전 버전에서는 STATE의 uid가 주인이다.
// BOX + 주인 + '.m .t .s .l .k': 지금 화면에 없는 사람의 메모, 휴지통, 동기화 상태, 색, 폴더 암호
const EMPTY = '{"v":1,"folders":[],"notes":[]}', NOBODY = 'none';
const ownerNow = () => { const w = localStorage.getItem(OWNER); if (w !== null) return w.split('|')[0]; try { return JSON.parse(localStorage.getItem(STATE))?.uid || ''; } catch { return ''; } };
const own = uid => localStorage.setItem(OWNER, uid + '|' + app.uid());
const booted = ownerNow(); // 이 창이 메모리에 들고 있는 메모의 주인
const boxed = who => localStorage.getItem(BOX + who + '.m') !== null;
const uiNow = () => { try { return JSON.parse(localStorage.getItem(UI)) || {}; } catch { return {}; } };
const PARTS = [['.m', KEY], ['.t', BIN], ['.s', STATE], ['.k', LOCKS]];
function trade(to, {store = true, join = false} = {}) { // 기기의 메모를 to의 것으로 바꾼다. 자리가 모자라 실패하면 모두 되돌리고 던진다
  const from = ownerNow(), a = BOX + (from || NOBODY), b = BOX + (to || NOBODY), keys = [OWNER, UI, ...PARTS.map(x => x[1]), ...['.m', '.t', '.s', '.l', '.k'].flatMap(x => [a + x, b + x])];
  const before = new Map(keys.map(k => [k, localStorage.getItem(k)])), ui = uiNow(), look = ui.look || {};
  const set = (k, v) => v === null || v === undefined ? localStorage.removeItem(k) : localStorage.setItem(k, v);
  try {
    own(to); // 다른 창이 먼저 알고 저장을 멈추게 맨 앞에서 적는다
    for (const k of keys) if (k !== OWNER && k !== UI) set(k, null); // 자리를 비운 뒤에 옮긴다
    let next = PARTS.map(([x]) => before.get(b + x)), color = before.get(b + '.l');
    if (join) { next = blend(next, before.get(KEY), before.get(BIN), before.get(LOCKS)); color ??= JSON.stringify(look); }
    else if (store) { for (const [x, k] of PARTS) set(a + x, before.get(k)); set(a + '.l', JSON.stringify(look)); }
    set(KEY, next[0] ?? EMPTY); set(BIN, next[1] ?? '[]'); set(LOCKS, next[3]); if (to) set(STATE, next[2] ?? JSON.stringify(blankState(to)));
    // 창 배치 같은 기기 설정만 남기고, 보던 폴더와 메모, 색은 사람을 따라간다
    const {folder, at, cal, calOff, ...keep} = ui; set(UI, JSON.stringify({...keep, folder: 'all', look: color ? JSON.parse(color) : {}}));
  } catch (e) { for (const k of keys) localStorage.removeItem(k); for (const [k, v] of before) if (v !== null) localStorage.setItem(k, v); throw e; }
}
function blend([m, t, s, k], mine, bin, locks) { // 로그인 없이 쓴 메모를 그 계정의 것에 더한다
  const a = JSON.parse(m || EMPTY), b = JSON.parse(mine || EMPTY), ids = new Set(a.notes.map(n => n.id)), dirs = new Set(a.folders.map(f => f.id));
  const trash = JSON.parse(t || '[]'), gone = new Set(trash.map(n => n.id)), real = x => !x.sample;
  a.folders.push(...b.folders.filter(f => real(f) && !dirs.has(f.id))); a.notes.push(...b.notes.filter(real).map(n => ids.has(n.id) ? {...n, id: app.uid()} : n));
  return [JSON.stringify(a), JSON.stringify([...trash, ...JSON.parse(bin || '[]').filter(n => !gone.has(n.id))]), s, k || locks ? JSON.stringify(app.locks([...JSON.parse(k || '[]'), ...JSON.parse(locks || '[]')])) : null];
}
function reopen(news) { // 앞사람의 메모가 화면이나 메모리에 남지 않게 새로 연다
  app.leave(); halt(); document.documentElement.style.visibility = 'hidden';
  if (news) try { sessionStorage.setItem(NEWS, news); } catch {}
  history.replaceState(null, '', location.pathname + location.search); location.reload();
}
addEventListener('storage', e => { if (e.key === OWNER && ownerNow() !== booted) reopen(); }); // 다른 창에서 계정이 바뀜
const FULL = '이 기기의 저장 공간이 모자라 계정을 바꾸지 못했어요.';
let asking = false;
function settleOwner() { // 로그인한 계정과 기기의 메모 주인을 맞춘다. 바로 이어서 써도 되면 true
  const who = ownerNow(), uid = user.uid;
  if (who !== booted) { reopen(); return false; }
  if (who === uid) { if (localStorage.getItem(OWNER) === null) own(uid); return true; }
  if (document.hidden || asking) return false; // 보고 있는 창에서 한다
  app.flush(); if (app.unsaved()) { fail(FULL); return false; }
  const change = o => { try { trade(uid, o); } catch (e) { console.warn('계정 바꾸기', e); fail(FULL); return; } reopen('로그인했어요'); };
  if (who) { change(); return false; } // 앞사람 것은 보관해 두고, 그 사람이 다시 로그인하면 돌려준다
  const count = app.S.notes.filter(n => !n.sample && !app.blank(n)).length, bin = app.S.trash.length, dirs = app.S.folders.some(f => !f.sample);
  if (!count && !bin && !dirs) { change({store: false}); return false; }
  asking = true; let picked = false; const pick = o => () => { picked = true; dlg.close(); change(o); };
  show(h('h2', {id: 'syncAsk'}, '이 기기의 메모를 어떻게 할까요?'), h('p', {}, '로그인하기 전에 쓴 ' + (count ? '메모 ' + count + '개가' : bin ? '메모가 휴지통에' : '폴더가') + ' 이 기기에 있어요. 내 것이면 ' + user.email + ' 계정에 넣고, 다른 사람 것이면 따로 두세요. 따로 둔 메모는 로그아웃하면 다시 보여요.'),
    h('div', {className: 'end'}, btn('따로 두기', pick({})), btn('내 계정에 넣기', pick({join: true}), 'main')));
  const shut = () => { if (dlg.open) return; dlg.removeEventListener('close', shut); asking = false; if (!picked) signOff('로그인을 취소했어요'); }; // 로그인 창이 닫힌 신호가 늦게 올 수 있어 정말 닫혔는지 본다
  dlg.addEventListener('close', shut);
  return false;
}
async function signOff(news) { // 메모는 그대로 두고 로그인만 푼다
  localStorage.removeItem(STATE + '.on'); await F.signOut(auth); problem = ''; paint(); if (news) app.toast(news);
}
const settled = () => live && synced && !pushing && !pending.size && !app.unsaved() && !dirty().length;
async function logout(say) {
  app.flush(); if (app.unsaved()) return say(FULL);
  if (ownerNow() !== user.uid) { dlg.close(); return signOff('로그아웃했어요'); }
  say('마지막으로 고친 내용을 올리는 중이에요.');
  if (navigator.onLine) for (const end = Date.now() + 8e3; Date.now() < end && !settled();) { if (live && !pushing) push(); await new Promise(r => setTimeout(r, 200)); }
  app.flush(); const done = settled();
  try { trade('', {store: !done}); } catch (e) { console.warn('계정 바꾸기', e); return say(FULL); }
  app.leave(); halt(); localStorage.removeItem(STATE + '.on'); try { await F.signOut(auth); } catch (e) { console.warn('로그아웃', e); }
  reopen(done ? '로그아웃했어요. 다시 로그인하면 메모가 돌아와요.' : '로그아웃했어요. 아직 못 올린 메모는 숨겨 두었다가 다시 로그인하면 올려요.');
}
try { const t = sessionStorage.getItem(NEWS); if (t) { sessionStorage.removeItem(NEWS); app.toast(t); } } catch {}

/* ---------- 항목의 모습 ---------- */
const textOf = n => hash(JSON.stringify([n.title, n.body, Object.entries(n.fmt || {}).sort((a, b) => a[0] - b[0])]));
// 가리키는 폴더가 아직 없거나 지워졌으면 화면에서는 '폴더 없음'이지만, 원래 자리를 want에 기억해 서버 값을 바꾸지 않는다
const place = (key, id) => { if (id) { delete st.want[key]; return id; } return st.want[key] || null; };
const shape = {
  k: l => ({h: '', f: {at: l.at}}),
  n: x => { const n = app.pack(x); return {h: textOf(n), f: {folder: place('n-' + n.id, n.folder), size: n.size ?? null, ...(n.paper && {paper: n.paper})}}; }, // 잠긴 폴더의 메모는 암호문으로 견주고 올린다
  f: f => ({h: '', f: {name: f.name, parent: place('f-' + f.id, f.parent), order: f.order ?? null}}),
  t: n => ({h: '', f: {trashed: n.trashed}}), // 휴지통의 메모는 고칠 수 없으니 지운 때만 견준다
};
const value = {
  k: l => l,
  n: x => { const n = app.pack(x); return {id: n.id, title: n.title, body: n.body, created: n.created, updated: n.updated, ...(n.fmt && {fmt: n.fmt}), ...(n.size && {size: n.size}), ...(n.paper && {paper: n.paper}), folder: place('n-' + n.id, n.folder)}; },
  f: f => ({id: f.id, name: f.name, parent: place('f-' + f.id, f.parent), ...(f.order !== undefined && {order: f.order})}),
  t: x => { const {order, ...n} = app.pack(x); return n; },
};
const find = key => key[0] === 'n' ? app.note(key.slice(2)) : app.folder(key.slice(2));
const maps = {
  order: { // 아직 받지 못한 메모의 순서는 건드리지 않는다
    get() { const b = st.b.order?.f || {}, o = {...b}; for (const n of app.S.notes) { const v = n.order ?? b[n.id]; if (v !== undefined && !isNew(n)) o[n.id] = v; }
      for (const id of Object.keys(o)) if (st.b['n-' + id]?.del && !app.note(id)) delete o[id]; return o; },
    set(m) { for (const n of app.S.notes) if (Number.isFinite(m[n.id])) n.order = m[n.id]; },
    // 지운 메모의 순서만 남아 있는 것은 다음에 순서를 올릴 때 함께 치운다
    changed(m, b) { return Object.keys(m).some(k => m[k] !== b[k]); },
  },
  look: {
    get: () => ({...app.ui.look}),
    set(m) { app.ui.look = {...m}; app.paintLook(); app.saveUi(); },
    changed: (m, b) => !same(m, b),
  },
};
const isNew = n => !st.b['n-' + n.id] && app.blank(n); // 막 만든 빈 메모는 올리지 않는다

function dirty() { // 이 기기에서 바뀌어 올려야 할 것
  const out = [], seen = new Set();
  for (const [k, list] of [['k', app.S.locks], ['f', app.S.folders], ['t', app.S.trash], ['n', app.S.notes]]) for (const x of list) {
    const key = k + '-' + x.id, b = st.b[key]; seen.add(key);
    if (x.sample || k === 'n' && isNew(x)) continue;
    const s = shape[k](x);
    if (!b || b.del || b.h !== s.h || !same(b.f, s.f)) out.push({key, ...s, v: JSON.stringify(value[k](x)), hold: k === 'n' && app.held(x)}); // hold: 다른 기기에서 암호를 건 폴더에 여기서 쓴 글. 폴더를 열어 잠글 수 있을 때까지 올리지 않는다
  }
  for (const [key, b] of Object.entries(st.b)) if (!maps[key] && key[0] !== 'k' && !b.del && !seen.has(key)) out.push({key, del: true, v: ''});
  for (const [key, m] of Object.entries(maps)) { const now = m.get(); if (m.changed(now, st.b[key]?.f || {})) out.push({key, h: '', f: now, v: JSON.stringify(now)}); }
  return out;
}

/* ---------- 받은 것 합치기 ---------- */
const parse = {
  n(v) { const n = JSON.parse(v), c = app.clean({folders: n.folder ? [{id: n.folder, name: '-'}] : [], notes: [n]}).notes[0]; if (!c) throw Error('형식이 다름'); return c; },
  f(v) { const f = JSON.parse(v), c = app.clean({folders: [f, ...(f.parent ? [{id: f.parent, name: '-'}] : [])], notes: []}).folders[0]; if (!c) throw Error('형식이 다름'); return c; },
};
const TEXT = ['title', 'body', 'fmt', 'updated'];
const put = (to, from, names) => { for (const k of names) from[k] === undefined || from[k] === null && k !== 'folder' && k !== 'parent' ? delete to[k] : to[k] = from[k]; };

function take(key, r, note) { // 서버 문서 하나를 이 기기의 것과 합친다. note에 바뀐 것을 적는다
  const b = st.b[key];
  if (b && r.rev <= b.r) return;
  if (maps[key]) {
    const m = maps[key], mine = m.get(), base = b?.f || {}, theirs = r.del ? {} : JSON.parse(r.v), out = {};
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const v = mine[k] === base[k] || base[k] === undefined && theirs[k] !== undefined ? theirs[k] : mine[k];
      if (v !== undefined) out[k] = v;
    }
    st.b[key] = {r: r.rev, h: '', f: theirs}; if (!same(out, mine)) { m.set(out); note.any = true; }
    return;
  }
  if (key.startsWith('k-')) { // 폴더 암호. 나중에 바꾼 것이 남는다
    if (r.del) return; const l = app.locks([JSON.parse(r.v)])[0], old = app.S.locks.find(x => x.id === key.slice(2)); if (!l || l.id !== key.slice(2)) throw Error('형식이 다름');
    st.b[key] = {r: r.rev, h: '', f: {at: l.at}}; if (!old || l.at > old.at) { app.S.locks = [...app.S.locks.filter(x => x !== old), l]; note.any = true; } return;
  }
  if (key[0] === 't') { // 휴지통
    const id = key.slice(2), old = app.S.trash.find(n => n.id === id), rest = app.S.trash.filter(n => n !== old);
    if (r.del) { st.b[key] = {r: r.rev, del: true}; if (old && b && !b.del && b.f.trashed === old.trashed) { app.S.trash = rest; note.any = true; } return; } // 그 사이 여기서 다시 지웠으면 남긴다
    const item = app.clean({folders: [], notes: [], trash: [JSON.parse(r.v)]}).trash[0]; if (!item) throw Error('형식이 다름');
    st.b[key] = {r: r.rev, h: '', f: {trashed: item.trashed}};
    if (old ? old.trashed >= item.trashed : b && !b.del && b.f.trashed === item.trashed) return; // 여기서 이미 되살렸거나 비웠으면 둔다
    app.S.trash = [...rest, item]; note.any = true; return;
  }
  const k = key[0], list = k === 'n' ? 'notes' : 'folders', mine = find(key);
  if (r.del) {
    st.b[key] = {r: r.rev, del: true};
    // 다른 기기에서 지웠어도 그 사이 여기서 글을 고쳤으면 남긴다
    if (mine && !mine.sample && (!b || b.del || shape[k](mine).h !== b.h)) return;
    delete st.want[key];
    if (mine) { app.S[list] = app.S[list].filter(x => x !== mine); note.gone.add(key); note.any = true; }
    return;
  }
  const item = parse[k](r.v), theirs = {h: k === 'n' ? textOf(item) : '', f: k === 'n' ? {folder: item.folder, size: item.size ?? null, ...(item.paper && {paper: item.paper})} : {name: item.name, parent: item.parent, order: item.order ?? null}};
  const known = {r: r.rev, ...theirs}, at = k === 'n' ? 'folder' : 'parent';
  if (!mine || mine.sample) {
    st.b[key] = known;
    if (!mine && b && !b.del && theirs.h === b.h) return; // 여기서 지웠고 저쪽 글은 그대로면 지운 채로 둔다
    if (mine) app.S[list] = app.S[list].filter(x => x !== mine);
    const o = st.b.order?.f[item.id]; if (k === 'n' && o !== undefined) item.order = o;
    app.S[list].push(item); st.want[key] = item[at] || undefined; note.changed.add(key); note.any = true;
    return;
  }
  if (k === 'n') app.freeze(mine); // 저장된 모습끼리 합친다. 다 합친 뒤 apply가 다시 푼다
  const s = shape[k](mine), base = b && !b.del ? b : null;
  let wins = true; // 저쪽 글을 쓸지
  if (s.h === theirs.h) { if (k === 'n') mine.updated = Math.max(mine.updated, item.updated); }
  else if (base && base.h === theirs.h) wins = false;
  else if (!base || base.h !== s.h) { // 양쪽에서 글이 바뀜
    wins = !app.editing(mine.id) && item.updated >= mine.updated;
    keep(wins ? mine : item, mine, wins, note);
  }
  if (wins && s.h !== theirs.h) { put(mine, item, TEXT); note.changed.add(key); }
  const f = {...s.f}; for (const x of Object.keys(theirs.f)) // paper가 없는 것은 템플릿을 모르는 예전 버전이 올린 것이므로 여기 것을 남긴다
    f[x] = (base ? s.f[x] === base.f[x] : wins) ? theirs.f[x] : s.f[x];
  if (!same(f, s.f)) { put(mine, f, Object.keys(f)); st.want[key] = f[at] || undefined; note.changed.add(key); }
  if (note.changed.has(key)) { delete mine.sample; note.any = true; }
  st.b[key] = known;
}
let copies = new Map(); // 양쪽에서 계속 같이 고칠 때 사본이 쌓이지 않게, 방금 만든 사본에 글이 더해지기만 했으면 이어서 쓴다
const grew = (a, b) => { if (b.length < a.length) return false; let i = 0, j = 0; while (i < a.length && a[i] === b[i]) i++; while (j < a.length - i && a.at(-1 - j) === b.at(-1 - j)) j++; return i + j === a.length; };
function keep(lost, mine, wins, note) {
  lost = {...lost}; app.thawOne(lost); if (app.blank(lost)) return;
  const c = copies.get(mine.id + wins), old = c && app.note(c.id);
  if (old && Date.now() - c.at < 10 * MIN && textOf(old) === c.h && grew(old.body, lost.body)) { put(old, lost, ['body', 'fmt', 'updated']); c.h = textOf(old); c.at = Date.now(); note.changed.add('n-' + old.id); return; }
  const n = {id: app.uid(), folder: mine.folder, title: ((lost.title || app.words(lost.body).split('\n')[0] || '제목 없음').slice(0, 180) + ' (겹친 수정)'), body: lost.body, created: Date.now(), updated: lost.updated};
  if (lost.fmt) n.fmt = structuredClone(lost.fmt); if (lost.size) n.size = lost.size; if (mine.paper) n.paper = mine.paper;
  const w = st.want['n-' + mine.id]; if (w) st.want['n-' + n.id] = w;
  app.S.notes.push(n); copies.set(mine.id + wins, {id: n.id, at: Date.now(), h: textOf(n)}); note.copy = true; note.any = true;
}
function settle() { // 폴더 자리를 맞춘다. 없는 폴더를 가리키면 맨 위(폴더 없음)에 두고, 나중에 그 폴더가 오면 제자리로
  const ids = new Set(app.S.folders.map(f => f.id)), by = new Map(app.S.folders.map(f => [f.id, f]));
  const seat = (key, x, k) => { const w = x[k] || st.want[key]; x[k] = w && ids.has(w) ? w : null; if (w && !x[k]) st.want[key] = w; else delete st.want[key]; };
  for (const f of app.S.folders) seat('f-' + f.id, f, 'parent');
  for (const f of [...by.values()].sort((a, b) => a.id < b.id ? -1 : 1)) { const seen = new Set([f.id]); let p = f.parent; while (p && !seen.has(p)) { seen.add(p); p = by.get(p).parent; }
    if (p === f.id) { st.want['f-' + f.id] = f.parent; f.parent = null; } } // 서로의 안으로 옮겨 고리가 된 경우
  for (const n of app.S.notes) seat('n-' + n.id, n, 'folder');
}
function apply() { // 기다리는 것을 합친다. 지금 쓰고 있는 메모는 손이 멈춘 뒤에
  clearTimeout(retry); if (!live || !pending.size) return true;
  const note = {changed: new Set(), gone: new Set(), any: false, copy: false};
  if (!app.busy()) for (const kind of ['k', 'f', 't', 'n', '']) for (const [key, r] of [...pending]) {
    if (kind ? !key.startsWith(kind + '-') : !maps[key]) continue;
    if (key[0] === 'n' && app.busy(key.slice(2))) continue;
    pending.delete(key);
    try { take(key, r, note); } catch (e) { console.warn('동기화: 읽지 못한 항목', key, e); }
  }
  if (note.any) settle(); app.thaw();
  if (note.any) { const ok = app.save(); app.refresh(note); if (ok) persist(); if (note.copy) app.toast('두 기기에서 함께 고친 메모가 있어요. 밀린 내용은 "(겹친 수정)" 메모로 남겼어요.'); }
  else if (!app.unsaved()) persist();
  if (pending.size) retry = setTimeout(() => { if (apply()) soon(0); }, 500);
  return !pending.size;
}

/* ---------- 올리기 ---------- */
const items = () => F.collection(db, 'users', user.uid, 'items');
async function pushOne(x, mine) {
  const b = st.b[x.key], ref = F.doc(items(), x.key);
  const r = await F.runTransaction(db, async t => {
    const now = await t.get(ref), rev = now.exists() ? now.data().rev : 0;
    if (now.exists() && rev !== (b?.r || 0)) return {now: now.data()};
    const next = Math.max(rev, b?.r || 0) + 1;
    t.set(ref, {v: x.v, rev: next, del: !!x.del, at: F.serverTimestamp()}); return {rev: next};
  });
  if (mine !== run || !live) return;
  if (r.now) pending.set(x.key, r.now);
  else st.b[x.key] = x.del ? {r: r.rev, del: true} : {r: r.rev, h: x.h, f: x.f};
}
const soon = (ms = 1200) => { if (!live) return; clearTimeout(timer); timer = setTimeout(push, ms); };
async function push() {
  if (!live || !synced || pushing) return; // 처음에는 서버 것을 다 받은 뒤에 올린다
  pushing = true; const mine = run; let big = false;
  try {
    for (let i = 0; i < 20; i++) {
      if (app.unsaved() && !app.save()) break; // 이 기기에 저장된 것만 올린다
      let list = dirty().filter(x => !x.hold && !pending.has(x.key));
      const fit = list.filter(x => x.v.length < MAX / 3 || new Blob([x.v]).size < MAX); if (fit.length < list.length) big = true; list = fit;
      left = list.length; paint(); if (!list.length) break;
      for (const part of [list.filter(x => x.key.startsWith('k-')), list.filter(x => x.key[0] === 'f'), list.filter(x => x.key.startsWith('t-') && !x.del), list.filter(x => x.key.startsWith('n-')), list.filter(x => x.key.startsWith('t-') && x.del), list.filter(x => maps[x.key])]) {
        const q = [...part], errors = [];
        await Promise.all(Array.from({length: 6}, async () => { for (let x; !errors.length && (x = q.shift());) try { await pushOne(x, mine); left--; } catch (e) { errors.push(e); } }));
        if (mine !== run || !live) return;
        if (!app.unsaved()) persist();
        if (errors.length) throw errors[0];
      }
      if (!apply()) break;
    }
    sent = Date.now(); wait = 2e3; fail(big ? '글이 너무 긴 메모가 있어 그 메모만 동기화하지 못했어요. 둘로 나눠 주세요.' : '');
  } catch (e) { if (mine === run) { fail(reason(e)); clearTimeout(timer); timer = setTimeout(push, wait); wait = Math.min(wait * 2, 5 * MIN); } }
  finally { pushing = false; if (mine === run) paint(); else if (live) soon(0); }
}

/* ---------- 켜고 끄기 ---------- */
function listen() {
  stop?.(); const mine = run, from = F.Timestamp.fromMillis(Math.max(0, st.cursor - 10 * MIN));
  stop = F.onSnapshot(F.query(items(), F.where('at', '>', from)), {includeMetadataChanges: true}, s => {
    if (mine !== run || !live) return;
    let top = st.cursor;
    for (const c of s.docChanges()) if (c.type !== 'removed') { const d = c.doc.data(), had = pending.get(c.doc.id); if (!had || had.rev < d.rev) pending.set(c.doc.id, d); top = Math.max(top, d.at?.toMillis() || 0); }
    if (s.metadata.fromCache) return; // 연결 전의 빈 결과
    const all = apply(); if (all) { st.cursor = top; if (!app.unsaved()) persist(); }
    problem = ''; synced = true; if (first) { first = false; app.toast('동기화를 켰어요'); } paint(); soon(0);
  }, e => { if (mine !== run) return; fail(reason(e)); stop = null; clearTimeout(again); again = setTimeout(() => { if (mine === run && live) listen(); }, wait); wait = Math.min(wait * 2, 5 * MIN); });
}
function begin() { // 창이 여럿이면 지금 보는 창 하나만 맡는다
  if (!user || live || !settleOwner()) return; const mine = ++run;
  const go = () => {
    if (mine !== run) return; if (ownerNow() !== booted) return reopen(); live = true; synced = false; pending = new Map(); wait = 2e3;
    app.reload(); st = load(user.uid); for (const key of Object.keys(st.b)) if (key.startsWith('k-') && !app.S.locks.some(l => l.id === key.slice(2))) { delete st.b[key]; st.cursor = 0; } app.dropSample(); persist(); listen(); paint();
  };
  if (!navigator.locks) return go();
  navigator.locks.request('memo-sync', {steal: true}, () => new Promise(done => { release = done; go(); if (mine !== run) done(); })).catch(() => { if (mine === run) { halt(); paint(); } });
}
function halt() { run++; live = false; synced = false; stop?.(); stop = null; clearTimeout(timer); clearTimeout(retry); clearTimeout(again); release?.(); release = null; }
async function sdk() {
  if (F) return; const f = await import('./firebase-sdk.js'), {emulator, admin, ...config} = CONFIG, a = f.initializeApp(config);
  auth = f.initializeAuth(a, {persistence: [f.indexedDBLocalPersistence, f.browserLocalPersistence]}); db = f.getFirestore(a);
  if (emulator) { f.connectAuthEmulator(auth, emulator.auth, {disableWarnings: true}); f.connectFirestoreEmulator(db, ...emulator.firestore); }
  F = f;
  f.onAuthStateChanged(auth, u => { ready = true; if (u && u.uid === user?.uid) return paint(); halt(); user = u;
    if (u) { localStorage.setItem(STATE + '.on', '1'); problem = ''; begin(); } else { if (localStorage.getItem(STATE + '.on') === '1') fail('로그인이 풀렸어요. 다시 로그인해 주세요.'); } paint(); });
}
const ERR = {'auth/email-already-in-use': '이미 있는 계정이에요. 로그인해 주세요.', 'auth/weak-password': '비밀번호를 6자 이상으로 정해 주세요.', 'auth/password-does-not-meet-requirements': '비밀번호를 더 길고 복잡하게 정해 주세요.', 'auth/admin-restricted-operation': '지금은 새 계정을 만들 수 없어요. 관리자에게 부탁해 주세요.', 'auth/invalid-credential': '이메일이나 비밀번호가 맞지 않아요.', 'auth/wrong-password': '이메일이나 비밀번호가 맞지 않아요.', 'auth/user-not-found': '이메일이나 비밀번호가 맞지 않아요.', 'auth/invalid-email': '이메일 주소를 확인해 주세요.', 'auth/user-disabled': '사용이 중지된 계정이에요.',
  'auth/too-many-requests': '여러 번 틀려 잠시 막혔어요. 조금 뒤에 다시 해 주세요.', 'auth/network-request-failed': '인터넷에 연결되지 않았어요.', 'auth/operation-not-allowed': 'Firebase에서 이메일 로그인이 아직 켜져 있지 않아요.', 'auth/configuration-not-found': 'Firebase에서 이메일 로그인이 아직 켜져 있지 않아요.',
  'permission-denied': '서버가 접근을 막았어요. Firebase의 Firestore 규칙을 확인해 주세요.', 'not-found': 'Firebase에 Firestore 데이터베이스가 아직 없어요.', 'resource-exhausted': '오늘 무료 사용량을 다 썼어요. 내일 자동으로 이어서 맞춰요.', 'unavailable': '인터넷에 연결되지 않았어요. 연결되면 자동으로 맞춰요.'};
const reason = e => { const c = String(e?.code || '').replace(/^firestore\//, ''); if (!ERR[c]) console.warn('동기화', e); return ERR[c] || '동기화하지 못했어요. 잠시 뒤 다시 해 볼게요. (' + (c || e?.message || '알 수 없음') + ')'; };
const OFFLINE = [ERR.unavailable, ERR['auth/network-request-failed']];
const fail = t => { problem = t; paint(); };

/* ---------- 화면 ---------- */
const status = () => !user ? problem || (localStorage.getItem(STATE + '.on') === '1' && !ready ? '확인 중' : '로그인하지 않음')
  : !navigator.onLine ? '인터넷이 없어요. 연결되면 자동으로 맞춰요.' : problem || (!live ? '다른 창에서 맞추는 중' : !synced ? '연결하는 중' : left > 0 ? '올리는 중 (' + left + '개 남음)' : pending.size ? '받는 중' : '켜짐. 모두 맞췄어요.');
function paint() {
  const bad = !!problem && !OFFLINE.includes(problem); document.getElementById('settings').classList.toggle('alert', bad);
  for (const e of document.querySelectorAll('[data-sync]')) e.textContent = status();
}
// 관리자의 계정 id는 firebase-config.json의 admin에 적는다. 이메일이 아니라서 공개되어도 누구인지 알 수 없다.
// 이 단추는 콘솔로 가는 길일 뿐이고, 목록은 Firebase 프로젝트의 주인인 Google 계정만 열 수 있다.
const adminRow = () => user && CONFIG.admin?.includes(user.uid) && h('a', {id: 'adminRow', href: 'https://console.firebase.google.com/project/' + CONFIG.projectId + '/authentication/users', target: '_blank', rel: 'noopener'}, h('b', {}, '관리자'), h('small', {}, '가입한 계정 목록 보기'));
app.syncRow = () => { const f = document.createDocumentFragment(); f.append(...[syncRow(), adminRow()].filter(Boolean)); return f; };
const syncRow = () => h('button', {type: 'button', id: 'syncRow', onclick: () => panel()}, h('b', {}, user ? user.email : '로그인과 동기화'), h('small', {'data-sync': ''}, status()));
app.syncing = () => !!user;
function panel(joining = false) {
  if (user) {
    const say = h('p', {'data-sync': '', role: 'status'}, status()), out = btn('로그아웃', async () => { out.disabled = true; say.removeAttribute('data-sync'); await logout(t => say.textContent = t); out.disabled = false; });
    return show(h('h2', {id: 'sync'}, '로그인과 동기화'), say, h('p', {}, user.email + ' 계정으로 쓰고 있어요. 다른 기기에서도 같은 계정으로 로그인하면 메모가 맞춰져요. 로그아웃하면 이 기기에서 메모가 보이지 않아요.'),
      h('div', {className: 'end'}, out, btn('닫기', () => dlg.close(), 'main')));
  }
  const field = (id, type, t, auto) => h('input', {id, type, placeholder: t, 'aria-label': t, autocomplete: auto});
  const mail = field('syncMail', 'email', '이메일', 'username'), pass = field('syncPass', 'password', joining ? '비밀번호 (6자 이상)' : '비밀번호', joining ? 'new-password' : 'current-password'), twice = joining && field('syncPass2', 'password', '비밀번호 한 번 더', 'new-password');
  const say = h('p', {role: 'status', id: 'syncSay'}, problem || ''), ok = h('button', {type: 'submit', className: 'main'}, joining ? '계정 만들기' : '로그인');
  const go = async (work, done) => { ok.disabled = true; say.textContent = '확인하는 중'; try { await sdk(); await work(); done(); } catch (e) { say.textContent = String(e?.code || '').startsWith('auth/') || F ? reason(e) : '인터넷에 연결되지 않았어요.'; } ok.disabled = false; };
  const enter = () => { const m = mail.value.trim(), p = pass.value; if (!m) return mail.focus(); if (!p) return pass.focus();
    if (joining && p !== twice.value) { say.textContent = '비밀번호 두 개가 서로 달라요.'; return twice.focus(); }
    go(() => { first = true; return (joining ? F.createUserWithEmailAndPassword : F.signInWithEmailAndPassword)(auth, m, p); }, () => { if (!asking) dlg.close(); }); };
  show(h('h2', {id: 'sync'}, joining ? '계정 만들기' : '로그인과 동기화'), h('p', {}, joining ? '계정마다 메모가 따로 저장돼요. 비밀번호를 잊으면 이 이메일로 재설정하니 실제로 쓰는 주소를 적어 주세요.' : '로그인하면 내 메모만 보이고, 같은 계정을 쓰는 기기끼리 메모가 자동으로 맞춰져요.'),
    h('form', {onsubmit(e) { e.preventDefault(); enter(); }}, mail, pass, twice || null, say,
      joining ? h('div', {className: 'end'}, btn('로그인으로 돌아가기', () => panel()), ok)
        : h('div', {className: 'end'}, btn('계정 만들기', () => panel(true)), btn('비밀번호 재설정', () => mail.value.trim() ? go(() => F.sendPasswordResetEmail(auth, mail.value.trim()), () => say.textContent = '재설정 메일을 보냈어요.') : (say.textContent = '이메일을 먼저 적어 주세요.', mail.focus())), btn('닫기', () => dlg.close()), ok)));
}

/* ---------- 연결 ---------- */
app.changed = () => soon();
addEventListener('storage', e => { if (e.key === KEY || e.key === BIN || e.key === LOCKS || e.key === 'simple-memo.ui') soon(); });
addEventListener('online', () => { paint(); wait = 2e3; soon(0); }); addEventListener('offline', paint);
let hidden = 0;
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { hidden = Date.now(); if (live) { clearTimeout(timer); push(); } return; }
  if (!user) return; if (!live) return begin();
  if (Date.now() - hidden > 3e4 && F) { const mine = run; try { await F.disableNetwork(db); } catch {} try { await F.enableNetwork(db); } catch {} if (mine === run) soon(0); } // 잠든 연결을 새로 맺는다
});
if (localStorage.getItem(STATE + '.on') === '1') sdk().catch(e => { console.warn('동기화', e); fail(ERR.unavailable); addEventListener('online', () => sdk().catch(() => {}), {once: true}); });
