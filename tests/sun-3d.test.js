// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
const { solarNoon, daylight, sunPosition, sunVector, buildTree, castRay, roofSurface, findPanels, withoutPanels, sunSteps, exposure, planPanels, panelLoss, shadedShare } = require('../sun-3d.js');

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

// Two triangles per rectangle, corners in order
const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
const flat = (x0, x1, z0, z1, y) => quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]);

test('noon altitude follows latitude and declination', () => {
    const highest = (m, d, lat, lon) => {
        let best = { altitude: -90 };
        for (let h = 10; h < 15; h += 1 / 60) {
            const s = sunPosition(2026, m, d, h, lat, lon);
            if (s.altitude > best.altitude) best = { ...s, h };
        }
        return best;
    };
    const winter = highest(12, 21, 13.75, 100.5);
    near(winter.altitude, 90 - 13.75 - 23.44, 0.05);
    near(winter.azimuth, 180, 0.6);
    const summer = highest(6, 21, 13.75, 100.5); // the sun passes north of Bangkok
    near(summer.altitude, 90 - (23.44 - 13.75), 0.05);
    assert.ok(summer.azimuth < 5 || summer.azimuth > 355);
    near(winter.h, 12 + 18 / 60 - 2 / 60, 0.05); // 105E zone meridian + equation of time
});

test('the sun rises in the east and sets in the west', () => {
    near(sunPosition(2026, 3, 20, 7, 13.75, 100.5).azimuth, 92, 2);
    near(sunPosition(2026, 3, 20, 17.5, 13.75, 100.5).azimuth, 268, 3);
});

test('daylight matches the hour-angle formula for Bangkok', () => {
    const june = daylight(2026, 6, 21, 13.75, 100.5), december = daylight(2026, 12, 21, 13.75, 100.5);
    near(june.rise, 5 + 51 / 60, 0.05); near(june.set, 18 + 47 / 60, 0.05);
    // December: cos H = (sin -0.833 - sin lat sin dec) / (cos lat cos dec) gives H = 5.657 h about noon at 12.268
    near(december.rise, 12.268 - 5.657, 0.05); near(december.set, 12.268 + 5.657, 0.05);
});

test('monthly peaks: lowest in December, and north of Bangkok in midsummer', () => {
    const peaks = Array.from({ length: 12 }, (_, i) => solarNoon(2026, i + 1, 15, 13.75, 100.5));
    const heights = peaks.map(p => p.altitude);
    assert.strictEqual(heights.indexOf(Math.min(...heights)), 11);
    near(heights[11], 90 - 13.75 - 23.27, 0.1);
    const north = peaks.map(p => p.azimuth < 90 || p.azimuth > 270);
    assert.deepStrictEqual(north.map((n, i) => n ? i + 1 : 0).filter(Boolean), [5, 6, 7, 8]);
});

test('turning the building turns the sun the other way', () => {
    const east = { altitude: 0, azimuth: 90 };
    const [x, , z] = sunVector(east, 0);
    near(x, 1, 1e-9); near(z, 0, 1e-9);
    const turned = sunVector(east, 90); // its own north side now faces east
    near(turned[0], 0, 1e-9); near(turned[2], -1, 1e-9);
});

test('tree ray casts agree with checking every triangle', () => {
    let seed = 7;
    const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const tri = new Float32Array(400 * 9);
    for (let i = 0; i < 400; i++) {
        const c = [rnd() * 20, rnd() * 20, rnd() * 20];
        for (let v = 0; v < 9; v++) tri[i * 9 + v] = c[v % 3] + rnd() * 3;
    }
    const tree = buildTree(tri);
    const singles = Array.from({ length: 400 }, (_, i) => buildTree(tri.slice(i * 9, i * 9 + 9)));
    let hits = 0;
    for (let i = 0; i < 300; i++) {
        const o = [rnd() * 20, rnd() * 20, -5], d = [rnd() - 0.5, rnd() - 0.5, 1];
        const brute = Math.min(...singles.map(s => (castRay(s, o, d) || { t: Infinity }).t));
        const hit = castRay(tree, o, d);
        if (hit) { hits++; near(hit.t, brute, 1e-6); } else assert.strictEqual(brute, Infinity);
        assert.strictEqual(!!castRay(tree, o, d, true), !!hit);
    }
    assert.ok(hits > 50);
});

