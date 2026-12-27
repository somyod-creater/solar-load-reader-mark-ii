/* =========================================================
   Roof layout + bill of materials (tab "ผังหลังคา")
   ---------------------------------------------------------
   Self-contained: it reads System Size, inverter and battery from the Input tab for
   display, and never feeds the load, battery or finance calculations. System Size only
   changes when the user presses the button that copies the layout's kWp across.

   Lengths are millimetres here; only the roof inputs are in metres.
   ========================================================= */
(function (root) {
    'use strict';

    const MAX_SLOTS = 5000; // per roof, so a mistyped size cannot freeze the page

    // How many whole panels fit: n panels need n*size + (n-1)*gap.
    function fitCount(space, size, gap) {
        return Math.max(0, Math.floor((space + gap) / (size + gap) + 1e-9));
    }

    // Grid of panel positions on one roof, centred inside the edge margin.
    function roofGrid(roof, cfg) {
        const W = roof.width * 1000, H = roof.height * 1000;
        const landscape = roof.orientation === 'landscape';
        const w = landscape ? cfg.panelLength : cfg.panelWidth;
        const h = landscape ? cfg.panelWidth : cfg.panelLength;
        const valid = [W, H, w, h].every(v => Number.isFinite(v) && v > 0);
        const cols = valid ? fitCount(W - 2 * cfg.margin, w, cfg.gap) : 0;
        const rows = valid ? fitCount(H - 2 * cfg.margin, h, cfg.gap) : 0;
        const tooMany = cols * rows > MAX_SLOTS;
        const usedW = cols * w + Math.max(0, cols - 1) * cfg.gap;
        const usedH = rows * h + Math.max(0, rows - 1) * cfg.gap;
        return {
            W, H, w, h, landscape, valid, tooMany,
            cols: tooMany ? 0 : cols, rows: tooMany ? 0 : rows,
            x0: (W - usedW) / 2, y0: (H - usedH) / 2
        };
    }

    // Fill the roofs in order until the target is met. target 0 = fill everything.
    function layoutRoofs(roofs, cfg, target) {
        let left = target > 0 ? target : Infinity;
        let number = 0;
        return roofs.map(roof => {
            const grid = roofGrid(roof, cfg);
            const blocked = new Set(roof.blocked || []);
            const slots = [];
            for (let r = 0; r < grid.rows; r++) {
                for (let c = 0; c < grid.cols; c++) {
                    const key = r + '-' + c;
                    const slot = { r, c, key, state: 'empty', number: 0 };
                    if (blocked.has(key)) slot.state = 'blocked';
                    else if (left > 0) { slot.state = 'panel'; slot.number = ++number; left--; }
                    slots.push(slot);
                }
            }
            return { roof, grid, slots, count: slots.filter(s => s.state === 'panel').length };
        });
    }

    // Panels are clamped on their long edges, so neighbours sharing a long edge share mid
    // clamps: along a row when portrait, up a column when landscape. Returns the lengths
    // (in panels) of each unbroken run.
    function panelRuns(layout) {
        const { grid, slots } = layout;
        const filled = new Set(slots.filter(s => s.state === 'panel').map(s => s.key));
        const outer = grid.landscape ? grid.cols : grid.rows;
        const inner = grid.landscape ? grid.rows : grid.cols;
        const runs = [];
        for (let o = 0; o < outer; o++) {
            let start = -1;
            for (let i = 0; i <= inner; i++) {
                const on = i < inner && filled.has(grid.landscape ? i + '-' + o : o + '-' + i);
                if (on && start < 0) start = i;
                if (!on && start >= 0) { runs.push({ line: o, start, n: i - start }); start = -1; }
            }
        }
        return runs;
    }

    function materials(layouts, cfg) {
        const m = { panels: 0, endClamps: 0, midClamps: 0, shortRails: 0, railBars: 0, railMetres: 0, splices: 0, feet: 0 };
        layouts.forEach(layout => {
            m.panels += layout.count;
            panelRuns(layout).forEach(({ n }) => {
                m.endClamps += 2 * cfg.supports;
                m.midClamps += (n - 1) * cfg.supports;
                if (cfg.railType === 'short') {
                    m.shortRails += (n + 1) * cfg.supports; // one under every clamp
                    return;
                }
                const length = n * cfg.panelWidth + (n - 1) * cfg.gap + 2 * cfg.railOverhang;
                // Each rail line is cut from its own bars; offcuts are not carried over.
                const bars = Math.ceil(length / cfg.railStock - 1e-9);
                m.railMetres += cfg.supports * length / 1000;
                m.railBars += cfg.supports * bars;
                m.splices += cfg.supports * (bars - 1);
                m.feet += cfg.supports * (Math.ceil(length / cfg.footSpacing - 1e-9) + 1);
            });
        });
        m.kwp = m.panels * cfg.panelWp / 1000;
        return m;
    }

    const core = { fitCount, roofGrid, layoutRoofs, panelRuns, materials };
    if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }
    root.RoofLayout = core;

    // ===================== UI =====================
    const STORE_KEY = 'solarLoadReaderRoofLayout';
    const DIRECTIONS = ['เหนือ', 'ตะวันออกเฉียงเหนือ', 'ตะวันออก', 'ตะวันออกเฉียงใต้', 'ใต้', 'ตะวันตกเฉียงใต้', 'ตะวันตก', 'ตะวันตกเฉียงเหนือ'];
    // input id -> [config key, default, minimum]
    const FIELDS = {
        roofPanelWp: ['panelWp', 625, 1],
        roofPanelWidth: ['panelWidth', 1134, 100],
        roofPanelLength: ['panelLength', 2380, 100],
        roofGap: ['gap', 20, 0],
        roofMargin: ['margin', 200, 0],
        roofSupports: ['supports', 3, 1],
        roofShortRail: ['shortRail', 200, 1],
        roofRailStock: ['railStock', 4200, 100],
        roofFootSpacing: ['footSpacing', 1200, 100],
        roofRailOverhang: ['railOverhang', 100, 0],
        roofTarget: ['target', 0, 0]
    };
    const WHOLE = ['supports', 'target'];

    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"']/g, ch => '&#' + ch.charCodeAt(0) + ';');
    const fmt = (v, d = 0) => v.toLocaleString('en-US', { maximumFractionDigits: d });
    const newRoof = n => ({ name: 'หลังคา ' + n, width: 20, height: 10, orientation: 'portrait', direction: 'ใต้', blocked: [] });

    let roofs = [newRoof(1)];
    let lastRows = [];

    function readConfig() {
        const cfg = { railType: $('roofRailType').value };
        Object.entries(FIELDS).forEach(([id, [key, def, min]]) => {
            const v = parseFloat($(id).value);
            cfg[key] = Number.isFinite(v) && v >= min ? v : def;
            if (WHOLE.includes(key)) cfg[key] = Math.round(cfg[key]);
        });
        return cfg;
    }

    function save(cfg) {
        try { localStorage.setItem(STORE_KEY, JSON.stringify({ cfg, roofs })); } catch (e) { /* storage blocked */ }
    }

    function restore() {
        try {
            const s = JSON.parse(localStorage.getItem(STORE_KEY));
            if (!s || !Array.isArray(s.roofs) || !s.roofs.length) return;
            roofs = s.roofs.map((r, i) => Object.assign(newRoof(i + 1), r));
            Object.entries(FIELDS).forEach(([id, [key]]) => { if (Number.isFinite(s.cfg[key])) $(id).value = s.cfg[key]; });
            if (s.cfg.railType) $('roofRailType').value = s.cfg.railType;
        } catch (e) { /* unreadable state: keep the defaults */ }
    }

    function renderRoofInputs() {
        $('roofList').innerHTML = roofs.map((r, i) => `
            <div class="roof-item" data-roof="${i}">
                <div class="roof-item-head">
                    <input type="text" data-field="name" value="${esc(r.name)}" aria-label="ชื่อหลังคา">
                    ${roofs.length > 1 ? '<button type="button" class="btn-sm btn-danger-outline" data-action="remove">ลบ</button>' : ''}
                </div>
                <div class="roof-fields">
                    <label>กว้าง (ม.)<input type="number" data-field="width" value="${esc(r.width)}" min="0" step="0.5"></label>
                    <label>ยาวตามลาด (ม.)<input type="number" data-field="height" value="${esc(r.height)}" min="0" step="0.5"></label>
                    <label>วางแผง<select data-field="orientation">
                        <option value="portrait"${r.orientation === 'portrait' ? ' selected' : ''}>แนวตั้ง</option>
                        <option value="landscape"${r.orientation === 'landscape' ? ' selected' : ''}>แนวนอน</option>
                    </select></label>
                    <label>หันไปทิศ<select data-field="direction">
                        ${DIRECTIONS.map(d => `<option${d === r.direction ? ' selected' : ''}>${d}</option>`).join('')}
                    </select></label>
                </div>
            </div>`).join('');
    }

    function clampMarks(layout, cfg) {
        const { grid } = layout;
        const pitch = cfg.panelWidth + cfg.gap;
        const size = Math.min(grid.w, grid.h) * 0.07;
        let out = '';
        panelRuns(layout).forEach(run => {
            const lineStart = grid.landscape
                ? grid.x0 + run.line * (grid.w + cfg.gap)
                : grid.y0 + run.line * (grid.h + cfg.gap);
            const runStart = (grid.landscape ? grid.y0 : grid.x0) + run.start * pitch;
            for (let e = 0; e <= run.n; e++) {
                const end = e === 0 || e === run.n;
                const along = runStart + e * pitch - (e === 0 ? 0 : e === run.n ? cfg.gap : cfg.gap / 2);
                for (let s = 0; s < cfg.supports; s++) {
                    const across = lineStart + cfg.panelLength * (s + 0.5) / cfg.supports;
                    const [x, y] = grid.landscape ? [across, along] : [along, across];
                    out += `<circle class="${end ? 'roof-clamp-end' : 'roof-clamp-mid'}" cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${size.toFixed(0)}"/>`;
                }
            }
        });
        return out;
    }

    function roofSvg(layout, index, cfg) {
        const { grid, slots } = layout;
        const pad = Math.max(grid.W, grid.H) * 0.01;
        const font = Math.min(grid.w, grid.h) * 0.36;
        const cells = slots.map(s => {
            const x = grid.x0 + s.c * (grid.w + cfg.gap), y = grid.y0 + s.r * (grid.h + cfg.gap);
            const text = s.state === 'panel' ? s.number : s.state === 'blocked' ? '×' : '';
            return `<g class="roof-slot is-${s.state}" data-slot="${s.key}"><rect x="${x}" y="${y}" width="${grid.w}" height="${grid.h}"/>` +
                (text ? `<text x="${x + grid.w / 2}" y="${y + grid.h / 2}" font-size="${font}">${text}</text>` : '') + '</g>';
        }).join('');
        const m = cfg.margin;
        const inner = grid.W > 2 * m && grid.H > 2 * m
            ? `<rect class="roof-margin" x="${m}" y="${m}" width="${grid.W - 2 * m}" height="${grid.H - 2 * m}"/>` : '';
        return `<svg class="roof-svg" data-roof="${index}" viewBox="${-pad} ${-pad} ${grid.W + 2 * pad} ${grid.H + 2 * pad}" role="img" aria-label="${esc(layout.roof.name)}: ${layout.count} แผง">
            <rect class="roof-outline" width="${grid.W}" height="${grid.H}"/>${inner}${cells}${$('roofShowClamps').checked ? clampMarks(layout, cfg) : ''}</svg>`;
    }

    function roofCard(layout, index, cfg) {
        const { grid, roof } = layout;
        let body;
        if (!grid.valid) body = '<div class="status-box is-warn">กรอกความกว้างและความยาวหลังคาให้มากกว่า 0</div>';
        else if (grid.tooMany) body = `<div class="status-box is-warn">หลังคานี้วางได้เกิน ${fmt(MAX_SLOTS)} แผง ตรวจขนาดที่กรอก หรือแบ่งเป็นหลายผืน</div>`;
        else if (!grid.cols || !grid.rows) body = '<div class="status-box is-warn">พื้นที่ไม่พอสำหรับแผงแม้แต่แผ่นเดียว ลองเปลี่ยนแนววางหรือลดระยะขอบ</div>';
        else body = roofSvg(layout, index, cfg);
        return `<section class="chart-card roof-card">
            <div class="roof-card-head"><b>${esc(roof.name)}</b>
            <span>${fmt(roof.width, 2)} × ${fmt(roof.height, 2)} ม. · ทิศ${esc(roof.direction)} · ${fmt(layout.count)} แผง · ${fmt(layout.count * cfg.panelWp / 1000, 2)} kWp</span></div>
            ${body}</section>`;
    }

    // [item, spec, quantity, unit]
    function materialRows(layouts, m, cfg) {
        const inputNumber = id => parseFloat($(id).value) || 0;
        const hybrid = $('inverterType').value !== 'on_grid';
        const rows = [['แผงโซลาร์', `${cfg.panelWp} Wp · ${cfg.panelWidth} × ${cfg.panelLength} มม.`, m.panels, 'แผง']];
        rows.push(['แคลมป์ริม (End clamp)', `${cfg.supports} จุดต่อด้านยาวของแผง`, m.endClamps, 'ตัว']);
        rows.push(['แคลมป์กลาง (Mid clamp)', `ช่องว่างระหว่างแผง ${cfg.gap} มม.`, m.midClamps, 'ตัว']);
        if (cfg.railType === 'short') {
            rows.push(['รางสั้น', `${cfg.shortRail} มม. · 1 ท่อนต่อแคลมป์`, m.shortRails, 'ท่อน']);
        } else {
            rows.push(['รางยาว', `${cfg.railStock} มม./เส้น · ใช้จริง ${fmt(m.railMetres, 1)} ม.`, m.railBars, 'เส้น']);
            rows.push(['ตัวต่อราง (Splice)', '', m.splices, 'ตัว']);
            rows.push(['ขายึดราง (L-foot)', `ห่างกันไม่เกิน ${cfg.footSpacing} มม.`, m.feet, 'ตัว']);
        }
        rows.push([hybrid ? 'อินเวอร์เตอร์ Hybrid' : 'อินเวอร์เตอร์ On-grid', 'กำลังรวม ตามหน้า Input Data', inputNumber('invInput'), 'kW']);
        if (hybrid && inputNumber('batCapInput') > 0) {
            rows.push(['แบตเตอรี่', 'ความจุรวม ตามหน้า Input Data', inputNumber('batCapInput'), 'kWh']);
        }
        return rows;
    }

    function downloadMaterials(rows) {
        const ws = XLSX.utils.aoa_to_sheet([['รายการ', 'รายละเอียด', 'จำนวน', 'หน่วย']].concat(rows));
        ws['!cols'] = [{ wch: 28 }, { wch: 40 }, { wch: 12 }, { wch: 8 }];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'รายการวัสดุ');
        XLSX.writeFile(wb, 'Solar_Materials_' + new Date().toISOString().slice(0, 10) + '.xlsx');
    }

    // The 3D tab lays out the same panels and counts materials the same way
    Object.assign(core, { readConfig, materialRows, downloadMaterials });

    function render() {
        const cfg = readConfig();
        const layouts = layoutRoofs(roofs, cfg, cfg.target);
        const m = materials(layouts, cfg);
        const shortRail = cfg.railType === 'short';
        document.querySelectorAll('#tab-roof [data-rail]').forEach(el => {
            el.style.display = (el.dataset.rail === 'short') === shortRail ? '' : 'none';
        });

        const systemKwp = parseFloat($('kwpInput').value) || 0;
        const roofArea = layouts.reduce((a, l) => a + (l.grid.valid ? l.grid.W * l.grid.H / 1e6 : 0), 0);
        const panelArea = m.panels * cfg.panelWidth * cfg.panelLength / 1e6;
        $('roofMetrics').innerHTML = [
            ['จำนวนแผง', fmt(m.panels) + ' แผง'],
            ['กำลังติดตั้งบนหลังคา', fmt(m.kwp, 2) + ' kWp'],
            ['System Size ในหน้า Input', fmt(systemKwp, 2) + ' kWp'],
            ['พื้นที่แผง / หลังคา', `${fmt(panelArea)} / ${fmt(roofArea)} ม²`]
        ].map(([t, v]) => `<div class="metric-card"><div class="metric-title">${t}</div><div class="metric-value">${v}</div></div>`).join('');

        const short = cfg.target > 0 ? cfg.target - m.panels : 0;
        $('roofStatus').style.display = short > 0 ? '' : 'none';
        $('roofStatus').textContent = short > 0 ? `หลังคาวางได้ ${fmt(m.panels)} แผง ยังขาดอีก ${fmt(short)} แผงจากที่ต้องการ` : '';

        $('roofDrawings').innerHTML = layouts.map((l, i) => roofCard(l, i, cfg)).join('');
        lastRows = materialRows(layouts, m, cfg);
        $('roofBom').innerHTML = lastRows.map(([a, b, q, u]) =>
            `<tr><td>${a}</td><td>${b}</td><td>${fmt(q, 2)}</td><td>${u}</td></tr>`).join('');
        $('roofUseKwp').disabled = m.panels === 0;
        $('roofUseKwp').dataset.kwp = m.kwp;
        save(cfg);
    }

    function init() {
        restore();
        renderRoofInputs();

        // A grid change moves every position, so positions crossed out before no longer apply.
        const regrid = ['roofPanelWidth', 'roofPanelLength', 'roofGap', 'roofMargin'];
        $('tab-roof').addEventListener('change', e => {
            const field = e.target.dataset.field;
            if (field) {
                const roof = roofs[+e.target.closest('[data-roof]').dataset.roof];
                roof[field] = e.target.type === 'number' ? Math.max(0, parseFloat(e.target.value) || 0) : e.target.value;
                if (['width', 'height', 'orientation'].includes(field)) roof.blocked = [];
            }
            if (regrid.includes(e.target.id)) roofs.forEach(r => { r.blocked = []; });
            render();
        });
        $('roofList').addEventListener('click', e => {
            if (!e.target.closest('[data-action="remove"]')) return;
            roofs.splice(+e.target.closest('[data-roof]').dataset.roof, 1);
            renderRoofInputs();
            render();
        });
        $('roofAdd').addEventListener('click', () => {
            roofs.push(newRoof(roofs.length + 1));
            renderRoofInputs();
            render();
        });
        $('roofDrawings').addEventListener('click', e => {
            const slot = e.target.closest('[data-slot]');
            if (!slot) return;
            const roof = roofs[+slot.closest('[data-roof]').dataset.roof];
            const key = slot.dataset.slot;
            roof.blocked = roof.blocked.includes(key) ? roof.blocked.filter(k => k !== key) : roof.blocked.concat(key);
            render();
        });
        $('roofUseKwp').addEventListener('click', e => {
            $('kwpInput').value = +(+e.currentTarget.dataset.kwp).toFixed(3);
            render();
            $('roofUseNote').textContent = 'ใส่ค่าในหน้า Input Data แล้ว กด Run เพื่อคำนวณใหม่';
        });
        $('roofExcel').addEventListener('click', () => downloadMaterials(lastRows));
        // Other pages' printouts leave this tab out; this button prints only this tab.
        $('roofPrint').addEventListener('click', () => {
            document.body.classList.add('print-roof');
            window.print();
        });
        window.addEventListener('afterprint', () => document.body.classList.remove('print-roof'));
        // System size, inverter and battery may have changed on the Input tab meanwhile.
        $('roofTabBtn').addEventListener('click', render);
        render();
    }

    init();
})(typeof window !== 'undefined' ? window : globalThis);
