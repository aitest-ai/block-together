import test from 'node:test';
import assert from 'node:assert/strict';
import {applyPatch, canon, key, fixBlocks, parseKey} from '../shared/core.js';
const B = o => ({opcode: 'x', inputs: {}, fields: {}, next: null, parent: null, shadow: false, topLevel: false, ...o});
const doc0 = bs => new Map([[key('t', 's'), '{}'], ...Object.entries(bs).map(([i, b]) => [key('b', 's', i), canon(b)])]);
const get = (d, i) => JSON.parse(d.get(key('b', 's', i)) ?? 'null');
const put = o => Object.fromEntries(Object.entries(o).map(([i, b]) => [key('b', 's', i), b && canon(b)]));

test('兩人同時接在同一塊下面：都留下', () => {
    const d = doc0({a: B({topLevel: true, x: 1, y: 1})});
    applyPatch(d, put({a: B({topLevel: true, x: 1, y: 1, next: 'b'}), b: B({parent: 'a'})}));
    applyPatch(d, put({a: B({topLevel: true, x: 1, y: 1, next: 'c'}), c: B({parent: 'a'})}));
    assert.equal(get(d, 'a').next, 'c');
    assert.equal(get(d, 'b').topLevel, true);
    assert.equal(get(d, 'b').parent, null);
});
test('一人刪整疊、一人往裡面加：新加的不會消失', () => {
    const d = doc0({a: B({topLevel: true, x: 1, y: 1})});
    applyPatch(d, put({a: null}));
    applyPatch(d, put({b: B({parent: 'a'})}));
    assert.equal(get(d, 'b').topLevel, true);
});
test('同名角色自動改名，刪角色會清乾淨', () => {
    const d = new Map();
    applyPatch(d, {[key('t', '1')]: '{}', [key('p', '1', 'name')]: '"貓"'});
    applyPatch(d, {[key('t', '2')]: '{}', [key('p', '2', 'name')]: '"貓"'});
    assert.equal(d.get(key('p', '2', 'name')), '"貓2"');
    applyPatch(d, {[key('t', '2')]: null});
    assert.equal(d.size, 2);
    applyPatch(d, {[key('p', '2', 'x')]: '5'});
    assert.equal(d.size, 2);
});
test('隨機亂合併後一定是合法的樹，且修正是穩定的', () => {
    let seed = 7;
    const R = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let r = 0; r < 3000; r++) {
        const n = 2 + R(8), id = () => (R(5) ? 'b' + R(n) : null), m = new Map();
        for (let i = 0; i < n; i++) if (R(6)) m.set('b' + i, B({
            next: id(), parent: id(), shadow: !R(5), topLevel: !!R(2),
            inputs: R(2) ? {A: {name: 'A', block: id(), shadow: id()}} : {}
        }));
        const real = [...m].filter(([, b]) => !b.shadow).map(([i]) => i);
        const ap = x => { for (const [i, b] of fixBlocks(x)) b ? x.set(i, b) : x.delete(i); };
        ap(m);
        for (const i of real) assert.ok(m.has(i), '積木不可遺失');
        const refs = new Map(), seen = new Set();
        for (const [i, b] of m) for (const c of new Set([b.next, ...Object.values(b.inputs).flatMap(v => [v.block, v.shadow])])) if (c) {
            assert.ok(m.has(c)); assert.ok(!refs.has(c), '不可被兩處接住'); refs.set(c, i);
        }
        for (const [i, b] of m) assert.equal(b.parent, refs.get(i) ?? null);
        const walk = i => { if (!i || seen.has(i)) return; seen.add(i); const b = m.get(i); walk(b.next); for (const v of Object.values(b.inputs)) { walk(v.block); walk(v.shadow); } };
        for (const [i, b] of m) if (b.topLevel) walk(i);
        assert.equal(seen.size, m.size, '不可有迴圈');
        assert.equal(fixBlocks(m).size, 0, '再跑一次不應再變');
    }
});