test('an open flat roof has no shading loss', () => {
    const tree = buildTree(new Float32Array(flat(0, 10, 0, 10, 5).concat(flat(-1, 11, -1, 11, 0))));
    const { faces } = roofSurface(tree, 2, 4, 200);
    near(faces.reduce((a, f) => a + f.area, 0), 100, 1e-3);
    const e = exposure(tree, { p: [5, 5, 5], n: [0, 1, 0] }, sunSteps([4], 2026, 13.75, 100.5, 0, 0.5));
    assert.strictEqual(e.loss, 0);
    near(e.hours, 12, 0.8);
});

test('a tall wall to the west removes the afternoon only', () => {
    const roof = flat(0, 10, 0, 10, 5);
    const wall = quad([-0.1, 0, -500], [-0.1, 500, -500], [-0.1, 500, 500], [-0.1, 0, 500]);
    const tree = buildTree(new Float32Array(roof.concat(wall)));
    const point = { p: [0.5, 5, 5], n: [0, 1, 0] };
    const west = exposure(tree, point, sunSteps([3], 2026, 13.75, 100.5, 0, 0.25));
    near(west.loss, 0.5, 0.03);
    // Turned half round, the wall stands to the east: the other half is lost.
    const east = exposure(tree, point, sunSteps([3], 2026, 13.75, 100.5, 180, 0.25));
    near(east.loss, 0.5, 0.03);
    near(west.got + east.got, west.open, west.open * 0.02);
});

test('low surfaces and walls are not counted as roof', () => {
    const tree = buildTree(new Float32Array(flat(0, 10, 0, 10, 0).concat(flat(0, 5, 0, 10, 6))));
    const { vertices, faces } = roofSurface(tree, 2, 4, 400);
    assert.ok(faces.length > 0 && vertices.every(v => v.p[1] === 6));
});

// ---------- Panels ----------
const size = { panelWidth: 1.134, panelLength: 2.38, gap: 0.02, margin: 0.2, landscape: false };
const box = (x0, x1, z0, z1, y0, y1) => [
    ...flat(x0, x1, z0, z1, y1),
    ...quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]), ...quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
    ...quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]), ...quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0])
];
const treeOf = (...parts) => buildTree(new Float32Array(parts.flat()));
const turn = (list, deg) => {
    const a = deg * Math.PI / 180, out = [];
    for (let i = 0; i < list.length; i += 3) out.push(list[i] * Math.cos(a) - list[i + 2] * Math.sin(a), list[i + 1], list[i] * Math.sin(a) + list[i + 2] * Math.cos(a));
    return out;
};

test('a clear 20 x 10 m roof takes the same 68 panels as the 2D layout', () => {
    const plan = planPanels(treeOf(box(0, 20, 0, 10, 0, 6)), [3.3, 6, 4.1], [0, 1, 0], size);
    assert.deepStrictEqual([plan.cols, plan.rows, plan.cells.length], [17, 4, 68]);
});

test('panels follow a roof that is drawn at an angle', () => {
    const plan = planPanels(buildTree(new Float32Array(turn(box(0, 20, 0, 10, 0, 6), 33))), [6, 6, 8], [0, 1, 0], size);
    assert.strictEqual(plan.cells.length, 68);
});

test('a sloped roof is measured along its slope', () => {
    // 6 m across by 8 m rise over 10 m of slope: 9.6 usable takes 4 rows
    const slope = quad([0, 0, 6], [20, 0, 6], [20, 8, 0], [0, 8, 0]);
    const plan = planPanels(buildTree(new Float32Array(slope)), [5, 4, 3], [0, 0.6, 0.8], size);
    assert.strictEqual(plan.cells.length, 68);
    near(Math.abs(plan.v[1]), 0.8, 1e-6);
});

test('panels keep their margin from things on the roof, even thin ones', () => {
    const things = [[8, 12, 3, 6, 6, 9], [3, 3.05, 7, 7.05, 6, 8]]; // a plant room and a 5 cm pipe
    const tree = treeOf(box(0, 20, 0, 10, 0, 6), ...things.map(t => box(...t)));
    const { cells } = planPanels(tree, [1, 6, 1], [0, 1, 0], size);
    assert.ok(cells.length > 40 && cells.length < 68);
    cells.forEach(({ center: [x, , z] }) => things.slice(0, 1).forEach(([x0, x1, z0, z1]) => {
        const dx = Math.max(x0 - x, x - x1) - size.panelWidth / 2, dz = Math.max(z0 - z, z - z1) - size.panelLength / 2;
        assert.ok(Math.max(dx, dz) >= size.margin - 0.01, `panel at ${x}, ${z} is too close`);
    }));
    const [px0, px1, pz0, pz1] = things[1];
    assert.ok(cells.every(({ center: [x, , z] }) => x + 0.567 < px0 || x - 0.567 > px1 || z + 1.19 < pz0 || z - 1.19 > pz1));
});

