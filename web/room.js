import {Sync} from './sync.js';
import {STAGE} from './shared/core.js';

const $ = s => document.querySelector(s);
const code = location.pathname.split('/')[2];
const api = `/api/r/${code}`;
const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
};
// 中文名字取最後一個字，同姓的人才分得出來
const initial = n => { const a = [...n]; return /[a-z0-9]/i.test(a[0]) ? a[0].toUpperCase() : a[a.length - 1]; };
const store = {
    get: k => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 無痕模式 */ } }
};
const toast = (text, color) => {
    const t = el('div', 'toast', text);
    if (color) t.style.setProperty('--c', color);
    $('#toasts').append(t);
    setTimeout(() => t.remove(), 3200);
};

// ── 進房 ──
const info = await fetch(api).then(r => r.json()).catch(() => null);
if (!info || !info.exists) {
    $('#gate h1').textContent = info ? '找不到這個作品' : '連不上網路';
    $('#gate form').hidden = true;
    $('#gate .back').hidden = false;
    throw new Error('no room');
}
$('#gate h1').textContent = info.title || '一起做 Scratch';
if (!document.createElement('canvas').getContext('webgl')) {
    $('#gate h1').textContent = '這個瀏覽器打不開 Scratch';
    $('#gate form').hidden = true;
    $('#gate .load').textContent = '請換最新版的 Chrome 或 Edge';
    $('#gate .load').hidden = false;
    throw new Error('no webgl');
}
$('#gate form').hidden = false;
$('#name').value = store.get('bt-name') || '';
$('#name').focus();
const name = await new Promise(done => {
    $('#gate form').addEventListener('submit', e => {
        e.preventDefault();
        const n = $('#name').value.trim();
        if (n) done(n);
        else $('#name').focus();
    });
});
store.set('bt-name', name);
$('#gate form').hidden = true;
$('#gate .load').hidden = false;

// ── 官方編輯器 ──
await new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = '/scratch-gui-standalone.js';
    s.onload = ok;
    s.onerror = no;
    document.head.append(s);
}).catch(e => {
    $('#gate .load').textContent = '編輯器載入失敗，請重新整理';
    throw e;
});
const GUI = window.GUI;
const app = $('#app');
GUI.setAppElement(app);
const state = new GUI.EditorState({locale: 'zh-tw'});
const root = GUI.createStandaloneRoot(state, app);
root.render({
    basePath: '/',
    projectId: '0',
    logo: '/logo.svg',
    assetHost: location.origin + api,
    canEditTitle: true,
    canCreateNew: false,
    canManageFiles: true,
    canSave: false,
    canUseCloud: false,
    enableCommunity: false,
    showComingSoon: false,
    backpackVisible: false,
    onClickLogo: () => { location.href = '/'; }
});
const gui = () => state.store.getState().scratchGui;
const vm = gui().vm;
await new Promise(ok => {
    const t = setInterval(() => {
        if (/^SHOWING/.test(gui().projectState.loadingState) && vm.runtime.getTargetForStage() && document.querySelector('.injectionDiv')) {
            clearInterval(t);
            ok();
        }
    }, 60);
});

// 從 React 元件拿到積木工作區
let blocksUI = null;
const workspace = () => {
    if (!blocksUI || !blocksUI.workspace?.rendered || !document.contains(blocksUI.workspace.getInjectionDiv?.())) {
        blocksUI = null;
        const node = [...document.querySelectorAll('.injectionDiv')].map(n => n.parentElement).find(Boolean);
        const fk = node && Object.keys(node).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        for (let f = fk && node[fk]; f; f = f.return) if (f.stateNode?.workspace && f.stateNode.ScratchBlocks) {
            blocksUI = f.stateNode;
            break;
        }
    }
    return blocksUI && {ws: blocksUI.workspace, SB: blocksUI.ScratchBlocks, visible: gui().editorTab.activeTabIndex === 0};
};

