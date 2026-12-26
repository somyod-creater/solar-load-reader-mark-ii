/* =========================================================
   3D sun and shadow study (tab "แสงเงา 3D")
   ---------------------------------------------------------
   Imports a building model, places the sun for a site, month and hour, and estimates
   how much direct sun each roof surface loses to shading. Rough by design: direct beam
   under a clear sky only. Nothing here feeds the load, battery or finance calculations.

   Scene axes: x = east, y = up, z = south, in metres. The building sits in a group that is
   turned to match its real heading; ray tests run in the building's own frame, so turning
   it rotates the sun instead of rebuilding anything.
   ========================================================= */
(function (root) {
    'use strict';

    const RAD = Math.PI / 180;
    const TIMEZONE = 7; // Thailand
    const STUDY_DAY = 15; // the day used to stand for each month

    // ===================== Sun =====================
    // Low-precision solar coordinates (Astronomical Almanac), good to about 0.01 degree.
    // hour is local clock time. Returns altitude and azimuth (clockwise from north) in degrees.
    function sunPosition(year, month, day, hour, lat, lon) {
        const n = (Date.UTC(year, month - 1, day) - Date.UTC(2000, 0, 1, 12)) / 86400000 + (hour - TIMEZONE) / 24;
        const g = (357.528 + 0.9856003 * n) * RAD;
        const lambda = (280.460 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
        const eps = (23.439 - 0.0000004 * n) * RAD;
        const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
        const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
        const ha = (280.46062 + 360.98564737 * n + lon) * RAD - ra;
        const la = lat * RAD;
        const alt = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
        const az = Math.atan2(-Math.cos(dec) * Math.sin(ha),
            Math.sin(dec) * Math.cos(la) - Math.cos(dec) * Math.cos(ha) * Math.sin(la));
        return { altitude: alt / RAD, azimuth: ((az / RAD) % 360 + 360) % 360 };
    }

    // Unit vector pointing at the sun, seen from a building turned `heading` degrees clockwise.
    function sunVector(sun, heading) {
        const a = sun.altitude * RAD, z = (sun.azimuth - (heading || 0)) * RAD;
        return [Math.cos(a) * Math.sin(z), Math.sin(a), -Math.cos(a) * Math.cos(z)];
    }

    // Relative clear-sky beam strength: weakens as the sun drops and crosses more air.
    function beamStrength(altitude) {
        if (altitude <= 0) return 0;
        return Math.pow(0.7, Math.pow(1 / Math.sin(Math.max(altitude, 1) * RAD), 0.678));
    }

    // ===================== Ray tests =====================
    // Bounding-volume tree over triangles (9 numbers each).
    function buildTree(tri) {
        const count = tri.length / 9;
        const order = new Uint32Array(count), mid = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            order[i] = i;
            for (let k = 0; k < 3; k++) mid[i * 3 + k] = (tri[i * 9 + k] + tri[i * 9 + 3 + k] + tri[i * 9 + 6 + k]) / 3;
        }
        const nodes = []; // {b: [min xyz, max xyz], from, to} or {b, left, right}
        const make = (from, to) => {
            const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
            for (let i = from; i < to; i++) {
                for (let v = 0; v < 9; v++) {
                    const value = tri[order[i] * 9 + v], k = v % 3;
                    if (value < b[k]) b[k] = value;
                    if (value > b[k + 3]) b[k + 3] = value;
                }
            }
            nodes.push({ b, from, to, left: -1, right: -1 });
            return nodes.length - 1;
        };
        const work = count ? [make(0, count)] : [];
        while (work.length) {
            const node = nodes[work.pop()];
            if (node.to - node.from <= 6) continue;
            const size = [0, 1, 2].map(k => node.b[k + 3] - node.b[k]);
            const axis = size.indexOf(Math.max(...size));
            const split = (node.b[axis] + node.b[axis + 3]) / 2;
            let i = node.from, j = node.to - 1;
            while (i <= j) {
                if (mid[order[i] * 3 + axis] < split) i++;
                else { const t = order[i]; order[i] = order[j]; order[j--] = t; }
            }
            if (i === node.from || i === node.to) i = (node.from + node.to) >> 1;
            node.left = make(node.from, i);
            node.right = make(i, node.to);
            work.push(node.left, node.right);
        }
        return { tri, order, nodes };
    }

    // Nearest hit {t, index}, or with anyHit the first one found. Both triangle sides count.
    function castRay(tree, o, d, anyHit) {
        const { tri, order, nodes } = tree;
        if (!nodes.length) return null;
        const inv = [1 / d[0], 1 / d[1], 1 / d[2]];
        const stack = [0];
        let best = Infinity, index = -1;
        while (stack.length) {
            const node = nodes[stack.pop()], b = node.b;
            let near = 0, far = best;
            for (let k = 0; k < 3; k++) {
                if (d[k] === 0) {
                    if (o[k] < b[k] || o[k] > b[k + 3]) far = -1;
                    continue;
                }
                const a = (b[k] - o[k]) * inv[k], c = (b[k + 3] - o[k]) * inv[k];
                near = Math.max(near, Math.min(a, c));
                far = Math.min(far, Math.max(a, c));
            }
            if (near > far + 1e-6) continue;
            if (node.left >= 0) { stack.push(node.left, node.right); continue; }
            for (let i = node.from; i < node.to; i++) {
                const p = order[i] * 9;
                const ax = tri[p], ay = tri[p + 1], az = tri[p + 2];
                const e1x = tri[p + 3] - ax, e1y = tri[p + 4] - ay, e1z = tri[p + 5] - az;
                const e2x = tri[p + 6] - ax, e2y = tri[p + 7] - ay, e2z = tri[p + 8] - az;
                const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
                const det = e1x * px + e1y * py + e1z * pz;
                if (Math.abs(det) < 1e-12) continue;
                const tx = o[0] - ax, ty = o[1] - ay, tz = o[2] - az;
                const u = (tx * px + ty * py + tz * pz) / det;
                if (u < -1e-7 || u > 1 + 1e-7) continue;
                const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
                const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
                if (v < -1e-7 || u + v > 1 + 1e-7) continue;
                const t = (e2x * qx + e2y * qy + e2z * qz) / det;
                if (t > 1e-4 && t < best) {
                    best = t; index = order[i];
                    if (anyHit) return { t, index };
                }
            }
        }
        return index < 0 ? null : { t: best, index };
    }

    // Unit normal of a triangle, turned to face up: imported faces are often inside out.
    function upNormal(tri, index) {
        const p = index * 9;
        const ux = tri[p + 3] - tri[p], uy = tri[p + 4] - tri[p + 1], uz = tri[p + 5] - tri[p + 2];
        const vx = tri[p + 6] - tri[p], vy = tri[p + 7] - tri[p + 1], vz = tri[p + 8] - tri[p + 2];
        const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        const len = Math.hypot(...n) * (n[1] < 0 ? -1 : 1) || 1;
        return n.map(c => c / len);
    }

    // Look straight down on a grid and keep the top surface wherever it is roof-like.
    function sampleRoof(tree, minHeight, target) {
        const points = [];
        if (!tree.nodes.length) return { points, step: 0 };
        const b = tree.nodes[0].b;
        const w = b[3] - b[0], d = b[5] - b[2];
        const step = Math.max(0.25, Math.sqrt(w * d / target), Math.max(w, d) / 400);
        const nx = Math.max(1, Math.floor(w / step)), nz = Math.max(1, Math.floor(d / step));
        for (let i = 0; i < nx; i++) {
            for (let j = 0; j < nz; j++) {
                const o = [b[0] + (w - nx * step) / 2 + (i + 0.5) * step, b[4] + 1, b[2] + (d - nz * step) / 2 + (j + 0.5) * step];
                const hit = castRay(tree, o, [0, -1, 0]);
                if (!hit) continue;
                const y = o[1] - hit.t;
                if (y - b[1] < minHeight) continue;
                const n = upNormal(tree.tri, hit.index);
                if (n[1] < 0.35) continue; // steeper than about 70 degrees is a wall
                points.push({ p: [o[0], y, o[2]], n, area: step * step / n[1] });
            }
        }
        return { points, step };
    }

    // Sun directions through the day for each month, in the building's frame.
    function sunSteps(months, year, lat, lon, heading, stepHours) {
        const steps = [];
        months.forEach(month => {
            for (let h = 4 + stepHours / 2; h < 21; h += stepHours) {
                const sun = sunPosition(year, month, STUDY_DAY, h, lat, lon);
                if (sun.altitude > 1) steps.push({ dir: sunVector(sun, heading), beam: beamStrength(sun.altitude), hours: stepHours / months.length });
            }
        });
        return steps;
    }

    // Sun hours per day and share of the direct beam lost to shading, for one surface point.
    function exposure(tree, point, steps) {
        const { p, n } = point;
        const o = [p[0] + n[0] * 0.03, p[1] + n[1] * 0.03, p[2] + n[2] * 0.03];
        let hours = 0, open = 0, got = 0;
        steps.forEach(s => {
            const cos = n[0] * s.dir[0] + n[1] * s.dir[1] + n[2] * s.dir[2];
            if (cos <= 0) return;
            open += cos * s.beam * s.hours;
            if (castRay(tree, o, s.dir, true)) return;
            got += cos * s.beam * s.hours;
            hours += s.hours;
        });
        return { hours, open, got, loss: open > 0 ? 1 - got / open : 0 };
    }

    // ===================== Panels on a clicked roof surface =====================
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const unit = a => { const l = Math.hypot(...a) || 1; return a.map(c => c / l); };
    const along = (p, d, k) => [p[0] + d[0] * k, p[1] + d[1] * k, p[2] + d[2] * k];

    // Is q on the surface with normal n, with nothing standing on it or hanging over it?
    function isClearSurface(tree, q, n) {
        const hit = castRay(tree, along(q, n, 0.15), n.map(c => -c));
        if (!hit || Math.abs(hit.t - 0.15) > 0.08 || dot(upNormal(tree.tri, hit.index), n) < 0.98) return false;
        return !castRay(tree, along(q, n, 0.05), [0, 1, 0], true);
    }

    // Spread out from p over the surface; returns its extent along u and v, measured from p.
    function surfaceExtent(tree, p, n, u, v, step) {
        const seen = new Set(['0,0']), queue = [[0, 0]];
        const e = { u0: 0, u1: 0, v0: 0, v1: 0 };
        while (queue.length && seen.size < 200000) {
            const [i, j] = queue.pop();
            if (!isClearSurface(tree, along(along(p, u, i * step), v, j * step), n)) continue;
            e.u0 = Math.min(e.u0, i * step); e.u1 = Math.max(e.u1, i * step);
            e.v0 = Math.min(e.v0, j * step); e.v1 = Math.max(e.v1, j * step);
            [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]].forEach(next => {
                const key = next.join();
                if (!seen.has(key)) { seen.add(key); queue.push(next); }
            });
        }
        return e;
    }

    // Lay a flush grid of panels over the roof surface around p. Sizes in metres.
    // Each kept cell is {r, c, center}; r counts up the slope and c across it.
    function planPanels(tree, p, n, opts) {
        const { panelWidth, panelLength, gap, margin, landscape } = opts;
        const b = tree.nodes[0].b;
        const step = Math.max(0.25, Math.hypot(b[3] - b[0], b[5] - b[2]) / 300);
        const level = n[1] > 0.9994; // under 2 degrees there is no slope to follow
        let u = level ? unit(cross(cross(n, [1, 0, 0]), n)) : unit(cross([0, 1, 0], n));
        let v = cross(n, u);

        // Corners and outer edges of the triangles lying in this plane
        const tri = tree.tri, corners = [], edges = new Map(), done = new Set();
        const at = p.map((c, k) => c - b[k]);
        for (let i = 0; i < tri.length; i += 9) {
            const t = [0, 3, 6].map(o => [tri[i + o], tri[i + o + 1], tri[i + o + 2]]);
            if (t.some(q => Math.abs(dot(n, q.map((c, k) => c - b[k] - at[k]))) > 0.05)) continue;
            corners.push(...t);
            const keys = t.map(q => q.map(c => Math.round(c * 100)).join());
            const name = keys.slice().sort().join('|');
            if (done.has(name)) continue; // the same face exported twice, front and back
            done.add(name);
            for (let k = 0; k < 3; k++) {
                const pair = [keys[k], keys[(k + 1) % 3]].sort().join('|');
                edges.set(pair, edges.has(pair) ? null : [t[k], t[(k + 1) % 3]]);
            }
        }
        const local = q => { const d = q.map((c, k) => c - p[k]); return [dot(d, u), dot(d, v)]; };
        if (level) {
            // Line the panels up with the longest edge of this roof, not of a neighbouring one
            const e = surfaceExtent(tree, p, n, u, v, step);
            let longest = 0, dir = null;
            edges.forEach(edge => {
                if (!edge) return;
                const [x, y] = local(edge[0].map((c, k) => (c + edge[1][k]) / 2));
                if (x < e.u0 - step || x > e.u1 + step || y < e.v0 - step || y > e.v1 + step) return;
                const d = edge[1].map((c, k) => c - edge[0][k]), len = Math.hypot(...d);
                if (len > longest) { longest = len; dir = d; }
            });
            if (dir) { u = unit(along(dir, n, -dot(dir, n))); v = cross(n, u); }
        }

        // The spread stops up to a step short of each edge: snap to the real corner there
        const e = surfaceExtent(tree, p, n, u, v, step);
        const flat = corners.map(local);
        const snap = (value, sign, k) => flat.reduce((best, q) => {
            const beyond = (q[k] - value) * sign;
            return beyond >= -0.01 && beyond <= step * 1.5 && beyond > (best - value) * sign ? q[k] : best;
        }, value);
        const u0 = snap(e.u0, -1, 0), u1 = snap(e.u1, 1, 0), v0 = snap(e.v0, -1, 1), v1 = snap(e.v1, 1, 1);

        const w = landscape ? panelLength : panelWidth, h = landscape ? panelWidth : panelLength;
        const fit = (space, size) => Math.max(0, Math.floor((space - 2 * margin + gap) / (size + gap) + 1e-6));
        const cols = fit(u1 - u0, w), rows = fit(v1 - v0, h);
        const startU = (u0 + u1 - cols * (w + gap) + gap) / 2, startV = (v0 + v1 - rows * (h + gap) + gap) / 2;
        // Points of the model standing on this roof: small things that sampling could step over
        const standing = [];
        for (let i = 0; i < tri.length; i += 3) {
            const d = [tri[i] - p[0], tri[i + 1] - p[1], tri[i + 2] - p[2]];
            const height = dot(d, n);
            if (height < 0.09 || height > 5) continue;
            const x = dot(d, u), y = dot(d, v);
            if (x > u0 && x < u1 && y > v0 && y < v1) standing.push([x, y]);
        }
        const cells = [];
        if (cols * rows <= 20000) {
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const x = startU + c * (w + gap) + w / 2, y = startV + r * (h + gap) + h / 2;
                    const hu = w / 2 + margin - 0.002, hv = h / 2 + margin - 0.002;
                    if (standing.some(q => Math.abs(q[0] - x) < hu && Math.abs(q[1] - y) < hv)) continue;
                    const center = along(along(p, u, x), v, y);
                    if (cellIsClear(tree, center, n, u, v, hu, hv)) cells.push({ r, c, center });
                }
            }
        }
        return { u, v, n, w, h, cols, rows, cells, extent: { p, u0, u1, v0, v1 } };
    }

    // The panel and its margin must lie wholly on the surface. Rays skimming the outline and
    // diagonals catch long thin things, such as parapets, that fall between the points.
    function cellIsClear(tree, center, n, u, v, hu, hv) {
        const at = (x, y) => along(along(center, u, x * hu), v, y * hv);
        for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) if (!isClearSurface(tree, at(x, y), n)) return false;
        for (const [a, c] of [[[-1, -1], [1, -1]], [[1, -1], [1, 1]], [[1, 1], [-1, 1]], [[-1, 1], [-1, -1]], [[-1, -1], [1, 1]], [[1, -1], [-1, 1]]]) {
            const from = along(at(...a), n, 0.1), to = along(at(...c), n, 0.1);
            const d = to.map((q, k) => q - from[k]), len = Math.hypot(...d);
            const hit = castRay(tree, from, d.map(q => q / len));
            if (hit && hit.t < len) return false;
        }
        for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) if (!isClearSurface(tree, at(i / 2 - 1, j / 2 - 1), n)) return false;
        return true;
    }

    // Mean shading loss over a panel: its centre and four inner points.
    function panelLoss(tree, plan, cell, steps) {
        let open = 0, got = 0;
        [[0, 0], [-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y]) => {
            const p = along(along(along(cell.center, plan.u, x * plan.w * 0.35), plan.v, y * plan.h * 0.35), plan.n, 0.07);
            const e = exposure(tree, { p, n: plan.n }, steps);
            open += e.open; got += e.got;
        });
        return open > 0 ? 1 - got / open : 1;
    }

    // Local clock times of sunrise and sunset (upper limb, with refraction), or null.
    function daylight(year, month, day, lat, lon) {
        let rise = null, set = null, before = null;
        for (let m = 0; m <= 1440; m++) {
            const up = sunPosition(year, month, day, m / 60, lat, lon).altitude > -0.833;
            if (before === false && up) rise = m / 60;
            if (before === true && !up) set = m / 60;
            before = up;
        }
        return rise === null || set === null || set < rise ? null : { rise, set };
    }

    const core = { daylight, sunPosition, sunVector, beamStrength, buildTree, castRay, upNormal, sampleRoof, sunSteps, exposure, planPanels, panelLoss };
    if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }
    root.Sun3D = core;

    // ===================== UI =====================
    const CDN = 'https://cdn.jsdelivr.net/npm/three@0.147.0/';
    const LOADERS = { dae: 'ColladaLoader', '3ds': 'TDSLoader', obj: 'OBJLoader', stl: 'STLLoader', glb: 'GLTFLoader', gltf: 'GLTFLoader' };
    const UNITS = { m: 1, cm: 0.01, mm: 0.001, ft: 0.3048, in: 0.0254 };
    const UNIT_NAMES = { m: 'เมตร', cm: 'เซนติเมตร', mm: 'มิลลิเมตร', ft: 'ฟุต', in: 'นิ้ว' };
    const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
    const DIRECTIONS = ['เหนือ', 'ตะวันออกเฉียงเหนือ', 'ตะวันออก', 'ตะวันออกเฉียงใต้', 'ใต้', 'ตะวันตกเฉียงใต้', 'ตะวันตก', 'ตะวันตกเฉียงเหนือ'];
    const MAX_TRIANGLES = 1500000;
    const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==';

    const $ = id => document.getElementById(id);
    const fmt = (v, d = 0) => v.toLocaleString('en-US', { maximumFractionDigits: d });
    const number = (id, fallback) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : fallback; };
    const year = new Date().getFullYear();

    let view = null;       // three.js objects, created when the tab is first opened
    let starting = null;
    let source = null;     // {object, ext, name}: the model as loaded, before unit and axis fixes
    let tree = null, radius = 10;
    let month = new Date().getMonth() + 1;
    let hour = 15;
    let playing = false;
    let probe = null;
    let results = null;    // {points, step, values}
    let runId = 0;
    let arrays = [];       // {seed: {p, n}, landscape, plan, losses}: panels placed on each surface
    let arrayRun = 0, arrayConfig = '', reshadeTimer = 0;

    const loadedScripts = {};
    function loadScript(path) {
        return loadedScripts[path] || (loadedScripts[path] = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = CDN + path;
            s.onload = resolve;
            s.onerror = () => { delete loadedScripts[path]; s.remove(); reject(new Error('โหลดไลบรารี 3 มิติไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง')); };
            document.head.appendChild(s);
        }));
    }

    function status(text, warn) {
        $('sunStatus').textContent = text;
        $('sunStatus').classList.toggle('is-warn', !!warn);
    }

    function label(text, colour) {
        const c = document.createElement('canvas');
        c.width = c.height = 128;
        const g = c.getContext('2d');
        g.font = '600 48px "Noto Sans Thai", sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = colour;
        g.fillText(text, 64, 68);
        return new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    }

    async function start() {
        await loadScript('build/three.min.js');
        await loadScript('examples/js/controls/OrbitControls.js');
        THREE.ColorManagement.legacyMode = false; // read '#rrggbb' as sRGB, or everything washes out
        const box = $('sunView');
        const renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputEncoding = THREE.sRGBEncoding;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        box.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color('#11151C');
        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
        const controls = new THREE.OrbitControls(camera, renderer.domElement);
        controls.maxPolarAngle = Math.PI / 2 - 0.02;
        const ambient = new THREE.HemisphereLight('#dbeafe', '#6b7280', 0.5);
        const light = new THREE.DirectionalLight('#fff3d6', 1.1);
        light.castShadow = true;
        const mapSize = Math.min(4096, renderer.capabilities.maxTextureSize);
        light.shadow.mapSize.set(mapSize, mapSize);
        const ground = new THREE.Mesh(new THREE.CircleGeometry(1, 96), new THREE.MeshLambertMaterial({ color: '#a3aab3' }));
        ground.rotation.x = -Math.PI / 2;
        ground.receiveShadow = true;
        const building = new THREE.Group(), guides = new THREE.Group(), path = new THREE.Group();
        const sunBall = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ color: '#FFB020' }));
        const marker = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: '#F87171' }));
        marker.visible = false;
        building.add(marker);
        scene.add(ambient, light, light.target, ground, building, guides, path, sunBall);

        view = { renderer, scene, camera, controls, ambient, light, mapSize, ground, building, guides, path, sunBall, marker, model: null, heat: null, dirty: true };
        controls.addEventListener('change', () => { view.dirty = true; });

        const resize = () => {
            const w = box.clientWidth, h = box.clientHeight;
            if (!w || !h) return;
            renderer.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            view.dirty = true;
        };
        new ResizeObserver(resize).observe(box);
        resize();

        // A press that hardly moves is a click on the building; anything longer is a camera drag.
        let down = null;
        renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
        renderer.domElement.addEventListener('pointerup', e => {
            if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) pick(e);
            down = null;
        });

        let last = performance.now();
        const frame = now => {
            requestAnimationFrame(frame);
            const dt = Math.min(0.1, (now - last) / 1000);
            last = now;
            if (!$('tab-sun').classList.contains('active')) return;
            if (playing) {
                hour += dt * 1.2;
                if (hour > 19) hour = 5.5;
                updateSun();
            }
            if (view.dirty) { view.dirty = false; renderer.render(scene, camera); }
        };
        requestAnimationFrame(frame);
    }

    // A small factory with a taller block and a tank beside it, so the page shows something at once.
    function sampleModel() {
        const group = new THREE.Group();
        const mat = c => new THREE.MeshLambertMaterial({ color: c });
        const shape = new THREE.Shape([[-10, 0], [10, 0], [10, 6], [0, 8.5], [-10, 6]].map(p => new THREE.Vector2(...p)));
        const hall = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 40, bevelEnabled: false }), mat('#cbd5e1'));
        hall.rotation.y = Math.PI / 2;
        hall.position.x = -20;
        const block = new THREE.Mesh(new THREE.BoxGeometry(10, 16, 10), mat('#94a3b8'));
        block.position.set(-26, 8, 3);
        const tank = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 13, 32), mat('#e2e8f0'));
        tank.position.set(6, 6.5, 14.5);
        group.add(hall, block, tank);
        return group;
    }

    async function loadFile(file) {
        const ext = file.name.split('.').pop().toLowerCase();
        if (ext === 'skp' || ext === 'max' || ext === 'blend' || ext === 'fbx' || ext === 'dwg') {
            throw new Error(`เปิดไฟล์ .${ext} โดยตรงไม่ได้ ให้ Export จากโปรแกรมเดิมเป็น .dae หรือ .3ds ก่อน`);
        }
        const loaderName = LOADERS[ext];
        if (!loaderName) throw new Error('รองรับเฉพาะ .dae .3ds .obj .stl .glb .gltf');
        await loadScript(`examples/js/loaders/${loaderName}.js`);
        // Shading needs shapes, not pictures: textures become blank, so a model never fetches anything.
        const manager = new THREE.LoadingManager();
        manager.setURLModifier(url => /^(data|blob):/.test(url) ? url : BLANK_IMAGE);
        const loader = new THREE[loaderName](manager);
        const data = ext === 'dae' || ext === 'obj' ? await file.text() : await file.arrayBuffer();
        if (ext === 'glb' || ext === 'gltf') {
            return new Promise((resolve, reject) => loader.parse(data, '', g => resolve(g.scene), reject));
        }
        const parsed = loader.parse(data, '');
        if (ext === 'dae') {
            if (!parsed || !parsed.scene) throw new Error('อ่านไฟล์ .dae ไม่ได้ ไฟล์อาจเสียหาย');
            return parsed.scene;
        }
        return ext === 'stl' ? new THREE.Mesh(parsed) : parsed;
    }

    // .dae and .gltf state their unit and axis. The others do not, so guess from the size.
    function autoUnit(ext, size) {
        if (ext === 'dae' || ext === 'glb' || ext === 'gltf' || ext === 'sample') return 'm';
        return size > 5000 ? 'mm' : size > 500 ? 'cm' : 'm';
    }

    function disposeTree(object) {
        object.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach(m => m.dispose()); });
    }

    // Bake the loaded model into metres, y-up, centred on the ground, and rebuild the ray tree.
    function placeModel(resetCamera) {
        const zUp = $('sunAxis').value === 'z' || ($('sunAxis').value === 'auto' && (source.ext === '3ds' || source.ext === 'stl'));
        const holder = new THREE.Group();
        holder.add(source.object);
        if (zUp) holder.rotation.x = -Math.PI / 2;
        holder.updateMatrixWorld(true);

        const meshes = [];
        let triangles = 0;
        source.object.traverse(o => {
            if (!o.isMesh || !o.geometry.attributes.position) return;
            meshes.push(o);
            triangles += Math.floor((o.geometry.index || o.geometry.attributes.position).count / 3);
        });
        if (!triangles) throw new Error('ไม่พบพื้นผิวในไฟล์นี้ (อาจมีแต่เส้น)');
        if (triangles > MAX_TRIANGLES) throw new Error(`โมเดลละเอียดเกินไป (${fmt(triangles)} สามเหลี่ยม) ลองลบเฟอร์นิเจอร์หรือต้นไม้ออกก่อน Export`);

        const box = new THREE.Box3().setFromObject(holder);
        const raw = box.getSize(new THREE.Vector3());
        const chosen = $('sunUnit').value;
        const unit = chosen === 'auto' ? autoUnit(source.ext, Math.max(raw.x, raw.y, raw.z)) : chosen;
        // ColladaLoader has already scaled by the unit the file states; undo it when overridden.
        const stated = source.ext === 'dae' && chosen !== 'auto' ? source.object.scale.x || 1 : 1;
        const k = UNITS[unit] / stated;
        const unitText = chosen !== 'auto' ? UNIT_NAMES[unit]
            : ['dae', 'glb', 'gltf'].includes(source.ext) ? 'ตามที่ระบุในไฟล์' : UNIT_NAMES[unit] + ' (อัตโนมัติ)';
        const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;

        const all = new Float32Array(triangles * 9), v = new THREE.Vector3();
        const model = new THREE.Group();
        let at = 0;
        meshes.forEach(mesh => {
            const position = mesh.geometry.attributes.position, index = mesh.geometry.index;
            const count = Math.floor((index || position).count / 3) * 3;
            const begin = at;
            for (let i = 0; i < count; i++) {
                v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
                all[at++] = (v.x - cx) * k; all[at++] = (v.y - box.min.y) * k; all[at++] = (v.z - cz) * k;
            }
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(all.slice(begin, at), 3));
            geometry.computeVertexNormals();
            // Magenta is ColladaLoader's stand-in for a missing material (compared loosely: colour
            // conversion rounds it)
            const missing = c => c.r > 0.98 && c.g < 0.01 && c.b > 0.98;
            const plain = m => new THREE.MeshLambertMaterial({
                color: m && m.color && !m.map && !missing(m.color) ? m.color.clone() : '#d1d5db', side: THREE.DoubleSide,
                transparent: !!(m && m.opacity < 1), opacity: m && m.opacity > 0.1 ? m.opacity : 1
            });
            if (Array.isArray(mesh.material)) mesh.geometry.groups.forEach(g => geometry.addGroup(g.start, g.count, g.materialIndex));
            const out = new THREE.Mesh(geometry, Array.isArray(mesh.material) ? mesh.material.map(plain) : plain(mesh.material));
            out.castShadow = out.receiveShadow = true;
            model.add(out);
        });
        holder.remove(source.object);

        if (view.model) { view.building.remove(view.model); disposeTree(view.model); }
        view.model = model;
        view.building.add(model);
        tree = buildTree(all);
        clearResults();
        clearProbe();
        arrayRun++;
        arrays = [];
        showArrays();

        const size = raw.multiplyScalar(k);
        radius = Math.max(1, size.length() / 2);
        $('sunSize').textContent = `${fmt(size.x, 1)} × ${fmt(size.z, 1)} × ${fmt(size.y, 1)} ม.`;
        const widest = Math.max(size.x, size.y, size.z), odd = widest > 1000 || widest < 2;
        status(`${odd ? '⚠️ ขนาดผิดปกติ ตรวจช่องหน่วยในไฟล์ · ' : ''}${source.name} · กว้าง × ลึก × สูง ${$('sunSize').textContent} · หน่วยในไฟล์: ${unitText} · ถ้าขนาดไม่ตรงของจริงให้เปลี่ยนหน่วย`, odd);
        fitScene(size, resetCamera);
        updateSun();
    }

    function fitScene(size, resetCamera) {
        const { light, camera, controls, ground, guides, marker, sunBall } = view;
        const R = radius;
        ground.scale.setScalar(R * 4);
        ground.position.y = -R * 0.002;
        const cam = light.shadow.camera;
        cam.left = cam.bottom = -R * 1.05; cam.right = cam.top = R * 1.05;
        cam.near = R * 0.1; cam.far = R * 16;
        cam.updateProjectionMatrix();
        // Depth bias, not normalBias: that one pushes along the face normal, which points the
        // wrong way on the inside-out faces common in imported models and stripes them with
        // false shadow. About five shadow-map texels, as a fraction of the light's depth range.
        light.shadow.bias = -5 * (2.1 * R / view.mapSize) / (cam.far - cam.near);
        light.target.position.set(0, size.y / 2, 0);
        marker.scale.setScalar(R * 0.012);
        sunBall.scale.setScalar(R * 0.07);
        camera.near = R / 100; camera.far = R * 30;
        camera.updateProjectionMatrix();
        controls.maxDistance = R * 10;

        disposeTree(guides);
        guides.clear();
        const ring = Array.from({ length: 97 }, (_, i) => new THREE.Vector3(Math.sin(i / 48 * Math.PI) * R * 1.7, 0.01 * R, Math.cos(i / 48 * Math.PI) * R * 1.7));
        guides.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ring), new THREE.LineBasicMaterial({ color: '#334155' })));
        [['เหนือ', 0, -1, '#B91C1C'], ['ออก', 1, 0, '#1e293b'], ['ใต้', 0, 1, '#1e293b'], ['ตก', -1, 0, '#1e293b']].forEach(([t, x, z, c]) => {
            const s = label(t, c);
            s.position.set(x * R * 1.85, R * 0.05, z * R * 1.85);
            s.scale.setScalar(R * 0.42);
            guides.add(s);
        });
        if (resetCamera) {
            const back = R * 1.15 / Math.min(1, camera.aspect); // stand further back on a tall, narrow view
            camera.position.set(back * 1.1, back * 1.6, back * 1.7);
            controls.target.set(0, size.y / 2, 0);
            controls.update();
        }
    }

    const site = () => [Math.max(-66, Math.min(66, number('sunLat', 13.75))), number('sunLon', 100.5)];
    const heading = () => number('sunHeading', 0);
    const clock = h => { const m = Math.round(h * 60); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

    function updateSun() {
        $('sunClock').textContent = `${STUDY_DAY} ${MONTHS[month - 1]} · ${clock(hour)} น.`;
        $('sunHour').value = hour;
        const input = $('sunHour'), share = h => (h - input.min) / (input.max - input.min);
        $('sunTrack').style.setProperty('--at', Math.max(0, Math.min(1, share(hour))));
        $('sunBubble').textContent = clock(hour) + ' น.';
        const key0 = [month, ...site()].join();
        if ($('sunTrack').dataset.key !== key0) {
            $('sunTrack').dataset.key = key0;
            const day = daylight(year, month, STUDY_DAY, ...site());
            $('sunTrack').style.setProperty('--rise', day ? Math.max(0, share(day.rise)) : 0);
            $('sunTrack').style.setProperty('--set', day ? Math.min(1, share(day.set)) : 1);
            $('sunDaylight').textContent = day ? `พระอาทิตย์ขึ้น ${clock(day.rise)} · ตก ${clock(day.set)} · กลางวัน ${fmt(day.set - day.rise, 1)} ชม.` : '';
        }
        document.querySelectorAll('#sunMonths button').forEach((b, i) => b.classList.toggle('active', i + 1 === month));
        if (!view || !tree) return;
        const [lat, lon] = site();
        const sun = sunPosition(year, month, STUDY_DAY, hour, lat, lon);
        const [x, y, z] = sunVector(sun, 0);
        const up = sun.altitude > 0;
        const { light, ambient, building, sunBall, path, scene } = view;
        building.rotation.y = -heading() * RAD;
        light.position.set(x, y, z).multiplyScalar(radius * 3).add(light.target.position);
        light.intensity = up ? 1.3 * Math.min(1, 0.25 + beamStrength(sun.altitude) * 1.1) : 0;
        ambient.intensity = up ? 0.4 : 0.12;
        scene.background.set(up ? '#1d2b40' : '#0b0e13');
        sunBall.position.set(x, y, z).multiplyScalar(radius * 1.7);
        sunBall.visible = up;

        const key = [lat, lon, month, radius].join();
        if (path.userData.key !== key) {
            path.userData.key = key;
            disposeTree(path);
            path.clear();
            const pts = [];
            for (let h = 4; h <= 21; h += 0.1) {
                const s = sunPosition(year, month, STUDY_DAY, h, lat, lon);
                if (s.altitude > 0) pts.push(new THREE.Vector3(...sunVector(s, 0)).multiplyScalar(radius * 1.7));
            }
            path.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#FFB020' })));
        }
        $('sunNow').textContent = up ? `มุมเงย ${fmt(sun.altitude, 1)}° · ทิศดวงอาทิตย์ ${fmt(sun.azimuth, 1)}°` : 'ดวงอาทิตย์ต่ำกว่าขอบฟ้า';
        updateProbe(sun);
        view.dirty = true;
    }

    // ---------- Click a surface ----------
    function pick(e) {
        if (!tree) return;
        const r = view.renderer.domElement.getBoundingClientRect();
        const ray = new THREE.Raycaster();
        ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), view.camera);
        view.building.updateMatrixWorld(true);
        const local = ray.ray.clone().applyMatrix4(view.building.matrixWorld.clone().invert());
        const o = local.origin.toArray(), d = local.direction.toArray();
        const hit = castRay(tree, o, d);
        if (!hit) { clearProbe(); return; }
        const n = upNormal(tree.tri, hit.index);
        // Walls have no "up" side: use the side that was clicked.
        if (Math.abs(n[1]) < 0.02 && n[0] * d[0] + n[1] * d[1] + n[2] * d[2] > 0) n.forEach((c, i) => { n[i] = -c; });
        probe = { p: o.map((c, i) => c + d[i] * hit.t), n };
        view.marker.position.fromArray(probe.p);
        view.marker.visible = true;
        $('sunPlace3d').disabled = n[1] < 0.35;
        updateSun();
    }

    function clearProbe() {
        probe = null;
        $('sunPlace3d').disabled = true;
        if (view) { view.marker.visible = false; view.dirty = true; }
        $('sunProbe').textContent = 'คลิกบนหลังคาในภาพ เพื่อดูความเอียง ทิศ และแดดที่จุดนั้น';
    }

    function updateProbe(sun) {
        if (!probe) return;
        const { p, n } = probe;
        const dir = sunVector(sun, heading());
        const cos = n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2];
        const o = p.map((c, i) => c + n[i] * 0.03);
        const now = sun.altitude <= 0 ? 'ไม่มีแดด'
            : cos <= 0 ? 'แดดส่องไม่ถึงด้านนี้'
                : castRay(tree, o, dir, true) ? 'อยู่ในเงา'
                    : `ได้แดดตรง ${fmt(cos * 100, 1)}% (มุมตกกระทบ ${fmt(Math.acos(Math.min(1, cos)) / RAD, 1)}°)`;
        const key = [month, heading(), ...site()].join();
        if (probe.key !== key) {
            probe.key = key;
            const [lat, lon] = site();
            probe.day = exposure(tree, probe, sunSteps([month], year, lat, lon, heading(), 0.25));
        }
        $('sunProbe').textContent = `จุดที่เลือก: ${facing(n)} · ตอนนี้${now} · ทั้งวันได้แดดตรง ${fmt(probe.day.hours, 1)} ชม. เงาบัง ${fmt(probe.day.loss * 100, 1)}%`;
    }

    // ---------- Roof shading map ----------
    function clearResults() {
        runId++;
        results = null;
        if (view && view.heat) { view.building.remove(view.heat); disposeTree(view.heat); view.heat = null; view.dirty = true; }
        if (view && view.model) view.model.visible = true;
        $('sunResults').style.display = 'none';
        $('sunRun').disabled = false;
        $('sunRun').textContent = 'วิเคราะห์เงาบนหลังคา';
    }

    // Dark to light, so more sun always reads as brighter.
    const RAMP = ['#2b1055', '#7b2382', '#c73e6b', '#f57d3f', '#fcc63d', '#fdf6b0'];
    function rampColour(t) {
        const x = Math.max(0, Math.min(1, t)) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x));
        return new THREE.Color(RAMP[i]).lerp(new THREE.Color(RAMP[i + 1]), x - i);
    }

    async function analyse() {
        if (!tree) return;
        clearResults();
        const id = ++runId;
        const button = $('sunRun');
        button.disabled = true;
        button.textContent = 'กำลังคำนวณ…';
        await new Promise(r => setTimeout(r, 30));
        const { points, step } = sampleRoof(tree, number('sunMinHeight', 2), 3000);
        const months = $('sunPeriod').value === 'year' ? MONTHS.map((_, i) => i + 1) : [month];
        const [lat, lon] = site();
        const steps = sunSteps(months, year, lat, lon, heading(), 0.5);
        const values = [];
        let pause = performance.now();
        for (const point of points) {
            values.push(exposure(tree, point, steps));
            if (performance.now() - pause > 60) {
                button.textContent = `กำลังคำนวณ ${Math.round(values.length / points.length * 100)}%`;
                await new Promise(r => setTimeout(r));
                pause = performance.now();
                if (id !== runId) return; // the model or site changed meanwhile
            }
        }
        button.disabled = false;
        button.textContent = 'วิเคราะห์เงาบนหลังคา';
        if (!points.length) { status('ไม่พบผิวหลังคาที่สูงกว่าค่าที่กำหนด ลองลดความสูงขั้นต่ำ หรือตรวจแกนตั้งของโมเดล', true); return; }
        results = { points, step, values, title: months.length > 1 ? 'เฉลี่ยทั้งปี' : 'เดือน ' + MONTHS[month - 1] };
        showResults();
    }

    function showResults() {
        const { points, step, values, title } = results;
        const byLoss = $('sunColour').value === 'loss';
        const area = points.reduce((a, p) => a + p.area, 0);
        const sum = f => points.reduce((a, p, i) => a + p.area * f(values[i]), 0);
        const open = sum(v => v.open);
        const good = sum(v => v.loss <= 0.1 ? 1 : 0);
        const top = Math.max(...values.map(v => v.hours), 0.1);

        if (view.heat) { view.building.remove(view.heat); disposeTree(view.heat); }
        const heat = new THREE.InstancedMesh(new THREE.PlaneGeometry(step * 1.02, step * 1.02), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), points.length);
        const m = new THREE.Object3D(), from = new THREE.Vector3(0, 0, 1), n = new THREE.Vector3();
        points.forEach((pt, i) => {
            n.fromArray(pt.n);
            m.position.fromArray(pt.p).addScaledVector(n, Math.max(0.05, radius * 0.003));
            m.quaternion.setFromUnitVectors(from, n);
            m.updateMatrix();
            heat.setMatrixAt(i, m.matrix);
            heat.setColorAt(i, rampColour(byLoss ? 1 - values[i].loss : values[i].hours / top));
        });
        view.heat = heat;
        view.building.add(heat);
        view.dirty = true;

        $('sunLegendLow').textContent = byLoss ? 'เงาบัง 100%' : '0 ชม.';
        $('sunLegendHigh').textContent = byLoss ? 'ไม่มีเงา' : fmt(top, 1) + ' ชม./วัน';
        $('sunMetrics').innerHTML = [
            ['พื้นที่หลังคาที่วิเคราะห์', fmt(area) + ' ม²'],
            ['แดดตรงเฉลี่ย · ' + title, fmt(sum(v => v.hours) / area, 1) + ' ชม./วัน'],
            ['แสงตรงที่เสียไปกับเงา', fmt(open > 0 ? (1 - sum(v => v.got) / open) * 100 : 0, 1) + '%'],
            ['พื้นที่เงาบังไม่เกิน 10%', `${fmt(good)} ม² (${fmt(good / area * 100)}%)`]
        ].map(([t, v]) => `<div class="metric-card"><div class="metric-title">${t}</div><div class="metric-value">${v}</div></div>`).join('');
        $('sunResults').style.display = '';
    }

    // ---------- Panels ----------
    const isPanel = (a, i) => a.losses[i] <= Math.max(0, number('sunMaxLoss', 10)) / 100 + 1e-9;
    const facing = n => {
        const tilt = Math.acos(Math.min(1, n[1])) / RAD;
        const az = ((Math.atan2(n[0], -n[2]) / RAD + heading()) % 360 + 360) % 360;
        return tilt < 2 ? 'ราบ' : `เอียง ${fmt(tilt, 1)}° ทิศ${DIRECTIONS[Math.round(az / 45) % 8]}`;
    };

    function planArray(a, cfg) {
        a.plan = planPanels(tree, a.seed.p, a.seed.n, {
            panelWidth: cfg.panelWidth / 1000, panelLength: cfg.panelLength / 1000,
            gap: cfg.gap / 1000, margin: cfg.margin / 1000, landscape: a.landscape
        });
        a.losses = null;
    }

    // Yearly shading for every panel that has none yet. Returns false if overtaken by a newer run.
    async function shadeArrays() {
        const id = ++arrayRun, button = $('sunPlace3d');
        const steps = sunSteps(MONTHS.map((_, i) => i + 1), year, ...site(), heading(), 0.5);
        let pause = performance.now();
        for (const a of arrays.filter(x => !x.losses)) {
            const losses = [];
            for (const cell of a.plan.cells) {
                losses.push(panelLoss(tree, a.plan, cell, steps));
                if (performance.now() - pause > 60) {
                    button.textContent = `กำลังตรวจเงา ${Math.round(losses.length / a.plan.cells.length * 100)}%`;
                    await new Promise(r => setTimeout(r));
                    pause = performance.now();
                    if (id !== arrayRun) return false;
                }
            }
            a.losses = losses;
        }
        button.textContent = 'วางแผงบนผิวที่เลือก';
        showArrays();
        return true;
    }

    // The building's heading or the site changed: positions stand, shading does not.
    function reshadeSoon() {
        clearTimeout(reshadeTimer);
        if (!arrays.length) return;
        reshadeTimer = setTimeout(() => { arrays.forEach(a => { a.losses = null; }); shadeArrays(); }, 400);
    }

    async function placePanels() {
        if (!probe || probe.n[1] < 0.35) return;
        const seed = { p: probe.p, n: probe.n };
        const cfg = RoofLayout.readConfig();
        arrayConfig = JSON.stringify(cfg);
        // Placing on a surface that already has panels replaces them
        const kept = arrays.filter(({ plan }) => {
            const d = seed.p.map((c, k) => c - plan.extent.p[k]), x = dot(d, plan.u), y = dot(d, plan.v), e = plan.extent;
            return !(dot(plan.n, seed.n) > 0.999 && Math.abs(dot(d, plan.n)) < 0.1 && x > e.u0 && x < e.u1 && y > e.v0 && y < e.v1);
        });
        const a = { seed, landscape: $('sunPanelWay').value === 'landscape' };
        planArray(a, cfg);
        if (!a.plan.cells.length) {
            $('sunPanelNote').textContent = 'วางแผงบนผิวนี้ไม่ได้: พื้นที่ไม่พอ หรือผิวไม่เรียบ (เช่น โมเดลที่ปั้นลอนหลังคา)';
            return;
        }
        $('sunPanelNote').textContent = '';
        arrays = kept.concat(a);
        await shadeArrays();
    }

    function panelTexture() {
        const c = document.createElement('canvas');
        c.width = 96; c.height = 192;
        const g = c.getContext('2d');
        g.fillStyle = '#cbd5e1'; g.fillRect(0, 0, 96, 192);
        g.fillStyle = '#123a66'; g.fillRect(4, 4, 88, 184);
        g.strokeStyle = '#3b6ea5';
        for (let x = 26; x < 90; x += 22) { g.beginPath(); g.moveTo(x, 4); g.lineTo(x, 188); g.stroke(); }
        for (let y = 27; y < 186; y += 23) { g.beginPath(); g.moveTo(4, y); g.lineTo(92, y); g.stroke(); }
        const t = new THREE.CanvasTexture(c);
        t.encoding = THREE.sRGBEncoding;
        return t;
    }

    let panelRows = [], panelKwp = 0;
    function showArrays() {
        if (view.panels) { view.building.remove(view.panels); disposeTree(view.panels); }
        view.panels = new THREE.Group();
        view.building.add(view.panels);
        view.dirty = true;
        const ready = arrays.filter(a => a.losses);
        $('sunPanelResults').style.display = ready.length ? '' : 'none';
        if (!ready.length) return;

        const cfg = RoofLayout.readConfig();
        const map = view.panelMap || (view.panelMap = panelTexture());
        const lift = Math.max(0.1, radius * 0.003 + 0.06); // above the roof and above the shading map
        const layouts = ready.map(a => {
            const { plan } = a;
            const on = plan.cells.filter((_, i) => isPanel(a, i));
            // The picture runs lengthwise, so build the panel upright and turn it when landscape
            const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(cfg.panelWidth / 1000, 0.035, cfg.panelLength / 1000), new THREE.MeshLambertMaterial({ map }), Math.max(1, on.length));
            mesh.count = on.length;
            const x = a.landscape ? plan.v : plan.u;
            const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(...x), new THREE.Vector3(...plan.n), new THREE.Vector3(...cross(x, plan.n)));
            on.forEach((cell, i) => mesh.setMatrixAt(i, basis.setPosition(...along(cell.center, plan.n, lift))));
            mesh.castShadow = mesh.receiveShadow = true;
            mesh.frustumCulled = false;
            view.panels.add(mesh);
            return {
                count: on.length,
                grid: { landscape: a.landscape, cols: plan.cols, rows: plan.rows },
                slots: on.map(cell => ({ key: cell.r + '-' + cell.c, state: 'panel' }))
            };
        });

        const m = RoofLayout.materials(layouts, cfg);
        panelKwp = m.kwp;
        panelRows = RoofLayout.materialRows(layouts, m, cfg);
        let lossSum = 0, dropped = 0;
        ready.forEach(a => a.losses.forEach((l, i) => { if (isPanel(a, i)) lossSum += l; else dropped++; }));
        $('sunPanelMetrics').innerHTML = [
            ['จำนวนแผง', fmt(m.panels) + ' แผง'],
            ['กำลังติดตั้ง', fmt(m.kwp, 2) + ' kWp'],
            ['แสงตรงที่แผงเสียไปกับเงา', (m.panels ? fmt(lossSum / m.panels * 100, 1) : '0') + '%'],
            ['ตัดออกเพราะเงาเกินกำหนด', fmt(dropped) + ' แผง']
        ].map(([t, v]) => `<div class="metric-card"><div class="metric-title">${t}</div><div class="metric-value">${v}</div></div>`).join('');
        $('sunArrays').innerHTML = ready.map((a, i) => `<div class="sun-array"><span><b>ผิวที่ ${i + 1}</b> · ${facing(a.plan.n)} · ${a.landscape ? 'แนวนอน' : 'แนวตั้ง'} · ${fmt(layouts[i].count)} แผง · ${fmt(layouts[i].count * cfg.panelWp / 1000, 2)} kWp</span>
            <button type="button" class="btn-sm btn-danger-outline" data-array="${arrays.indexOf(a)}">ลบ</button></div>`).join('');
        $('sunBom').innerHTML = panelRows.map(([a, b, q, un]) => `<tr><td>${a}</td><td>${b}</td><td>${fmt(q, 2)}</td><td>${un}</td></tr>`).join('');
        $('sunUseKwp').disabled = !m.panels;
    }

    // Panel size or mounting may have been changed on the roof layout tab meanwhile.
    function syncConfig() {
        if (!arrays.length) return;
        const cfg = RoofLayout.readConfig(), key = JSON.stringify(cfg);
        if (key !== arrayConfig) {
            arrayConfig = key;
            arrays.forEach(a => planArray(a, cfg));
            arrays = arrays.filter(a => a.plan.cells.length);
            shadeArrays();
        } else showArrays(); // inverter and battery come from the Input tab
    }

    // ---------- Heading ----------
    // A model arrives facing the way its file says (its Y axis is north, SketchUp's green axis)
    // and locked. A correction made by hand is remembered for that file name.
    const HEADING_KEY = 'solarLoadReaderModelHeadings';
    const savedHeadings = () => { try { return JSON.parse(localStorage.getItem(HEADING_KEY)) || {}; } catch (e) { return {}; } };

    function lockHeading(locked) {
        $('sunHeading').disabled = $('sunHeadingNumber').disabled = locked;
        $('sunHeadingLock').textContent = locked ? '🔒 ล็อกอยู่' : '🔓 กดเพื่อล็อก';
        $('sunHeadingLock').setAttribute('aria-pressed', locked);
        describeHeading();
    }

    function describeHeading() {
        const h = heading();
        $('sunHeadingNote').textContent = h ? `หมุนจากทิศในไฟล์ ${Math.abs(h)}° ${h > 0 ? 'ตาม' : 'ทวน'}เข็มนาฬิกา` : 'ใช้ทิศตามไฟล์ (แกนเขียวใน SketchUp = ทิศเหนือ)';
        $('sunHeadingReset').style.display = h && !$('sunHeading').disabled ? '' : 'none';
    }

    function setHeading(value) {
        const h = Math.max(-180, Math.min(180, Math.round((+value || 0) * 10) / 10));
        $('sunHeading').value = $('sunHeadingNumber').value = h;
        describeHeading();
    }

    function changeHeading(value) {
        setHeading(value);
        if (source && source.ext !== 'sample') {
            const all = savedHeadings();
            if (heading()) all[source.name] = heading(); else delete all[source.name];
            try { localStorage.setItem(HEADING_KEY, JSON.stringify(all)); } catch (e) { /* storage blocked */ }
        }
        if (results || $('sunRun').disabled) clearResults();
        reshadeSoon();
        updateSun();
    }

    // ---------- Wiring ----------
    async function open(file) {
        try {
            if (!view) await (starting || (starting = start().catch(e => { starting = null; throw e; })));
            if (file) {
                status('กำลังอ่าน ' + file.name + ' …');
                await new Promise(r => setTimeout(r, 30));
                const previous = source;
                source = { object: await loadFile(file), ext: file.name.split('.').pop().toLowerCase(), name: file.name };
                $('sunUnit').value = $('sunAxis').value = 'auto';
                const before = heading();
                setHeading(savedHeadings()[file.name] || 0);
                try { placeModel(true); } catch (e) { source = previous; setHeading(before); throw e; }
                lockHeading(true);
            } else if (!source) {
                source = { object: sampleModel(), ext: 'sample', name: 'อาคารตัวอย่าง' };
                placeModel(true);
            }
        } catch (e) {
            console.error(e);
            const known = /[\u0E00-\u0E7F]/.test(e.message || '');
            status(known ? e.message : 'เปิดไม่ได้: ' + (file ? 'ไฟล์อาจเสียหายหรือเป็นรูปแบบที่ไม่รองรับ' : 'เบราว์เซอร์นี้อาจไม่รองรับภาพ 3 มิติ'), true);
        }
    }

    function init() {
        $('sunMonths').innerHTML = MONTHS.map(m => `<button type="button">${m}</button>`).join('');
        const first = +$('sunHour').min, last = +$('sunHour').max;
        $('sunTicks').innerHTML = Array.from({ length: last - first + 1 }, (_, i) => first + i).map(h =>
            `<button type="button" data-hour="${h}" class="${h % 3 ? 'is-minor' : ''}" style="--p:${(h - first) / (last - first)}" aria-label="ไปที่ ${clock(h)} น.">${clock(h)}</button>`).join('');
        $('sunTicks').addEventListener('click', e => {
            if (!e.target.dataset.hour) return;
            hour = +e.target.dataset.hour;
            setPlaying(false);
            updateSun();
        });
        $('sunTabBtn').addEventListener('click', () => { open(); syncConfig(); });

        const zone = $('sunDropzone'), input = $('sunFile');
        zone.addEventListener('click', () => input.click());
        zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
        zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
        zone.addEventListener('drop', e => {
            e.preventDefault();
            zone.classList.remove('dragover');
            if (e.dataTransfer.files[0]) open(e.dataTransfer.files[0]);
        });
        input.addEventListener('change', () => { if (input.files[0]) open(input.files[0]); input.value = ''; });

        ['sunUnit', 'sunAxis'].forEach(id => $(id).addEventListener('change', () => {
            if (!source || !view) return;
            try { placeModel(true); } catch (e) { status(e.message, true); }
        }));
        ['sunLat', 'sunLon'].forEach(id => $(id).addEventListener('change', () => { $('sunPlace').value = ''; clearResults(); reshadeSoon(); updateSun(); }));
        $('sunPlace').addEventListener('change', e => {
            if (!e.target.value) return;
            [$('sunLat').value, $('sunLon').value] = e.target.value.split(',');
            clearResults();
            reshadeSoon();
            updateSun();
        });
        $('sunHeading').addEventListener('input', e => changeHeading(Math.round(e.target.value)));
        $('sunHeadingNumber').addEventListener('change', e => changeHeading(e.target.value));
        $('sunHeadingLock').addEventListener('click', () => lockHeading(!$('sunHeading').disabled));
        $('sunHeadingReset').addEventListener('click', () => { changeHeading(0); lockHeading(true); });
        setHeading(0);
        lockHeading(true);
        $('sunHour').addEventListener('input', e => { hour = +e.target.value; setPlaying(false); updateSun(); });
        $('sunMonths').addEventListener('click', e => {
            const i = Array.from($('sunMonths').children).indexOf(e.target);
            if (i < 0) return;
            month = i + 1;
            if ($('sunPeriod').value === 'month') clearResults();
            updateSun();
        });
        const setPlaying = on => { playing = on; $('sunPlay').textContent = on ? 'หยุด' : 'เล่น'; };
        $('sunPlay').addEventListener('click', () => setPlaying(!playing));
        $('sunRun').addEventListener('click', analyse);
        $('sunColour').addEventListener('change', () => { if (results) showResults(); });
        ['sunPeriod', 'sunMinHeight'].forEach(id => $(id).addEventListener('change', clearResults));
        $('sunHideHeat').addEventListener('click', clearResults);
        $('sunPlace3d').addEventListener('click', placePanels);
        $('sunMaxLoss').addEventListener('change', () => { if (view) showArrays(); });
        $('sunArrays').addEventListener('click', e => {
            const b = e.target.closest('[data-array]');
            if (!b) return;
            arrays.splice(+b.dataset.array, 1);
            showArrays();
        });
        $('sunExcel').addEventListener('click', () => RoofLayout.downloadMaterials(panelRows));
        $('sunUseKwp').addEventListener('click', () => {
            $('kwpInput').value = +panelKwp.toFixed(3);
            $('sunUseNote').textContent = 'ใส่ค่าในหน้า Input Data แล้ว กด Run เพื่อคำนวณใหม่';
        });
        updateSun();
    }

    init();
})(typeof window !== 'undefined' ? window : globalThis);