test('a separate building at the same height is left alone', () => {
    const { cells } = planPanels(treeOf(box(0, 20, 0, 10, 0, 6), box(30, 50, 0, 10, 0, 6)), [5, 6, 5], [0, 1, 0], size);
    assert.strictEqual(cells.length, 68);
    assert.ok(cells.every(c => c.center[0] < 20));
});

test('panels beside a tall block lose more than panels far from it', () => {
    const tree = treeOf(box(0, 20, 0, 10, 0, 6), box(-6, -0.5, 0, 10, 0, 20));
    const plan = planPanels(tree, [5, 6, 5], [0, 1, 0], size);
    const steps = sunSteps([3, 9], 2026, 13.75, 100.5, 0, 0.5);
    const loss = c => panelLoss(tree, plan, plan.cells.reduce((a, b) => (b.center[0] < a.center[0]) === c ? b : a), steps);
    assert.ok(loss(true) > 0.3);
    assert.ok(loss(false) < 0.1);
});

// ---------- Roof surfaces ----------
// Low-poly ball like the trees in SketchUp models
const ball = (cx, cy, cz, r, around = 10, up = 6) => {
    const at = (i, j) => {
        const a = i / around * 2 * Math.PI, b = j / up * Math.PI;
        return [cx + r * Math.sin(b) * Math.cos(a), cy + r * Math.cos(b), cz + r * Math.sin(b) * Math.sin(a)];
    };
    const out = [];
    for (let i = 0; i < around; i++) for (let j = 0; j < up; j++) out.push(...quad(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)));
    return out;
};
const roofArea = tree => roofSurface(tree, 2, 4, 2000).faces.reduce((a, f) => a + f.area, 0);

test('trees are left out, and a roof under a tree still counts', () => {
    const house = box(0, 20, 0, 10, 0, 6);
    near(roofArea(treeOf(house, ball(35, 7, 5, 4.5))), 200, 0.01);
    near(roofArea(treeOf(house, ball(10, 13, 5, 4.5))), 200, 0.01);
});

test('floors under a roof, and doubled faces, are not counted twice', () => {
    near(roofArea(treeOf(box(0, 20, 0, 10, 0, 6), flat(1, 19, 1, 9, 3))), 200, 0.01);
    near(roofArea(treeOf(flat(0, 20, 0, 10, 6), flat(0, 20, 0, 10, 6), flat(0, 1, 0, 1, 0))), 200, 0.01);
});

test('the coloured surface lies exactly on a sloped roof and faces up', () => {
    const slope = quad([0, 0, 6], [20, 0, 6], [20, 8, 0], [0, 8, 0]);
    const { vertices, faces } = roofSurface(buildTree(new Float32Array(slope)), 0, 4, 500);
    near(faces.reduce((a, f) => a + f.area, 0), 200, 1e-3);
    vertices.forEach(({ p: [x, y, z] }) => { near(0.6 * y + 0.8 * z, 4.8, 1e-5); assert.ok(x >= 0 && x <= 20); });
    faces.forEach(({ v }) => {
        const [a, b, c] = v.map(i => vertices[i].p);
        assert.ok((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) > 0);
    });
});

// ---------- Panels drawn in the model ----------
// Modules with thickness on a roof tilted about the x axis; every other one is wound backwards
const module3d = (x, s, tilt, w = 1.134, h = 2.278, lift = 0.1, thick = 0.035) => {
    const c = Math.cos(tilt), k = Math.sin(tilt);
    const at = (a, b, up) => [a, 6 + b * k + up * c, -b * c + up * k];
    const [t, u] = [lift + thick, lift];
    const ring = up => [at(x, s, up), at(x + w, s, up), at(x + w, s + h, up), at(x, s + h, up)];
    const top = ring(t), low = ring(u), out = [...quad(...top), ...quad(...low.slice().reverse())];
    for (let i = 0; i < 4; i++) out.push(...quad(low[i], low[(i + 1) % 4], top[(i + 1) % 4], top[i]));
    return out;
};
const slopedRoof = (tilt, size) => {
    const c = Math.cos(tilt), k = Math.sin(tilt);
    return quad([0, 6, 0], [size, 6, 0], [size, 6 + size * k, -size * c], [0, 6 + size * k, -size * c]);
};
const twoBlocks = tilt => {
    const parts = [slopedRoof(tilt, 14), flat(-20, 20, -20, 20, 0)];
    [1, 6].forEach(s => [0, 1, 2, 3].forEach(i => [0, 1].forEach(j => parts.push(module3d(1 + i * 1.154, s + j * 2.298, tilt)))));
    return parts;
};

