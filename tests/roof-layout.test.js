// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
const { fitCount, layoutRoofs, materials } = require('../roof-layout.js');

const cfg = {
    panelWp: 625, panelWidth: 1134, panelLength: 2380, gap: 20, margin: 200, supports: 3,
    railType: 'short', railStock: 4200, footSpacing: 1200, railOverhang: 100
};
const roof = (width, height, extra) => ({ width, height, orientation: 'portrait', blocked: [], ...extra });
const run = (roofs, target = 0, c = cfg) => {
    const layouts = layoutRoofs(roofs, c, target);
    return { layouts, m: materials(layouts, c) };
};

test('two 5 x 7 m roofs: 16 panels, 24 end clamps, 36 mid clamps', () => {
    const { layouts, m } = run([roof(5, 7), roof(5, 7)]);
    assert.deepStrictEqual(layouts.map(l => l.count), [8, 8]);
    assert.strictEqual(m.kwp, 10);
    assert.strictEqual(m.endClamps, 24);
    assert.strictEqual(m.midClamps, 36);
    assert.strictEqual(m.shortRails, 60);
});

test('panels that fit exactly are counted', () => {
    assert.strictEqual(fitCount(1134 * 3 + 40, 1134, 20), 3);
    assert.strictEqual(fitCount(1134 * 3 + 39, 1134, 20), 2);
    assert.strictEqual(fitCount(-100, 1134, 20), 0);
});

test('the target fills roofs in order', () => {
    const { layouts } = run([roof(5, 7), roof(5, 7)], 10);
    assert.deepStrictEqual(layouts.map(l => l.count), [8, 2]);
});

test('a blocked position splits the row into two runs', () => {
    const { m } = run([roof(5, 3, { blocked: ['0-1'] })]);
    assert.strictEqual(m.panels, 3);
    assert.strictEqual(m.endClamps, 12);
    assert.strictEqual(m.midClamps, 3);
});

test('landscape panels share long edges up the column', () => {
    const { m } = run([roof(2.8, 5, { orientation: 'landscape' })]); // 1 column x 4
    assert.strictEqual(m.panels, 4);
    assert.strictEqual(m.endClamps, 6);
    assert.strictEqual(m.midClamps, 9);
});

test('long rails: bars, splices and feet', () => {
    const { m } = run([roof(5, 3)], 0, { ...cfg, railType: 'long', supports: 2 });
    // one row of 4: 4596 + 200 = 4796 mm per line, two lines
    assert.strictEqual(m.railMetres.toFixed(3), '9.592');
    assert.strictEqual(m.railBars, 4);
    assert.strictEqual(m.splices, 2);
    assert.strictEqual(m.feet, 10);
});

test('zero-size roofs give nothing', () => {
    const { m } = run([roof(0, 7)]);
    assert.strictEqual(m.panels, 0);
    assert.strictEqual(m.endClamps, 0);
});
