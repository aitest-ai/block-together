/*
 * 前後端共用的資料格式與合併規則。
 * 整份作品是一張 key → JSON 字串 的表，每個積木、變數、造型各佔一格，
 * 所以兩個人改不同的格子時，兩邊的修改都會留下。
 *   t 角色　p 角色屬性　b 積木　v 變數/清單/訊息　c 註解　k 造型　n 音效　m 舞台監看　d 作品資訊
 */
export const SEP = '\t';
export const key = (kind, sid, id = '') => kind + SEP + sid + SEP + id;
export const parseKey = k => {
    const a = k.indexOf(SEP), b = k.indexOf(SEP, a + 1);
    return {kind: k.slice(0, a), sid: k.slice(a + 1, b), id: k.slice(b + 1)};
};
export const KINDS = new Set(['t', 'p', 'b', 'v', 'c', 'k', 'n', 'm', 'd']);
export const STAGE = 'stage';

/** 鍵順序固定的 JSON，讓相同內容一定得到相同字串 */
export const canon = v => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort()
        .map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
};

/*
 * 把一個角色的積木整理成一定合法的樹。
 * 兩人同時動到同一處時，逐格合併可能留下斷掉或重複的連接；
 * 規則是：不刪任何人的積木，接不上的那段變成獨立的一疊。
 * 輸入 Map(id → 積木)，回傳需要修正的部分（null 表示移除）。
 */
const fixOnce = blocks => {
    const out = new Map();
    const get = id => (out.has(id) ? out.get(id) : blocks.get(id));
    const edit = id => {
        if (!out.has(id)) {
            const b = blocks.get(id);
            const inputs = {};
            for (const n in b.inputs) inputs[n] = {...b.inputs[n]};
            out.set(id, {...b, inputs});
        }
        return out.get(id);
    };
    const alive = id => typeof id === 'string' && !!get(id);
    const ids = [...blocks.keys()].sort();

    // 把某個父積木的某個接口清掉
    const release = (pid, slot, child) => {
        const p = edit(pid);
        if (slot === null) {
            p.next = null;
            return;
        }
        const i = p.inputs[slot];
        if (i.shadow === child) i.shadow = null;
        if (i.block === child) i.block = alive(i.shadow) ? i.shadow : null;
    };

    const claims = new Map();
    const claim = (child, pid, slot) => {
        const l = claims.get(child);
        if (!l) claims.set(child, [[pid, slot]]);
        else if (!l.some(c => c[0] === pid && c[1] === slot)) l.push([pid, slot]);
    };
    for (const id of ids) {
        const b = blocks.get(id);
        if (b.next !== null && b.next !== undefined) {
            if (alive(b.next) && b.next !== id) claim(b.next, id, null);
            else edit(id).next = null;
        }
        for (const n in b.inputs) {
            const i = b.inputs[n];
            if (i.shadow && !alive(i.shadow)) {
                const e = edit(id).inputs[n];
                if (e.block === e.shadow) e.block = null;
                e.shadow = null;
            }
            const cur = get(id).inputs[n];
            if (cur.block && (!alive(cur.block) || cur.block === id)) {
                const e = edit(id).inputs[n];
                e.block = e.shadow;
            }
            const f = get(id).inputs[n];
            if (f.shadow) claim(f.shadow, id, n);
            if (f.block) claim(f.block, id, n);
        }
    }
    const owner = new Map();
    for (const [child, l] of claims) {
        const want = blocks.get(child).parent;
        const keep = l.find(c => c[0] === want) || l[0];
        owner.set(child, keep);
        for (const c of l) if (c !== keep) release(c[0], c[1], child);
    }
    const setPlace = (id, parent) => {
        const b = get(id);
        const top = parent === null;
        if (b.parent !== parent || !!b.topLevel !== top || (top && typeof b.x !== 'number')) {
            const e = edit(id);
            e.parent = parent;
            e.topLevel = top;
            if (top) {
                if (typeof e.x !== 'number') e.x = 60;
                if (typeof e.y !== 'number') e.y = 60;
            }
        }
        if (!top && (get(id).x !== undefined || get(id).y !== undefined)) {
            const e = edit(id);
            delete e.x;
            delete e.y;
        }
    };
    const dropShadow = id => {
        const b = get(id);
        if (!b) return;
        out.set(id, null);
        for (const n in b.inputs) for (const c of [b.inputs[n].block, b.inputs[n].shadow]) if (c && get(c)) loose(c);
        if (b.next && get(b.next)) loose(b.next);
    };
    const loose = id => (get(id).shadow ? dropShadow(id) : setPlace(id, null));
    for (const id of ids) {
        if (!get(id)) continue;
        const o = owner.get(id);
        if (o && get(o[0])) setPlace(id, o[0]);
        else loose(id);
    }
    // 打斷互相包住的迴圈
    const seen = new Set();
    const walk = start => {
        const stack = [start];
        while (stack.length) {
            const id = stack.pop();
            if (!id || seen.has(id) || !get(id)) continue;
            seen.add(id);
            const b = get(id);
            stack.push(b.next);
            for (const n in b.inputs) stack.push(b.inputs[n].block, b.inputs[n].shadow);
        }
    };
    for (const id of ids) if (get(id) && get(id).topLevel) walk(id);
    for (const id of ids) {
        if (!get(id) || seen.has(id) || get(id).shadow) continue;
        const o = owner.get(id);
        if (o) release(o[0], o[1], id);
        setPlace(id, null);
        walk(id);
    }
    for (const id of ids) if (get(id) && !seen.has(id)) out.set(id, null); // 只剩沒人用的預設值
    return out;
};
export const fixBlocks = blocks => {
    const all = new Map();
    let cur = blocks;
    for (let round = 0; round < 12; round++) {
        const out = fixOnce(cur);
        if (!out.size) break;
        if (cur === blocks) cur = new Map(blocks);
        for (const [id, b] of out) {
            all.set(id, b);
            if (b) cur.set(id, b);
            else cur.delete(id);
        }
    }
    return all;
};