test('panels in the model are found, flat or tilted, in their blocks', () => {
    for (const tilt of [0, 0.1, 0.5]) {
        const blocks = findPanels(treeOf(...twoBlocks(tilt)), 2);
        assert.deepStrictEqual(blocks.map(b => b.cells.length), [8, 8]);
        blocks.forEach(b => { near(b.w, 1.134, 0.002); near(b.h, 2.278, 0.002); near(b.n[1], Math.cos(tilt), 1e-4); });
    }
});

test('other flat things are not taken for panels', () => {
    const roof = flat(0, 20, 0, 20, 6);
    assert.strictEqual(findPanels(treeOf(roof, flat(1, 2.1, 1, 3.2, 6.1)), 2).length, 0, 'a single hatch');
    assert.strictEqual(findPanels(treeOf(roof, flat(1, 2, 1, 2, 6.1), flat(4, 5, 1, 2, 6.1)), 2).length, 0, 'square skylights');
    assert.strictEqual(findPanels(treeOf(roof, flat(1, 2.1, 1, 3.2, 3), flat(4, 5.1, 1, 3.2, 3)), 2).length, 0, 'tables indoors');
    assert.strictEqual(findPanels(treeOf(roof, flat(31, 32.1, 1, 3.2, 0.1), flat(34, 35.1, 1, 3.2, 0.1)), 2).length, 0, 'paving');
    assert.strictEqual(findPanels(treeOf(box(0, 20, 0, 10, 0, 6), ball(35, 7, 5, 4.5)), 2).length, 0, 'a tree');
});

test('taking the panels away leaves the bare roof', () => {
    const tree = treeOf(...twoBlocks(0.1)), blocks = findPanels(tree, 2);
    const bare = withoutPanels(tree, blocks);
    assert.strictEqual(bare.tri.length / 9, 4);
    near(roofArea(bare), 14 * 14, 0.05);
});

test('a panel beside a wall loses more than one in the open', () => {
    const blocks = findPanels(treeOf(...twoBlocks(0), box(5.7, 6, -14, 0, 6, 9)), 2);
    const tree = treeOf(...twoBlocks(0), box(5.7, 6, -14, 0, 6, 9));
    const steps = sunSteps([3], 2026, 13.75, 100.5, 0, 0.5);
    const losses = blocks[0].cells.map(c => ({ x: c.center[0], loss: panelLoss(tree, blocks[0], c, steps) })).sort((a, b) => a.x - b.x);
    assert.ok(losses[7].loss > losses[0].loss + 0.05);
});

test('the share of a panel in shadow follows the sun', () => {
    // A 3 m wall along x = 0, panel from x = 1 to 2: with the sun at 45 degrees over the wall the shadow ends at x = 3
    const tree = treeOf(flat(-5, 9, -5, 5, 0), quad([0, 0, -5], [0, 0, 5], [0, 3, 5], [0, 3, -5]));
    const plan = { u: [1, 0, 0], v: [0, 0, -1], n: [0, 1, 0], w: 1, h: 2 }, cell = { center: [1.5, 0, 0] };
    const from = degrees => [-Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180), 0];
    assert.strictEqual(shadedShare(tree, plan, cell, from(45), 10, 4), 1);
    assert.strictEqual(shadedShare(tree, plan, cell, from(80), 10, 4), 0);
    // The shadow edge, at the 7 cm test height, falls at x = 1.5
    near(shadedShare(tree, plan, cell, from(Math.atan2(2.93, 1.5) * 180 / Math.PI), 10, 4), 0.5, 1e-9);
    assert.strictEqual(shadedShare(tree, plan, cell, [0, -1, 0], 10, 4), 1);
});
