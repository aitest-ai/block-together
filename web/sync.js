/*
 * 把 Scratch VM 和伺服器上的共用作品互相對齊。
 *   base   上一次和 VM 對齊時的內容（用來找出「我」改了什麼）
 *   seen   已經套用到 VM 的伺服器內容
 *   server 伺服器最新內容
 */
import {key, parseKey, canon, fixBlocks, STAGE} from './shared/core.js';

const CORE = new Set(['event', 'motion', 'looks', 'sound', 'control', 'sensing', 'operator', 'data', 'argument', 'procedures', 'math', 'text', 'colour', 'note', 'matrix']);
const PROPS = {x: 'x', y: 'y', size: 'size', direction: 'direction', visible: 'visible', draggable: 'draggable', rotationStyle: 'rotationStyle'};
const BROADCAST = 'broadcast_msg';
const round = n => Math.round(n * 100) / 100;
const rid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

export class Sync {
    constructor ({vm, store, assets, send, workspace, onState}) {
        Object.assign(this, {vm, store, assets, send, getWorkspace: workspace, onState});
        this.base = new Map();
        this.seen = new Map();
        this.server = null;
        this.inflight = null;
        this.n = 0;
        this.active = false;
        this.loading = 0;
        this.authored = new Map(); // 使用者設定的角色屬性；程式執行造成的移動不算
        this.tags = new WeakMap(); // 造型、音效 → {u: 代號, o: 順序}
        this.uploaded = new Set();
        this.failed = new Map();
        this.busySince = 0;
        this.hook();
    }