/** 名稱重複時在後面補數字（和 Scratch 的規則一致） */
export const unusedName = (name, used) => {
    if (!used.has(name)) return name;
    const base = name.replace(/\d+$/, '');
    let i = 2;
    while (used.has(base + i)) i++;
    return base + i;
};

/**
 * 伺服器收到一批修改後的合併。直接改 doc。
 * @param {Map<string,string>} doc 目前的作品
 * @param {Object<string,string|null>} ch 修改（null 表示刪除）
 * @returns {Map<string,string|null>} 真正發生的變動
 */
export const applyPatch = (doc, ch) => {
    const changed = new Map();
    const set = (k, v) => {
        if (v === null) {
            if (!doc.has(k)) return;
            doc.delete(k);
        } else {
            if (doc.get(k) === v) return;
            doc.set(k, v);
        }
        changed.set(k, v);
    };
    const touched = new Set();
    const removed = new Set();
    let names = false;
    for (const k in ch) if (parseKey(k).kind === 't') {
        const {sid} = parseKey(k);
        if (ch[k] === null) {
            if (sid !== STAGE) removed.add(sid);
        } else set(k, ch[k]);
    }
    for (const k in ch) {
        const {kind, sid, id} = parseKey(k);
        if (!KINDS.has(kind) || kind === 't') continue;
        if (kind !== 'm' && kind !== 'd' && (removed.has(sid) || !doc.has(key('t', sid)))) continue;
        set(k, ch[k]);
        if (kind === 'b') touched.add(sid);
        if (kind === 'p' && id === 'name') names = true;
    }
    if (removed.size) {
        for (const k of [...doc.keys()]) {
            const {kind, sid} = parseKey(k);
            if (kind !== 'm' && kind !== 'd' && removed.has(sid)) set(k, null);
            else if (kind === 'm' && removed.has(JSON.parse(doc.get(k)).sid)) set(k, null);
        }
    }
    if (touched.size) {
        const maps = new Map([...touched].map(s => [s, new Map()]));
        for (const [k, v] of doc) {
            if (k[0] !== 'b') continue;
            const {sid, id} = parseKey(k);
            if (maps.has(sid)) maps.get(sid).set(id, JSON.parse(v));
        }
        for (const [sid, m] of maps) for (const [id, b] of fixBlocks(m)) set(key('b', sid, id), b ? canon(b) : null);
    }
    if (names) {
        const used = new Set();
        const list = [...doc].filter(([k]) => k[0] === 'p' && parseKey(k).id === 'name');
        // 這次沒動到的名稱優先保留
        list.sort((a, b) => (a[0] in ch) - (b[0] in ch));
        for (const [k, v] of list) {
            const n = JSON.parse(v), u = unusedName(n, used);
            used.add(u);
            if (u !== n) set(k, canon(u));
        }
    }
    return changed;
};