// ── 連線 ──
let sock = null, me = null, tries = 0, lastPong = 0;
const peers = new Map();
const send = o => {
    if (sock?.readyState !== 1) return;
    const s = JSON.stringify(o);
    if (s.length < 250000) return sock.send(s);
    const id = Math.random().toString(36).slice(2), n = Math.ceil(s.length / 250000);
    for (let i = 0; i < n; i++) sock.send(JSON.stringify({t: 'part', id, i, n, s: s.slice(i * 250000, (i + 1) * 250000)}));
};
const sync = new Sync({
    vm, store: state.store, send, workspace,
    assets: {
        have: names => fetch(`${api}/have`, {method: 'POST', body: JSON.stringify(names)}).then(r => r.json()),
        put: (n, data) => fetch(`${api}/a/${n}`, {method: 'PUT', body: data}).then(r => r.status)
    },
    onState: s => {
        if (s.tooBig) toast(s.tooBig === 413 ? '這個檔案太大，別人看不到' : '這份作品的空間滿了', '#e5484d');
        if ('saving' in s) $('#saved').textContent = s.saving ? '儲存中' : '已儲存';
    }
});
// 全新作品的預設名稱改成中文
const zhNames = () => {
    const [stage, cat] = vm.runtime.targets;
    if (cat?.sprite.name !== 'Sprite1') return;
    cat.sprite.name = '角色1';
    stage.sprite.costumes.forEach((c, i) => { c.name = `背景${i + 1}`; });
    cat.sprite.costumes.forEach((c, i) => { c.name = `造型${i + 1}`; });
    for (const v of Object.values(stage.variables)) v.name = '變數';
    state.store.dispatch({type: 'projectTitle/SET_PROJECT_TITLE', title: '我們的作品'});
    vm.emitTargetsUpdate(false);
    vm.refreshWorkspace();
};
const parts = new Map();
const handle = m => {
    if (m.t === 'part') {
        const a = parts.get(m.id) || [];
        a[m.i] = m.s;
        parts.set(m.id, a);
        if (a.filter(x => x !== undefined).length < m.n) return;
        parts.delete(m.id);
        return handle(JSON.parse(a.join('')));
    }
    if (m.t === 'init') {
        me = {id: m.me, name, color: m.color};
        tries = 0;
        peers.clear();
        m.peers.forEach(p => peers.set(p.id, p));
        $('#offline').hidden = true;
        if (m.seed) zhNames();
        sync.init(m.doc, m.seed, m.wait);
        drawPeers();
        presence(true);
        $('#saved').textContent = '已儲存';
        $('#gate').hidden = true;
        remember();
    } else if (m.t === 'seed') {
        zhNames();
        sync.seed();
    }
    else if (m.t === 'patch') {
        if (m.restored) toast(`${m.restored} 還原了舊版本`);
        else for (const k in m.ch) if (m.ch[k] === null && k[0] === 't' && vm.editingTarget?.id === k.split('\t')[1]) toast(`${peers.get(m.from)?.name || '有人'} 刪除了這個角色`, peers.get(m.from)?.color);
        sync.remote(m.ch);
    } else if (m.t === 'ack') {
        if (m.error === 'full') toast('這份作品太大，新的修改沒有存進去', '#e5484d');
        sync.ack(m.n, m.fix);
    } else if (m.t === 'join') {
        peers.set(m.peer.id, m.peer);
        drawPeers();
        toast(`${m.peer.name} 加入了`, m.peer.color);
    } else if (m.t === 'leave') {
        peers.delete(m.id);
        drawPeers();
    } else if (m.t === 'pres' && peers.has(m.id)) Object.assign(peers.get(m.id), {pres: m.pres});
    else if (m.t === 'cur' && peers.has(m.id)) Object.assign(peers.get(m.id), {x: m.x, y: m.y, at: performance.now()});
    else if (m.t === 'snaps') drawSnaps(m.list);
};
const connect = () => {
    const s = sock = new WebSocket(location.origin.replace(/^http/, 'ws') + api + '/ws');
    s.onopen = () => {
        lastPong = Date.now();
        send({t: 'hello', name});
    };
    s.onmessage = e => {
        lastPong = Date.now();
        if (e.data !== 'pong') handle(JSON.parse(e.data));
    };
    s.onclose = () => {
        if (sock !== s) return;
        sync.down();
        parts.clear();
        if (me) $('#offline').hidden = false;
        else $('#gate .load').textContent = '重新連線中';
        setTimeout(connect, Math.min(8000, 500 * 2 ** tries++) * (0.7 + Math.random() * 0.6));
    };
};
setInterval(() => {
    if (sock?.readyState !== 1) return;
    if (Date.now() - lastPong > 45000) sock.close();
    else sock.send('ping');
}, 15000);
connect();
addEventListener('beforeunload', e => { if (sync.inflight || sync.holding) e.preventDefault(); });