    hook () {
        const vm = this.vm, self = this;
        const post = vm.postSpriteInfo.bind(vm);
        vm.postSpriteInfo = data => {
            const t = vm._dragTarget || vm.editingTarget;
            const dragging = !!vm._dragTarget;
            post(data);
            if (!t || !t.isOriginal) return;
            const a = self.props(t);
            for (const p in PROPS) if (p in data && !(p === 'visible' && dragging)) a[p] = self.readProp(t, p);
        };
        const load = vm.loadProject.bind(vm);
        vm.loadProject = async input => {
            self.loading++;
            try {
                const r = await load(input);
                self.authored.clear();
                return r;
            } finally {
                self.loading--;
                self.poke();
            }
        };
        vm.on('PROJECT_CHANGED', () => this.poke());
        setInterval(() => this.tick(), 800);
    }
    poke () {
        if (this.timer) return;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.tick();
        }, 50);
    }

    // ── 讀出 VM 目前的內容 ──
    sid (t) {
        return t.isStage ? STAGE : t.id;
    }
    target (sid) {
        return this.vm.runtime.targets.find(t => t.isOriginal && (sid === STAGE ? t.isStage : t.id === sid));
    }
    readProp (t, p) {
        const v = t[PROPS[p]];
        return typeof v === 'number' ? round(v) : v;
    }
    props (t) {
        let a = this.authored.get(t.id);
        if (!a) {
            a = {costume: t.currentCostume, volume: t.volume};
            if (!t.isStage) for (const p in PROPS) a[p] = this.readProp(t, p);
            this.authored.set(t.id, a);
        }
        return a;
    }
    tagList (list) {
        let prev = 0;
        const used = new Set();
        return list.map((o, i) => {
            let tag = this.tags.get(o);
            if (!tag || used.has(tag.u)) this.tags.set(o, tag = {u: rid(), o: 0});
            used.add(tag.u);
            if (!(tag.o > prev)) {
                const next = list.slice(i + 1).map(x => this.tags.get(x)?.o).find(v => v > prev);
                tag.o = next ? (prev + next) / 2 : prev + 1024;
            }
            prev = tag.o;
            return tag;
        });
    }
    capture () {
        const m = new Map(), rt = this.vm.runtime;
        const title = this.store.getState().scratchGui.projectTitle;
        if (title) m.set(key('d', '', 'title'), canon(title));
        for (const t of rt.targets) {
            if (!t.isOriginal) continue;
            const sid = this.sid(t);
            m.set(key('t', sid), '{}');
            if (!t.isStage) m.set(key('p', sid, 'name'), canon(t.sprite.name));
            const a = this.props(t);
            for (const p in a) m.set(key('p', sid, p), canon(a[p]));
            const bs = new Map();
            for (const id in t.blocks._blocks) {
                const b = t.blocks._blocks[id];
                const o = {
                    opcode: b.opcode, inputs: b.inputs, fields: b.fields, next: b.next ?? null, parent: b.parent ?? null,
                    shadow: !!b.shadow, topLevel: !!b.topLevel
                };
                if (b.mutation) o.mutation = b.mutation;
                if (b.comment) o.comment = b.comment;
                if (o.topLevel) {
                    o.x = Math.round(Number(b.x)) || 0;
                    o.y = Math.round(Number(b.y)) || 0;
                }
                bs.set(id, o);
            }
            for (const [id, b] of fixBlocks(bs)) {
                if (b) bs.set(id, b);
                else bs.delete(id);
            }
            for (const [id, b] of bs) m.set(key('b', sid, id), canon(b));
            for (const id in t.variables) {
                const v = t.variables[id], k = key('v', sid, id);
                // 變數的「值」會隨程式執行改變，只在建立時記一次
                const old = this.base.get(k);
                const value = old ? JSON.parse(old).value : (v.type === BROADCAST ? v.name : v.value);
                m.set(k, canon({name: v.name, type: v.type, value}));
            }
            for (const id in t.comments) {
                const c = t.comments[id];
                m.set(key('c', sid, id), canon({
                    blockId: c.blockId || null, text: c.text, x: c.x === null ? null : Math.round(c.x), y: c.y === null ? null : Math.round(c.y),
                    width: Math.round(c.width), height: Math.round(c.height), minimized: !!c.minimized
                }));
            }
            const cs = t.sprite.costumes, ct = this.tagList(cs);
            cs.forEach((c, i) => m.set(key('k', sid, ct[i].u), canon({
                o: ct[i].o, name: c.name, a: c.asset ? c.asset.assetId : c.assetId, f: c.dataFormat, r: c.bitmapResolution || 1,
                cx: round(c.rotationCenterX || 0), cy: round(c.rotationCenterY || 0)
            })));
            const ss = t.sprite.sounds, st = this.tagList(ss);
            ss.forEach((s, i) => m.set(key('n', sid, st[i].u), canon({
                o: st[i].o, name: s.name, a: s.asset ? s.asset.assetId : s.assetId, f: s.dataFormat, fmt: s.format || '', rate: s.rate, n: s.sampleCount
            })));
        }
        rt._monitorState.valueSeq().forEach(r => {
            const o = r.toJS();
            if (!o.opcode) return;
            m.set(key('m', '', o.id), canon({
                sid: o.targetId, opcode: o.opcode, params: o.params || {}, mode: o.mode, visible: !!o.visible,
                x: o.x, y: o.y, min: o.sliderMin, max: o.sliderMax, discrete: o.isDiscrete
            }));
        });
        return m;
    }
    running () {
        const mon = this.vm.runtime.threads.filter(t => !t.updateMonitor);
        return mon.length > 0;
    }
    /** 我改了什麼：base 和現在的差別 */
    local (cur) {
        const d = new Map(), run = this.running();
        for (const [k, v] of cur) if (this.base.get(k) !== v) d.set(k, v);
        for (const [k, v] of this.base) if (!cur.has(k)) {
            if (k[0] === 'v' && JSON.parse(v).type === BROADCAST && this.target(parseKey(k).sid)) continue;
            d.set(k, null);
        }
        if (run) for (const k of [...d.keys()]) if (k[0] === 'm') d.delete(k);
        return d;
    }

    // ── 連線事件 ──
    init (doc, seed, wait) {
        if (this.server === null && !seed) {
            // 剛加入：手邊的預設作品不算我的修改
            const cur = this.capture();
            this.base = cur;
            this.seen = new Map(cur);
        }
        if (this.inflight) this.unsend();
        this.server = new Map(Object.entries(doc));
        this.active = !wait;
        this.tick();
    }
    unsend () {
        for (const [k, v] of this.inflight.before) {
            if (v === undefined) this.base.delete(k);
            else this.base.set(k, v);
        }
        this.inflight = null;
    }
    down () {
        this.active = false;
        if (this.inflight) this.unsend();
    }
    seed () {
        this.base = new Map();
        this.seen = new Map();
        this.active = true;
        this.tick();
    }
    remote (ch) {
        for (const k in ch) {
            if (ch[k] === null) this.server.delete(k);
            else this.server.set(k, ch[k]);
        }
        this.active = true;
        this.poke();
    }
    ack (n, fix) {
        const f = this.inflight;
        if (!f || f.n !== n) return;
        this.inflight = null;
        for (const m of [this.server, this.seen]) for (const [k, v] of f.ch) {
            if (v === null) m.delete(k);
            else m.set(k, v);
        }
        this.remote(fix);
        this.status();
    }
    status () {
        this.onState?.({saving: !!this.inflight || this.holding});
    }

    async tick () {
        if (this.ticking) {
            this.again = true;
            return;
        }
        this.ticking = true;
        try {
            do {
                this.again = false;
                if (!this.active || this.loading || !this.server || !this.vm.runtime.getTargetForStage()) break;
                if (!this.inflight) await this.sendLocal();
                if (this.active && !this.inflight && !this.loading) await this.applyRemote();
            } while (this.again);
        } catch (e) {
            console.error('同步發生問題', e);
        } finally {
            this.ticking = false;
        }
    }

    async sendLocal () {
        let ch = this.local(this.capture());
        if (!ch.size) return;
        // 圖片和聲音先傳好，別人才讀得到
        const need = new Set();
        for (const [k, v] of ch) if (v && (k[0] === 'k' || k[0] === 'n')) need.add(this.assetName(v));
        const missing = [...need].filter(n => !this.uploaded.has(n));
        if (missing.length) {
            this.holding = true;
            this.status();
            await this.upload(missing);
            this.holding = false;
            if (!this.active || this.loading) return;
            ch = this.local(this.capture());
        }
        for (const [k, v] of [...ch]) if (v && (k[0] === 'k' || k[0] === 'n') && !this.uploaded.has(this.assetName(v))) ch.delete(k);
        if (!ch.size) return;
        const before = new Map();
        for (const [k, v] of ch) {
            before.set(k, this.base.get(k));
            if (v === null) this.base.delete(k);
            else this.base.set(k, v);
        }
        this.inflight = {n: ++this.n, ch, before};
        this.send({t: 'patch', n: this.n, ch: Object.fromEntries(ch)});
        this.status();
    }
    assetName (v) {
        const o = JSON.parse(v);
        return `${o.a}.${o.f}`;
    }
    async upload (names) {
        const all = new Map();
        for (const t of this.vm.runtime.targets) if (t.isOriginal) for (const c of [...t.sprite.costumes, ...t.sprite.sounds]) {
            if (c.asset) all.set(`${c.asset.assetId}.${c.dataFormat}`, c.asset.data);
        }
        const have = await this.assets.have(names).catch(() => null);
        if (!have) return;
        have.forEach(n => this.uploaded.add(n));
        for (const n of names) if (!this.uploaded.has(n)) {
            const data = all.get(n);
            if ((this.failed.get(n) || 0) > Date.now()) continue;
            const r = data ? await this.assets.put(n, data).catch(() => 0) : 404;
            if (r === 200 || r === 404) this.uploaded.add(n);
            else {
                this.failed.set(n, Date.now() + 15000);
                if (r === 413 || r === 507) this.onState?.({tooBig: r});
            }
        }
    }

    // ── 套用別人的修改 ──
    stale () {
        const s = new Set();
        for (const [k, v] of this.server) if (this.seen.get(k) !== v) s.add(k);
        for (const k of this.seen.keys()) if (!this.server.has(k)) s.add(k);
        return s;
    }
    /** 正在拖積木或打字時先等一下，不要從手上搶走 */
    busy () {
        const w = this.getWorkspace();
        if (this.vm._dragTarget) return true;
        if (!w) return false;
        const {ws, SB} = w;
        if (ws.isDragging?.() || SB.Gesture?.inProgress?.()) return true;
        const editing = SB.WidgetDiv?.isVisible?.() || SB.DropDownDiv?.isVisible?.();
        if (!editing) {
            this.busySince = 0;
            return false;
        }
        this.busySince ||= Date.now();
        if (Date.now() - this.busySince < 10000) return true;
        SB.hideChaff();
        this.busySince = 0;
        this.again = true;
        return true;
    }
    /**
     * 畫面上的積木和 VM 是否一致。積木編輯器的事件會晚一點才送到 VM，
     * 還沒送到就套用別人的修改，會把剛做的動作蓋掉。
     * 回傳 0 一致、1 欄位還沒跟上、2 積木還沒跟上。
     */
    lag () {
        const w = this.getWorkspace(), t = this.vm.editingTarget;
        if (!w || !w.visible || !t || w.ws.isDragging()) return 0;
        const B = t.blocks._blocks;
        let n = 0, late = 0;
        for (const b of w.ws.getAllBlocks(false)) {
            if (b.isInsertionMarker?.()) continue;
            const v = B[b.id];
            if (b.isShadow()) {
                if (!v) continue;
            } else {
                n++;
                if (!v || (v.parent ?? null) !== (b.getParent()?.id ?? null)) return 2;
            }
            for (const i of b.inputList) for (const f of i.fieldRow) {
                const x = f.name && v.fields[f.name];
                if (x && String(f.getValue()) !== String(x.id ?? x.value)) late = 1;
            }
        }
        for (const id in B) if (!B[id].shadow) n--;
        return n ? 2 : late;
    }
    /** 等畫面和 VM 對上；真的對不上就整頁重畫。回傳 true 表示要再等 */
    waitLag () {
        const l = this.lag();
        if (!l) {
            this.lagSince = 0;
            return false;
        }
        this.lagSince ||= Date.now();
        if (Date.now() - this.lagSince < (l === 2 ? 1200 : 300)) {
            this.poke();
            return true;
        }
        if (l === 2) {
            this.vm.refreshWorkspace();
            this.lagSince = 0;
        }
        return false;
    }
    async applyRemote () {
        let stale = this.stale();
        if (this.busy() || this.waitLag() || !stale.size) return;
        const fresh = new Set(); // 這一輪從伺服器抓下來的，不能誤認成我的修改
        for (let round = 0; round < 6; round++) {
            if (!await this.fetchParts(this.stale(), fresh)) break;
            if (this.loading || !this.active) return;
        }
        if (this.busy() || this.waitLag()) {
            // 已建立的東西要記下來，等手放開再繼續
            const cur = this.capture();
            for (const [k, v] of cur) if (fresh.has(k) || fresh.has(parseKey(k).sid)) {
                this.base.set(k, v);
                this.seen.set(k, v);
            }
            return;
        }
        stale = this.stale();
        const cur = this.capture();
        const mine = this.local(cur);
        for (const k of [...mine.keys()]) if (fresh.has(k) || fresh.has(parseKey(k).sid)) mine.delete(k);
        const want = k => (mine.has(k) ? mine.get(k) : this.server.get(k) ?? null);
        const diff = new Map();
        for (const k of new Set([...stale, ...[...cur.keys()].filter(k => fresh.has(parseKey(k).sid))])) {
            const v = want(k);
            if (v !== (cur.get(k) ?? null)) diff.set(k, v);
        }
        const undone = this.write(diff, cur);
        const after = this.capture();
        this.seen = new Map(this.server);
        this.base = after;
        for (const [k] of mine) {
            // 我還沒送出的修改要保留成「待送」
            const v = this.server.get(k);
            if (v === undefined) this.base.delete(k);
            else this.base.set(k, v);
        }
        for (const k of undone) this.seen.delete(k);
    }
    /** 載入需要等待的東西：擴充功能、新角色、新造型、新音效。回傳是否有做事 */
    async fetchParts (stale, fresh) {
        const {vm} = this, S = this.server;
        const exts = new Set(), sprites = [], items = [];
        for (const k of stale) {
            const v = S.get(k);
            if (v === undefined) continue;
            const {kind, sid, id} = parseKey(k);
            if (kind === 'b') {
                const e = /"opcode":"([^"_]+)/.exec(v)?.[1];
                if (e && !CORE.has(e) && !vm.extensionManager.isExtensionLoaded(e) && !this.failed.has('ext' + e)) exts.add(e);
            } else if (kind === 't') {
                if (!this.target(sid)) sprites.push(sid);
            } else if (kind === 'k' || kind === 'n') {
                const t = this.target(sid);
                if (!t) continue;
                const o = JSON.parse(v);
                const list = kind === 'k' ? t.sprite.costumes : t.sprite.sounds;
                const has = list.find(c => this.tags.get(c)?.u === id);
                if (!has || (has.asset ? has.asset.assetId : has.assetId) !== o.a) {
                    // 我自己也剛改了同一個造型：先送我的
                    if (has && this.local(this.capture()).has(k)) continue;
                    if (!this.failed.has(k + o.a)) items.push({k, kind, sid, id, o});
                }
            }
        }
        for (const e of exts) await vm.extensionManager.loadExtensionURL(e).catch(() => this.failed.set('ext' + e, 1));
        for (const sid of sprites) await this.makeSprite(sid, fresh);
        for (const it of items) await this.makeAsset(it, fresh);
        return exts.size + sprites.length + items.length > 0;
    }
    list (kind, sid) {
        const r = [];
        const head = key(kind, sid);
        for (const [k, v] of this.server) if (k.startsWith(head)) r.push([k.slice(head.length), JSON.parse(v)]);
        return r.sort((a, b) => a[1].o - b[1].o || (a[0] < b[0] ? -1 : 1));
    }
    costumeJSON (o) {
        return {name: o.name, assetId: o.a, md5ext: `${o.a}.${o.f}`, dataFormat: o.f, bitmapResolution: o.r, rotationCenterX: o.cx, rotationCenterY: o.cy};
    }
    soundJSON (o) {
        return {name: o.name, assetId: o.a, md5ext: `${o.a}.${o.f}`, dataFormat: o.f, format: o.fmt, rate: o.rate, sampleCount: o.n};
    }
    async makeSprite (sid, fresh) {
        const ks = this.list('k', sid), ns = this.list('n', sid);
        if (!ks.length) return;
        const p = n => {
            const v = this.server.get(key('p', sid, n));
            return v === undefined ? undefined : JSON.parse(v);
        };
        const obj = {
            isStage: false, name: p('name') || '角色', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
            costumes: ks.map(k => this.costumeJSON(k[1])), sounds: ns.map(k => this.soundJSON(k[1])),
            currentCostume: Math.min(p('costume') ?? 0, ks.length - 1), volume: p('volume') ?? 100,
            visible: p('visible') ?? true, x: p('x') ?? 0, y: p('y') ?? 0, size: p('size') ?? 100, direction: p('direction') ?? 90,
            draggable: p('draggable') ?? false, rotationStyle: p('rotationStyle') ?? 'all around'
        };
        const {vm} = this;
        fresh.add(sid);
        // 借用 VM 讀角色檔的流程，但不切換自己正在編輯的角色
        const quiet = Object.create(vm);
        quiet.installTargets = targets => {
            const t = targets[0];
            t.id = sid;
            vm.runtime.addTarget(t);
            t.updateAllDrawableProperties();
            delete t.layerOrder;
            t.sprite.costumes.forEach((c, i) => this.tags.set(c, {u: ks[i][0], o: ks[i][1].o}));
            t.sprite.sounds.forEach((c, i) => this.tags.set(c, {u: ns[i][0], o: ns[i][1].o}));
            ks.concat(ns).forEach(k => this.uploaded.add(`${k[1].a}.${k[1].f}`));
        };
        await quiet._addSprite3(obj, null);
        vm.emitTargetsUpdate(false);
    }
    async makeAsset ({k, kind, sid, id, o}, fresh) {
        const {vm} = this, t = this.target(sid);
        if (!t) return;
        fresh.add(k);
        const list = () => (kind === 'k' ? t.sprite.costumes : t.sprite.sounds);
        const at = t.currentCostume;
        const obj = kind === 'k' ? this.costumeJSON(o) : this.soundJSON(o);
        obj.md5 = obj.md5ext;
        try {
            if (kind === 'k') await vm.addCostume(obj.md5ext, obj, t.id, 3);
            else await vm.addSound(obj, t.id);
        } catch (e) {
            console.warn('素材載入失敗', o, e);
            this.failed.set(k + o.a, 1);
            return;
        }
        const l = list(), made = l[l.length - 1];
        this.tags.set(made, {u: id, o: o.o});
        this.uploaded.add(`${o.a}.${o.f}`);
        const old = l.findIndex(c => c !== made && this.tags.get(c)?.u === id);
        if (old >= 0) {
            l.pop();
            l[old] = made;
        }
        if (kind === 'k') t.setCostume(at);
    }

    /** 同步寫進 VM。回傳還沒辦法套用的 key */
    write (diff, cur) {
        const {vm} = this, rt = vm.runtime, undone = [];
        const by = {};
        for (const [k, v] of diff) {
            const p = parseKey(k);
            (by[p.kind] ||= []).push({...p, k, v: v === null ? null : JSON.parse(v)});
        }
        const editing = vm.editingTarget;
        const editSid = editing && this.sid(editing);
        let full = false, pane = false;

        for (const {sid, v} of by.t || []) if (v === null && sid !== STAGE) {
            const t = this.target(sid);
            if (t) vm.deleteSprite(t.id);
            this.authored.delete(sid);
        } else if (!this.target(sid)) undone.push(key('t', sid));

        for (const {sid, id, v} of by.v || []) {
            const t = this.target(sid);
            if (!t) continue;
            const old = t.variables[id];
            if (v === null) delete t.variables[id];
            else if (old) old.name = v.name;
            else {
                t.createVariable(id, v.name, v.type);
                t.variables[id].value = Array.isArray(v.value) ? [...v.value] : v.value;
            }
            if (v === null || v.type !== BROADCAST) full ||= sid === STAGE || sid === editSid;
        }

        const touched = new Map(); // sid → 變動的積木 id
        const bySid = new Map();
        for (const b of by.b || []) {
            if (!bySid.has(b.sid)) bySid.set(b.sid, []);
            bySid.get(b.sid).push(b);
        }
        for (const [sid, l] of bySid) {
            const t = this.target(sid);
            if (!t) continue;
            const m = new Map();
            const head = key('b', sid);
            for (const [k, v] of cur) if (k.startsWith(head)) m.set(k.slice(head.length), JSON.parse(v));
            const ids = new Set();
            for (const {id, v} of l) {
                ids.add(id);
                if (v) m.set(id, v);
                else m.delete(id);
            }
            for (const [id, b] of fixBlocks(m)) {
                ids.add(id);
                if (b) m.set(id, b);
                else m.delete(id);
            }
            const B = t.blocks;
            for (const id of ids) {
                const b = m.get(id), old = B._blocks[id];
                if ((b || old).opcode?.startsWith('procedures_')) full ||= sid === editSid;
                if ((b && b.comment) || (old && old.comment)) full ||= sid === editSid;
                if (!b) {
                    B._deleteScript(id);
                    delete B._blocks[id];
                    continue;
                }
                B._blocks[id] = {id, ...b};
                B._deleteScript(id);
                if (b.topLevel && !b.shadow) B._addScript(id);
                else B._blocks[id].topLevel = !!b.topLevel;
            }
            B.resetCache();
            touched.set(sid, ids);
        }

        for (const {sid, id, v} of by.c || []) {
            const t = this.target(sid);
            if (!t) continue;
            const old = t.comments[id];
            if (v === null) {
                if (old?.blockId && t.blocks._blocks[old.blockId]?.comment === id) delete t.blocks._blocks[old.blockId].comment;
                delete t.comments[id];
            } else if (old) Object.assign(old, v);
            else t.createComment(id, v.blockId, v.text, v.x, v.y, v.width, v.height, v.minimized);
            full ||= sid === editSid;
        }

        const order = new Set();
        for (const kind of ['k', 'n']) for (const {sid, id, v} of by[kind] || []) {
            const t = this.target(sid);
            if (!t) continue;
            const l = kind === 'k' ? t.sprite.costumes : t.sprite.sounds;
            const i = l.findIndex(c => this.tags.get(c)?.u === id);
            if (v === null) {
                if (i < 0) continue;
                if (kind === 'k') t.deleteCostume(i);
                else t.deleteSound(i);
            } else if (i >= 0) {
                l[i].name = v.name;
                this.tags.get(l[i]).o = v.o;
                order.add(kind + sid);
                if (kind === 'k' && (l[i].rotationCenterX !== v.cx || l[i].rotationCenterY !== v.cy) && l[i].asset?.assetId === v.a) {
                    l[i].rotationCenterX = v.cx;
                    l[i].rotationCenterY = v.cy;
                }
            } else undone.push(key(kind, sid, id));
            pane = true;
        }
        for (const s of order) {
            const t = this.target(s.slice(1));
            const l = s[0] === 'k' ? t.sprite.costumes : t.sprite.sounds;
            const now = l[t.currentCostume];
            l.sort((a, b) => this.tags.get(a).o - this.tags.get(b).o);
            if (s[0] === 'k') t.currentCostume = Math.max(0, l.indexOf(now));
        }
        if (pane) full = true; // 積木裡的造型、音效選單要更新

        for (const {sid, id, v} of by.p || []) {
            const t = this.target(sid);
            if (!t || v === null) continue;
            if (id === 'name') {
                t.sprite.name = v;
                full = true; // 角色選單
                continue;
            }
            const a = this.props(t);
            a[id] = v;
            if (id === 'x' || id === 'y') t.setXY(a.x, a.y, true);
            else if (id === 'size') t.setSize(v);
            else if (id === 'direction') t.setDirection(v);
            else if (id === 'visible') t.setVisible(v);
            else if (id === 'draggable') t.setDraggable(v);
            else if (id === 'rotationStyle') t.setRotationStyle(v);
            // setXY 會把角色留在舞台內，記下實際結果以外的值就好
        }
        for (const {id, v} of by.m || []) this.monitor(id, v);
        for (const {id, v} of by.d || []) if (id === 'title' && v) this.store.dispatch({type: 'projectTitle/SET_PROJECT_TITLE', title: v});

        if (by.t || by.p || pane) vm.emitTargetsUpdate(false);
        if (vm.editingTarget) {
            const now = this.sid(vm.editingTarget);
            if (now !== editSid) full = false; // 換角色時 VM 已經重畫過
            const w = this.getWorkspace();
            if (w && w.visible) {
                if (full || (touched.has(now) && !this.patchWorkspace(w, vm.editingTarget, touched.get(now)))) vm.refreshWorkspace();
            }
        }
        return undone;
    }
    monitor (id, v) {
        const rt = this.vm.runtime, mb = rt.monitorBlocks;
        if (v === null) {
            rt.requestRemoveMonitor(id);
            if (mb._blocks[id]) mb._blocks[id].isMonitored = false;
            return;
        }
        if (!rt._monitorState.has(id)) {
            const fields = {};
            for (const p in v.params) fields[p] = {name: p, value: v.params[p]};
            if (v.opcode === 'data_variable') Object.assign(fields.VARIABLE, {id, variableType: ''});
            else if (v.opcode === 'data_listcontents') Object.assign(fields.LIST, {id, variableType: 'list'});
            else if (Object.keys(fields).length) return;
            if (!mb._blocks[id]) mb.createBlock({id, opcode: v.opcode, inputs: {}, fields, topLevel: true, next: null, parent: null, shadow: false, x: 0, y: 0, isMonitored: false, targetId: v.sid});
            const b = mb._blocks[id];
            b.targetId = v.sid;
            b.isMonitored = false;
            mb.changeBlock({id, element: 'checkbox', value: true});
        }
        rt.requestUpdateMonitor(new Map([['id', id], ['mode', v.mode], ['visible', v.visible], ['x', v.x], ['y', v.y],
            ['sliderMin', v.min], ['sliderMax', v.max], ['isDiscrete', v.discrete], ['params', v.params]]));
        if (mb._blocks[id]) mb._blocks[id].isMonitored = v.visible;
        mb.resetCache();
    }
    /** 只重畫有變動的那幾疊，其他積木和捲動位置都不動 */
    patchWorkspace ({ws, SB}, t, ids) {
        const B = t.blocks._blocks;
        const rootOf = id => {
            for (let n = 0; B[id] && n < 10000; n++) {
                if (!B[id].parent) return id;
                id = B[id].parent;
            }
            return null;
        };
        const add = new Set(), drop = new Set(), todo = [...ids], done = new Set();
        while (todo.length) {
            const id = todo.pop();
            if (!id || done.has(id)) continue;
            done.add(id);
            const w = ws.getBlockById(id);
            if (w) {
                const r = w.getRootBlock();
                if (!drop.has(r)) {
                    drop.add(r);
                    r.getDescendants(false).forEach(d => todo.push(d.id));
                }
            }
            const r = rootOf(id);
            if (r && !add.has(r)) {
                add.add(r);
                const walk = [r];
                while (walk.length) {
                    const x = walk.pop();
                    if (!x || !B[x]) continue;
                    todo.push(x);
                    walk.push(B[x].next);
                    for (const n in B[x].inputs) walk.push(B[x].inputs[n].block, B[x].inputs[n].shadow);
                }
            }
        }
        SB.Events.disable();
        try {
            for (const r of drop) r.dispose(false);
            const xml = [...add].filter(id => !B[id].shadow).map(id => t.blocks.blockToXML(id, t.comments)).join('');
            const dom = SB.utils.xml.textToDom(`<xml xmlns="http://www.w3.org/1999/xhtml">${xml}</xml>`);
            SB.Xml.domToWorkspace(dom, ws);
            return true;
        } catch (e) {
            console.warn('局部重畫失敗，改為整頁重畫', e);
            return false;
        } finally {
            SB.Events.enable();
        }
    }
}
