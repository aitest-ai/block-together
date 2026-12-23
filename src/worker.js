import {DurableObject} from 'cloudflare:workers';
import {applyPatch, parseKey, KINDS} from '../shared/core.js';

const CODE = /^[a-z2-9]{6}$/;
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
const ASSET = /^([0-9a-f]{32})\.(svg|png|jpg|jpeg|bmp|gif|wav|mp3)$/;
const MIME = {svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', bmp: 'image/bmp', gif: 'image/gif', wav: 'audio/wav', mp3: 'audio/mpeg'};
const MAX_ASSET = 10 * 1024 * 1024, MAX_ROOM = 200 * 1024 * 1024, MAX_KEYS = 40000, MAX_PEERS = 40;
const COLORS = ['#e5484d', '#0d8a5f', '#c2410c', '#0369a1', '#a21caf', '#4d7c0f', '#b45309', '#be185d', '#0f766e', '#4338ca'];
const json = (o, status = 200) => Response.json(o, {status, headers: {'cache-control': 'no-store'}});
const newCode = () => [...crypto.getRandomValues(new Uint8Array(6))].map(n => ALPHA[n % ALPHA.length]).join('');
// 圖檔由別人上傳，不讓瀏覽器把它當網頁執行
const assetHeaders = ext => ({
    'content-type': MIME[ext], 'cache-control': 'public, max-age=31536000, immutable',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'x-content-type-options': 'nosniff'
});

export default {
    async fetch (req, env) {
        const url = new URL(req.url);
        const p = url.pathname.split('/').filter(Boolean);
        if (p[0] === 'r') {
            if (p.length !== 2 || !CODE.test(p[1])) return Response.redirect(url.origin + '/', 302);
            return env.ASSETS.fetch(new Request(url.origin + '/room', req));
        }
        if (p[0] !== 'api') return env.ASSETS.fetch(req);
        const origin = req.headers.get('origin');
        if (origin && origin !== url.origin) return json({error: 'origin'}, 403);
        if (p[1] === 'rooms' && req.method === 'POST') {
            for (let i = 0; i < 5; i++) {
                const code = newCode();
                if (await env.ROOM.get(env.ROOM.idFromName(code)).create()) return json({code});
            }
            return json({error: 'busy'}, 503);
        }
        if (p[1] === 'r' && CODE.test(p[2] || '')) return env.ROOM.get(env.ROOM.idFromName(p[2])).fetch(req);
        return json({error: 'not found'}, 404);
    }
};

export class Room extends DurableObject {
    constructor (ctx, env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.doc = null;
        this.parts = new Map();
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }
    exists () {
        return this.sql.exec("SELECT name FROM sqlite_master WHERE name='meta'").toArray().length > 0;
    }
    load () {
        if (this.doc) return;
        this.doc = new Map();
        for (const r of this.sql.exec('SELECT k, v FROM kv')) this.doc.set(r.k, r.v);
    }
    meta (k, v) {
        if (v === undefined) return this.sql.exec('SELECT v FROM meta WHERE k=?', k).toArray()[0]?.v;
        this.sql.exec('INSERT OR REPLACE INTO meta VALUES (?,?)', k, String(v));
    }
    create () {
        if (this.exists()) return false;
        this.sql.exec(`
            CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);
            CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
            CREATE TABLE asset (name TEXT, i INTEGER, size INTEGER, data BLOB, PRIMARY KEY (name, i));
            CREATE TABLE snap (id INTEGER, i INTEGER, at INTEGER, who TEXT, data TEXT, PRIMARY KEY (id, i));`);
        this.meta('created', Date.now());
        return true;
    }
    async fetch (req) {
        const p = new URL(req.url).pathname.split('/').filter(Boolean).slice(3);
        if (!this.exists()) return json({exists: false}, 404);
        if (!p.length) {
            this.load();
            const t = this.doc.get('d\t\ttitle');
            return json({exists: true, title: t ? JSON.parse(t) : '', peers: this.ctx.getWebSockets().length});
        }
        if (p[0] === 'ws') {
            if (req.headers.get('upgrade') !== 'websocket') return json({error: 'upgrade'}, 426);
            if (this.ctx.getWebSockets().length >= MAX_PEERS) return json({error: 'full'}, 429);
            const [client, server] = Object.values(new WebSocketPair());
            this.ctx.acceptWebSocket(server);
            return new Response(null, {status: 101, webSocket: client});
        }
        if (p[0] === 'a' && req.method === 'PUT') return this.putAsset(p[1] || '', req);
        if (p[0] === 'have' && req.method === 'POST') {
            const names = await req.json();
            if (!Array.isArray(names) || names.length > 2000) return json({error: 'bad'}, 400);
            return json(names.filter(n => this.sql.exec('SELECT 1 FROM asset WHERE name=? LIMIT 1', String(n)).toArray().length));
        }
        // Scratch 編輯器抓素材用的網址格式
        if (p[0] === 'internalapi' && p[1] === 'asset') return this.getAsset(p[2] || '');
        return json({error: 'not found'}, 404);
    }
    async getAsset (name) {
        const m = ASSET.exec(name);
        if (!m) return json({error: 'bad'}, 400);
        const rows = this.sql.exec('SELECT data FROM asset WHERE name=? ORDER BY i', name).toArray();
        if (rows.length) return new Response(new Blob(rows.map(r => r.data)), {headers: assetHeaders(m[2])});
        // 內建素材庫的檔案，向 Scratch 素材站取
        const r = await fetch(`https://cdn.assets.scratch.mit.edu/internalapi/asset/${name}/get/`).catch(() => null);
        if (!r || !r.ok) return json({error: 'missing'}, 404);
        return new Response(r.body, {headers: assetHeaders(m[2])});
    }
    async putAsset (name, req) {
        const m = ASSET.exec(name);
        if (!m) return json({error: 'bad'}, 400);
        if (Number(req.headers.get('content-length')) > MAX_ASSET) return json({error: 'too big'}, 413);
        const buf = await req.arrayBuffer();
        if (buf.byteLength > MAX_ASSET) return json({error: 'too big'}, 413);
        const md5 = [...new Uint8Array(await crypto.subtle.digest('MD5', buf))].map(b => b.toString(16).padStart(2, '0')).join('');
        if (md5 !== m[1]) return json({error: 'md5'}, 400);
        if (this.ctx.storage.sql.databaseSize + buf.byteLength > MAX_ROOM) return json({error: 'room full'}, 507);
        const STEP = 1024 * 1024;
        this.ctx.storage.transactionSync(() => {
            for (let i = 0; i === 0 || i * STEP < buf.byteLength; i++) {
                this.sql.exec('INSERT OR REPLACE INTO asset VALUES (?,?,?,?)', name, i, buf.byteLength, buf.slice(i * STEP, (i + 1) * STEP));
            }
        });
        return json({ok: true});
    }

    // ── 即時連線 ──
    who (ws) {
        return ws.deserializeAttachment() || {};
    }
    send (ws, o) {
        const s = JSON.stringify(o);
        try {
            if (s.length < 250000) return ws.send(s);
            const id = Math.random().toString(36).slice(2), n = Math.ceil(s.length / 250000);
            for (let i = 0; i < n; i++) ws.send(JSON.stringify({t: 'part', id, i, n, s: s.slice(i * 250000, (i + 1) * 250000)}));
        } catch { /* 已斷線 */ }
    }
    others (ws, o) {
        for (const s of this.ctx.getWebSockets()) if (s !== ws && this.who(s).id) this.send(s, o);
    }
    peers (except) {
        return this.ctx.getWebSockets().filter(s => s !== except).map(s => this.who(s)).filter(a => a.id)
            .map(({id, name, color, pres}) => ({id, name, color, pres}));
    }
    webSocketMessage (ws, raw) {
        let m;
        try {
            m = JSON.parse(raw);
            if (m.t === 'part') {
                if (!(m.n > 0 && m.n <= 80)) return;
                const k = this.who(ws).id + ':' + m.id;
                const a = this.parts.get(k) || [];
                a[m.i] = String(m.s);
                this.parts.set(k, a);
                if (a.filter(x => x !== undefined).length < m.n) return;
                this.parts.delete(k);
                m = JSON.parse(a.join(''));
            }
        } catch { return; }
        const me = this.who(ws);
        if (m.t === 'hello') return this.hello(ws, m);
        if (!me.id) return;
        if (m.t === 'patch') this.patch(ws, me, m);
        else if (m.t === 'cur') this.others(ws, {t: 'cur', id: me.id, x: Number(m.x) || 0, y: Number(m.y) || 0});
        else if (m.t === 'pres') {
            me.pres = {sid: String(m.sid || '').slice(0, 40), tab: Number(m.tab) || 0, sel: m.sel ? String(m.sel).slice(0, 60) : null, drag: !!m.drag};
            ws.serializeAttachment(me);
            this.others(ws, {t: 'pres', id: me.id, pres: me.pres});
        } else if (m.t === 'snaps') this.send(ws, {t: 'snaps', list: this.sql.exec('SELECT id, at, who FROM snap WHERE i=0 ORDER BY id DESC').toArray()});
        else if (m.t === 'restore') this.restore(me, Number(m.id));
    }
    hello (ws, m) {
        this.load();
        const used = new Set(this.peers(ws).map(p => p.color));
        const me = {
            id: crypto.randomUUID().slice(0, 8),
            name: String(m.name || '').trim().slice(0, 12) || '訪客',
            color: COLORS.find(c => !used.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)],
            pres: null
        };
        const empty = this.doc.size === 0;
        const seeding = this.ctx.getWebSockets().some(s => s !== ws && this.who(s).seed);
        me.seed = empty && !seeding;
        ws.serializeAttachment(me);
        this.send(ws, {t: 'init', me: me.id, color: me.color, doc: Object.fromEntries(this.doc), peers: this.peers(ws), seed: me.seed, wait: empty && seeding});
        this.others(ws, {t: 'join', peer: {id: me.id, name: me.name, color: me.color, pres: null}});
    }
    patch (ws, me, m) {
        this.load();
        const ch = {};
        let del = 0;
        if (m.ch && typeof m.ch === 'object') for (const k in m.ch) {
            const v = m.ch[k];
            if (k.length > 200 || !KINDS.has(parseKey(k).kind)) continue;
            if (v !== null) {
                if (typeof v !== 'string' || v.length > 1000000) continue;
                try { JSON.parse(v); } catch { continue; }
            } else del++;
            ch[k] = v;
        }
        if (this.doc.size + Object.keys(ch).length > MAX_KEYS) return this.send(ws, {t: 'ack', n: m.n, fix: {}, error: 'full'});
        const last = Number(this.meta('snapAt') || 0);
        if (this.doc.size && (Date.now() - last > 5 * 60000 || (del > 25 && Date.now() - last > 5000))) this.snapshot(me.name);
        let changed;
        try {
            changed = applyPatch(this.doc, ch);
        } catch (e) {
            console.error('patch', e);
            this.doc = null; // 從資料庫重新載入，不留半套修改
            this.load();
            return ws.close(4001, 'bad patch');
        }
        this.save(changed);
        if (me.seed) {
            me.seed = false;
            ws.serializeAttachment(me);
        }
        // 回給本人的只有「結果和你送的不一樣」的部分
        const fix = {};
        for (const k in ch) {
            const now = this.doc.get(k) ?? null;
            if (now !== ch[k]) fix[k] = now;
        }
        for (const [k, v] of changed) if (!(k in ch)) fix[k] = v;
        this.send(ws, {t: 'ack', n: m.n, fix});
        if (changed.size) this.others(ws, {t: 'patch', from: me.id, ch: Object.fromEntries(changed)});
    }
    save (changed) {
        this.ctx.storage.transactionSync(() => {
            for (const [k, v] of changed) {
                if (v === null) this.sql.exec('DELETE FROM kv WHERE k=?', k);
                else this.sql.exec('INSERT OR REPLACE INTO kv VALUES (?,?)', k, v);
            }
        });
    }
    snapshot (who) {
        const s = JSON.stringify(Object.fromEntries(this.doc)), at = Date.now(), STEP = 500000;
        const id = Number(this.meta('snapId') || 0) + 1;
        for (let i = 0; i * STEP < s.length; i++) this.sql.exec('INSERT INTO snap VALUES (?,?,?,?,?)', id, i, at, who, s.slice(i * STEP, (i + 1) * STEP));
        this.meta('snapId', id);
        this.meta('snapAt', at);
        this.sql.exec('DELETE FROM snap WHERE id <= ?', id - 40);
    }
    restore (me, id) {
        const rows = this.sql.exec('SELECT data FROM snap WHERE id=? ORDER BY i', id).toArray();
        if (!rows.length) return;
        this.load();
        this.snapshot(me.name);
        const next = JSON.parse(rows.map(r => r.data).join(''));
        const changed = new Map();
        for (const k of this.doc.keys()) if (!(k in next)) changed.set(k, null);
        for (const k in next) if (this.doc.get(k) !== next[k]) changed.set(k, next[k]);
        this.doc = new Map(Object.entries(next));
        this.save(changed);
        for (const s of this.ctx.getWebSockets()) if (this.who(s).id) this.send(s, {t: 'patch', from: me.id, restored: me.name, ch: Object.fromEntries(changed)});
    }
    webSocketClose (ws) {
        this.gone(ws);
    }
    webSocketError (ws) {
        this.gone(ws);
    }
    gone (ws) {
        const me = this.who(ws);
        if (!me.id) return;
        for (const k of this.parts.keys()) if (k.startsWith(me.id + ':')) this.parts.delete(k);
        ws.serializeAttachment({});
        this.others(ws, {t: 'leave', id: me.id});
        this.load();
        if (me.seed && this.doc.size === 0) {
            const next = this.ctx.getWebSockets().find(s => s !== ws && this.who(s).id);
            if (next) {
                next.serializeAttachment({...this.who(next), seed: true});
                this.send(next, {t: 'seed'});
            }
        }
    }
}