const remember = () => {
    let l = [];
    try { l = JSON.parse(store.get('bt-recent') || '[]'); } catch { /* 忽略 */ }
    l = [{code, title: gui().projectTitle || info.title || '', at: Date.now()}, ...l.filter(x => x.code !== code)].slice(0, 12);
    store.set('bt-recent', JSON.stringify(l));
};
setInterval(remember, 20000);

// ── 誰在哪裡 ──
let selected = null, lastPres = '', lastCur = 0, pendingCur = null;
const presence = force => {
    const w = workspace();
    const sel = w?.SB.getSelected?.();
    selected = sel && w.ws.getBlockById(sel.id) ? sel.id : null;
    const t = vm.editingTarget;
    const p = {sid: t ? (t.isStage ? STAGE : t.id) : '', tab: gui().editorTab.activeTabIndex, sel: selected, drag: !!w?.ws.isDragging()};
    const s = JSON.stringify(p);
    if (s !== lastPres || force) {
        lastPres = s;
        send({t: 'pres', ...p});
    }
};
setInterval(presence, 250);
const area = w => {
    const box = w.ws.getInjectionDiv().getBoundingClientRect();
    const fly = w.ws.getFlyout()?.getWidth?.() || 0;
    const bar = w.ws.getToolbox()?.getWidth?.() || 0;
    return {left: box.left + fly + bar, top: box.top, right: box.right, bottom: box.bottom, box};
};
const toScreen = (w, x, y) => {
    const o = w.ws.getOriginOffsetInPixels(), b = w.ws.getInjectionDiv().getBoundingClientRect();
    return [b.left + o.x + x * w.ws.scale, b.top + o.y + y * w.ws.scale];
};
addEventListener('pointermove', e => {
    if (!peers.size) return;
    const w = workspace();
    if (!w || !w.visible) return;
    const a = area(w);
    if (e.clientX < a.left || e.clientX > a.right || e.clientY < a.top || e.clientY > a.bottom) return;
    const [ox, oy] = toScreen(w, 0, 0);
    pendingCur = {t: 'cur', x: Math.round((e.clientX - ox) / w.ws.scale), y: Math.round((e.clientY - oy) / w.ws.scale)};
}, true);
setInterval(() => {
    if (!pendingCur) return;
    send(pendingCur);
    pendingCur = null;
}, 90);

const layer = $('#cursors');
let marked = [];
const here = p => p.pres && vm.editingTarget && p.pres.sid === (vm.editingTarget.isStage ? STAGE : vm.editingTarget.id);
const paint = () => {
    requestAnimationFrame(paint);
    if (!peers.size && !layer.childElementCount) return;
    const w = workspace();
    const show = new Set();
    if (w && w.visible && !document.querySelector('.ReactModalPortal > *')) {
        const a = area(w);
        Object.assign(layer.style, {left: a.left + 'px', top: a.top + 'px', width: Math.max(0, a.right - a.left) + 'px', height: a.bottom - a.top + 'px'});
        for (const p of peers.values()) {
            if (p.x === undefined || !here(p) || p.pres.tab !== 0) continue;
            show.add(p.id);
            let c = layer.querySelector(`[data-id="${p.id}"]`);
            if (!c) {
                c = el('div', 'cursor');
                c.dataset.id = p.id;
                c.style.setProperty('--c', p.color);
                c.innerHTML = '<svg width="20" height="22" viewBox="0 0 20 22"><path d="M2 2l5.6 16.5 3-6.6 6.9-2.3z" fill="var(--c)" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
                c.append(el('span', '', p.name));
                layer.append(c);
            }
            const [x, y] = toScreen(w, p.x, p.y);
            c.style.transform = `translate(${x - a.left}px,${y - a.top}px)`;
        }
    }
    for (const c of [...layer.children]) if (!show.has(c.dataset.id)) c.remove();
};
paint();
const dots = $('#dots');
setInterval(() => {
    // 別人選到的積木描邊
    for (const p of marked) {
        p.style.removeProperty('stroke');
        p.style.removeProperty('stroke-width');
    }
    marked = [];
    const w = workspace();
    if (w?.visible) for (const p of peers.values()) if (here(p) && p.pres.sel) {
        const path = w.ws.getBlockById(p.pres.sel)?.pathObject?.svgPath;
        if (!path) continue;
        path.style.stroke = p.color;
        path.style.strokeWidth = '4px';
        marked.push(path);
    }
    // 角色縮圖上的小圓點
    dots.replaceChildren();
    if (!peers.size || document.querySelector('.ReactModalPortal > *')) return;
    const spots = new Map();
    const thumbs = document.querySelectorAll('[class*="sprite-selector_sprite-wrapper"]');
    vm.runtime.targets.filter(t => t.isOriginal && !t.isStage).forEach((t, i) => spots.set(t.id, thumbs[i]));
    spots.set(STAGE, document.querySelector('[class*="stage-selector_stage-selector"]'));
    const view = document.querySelector('[class*="sprite-selector_scroll-wrapper"]')?.getBoundingClientRect();
    const count = {};
    for (const p of peers.values()) {
        const n = p.pres && spots.get(p.pres.sid);
        if (!n) continue;
        const r = n.getBoundingClientRect();
        if (!r.width || (p.pres.sid !== STAGE && view && (r.top < view.top - 4 || r.top + 10 > view.bottom))) continue;
        const i = count[p.pres.sid] = (count[p.pres.sid] ?? -1) + 1;
        if (i > 3) continue;
        const d = el('i', '', initial(p.name));
        d.title = p.name;
        d.style.cssText = `left:${r.left + 2 + i * 13}px;top:${r.top + 2}px;background:${p.color}`;
        dots.append(d);
    }
}, 250);

const drawPeers = () => {
    const box = $('#people');
    box.replaceChildren();
    const all = [{...me, mine: true}, ...peers.values()];
    all.slice(0, 7).forEach(p => {
        const b = el('button', 'face', initial(p.name));
        b.style.background = p.color;
        b.title = p.mine ? `${p.name}（我）` : `去 ${p.name} 那裡`;
        b.setAttribute('aria-label', b.title);
        if (p.mine) b.disabled = true;
        else b.onclick = () => goTo(p.id);
        box.append(b);
    });
    if (all.length > 7) box.append(el('span', 'more', `+${all.length - 7}`));
};
const goTo = id => {
    const p = peers.get(id);
    if (!p?.pres) return;
    const t = vm.runtime.targets.find(x => x.isOriginal && (p.pres.sid === STAGE ? x.isStage : x.id === p.pres.sid));
    if (!t) return;
    if (vm.editingTarget !== t) vm.setEditingTarget(t.id);
    state.store.dispatch({type: 'scratch-gui/navigation/ACTIVATE_TAB', activeTabIndex: p.pres.tab});
    setTimeout(() => {
        const w = workspace();
        if (w?.visible && p.pres.sel && w.ws.getBlockById(p.pres.sel)) w.ws.centerOnBlock(p.pres.sel);
    }, 250);
};

// ── 分享與歷史 ──
const open = d => {
    d.showModal();
    d.onclick = e => { if (e.target === d) d.close(); };
};
$('#share').onclick = () => {
    const link = `${location.origin}/r/${code}`;
    const qr = window.qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    $('#qr').innerHTML = qr.createSvgTag({cellSize: 6, margin: 0, scalable: true});
    $('#code').textContent = code;
    $('#link').value = link;
    open($('#shareBox'));
};
$('#copy').onclick = async () => {
    $('#link').select();
    try { await navigator.clipboard.writeText($('#link').value); } catch { document.execCommand('copy'); }
    $('#copy').textContent = '已複製';
    setTimeout(() => { $('#copy').textContent = '複製連結'; }, 1500);
};
$('#history').onclick = () => {
    $('#snaps').replaceChildren(el('li', 'none', '讀取中'));
    open($('#historyBox'));
    send({t: 'snaps'});
};
const drawSnaps = list => {
    $('#snaps').replaceChildren(...(list.length ? list.map(s => {
        const li = el('li');
        li.append(el('span', '', new Date(s.at).toLocaleString('zh-TW', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'})));
        const b = el('button', 'btn', '還原');
        b.onclick = () => {
            if (b.dataset.sure) {
                send({t: 'restore', id: s.id});
                $('#historyBox').close();
            } else {
                b.dataset.sure = 1;
                b.textContent = '大家都會變回這版，確定？';
            }
        };
        li.append(b);
        return li;
    }) : [el('li', 'none', '還沒有舊版本')]));
};
document.querySelectorAll('dialog .x').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
window.__bt = {drop: () => sock.close(), vm, sync, workspace, peers, state};
