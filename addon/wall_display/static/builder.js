'use strict';
const $ = (id) => document.getElementById(id);
const canvas = $('canvas'), overlay = $('overlay'), stage = $('stage'), ctx = canvas.getContext('2d');
const SIZES = { '1080x1920': 'Portrait (1080 x 1920)', '1920x1080': 'Landscape (1920 x 1080)', '800x480': 'Small landscape (800 x 480)' };

let server = { displays: {}, units: [], pending: [] };
let choices = { entities: [], folders: [], fonts: [] };
let families = ['Sans'];
let id = null, display = null, saved = '';       // display being edited; saved = its JSON on the server
let selected = -1, data = {}, past = [], future = [], lastKey = null;

function h(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k !== null));
  return e;
}
const json = JSON.stringify;
const dirty = () => display && json(display) !== saved;

async function api(path, method = 'GET', body) {
  let r;
  try {
    r = await fetch('api/' + path, { method, body: body === undefined ? undefined : json(body), headers: body === undefined ? {} : { 'Content-Type': 'application/json' } });
  } catch { throw new Error('Wall Display is not responding. Check that the add-on is running.'); }
  if (!r.ok) throw new Error((await r.text()).slice(0, 200) || 'That did not work.');
  return r.json();
}
function status(text, warn = false) { $('status').textContent = text; $('status').classList.toggle('warn', warn); }
const attempt = (fn) => async (...a) => { try { await fn(...a); } catch (e) { status(e.message, true); } };

// Own dialog instead of prompt() and confirm(), which some app web views block.
// Resolves to the typed text (or true) when accepted, otherwise null.
function ask(text, { value, ok = 'OK', danger = false } = {}) {
  return new Promise((done) => {
    const d = $('dialog'), input = value === undefined ? null : h('input', { value, maxLength: 60, required: true, style: 'width:100%' });
    const form = h('form', { method: 'dialog' }, h('p', { textContent: text }), input, h('div', { className: 'buttons' },
      h('button', { textContent: ok, value: 'ok', className: danger ? 'danger' : 'primary' }),
      h('button', { textContent: 'Cancel', type: 'button', onclick: () => d.close('') })));
    d.returnValue = '';
    d.replaceChildren(form);
    d.onclose = () => { d.onclose = null; done(d.returnValue === 'ok' ? (input ? input.value.trim() || null : true) : null); };
    d.showModal();
    if (input) input.select();
  });
}

// ---- Drawing: carries out render.js commands on the canvas
const fontOf = (c, size) => `${c.weight} ${size}px ${c.font && c.font !== 'Sans' ? `"${c.font}", ` : ''}Roboto, "Segoe UI", sans-serif`;
const host = {
  measure(text, font, size, weight) { ctx.font = fontOf({ font, weight }, 100); return ctx.measureText(text).width * size / 100; },
  cap(font, size, weight) { ctx.font = fontOf({ font, weight }, 100); return ctx.measureText('H').actualBoundingBoxAscent * size / 100; },
};
const images = new Map();
function image(name) {
  if (!images.has(name)) {
    if (images.size > 12) images.delete(images.keys().next().value);
    const img = new Image();
    img.onload = draw;
    img.src = 'photo/' + name.split('/').map(encodeURIComponent).join('/');
    images.set(name, img);
  }
  return images.get(name);
}
function photo(c, img, alpha) {
  if (!img.complete || !img.naturalWidth) return;
  const s = Math[c.fit === 'fit' ? 'min' : 'max'](c.w / img.naturalWidth, c.h / img.naturalHeight);
  const w = img.naturalWidth * s, ht = img.naturalHeight * s;
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, c.x + (c.w - w) / 2, c.y + (c.h - ht) / 2, w, ht);
}
const cameras = new Map();
function cameraPicture(c) {
  let cam = cameras.get(c.entity);
  if (!cam) cameras.set(c.entity, cam = { asked: 0, at: 0, img: null, busy: false });
  if (!cam.busy && Date.now() - cam.asked >= c.interval * 1000) {
    const img = new Image();
    cam.busy = true; cam.asked = Date.now();
    img.onload = () => { cam.busy = false; cam.img = img; cam.at = Date.now(); draw(); };
    img.onerror = () => { cam.busy = false; };
    img.src = `camera/${encodeURIComponent(c.entity)}?t=${cam.asked}`;
  }
  return Date.now() - cam.at < Math.max(30, c.interval * 3) * 1000 ? cam.img : null;
}
function draw() {
  if (!display) return;
  display.widgets.forEach((w, i) => { if (follows(w) && overlay.children[i]) place(overlay.children[i], w); });
  const now = Date.now(), k = Math.min(2, (stage.clientWidth * devicePixelRatio) / display.width) || 1;
  const w = Math.round(display.width * k), ht = Math.round(display.height * k);
  if (canvas.width !== w || canvas.height !== ht) { canvas.width = w; canvas.height = ht; }
  ctx.setTransform(k, 0, 0, k, 0, 0);
  for (const c of WD.render(display, data, now, host)) {
    if (c.op === 'clip') { ctx.save(); ctx.beginPath(); ctx.rect(c.x, c.y, c.w, c.h); ctx.clip(); continue; }
    if (c.op === 'unclip') { ctx.restore(); continue; }
    ctx.globalAlpha = c.alpha ?? 1;
    if (c.op === 'rect') {
      ctx.fillStyle = c.fill; ctx.beginPath();
      ctx.roundRect(c.x, c.y, c.w, c.h, Math.min(c.r, c.w / 2, c.h / 2)); ctx.fill();
    } else if (c.op === 'text') {
      ctx.fillStyle = c.color; ctx.font = fontOf(c, c.size); ctx.textAlign = c.align; ctx.fillText(c.text, c.x, c.y);
    } else if (c.op === 'path') {
      ctx.save(); ctx.translate(c.x, c.y); ctx.scale(c.s, c.s); ctx.beginPath();
      for (const [op, ...v] of c.d) {
        if (op === 'M') ctx.moveTo(...v); else if (op === 'L') ctx.lineTo(...v);
        else if (op === 'C') ctx.bezierCurveTo(...v); else if (op === 'Z') ctx.closePath();
        else ctx.arc(v[0], v[1], v[2], v[3] * Math.PI / 180, v[4] * Math.PI / 180, v[4] < v[3]);
      }
      if (c.fill) { ctx.fillStyle = c.color; ctx.fill(); }
      else { ctx.strokeStyle = c.color; ctx.lineWidth = c.lw; ctx.lineCap = ctx.lineJoin = 'round'; ctx.stroke(); }
      ctx.restore();
    } else if (c.op === 'photo') {
      ctx.fillStyle = '#000'; ctx.fillRect(c.x, c.y, c.w, c.h);
      if (c.alpha < 1) photo(c, image(c.prev), 1);
      photo(c, image(c.name), c.alpha);
    } else if (c.op === 'camera') {
      const img = cameraPicture(c);
      if (img) { ctx.fillStyle = '#000'; ctx.fillRect(c.x, c.y, c.w, c.h); photo(c, img, 1); }
    }
    ctx.globalAlpha = 1;
  }
}
(function loop() { draw(); setTimeout(loop, display ? WD.wait(display, Date.now()) : 500); })();

let dataTimer;
function refreshData() {
  clearTimeout(dataTimer);
  dataTimer = setTimeout(attempt(async () => {
    if (!display) return;
    const mine = display;
    const d = await api('data', 'POST', mine);
    if (mine === display) { data = d; draw(); if (follows(display.widgets[selected] || {}) && !$('right').contains(document.activeElement)) settings(); }
  }), 250);
}

// ---- Editing. Call change() after altering display; edits with the same key undo together.
let before = '';
function change(key = null, rebuild = true) {
  const now = json(display);
  if (now === before) return;
  if (!key || key !== lastKey) past.push(before);
  if (past.length > 200) past.shift();
  lastKey = key; future = []; before = now;
  refresh(rebuild);
  refreshData();
}
function refresh(rebuild = true) { boxes(); buttons(); draw(); if (rebuild) settings(); }
function buttons() {
  $('undo').disabled = !past.length; $('redo').disabled = !future.length; $('save').disabled = !dirty();
  if (dirty()) status('Not saved'); else if ($('status').textContent === 'Not saved') status('');
}
function step(from, to) {
  if (!from.length) return;
  to.push(before);
  before = from.pop(); display = JSON.parse(before); lastKey = null;
  if (selected >= display.widgets.length) selected = -1;
  layout(); refresh(); refreshData();
}
const undo = () => step(past, future), redo = () => step(future, past);

function open(newId, d) {
  id = newId; display = d ? JSON.parse(json(d)) : null;
  before = json(display); past = []; future = []; lastKey = null; selected = -1; data = {};
  $('empty').hidden = !!display; stage.hidden = !display;
  picker(); layout(); refresh(); refreshData();
}
function picker() {
  const known = { ...server.displays };
  if (display) known[id] = display;
  $('pick').replaceChildren(...Object.entries(known).map(([k, d]) => h('option', { value: k, textContent: d.name, selected: k === id })));
  $('pick').disabled = !Object.keys(known).length;
}
async function okToLeave() { return !dirty() || !!(await ask(`Discard unsaved changes to "${display.name}"?`, { ok: 'Discard', danger: true })); }

function layout() {
  if (!display) return;
  const box = $('work'), s = Math.min((box.clientWidth - 32) / display.width, (box.clientHeight - 32) / display.height);
  stage.style.width = display.width * s + 'px'; stage.style.height = display.height * s + 'px';
  drawGrid();
  boxes(); draw();
}
new ResizeObserver(layout).observe($('work'));

// ---- Boxes over the canvas: select, move, resize, snap
const scale = () => stage.clientWidth / display.width;
// A calendar's real top and height depend on its events; other pieces are where they were put.
const follows = (w) => w.type === 'calendar' && w.resize !== 'fixed';
const real = (w) => (follows(w) ? WD.bounds(w, display, data, Date.now(), host) : w);
function place(el, piece) {
  const s = scale(), w = real(piece);
  Object.assign(el.style, { left: w.x * s + 'px', top: w.y * s + 'px', width: w.w * s + 'px', height: w.h * s + 'px' });
}
// Pieces picked together with Ctrl or Shift. They count only while the selected piece is one of them.
let group = [];
function chosen() {
  const w = display.widgets[selected], all = group.filter((x) => display.widgets.includes(x));
  return !w ? [] : all.length > 1 && all.includes(w) ? all : [w];
}
function boxes() {
  if (!display) return overlay.replaceChildren();
  const picked = chosen();
  overlay.replaceChildren(...display.widgets.map((w, i) => {
    const el = h('div', { className: 'item' + (picked.includes(w) ? picked.length > 1 ? ' on many' : ' on' : ''), title: WD.TYPES[w.type]?.name || w.type });
    if (follows(w)) el.classList.add('auto');
    for (const [dx, dy, cur] of [[0, 0, 'nwse'], [1, 0, 'nesw'], [0, 1, 'nesw'], [1, 1, 'nwse'], [.5, 0, 'ns'], [.5, 1, 'ns'], [0, .5, 'ew'], [1, .5, 'ew']]) {
      const k = h('i'); k.dataset.dx = dx; k.dataset.dy = dy;
      Object.assign(k.style, { left: `calc(${dx * 100}% - 6px)`, top: `calc(${dy * 100}% - 6px)`, cursor: cur + '-resize' });
      el.append(k);
    }
    el.dataset.i = i;
    place(el, w);
    return el;
  }));
  if (picked.length === 1 && follows(picked[0])) overlay.append(stopHandle(picked[0]));
}
// The line where a calendar stops growing. Drag it to set how far it may go.
function stopHandle(w) {
  const at = () => WD.stopLine(w, display) ?? (w.resize === 'up' ? 0 : display.height);
  const el = h('div', { className: 'stop', title: 'Drag to set where the calendar stops growing' }, h('b', { textContent: 'Stops here' }));
  const put = () => { el.style.top = at() / display.height * 100 + '%'; };
  put();
  el.onpointerdown = (e) => {
    if (e.button) return;
    e.preventDefault(); e.stopPropagation();
    const s = scale(), start = at(), i = display.widgets.indexOf(w), box = real(w), lines = snapLines([i]).ys;
    const move = (m) => {
      const y = start + (m.clientY - e.clientY) / s, hit = m.altKey ? null : snap([y], lines, 9 / s);
      let v = Math.round(Math.max(0, Math.min(display.height, y + (hit ? hit.by : 0))));
      v = w.resize === 'up' ? Math.min(v, Math.round(box.y + box.h) - 40) : Math.max(v, Math.round(box.y) + 40); // stay on the side it grows to
      if (v <= 0 || v >= display.height) w.stop = 'edge';
      else if (v === display.height / 2) w.stop = 'middle';
      else { w.stop = 'line'; w.stopAt = v; }
      put(); place(overlay.children[i], w); guides(null, hit); draw();
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      guides(null, null); change();
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  };
  return el;
}
const tools = { snap: true, grid: 0 };
try { Object.assign(tools, JSON.parse(localStorage.getItem('wall-display-tools'))); } catch { /* start with the defaults */ }
$('snap').checked = tools.snap; $('grid').value = tools.grid;
$('snap').onchange = $('grid').onchange = () => {
  tools.snap = $('snap').checked; tools.grid = +$('grid').value;
  try { localStorage.setItem('wall-display-tools', json(tools)); } catch { /* not remembered, still works */ }
  drawGrid();
};
function drawGrid() {
  const step = display && tools.grid * scale();
  overlay.style.backgroundImage = step ? 'linear-gradient(to right, #ffffff30 1px, transparent 1px), linear-gradient(to bottom, #ffffff30 1px, transparent 1px)' : '';
  overlay.style.backgroundSize = step ? `${step}px ${step}px` : '';
}
// How far to shift so one of these points lands on a line or, failing that, the first on the grid.
function snap(points, lines, reach) {
  const hit = tools.snap ? nearest(points.length === 3 ? [points[1], points[0], points[2]] : points, lines, reach) // middle first: it wins a tie
    : null;
  if (hit || !tools.grid) return hit;
  return { by: Math.round(points[0] / tools.grid) * tools.grid - points[0], at: null };
}
function snapLines(skip) {
  const xs = [0, display.width / 2, display.width], ys = [0, display.height / 2, display.height];
  display.widgets.map(real).forEach((w, i) => { if (!skip.includes(i)) { xs.push(w.x, w.x + w.w / 2, w.x + w.w); ys.push(w.y, w.y + w.h / 2, w.y + w.h); } });
  return { xs, ys };
}
function nearest(points, targets, reach) {
  let best = null;
  for (const p of points) for (const t of targets) if (Math.abs(t - p) <= reach && (!best || Math.abs(t - p) < Math.abs(best.by))) best = { by: t - p, at: t };
  return best;
}
function guides(x, y) {
  overlay.querySelectorAll('.guide').forEach((g) => g.remove());
  const s = scale();
  for (const [hit, v] of [[x, true], [y, false]]) if (hit && hit.at !== null) {
    const g = h('div', { className: 'guide' + (hit.at === (v ? display.width : display.height) / 2 ? ' center' : '') });
    Object.assign(g.style, v ? { left: hit.at * s + 'px', top: 0, bottom: 0, width: '2px', marginLeft: '-1px' } : { top: hit.at * s + 'px', left: 0, right: 0, height: '2px', marginTop: '-1px' });
    overlay.append(g);
  }
}
overlay.addEventListener('pointerdown', (e) => {
  if (e.button) return;
  const el = e.target.closest('.item'), i = el ? +el.dataset.i : -1;
  if (document.activeElement !== document.body) document.activeElement.blur();
  if (i >= 0 && (e.ctrlKey || e.metaKey || e.shiftKey)) { // add to the pieces picked, or take out
    e.preventDefault();
    const hit = display.widgets[i], now = chosen();
    group = now.includes(hit) ? now.filter((x) => x !== hit) : [...now, hit];
    selected = display.widgets.indexOf(group[group.length - 1]);
    boxes(); settings();
    return;
  }
  const together = i >= 0 && chosen().length > 1 && chosen().includes(display.widgets[i]);
  if (!together) group = [];
  if (i !== selected) { selected = i; boxes(); settings(); }
  if (i < 0) return;
  e.preventDefault();
  const w = display.widgets[i], o = { ...w, ...real(w) }, node = overlay.children[i], grip = e.target.tagName === 'I' ? e.target.dataset : null;
  const s = scale(), others = chosen().filter((x) => x !== w).map((x) => ({ x, o: { ...x, ...real(x) }, node: overlay.children[display.widgets.indexOf(x)] }));
  const lines = snapLines(chosen().map((x) => display.widgets.indexOf(x))), reach = 9 / s;
  let moved = false;
  const move = (m) => {
    const mx = (m.clientX - e.clientX) / s, my = (m.clientY - e.clientY) / s, free = m.altKey;
    let gx = null, gy = null;
    moved = true;
    w.y = o.y; w.h = o.h;
    if (!grip) {
      const x = o.x + mx, y = o.y + my;
      if (!free) { gx = snap([x, x + o.w / 2, x + o.w], lines.xs, reach); gy = snap([y, y + o.h / 2, y + o.h], lines.ys, reach); }
      w.x = x + (gx ? gx.by : 0); w.y = y + (gy ? gy.by : 0);
    } else {
      let l = o.x, t = o.y, r = o.x + o.w, b = o.y + o.h;
      const side = (v, by, axis) => { const hit = free ? null : snap([v + by], axis, reach); return [v + by + (hit ? hit.by : 0), hit]; };
      if (grip.dx === '0') { [l, gx] = side(l, mx, lines.xs); l = Math.min(l, r - 4); }
      if (grip.dx === '1') { [r, gx] = side(r, mx, lines.xs); r = Math.max(r, l + 4); }
      if (grip.dy === '0') { [t, gy] = side(t, my, lines.ys); t = Math.min(t, b - 4); }
      if (grip.dy === '1') { [b, gy] = side(b, my, lines.ys); b = Math.max(b, t + 4); }
      Object.assign(w, { x: l, y: t, w: r - l, h: b - t });
    }
    keepReachable(w);
    for (const t of others) {
      Object.assign(t.x, { x: t.o.x + w.x - o.x, y: t.o.y + w.y - o.y, h: t.o.h });
      keepReachable(t.x); place(t.node, t.x);
    }
    place(node, w); guides(gx, gy); draw();
  };
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    guides(null, null);
    if (!moved && together) { group = []; boxes(); settings(); return; } // a plain click picks just this one
    for (const t of [w, ...others.map((x) => x.x)]) for (const k of 'xywh') t[k] = Math.round(t[k]);
    change();
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
});
function keepReachable(w) { // never let a piece leave the screen completely
  w.x = Math.max(20 - w.w, Math.min(display.width - 20, w.x));
  w.y = Math.max(4 - w.h, Math.min(display.height - 4, w.y));
}

// ---- Adding pieces
function add(type, cx, cy) {
  const w = WD.create(type), t = WD.TYPES[type];
  const wide = Math.round(t.w * display.width), tall = Math.round(t.h * Math.max(display.height, display.width));
  Object.assign(w, { w: wide, h: Math.max(4, Math.min(tall, display.height)) });
  w.x = Math.round(Math.max(0, Math.min(display.width - w.w, cx - w.w / 2)));
  w.y = Math.round(Math.max(0, Math.min(display.height - w.h, cy - w.h / 2)));
  const lines = snapLines([]), reach = 9 / scale();
  const sx = snap([w.x, w.x + w.w / 2, w.x + w.w], lines.xs, reach), sy = snap([w.y, w.y + w.h / 2, w.y + w.h], lines.ys, reach);
  w.x = Math.round(w.x + (sx ? sx.by : 0)); w.y = Math.round(w.y + (sy ? sy.by : 0));
  // Start with the obvious entity, when there is just one candidate of that kind.
  for (const p of t.props) if (p.domain) {
    const found = choices.entities.filter((e) => e.id.startsWith(p.domain + '.'));
    if (p.type === 'entity' && found.length === 1) w[p.key] = found[0].id;
  }
  // Follow the look of the last piece that has these settings.
  for (const key of ['color', 'font', 'weight']) {
    const prev = type !== 'box' && [...display.widgets].reverse().find((o) => key in o && o.type !== 'box');
    if (prev && key in w) w[key] = prev[key];
  }
  if (type === 'photos') display.widgets.unshift(w); else display.widgets.push(w); // photos go behind
  selected = display.widgets.indexOf(w);
  change();
}
$('palette').append(...Object.entries(WD.TYPES).map(([type, t]) => {
  const b = h('button', { textContent: t.name });
  b.addEventListener('pointerdown', (e) => {
    if (!display || e.button) return;
    let ghost = null;
    const move = (m) => {
      if (!ghost && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 5) document.body.append(ghost = h('div', { className: 'ghost', textContent: t.name }));
      if (ghost) Object.assign(ghost.style, { left: m.clientX + 'px', top: m.clientY + 'px' });
    };
    const end = (m) => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
      if (!ghost) return; // a plain click is handled below
      ghost.remove();
      b.dataset.dragged = '1'; setTimeout(() => delete b.dataset.dragged);
      const r = stage.getBoundingClientRect();
      if (m.type === 'pointerup' && m.clientX >= r.left && m.clientX <= r.right && m.clientY >= r.top && m.clientY <= r.bottom) add(type, (m.clientX - r.left) / scale(), (m.clientY - r.top) / scale());
    };
    addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  });
  b.addEventListener('click', () => { if (display && !b.dataset.dragged) add(type, display.width / 2, display.height / 2); });
  return b;
}));

// ---- Settings panel
function row(label, input) { return h('label', { className: 'row' }, h('span', { textContent: label }), input); }
const TRANSITIONS = [['fade', 'Fade'], ['black', 'Fade through black'], ['left', 'Slide in from the right'], ['up', 'Slide in from below'], ['none', 'Change at once']];
function select(options, value, onchange) {
  if (!options.some(([v]) => v === value)) options = [[value, value ? `${value} (missing)` : 'Choose...'], ...options];
  const s = h('select', {}, ...options.map(([v, t]) => h('option', { value: v, textContent: t })));
  s.value = value; s.onchange = () => onchange(s.value);
  return s;
}
function entityOptions(domain) {
  return choices.entities.filter((e) => !domain || e.id.startsWith(domain + '.')).map((e) => [e.id, `${e.name} (${e.id})`]);
}
function entityInput(domain, value, onchange) { // short lists as a menu, long ones as a searchable box
  const options = entityOptions(domain);
  if (domain) return select(options, value, onchange);
  let list = $('all-entities');
  if (!list) document.body.append(list = h('datalist', { id: 'all-entities' }));
  if (list.children.length !== options.length) list.replaceChildren(...options.map(([v, t]) => h('option', { value: v, label: t })));
  const input = h('input', { value, placeholder: 'Type to search' });
  input.setAttribute('list', 'all-entities');
  input.onchange = () => onchange(input.value.trim());
  return input;
}
function field(w, p) {
  const key = selected + p.key, set = (v, rebuild = false) => { w[p.key] = v; change(key, rebuild); };
  const v = w[p.key] ?? p.value;
  if (p.key === 'resize') return row(p.label, select(p.options, v, (x) => {
    Object.assign(w, real(w)); w.y = Math.round(w.y); w.h = Math.round(w.h); // stay where it is now
    set(x, true);
  }));
  if (p.type === 'bool') { const c = h('input', { type: 'checkbox', checked: v }); c.onchange = () => set(c.checked); return h('label', { className: 'check' }, c, p.label); }
  if (p.type === 'select') return row(p.label, select(p.options, String(v), (x) => set(x, p.key === 'stop')));
  if (p.type === 'font') return row(p.label, select(families.map((f) => [f, f === 'Sans' ? 'Standard' : f]), v, set));
  if (p.type === 'folder') return row(p.label, select(choices.folders.map((f) => [f, f || 'media (top folder)']), v, set));
  if (p.type === 'entity') return row(p.label, entityInput(p.domain, v, (x) => set(x, true)));
  if (p.type === 'attribute') return row(p.label, attributeSelect(w.entity, v, set));
  if (p.type === 'entities') return entityList(w, p);
  if (p.type === 'display') return row(p.label, select(Object.values(server.displays).map((d) => [d.name, d.name]), v, set));
  if (p.type === 'rules') return ruleList(w);
  const i = h('input', { type: p.type, value: v });
  if (p.min !== undefined) { i.min = p.min; i.max = p.max; }
  i.oninput = () => {
    if (p.type !== 'number') return set(i.value);
    if (i.value !== '' && i.checkValidity()) set(+i.value);
  };
  return row(p.label, i);
}
function entityList(w, p) {
  const list = w[p.key], done = () => change(null, true);
  // Keep the name with the display, so it still shows when Home Assistant is unreachable.
  const nameOf = (eid) => choices.entities.find((x) => x.id === eid)?.name || '';
  const doorish = ['binary_sensor', 'cover'];
  const options = p.domain ? entityOptions(p.domain) : doorish.flatMap(entityOptions);
  return h('div', {}, h('label', { className: 'row' }, h('span', { textContent: p.label })),
    ...list.map((e, i) => {
      const pick = select(options, e.entity, (v) => { if (p.named && (!e.name || e.name === nameOf(e.entity))) e.name = nameOf(v); e.entity = v; done(); });
      const kids = [pick];
      if (p.colored) { const c = h('input', { type: 'color', value: e.color, title: 'Event color' }); c.oninput = () => { e.color = c.value; change('color' + i, false); }; kids.push(c); }
      kids.push(h('button', { textContent: '↑', title: 'Move up', disabled: !i, onclick: () => { list.splice(i - 1, 0, list.splice(i, 1)[0]); done(); } }));
      kids.push(h('button', { textContent: '✕', title: 'Remove', onclick: () => { list.splice(i, 1); done(); } }));
      const line = h('div', { className: 'entry' }, ...kids);
      if (!p.named) return line;
      const name = h('input', { value: e.name || '', placeholder: 'Name to show', style: 'width:100%;margin-bottom:4px' });
      name.oninput = () => { e.name = name.value; change('name' + i, false); };
      return h('div', { style: 'margin-bottom:10px' }, name, line);
    }),
    h('div', { className: 'buttons' }, h('button', { textContent: 'Add', onclick: () => {
      const free = options.find(([o]) => !list.some((e) => e.entity === o));
      list.push({ entity: free ? free[0] : '', ...(p.named ? { name: nameOf(free && free[0]) } : {}), ...(p.colored ? { color: ['#7CB342', '#1E40FF', '#D8572A', '#8E5BD0', '#2A9D8F'][list.length % 5] } : {}) });
      done();
    } })));
}
function attributeSelect(entity, value, onchange) {
  const e = choices.entities.find((x) => x.id === entity);
  return select([['', 'State'], ...(e ? e.attributes : []).map((a) => [a, a])], value || '', onchange);
}
function ruleList(w) {
  const rules = w.rules || [], key = (i) => 'rule' + selected + '-' + i;
  const done = () => { w.rules = rules; change(null, true); };
  return h('div', {}, h('h2', { textContent: 'Conditions' }), ...rules.map((r, i) => {
    const valued = r.op !== 'missing';
    const value = h('input', { value: r.value ?? '', placeholder: 'Value' });
    value.oninput = () => { r.value = value.value; change(key(i), false); };
    const color = h('input', { type: 'color', value: r.color || '#FF9F43' });
    color.oninput = () => { r.color = color.value; change(key(i), false); };
    const state = choices.entities.find((e) => e.id === r.entity)?.state;
    return h('div', { className: 'card' },
      row('When', entityInput(null, r.entity, (v) => { r.entity = v; r.attribute = ''; done(); })),
      row('Look at', attributeSelect(r.entity, r.attribute, (v) => { r.attribute = v; done(); })),
      row('Is', select([['is', 'equal to'], ['isnot', 'not equal to'], ['above', 'above'], ['below', 'below'], ['missing', 'unavailable or unknown']], r.op, (v) => { r.op = v; done(); })),
      valued ? row(state && !r.attribute ? `Value (when loaded: ${state})` : 'Value', value) : null,
      row('Then', select([['color', 'Change color'], ['hide', 'Hide this piece'], ['show', 'Show it (hide otherwise)']], r.then, (v) => { r.then = v; done(); })),
      r.then === 'color' ? color : null,
      h('div', { className: 'buttons' }, h('button', { textContent: 'Remove condition', onclick: () => { rules.splice(i, 1); done(); } })));
  }), h('div', { className: 'buttons' }, h('button', { textContent: 'Add condition', onclick: () => {
    rules.push({ entity: w.entity || '', attribute: '', op: 'is', value: '', then: 'color', color: '#FF9F43' }); done();
  } })));
}
function settings() {
  const panel = $('right');
  if (!display) return panel.replaceChildren();
  const w = display.widgets[selected];
  if (!w) {
    const name = h('input', { value: display.name, maxLength: 60 });
    name.oninput = () => { display.name = name.value; change('name', false); picker(); };
    const size = `${display.width}x${display.height}`;
    const resize = (width, height) => {
      Object.assign(display, { width, height });
      display.widgets.forEach(keepReachable); change('size', false); layout();
    };
    const sides = h('div', { className: 'pos' }, ...[['width', 'Width'], ['height', 'Height']].map(([k, label]) => {
      const i = h('input', { type: 'number', value: display[k], min: 100, max: 8000, step: 1 });
      i.onchange = () => { if (i.value !== '' && i.checkValidity()) resize(k === 'width' ? +i.value : display.width, k === 'height' ? +i.value : display.height); else i.value = display[k]; };
      return row(label, i);
    }));
    const kind = display.transition || 'fade', time = h('input', { type: 'number', value: display.seconds || 1, min: 0.1, max: 10, step: 0.1, required: true });
    time.oninput = () => { if (time.checkValidity()) { display.seconds = +time.value; change('seconds', false); } };
    const arrive = [row('When the screen changes to this display', select(TRANSITIONS, kind,
      (v) => { display.transition = v; change('transition'); })), kind === 'none' ? null : row('Seconds it takes', time)].filter(Boolean);
    const color = h('input', { type: 'color', value: display.background });
    color.oninput = () => { display.background = color.value; change('bg', false); };
    return panel.replaceChildren(h('h2', { textContent: 'This display' }), row('Name', name),
      row('Screen shape', select(Object.entries({ [size]: 'Custom', ...SIZES }), size, (v) => { resize(...v.split('x').map(Number)); settings(); })), sides, row('Background', color), ...arrive,
      h('div', { className: 'buttons' }, h('button', { textContent: 'Show from a script', onclick: scriptHelp }),
        h('button', { textContent: 'Duplicate', onclick: duplicateDisplay }),
        h('button', { textContent: 'Export', title: 'Save this display as a file', onclick: exportDisplay }),
        h('button', { textContent: 'Delete display', className: 'danger', onclick: attempt(removeDisplay) })),
      h('p', { className: 'hint', textContent: 'Click a piece on the screen to change it. Hold Alt while dragging to turn off snapping.' }));
  }
  const picked = chosen();
  if (picked.length > 1) {
    return panel.replaceChildren(h('h2', { textContent: `${picked.length} pieces selected` }),
      h('p', { className: 'hint', textContent: 'Drag one to move them all. Ctrl-click a piece to add it or take it out.' }),
      ...edgeTool(), ...arrayTool(),
      h('div', { className: 'buttons' }, h('button', { textContent: 'Duplicate', onclick: copyPiece }), h('button', { textContent: 'Delete', className: 'danger', onclick: removePiece })));
  }
  const t = WD.TYPES[w.type], at = real(w), pos = h('div', { className: 'pos' });
  for (const [k, label] of [['x', 'Left'], ['y', 'Top'], ['w', 'Width'], ['h', 'Height']]) {
    const i = h('input', { type: 'number', value: Math.round(at[k]), disabled: follows(w) && (k === 'h' || k === 'y' && w.resize === 'up') });
    if (i.disabled) i.title = 'Follows the events in the calendar';
    i.oninput = () => { if (i.value === '' || (k > 'v' && k < 'x' || k === 'h') && +i.value < 4) return; w[k] = Math.round(+i.value); keepReachable(w); change(selected + k, false); };
    pos.append(row(label, i));
  }
  const order = (to) => { display.widgets.splice(selected, 1); display.widgets.splice(to, 0, w); selected = display.widgets.indexOf(w); change(); };
  panel.replaceChildren(h('h2', { textContent: t ? t.name : w.type }), h('p', { className: 'hint', textContent: 'Align on display' }), alignButtons(w), ...edgeTool(), ...(t ? t.props.filter((p) => !p.when || p.when(w)).map((p) => field(w, p)) : []),
    h('h2', { textContent: 'Position' }), pos, ...arrayTool(),
    h('div', { className: 'buttons' },
      h('button', { textContent: 'To front', onclick: () => order(display.widgets.length) }), h('button', { textContent: 'To back', onclick: () => order(0) }),
      h('button', { textContent: 'Duplicate', onclick: copyPiece }), h('button', { textContent: 'Delete', className: 'danger', onclick: removePiece })));
}
// ---- Put one edge of a piece on a line of the display
const EDGES = { top: ['y', 0, 'Top edge'], middle: ['y', .5, 'Middle (up and down)'], bottom: ['y', 1, 'Bottom edge'],
  left: ['x', 0, 'Left edge'], center: ['x', .5, 'Center (left to right)'], right: ['x', 1, 'Right edge'] };
const LINES = { y: [['0', 'Top of the display'], ['0.5', 'Middle of the display'], ['1', 'Bottom of the display']],
  x: [['0', 'Left of the display'], ['0.5', 'Center of the display'], ['1', 'Right of the display']] };
const edge = { from: 'top', to: '0.5' };
function edgeTool() {
  const [axis, part] = EDGES[edge.from], size = axis === 'y' ? 'h' : 'w';
  const go = () => {
    for (const w of chosen()) {
      Object.assign(w, real(w));
      w[size] = Math.round(w[size]);
      w[axis] = Math.round((axis === 'y' ? display.height : display.width) * edge.to - w[size] * part);
      if (follows(w) && part !== .5 && axis === 'y') w.resize = part ? 'up' : 'down'; // that edge stays put as events change
      w.x = Math.round(w.x); w.y = Math.round(w.y);
      keepReachable(w);
    }
    change();
  };
  return [h('h2', { textContent: 'Snap an edge' }), h('div', { className: 'pos' },
    row('Put its', select(Object.entries(EDGES).map(([k, v]) => [k, v[2]]), edge.from, (v) => { edge.from = v; settings(); })),
    row('On the', select(LINES[axis], edge.to, (v) => { edge.to = v; }))),
  h('div', { className: 'buttons' }, h('button', { textContent: 'Snap', id: 'snap-edge', onclick: go }))];
}

// ---- Array: copies of one piece, or the pieces selected, spread evenly over an area
const AREAS = { all: ['Whole display', 0, 0, 1, 1], top: ['Top half', 0, 0, 1, .5], bottom: ['Bottom half', 0, .5, 1, .5],
  left: ['Left half', 0, 0, .5, 1], right: ['Right half', .5, 0, .5, 1], here: ['Where they are now'] };
const arr = { cols: 3, rows: 1, area: 'all', fill: false, gap: 20 };
function arrayTool() {
  const many = chosen().length > 1;
  const number = (key, label, min, max) => {
    const i = h('input', { type: 'number', value: arr[key], min, max, step: 1, required: true });
    i.oninput = () => { if (i.checkValidity()) arr[key] = +i.value; };
    return row(label, i);
  };
  const fill = h('input', { type: 'checkbox', checked: arr.fill });
  fill.onchange = () => { arr.fill = fill.checked; settings(); };
  return [h('h2', { textContent: 'Array' }),
    h('p', { className: 'hint', textContent: many ? 'Spreads these pieces evenly, row by row.' : 'Makes copies of this piece, spread evenly. Ctrl-click other pieces to spread those instead.' }),
    h('div', { className: 'pos' }, number('cols', 'Across', 1, 50), many ? null : number('rows', 'Down', 1, 50)),
    row('Over the', select(Object.entries(AREAS).map(([k, v]) => [k, v[0]]), arr.area, (v) => { arr.area = v; })),
    h('label', { className: 'check' }, fill, 'Resize them to fill the area'),
    arr.fill ? number('gap', 'Space between', 0, 1000) : null,
    h('div', { className: 'buttons' }, h('button', { textContent: many ? 'Spread evenly' : 'Make array', id: 'make-array', onclick: attempt(makeArray) }))].filter(Boolean);
}
function makeArray() {
  const from = chosen(), many = from.length > 1, now = from.map((w) => ({ ...real(w) }));
  const count = many ? from.length : arr.cols * arr.rows, cols = Math.min(arr.cols, count), rows = Math.ceil(count / cols);
  if (count < 2) throw new Error('Choose at least 2 across or down');
  if (count > 200) throw new Error('That is more than 200 pieces');
  // Read the pieces as they are on the screen: rows from the top, each from the left.
  let order = now.map((r, i) => i).sort((a, b) => now[a].y + now[a].h / 2 - now[b].y - now[b].h / 2);
  order = Array.from({ length: Math.ceil(order.length / cols) }, (_, r) => order.slice(r * cols, r * cols + cols)
    .sort((a, b) => now[a].x + now[a].w / 2 - now[b].x - now[b].w / 2)).flat();
  const [, ax, ay, aw, ah] = AREAS[arr.area], W = display.width, H = display.height;
  const x0 = Math.min(...now.map((r) => r.x)), y0 = Math.min(...now.map((r) => r.y));
  const area = arr.area === 'here' ? { x: x0, y: y0, w: Math.max(...now.map((r) => r.x + r.w)) - x0, h: Math.max(...now.map((r) => r.y + r.h)) - y0 }
    : { x: ax * W, y: ay * H, w: aw * W, h: ah * H };
  const outer = arr.area === 'here' ? 0 : 1; // the same space at the outside, except when keeping to the pieces' own area
  const sizes = Array.from({ length: count }, (_, i) => now[many ? order[i] : 0]);
  const spread = (n, room, start, size, at) => {
    const cells = Array.from({ length: n }, (_, c) => arr.fill ? (room - arr.gap * (n - 1 + 2 * outer)) / n : Math.max(...sizes.filter((_, i) => at(i) === c).map((s) => s[size])));
    const gaps = n - 1 + 2 * outer, left = room - cells.reduce((a, b) => a + b, 0), gap = arr.fill ? arr.gap : gaps ? left / gaps : 0;
    if (cells[0] < 4 || !arr.fill && left < -0.5) throw new Error(arr.fill ? 'Too little room: use less space between them, or fewer' : 'They do not fit at this size: turn on "Resize them to fill the area", or use fewer');
    let p = start + gap * outer;
    return cells.map((c) => { const cell = { at: p, size: c }; p += c + gap; return cell; });
  };
  const xs = spread(cols, area.w, area.x, 'w', (i) => i % cols), ys = spread(rows, area.h, area.y, 'h', (i) => Math.floor(i / cols));
  const pieces = many ? order.map((i) => from[i]) : [from[0], ...Array.from({ length: count - 1 }, () => JSON.parse(json(from[0])))];
  pieces.forEach((w, i) => {
    const cx = xs[i % cols], cy = ys[Math.floor(i / cols)], s = sizes[i];
    const ww = arr.fill ? cx.size : s.w, hh = arr.fill ? cy.size : s.h;
    const l = Math.round(cx.at + (cx.size - ww) / 2), t = Math.round(cy.at + (cy.size - hh) / 2);
    Object.assign(w, { x: l, y: t, w: Math.round(ww), h: Math.round(hh) });
  });
  if (!many) display.widgets.splice(selected + 1, 0, ...pieces.slice(1));
  group = pieces; // stay selected, to try other settings
  status('');
  change();
}

function alignButtons(w) {
  const X = { left: () => 0, center: () => (display.width - w.w) / 2, right: () => display.width - w.w };
  const Y = { top: () => 0, middle: () => (display.height - w.h) / 2, bottom: () => display.height - w.h };
  const b = (text, title, fn, className = '') => h('button', { textContent: text, title, className, onclick: () => {
    Object.assign(w, real(w)); fn(); w.h = Math.round(w.h); w.x = Math.round(w.x); w.y = Math.round(w.y); change();
  } });
  return h('div', { className: 'align' },
    b('Left', 'Against the left edge', () => { w.x = X.left(); }), b('Center', 'Centered between left and right', () => { w.x = X.center(); }), b('Right', 'Against the right edge', () => { w.x = X.right(); }),
    b('Top', 'Against the top edge', () => { w.y = Y.top(); if (follows(w)) w.resize = 'down'; }), b('Middle', 'Centered between top and bottom', () => { w.y = Y.middle(); }), b('Bottom', 'Against the bottom edge', () => { w.y = Y.bottom(); if (follows(w)) w.resize = 'up'; }),
    b('Center on display', 'Exact center, both ways', () => { w.x = X.center(); w.y = Y.middle(); }, 'wide'),
    b('Full width', 'As wide as the display', () => { w.x = 0; w.w = display.width; }, 'wide'));
}
function copyPiece() {
  const copies = chosen().map((w) => { const c = JSON.parse(json(w)); c.x += 30; c.y += 30; keepReachable(c); return c; });
  display.widgets.push(...copies); group = copies; selected = display.widgets.length - 1; change();
}
function removePiece() { const gone = chosen(); display.widgets = display.widgets.filter((w) => !gone.includes(w)); selected = -1; change(); }

// ---- Displays
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join('');
function freeName(base) {
  const used = new Set(Object.values(server.displays).map((d) => d.name.trim().toLowerCase()));
  let n = base; for (let i = 2; used.has(n.toLowerCase()); i++) n = `${base} ${i}`;
  return n;
}
async function create() {
  if (!await okToLeave()) return;
  saved = '';
  open(newId(), { name: freeName('New display'), width: 1080, height: 1920, background: '#000000', widgets: [] });
}
async function duplicateDisplay() {
  if (!await okToLeave()) return;
  const d = JSON.parse(json(display)); d.name = freeName(d.name + ' copy');
  saved = ''; open(newId(), d);
}
function exportDisplay() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(display, null, 1)], { type: 'application/json' }));
  h('a', { href: url, download: display.name.replace(/[^\w -]+/g, '_') + '.wall-display.json' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
async function importDisplay(file) {
  if (!await okToLeave()) return;
  let d;
  try { d = JSON.parse(await file.text()); } catch { /* reported below */ }
  if (!d || typeof d.name !== 'string' || !Array.isArray(d.widgets) || !(d.width >= 100) || !(d.height >= 100)
    || !d.widgets.every((w) => w && WD.TYPES[w.type] && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(w[k])))) throw new Error('That file is not an exported display.');
  d.name = freeName(d.name); saved = ''; open(newId(), d);
}
async function save() {
  if (!dirty()) return;
  const now = json(display);
  await api('displays/' + id, 'PUT', display);
  saved = now; server.displays[id] = JSON.parse(now);
  picker(); units(); buttons(); status('Saved');
}
async function removeDisplay() {
  const users = server.units.filter((u) => u.display === id).map((u) => u.name);
  if (!await ask(`Delete "${display.name}"?` + (users.length ? ` It is showing on ${users.join(', ')}.` : '') + ' This cannot be undone.', { ok: 'Delete', danger: true })) return;
  if (server.displays[id]) await api('displays/' + id, 'DELETE');
  delete server.displays[id];
  const next = Object.keys(server.displays)[0];
  saved = next ? json(server.displays[next]) : 'null';
  open(next || null, server.displays[next]);
  poll();
}
function scriptHelp() {
  const quote = (s) => json(s), unit = server.units[0];
  const text = (withUnit) => `- event: wall_display_show\n  event_data:\n    display: ${quote(display.name)}` + (withUnit ? `\n    unit: ${quote(unit ? unit.name : 'Kitchen')}` : '');
  const t = server.trigger;
  $('dialog').replaceChildren(h('h2', { textContent: `Show "${display.name}" from Home Assistant` }),
    h('p', { textContent: 'Paste this into the actions of a script or automation (in the editor: Edit in YAML). It changes every linked screen:' }), h('pre', { textContent: text(false) }),
    h('p', { textContent: 'Or only one screen:' }), h('pre', { textContent: text(true) }),
    h('p', { className: 'hint', textContent: (dirty() ? 'Save this display first. ' : '') + (t ? `Last request, ${t.time}: ${t.text}` : 'No script has asked for a display since the add-on started.') }),
    h('button', { textContent: 'Close', onclick: () => $('dialog').close() }));
  $('dialog').showModal();
}

// ---- Screens (linked units)
function transition(u) {
  const set = attempt(async (body) => { document.activeElement.blur(); await api('units/' + u.id, 'POST', body); await poll(); });
  const time = h('input', { type: 'number', value: u.seconds, min: 0, max: 10, step: 0.1, required: true });
  time.onchange = () => { if (time.checkValidity()) set({ seconds: +time.value }); };
  return h('div', {}, row('Transition', select([['', 'Set by the display'], ...TRANSITIONS], u.transition, (v) => set({ transition: v }))),
    u.transition === 'none' ? '' : row('Transition seconds (0: set by the display)', time));
}
function power(u) {
  const set = attempt(async (body) => { document.activeElement.blur(); await api('units/' + u.id, 'POST', body); await poll(); });
  const on = h('input', { type: 'checkbox', checked: u.on });
  on.onchange = () => set({ on: on.checked });
  const level = h('input', { type: 'range', min: 5, max: 100, value: u.brightness, disabled: !u.on, style: 'width:100%;padding:0' });
  level.onchange = () => set({ brightness: +level.value });
  return h('div', {}, h('label', { className: 'check', style: 'margin-bottom:4px' }, on, 'Screen on'), row(`Brightness ${u.brightness}%`, level));
}
let unitsShown = '';
function units() {
  const now = json([server.devices, server.units, server.pending, Object.entries(server.displays).map(([k, d]) => [k, d.name])]);
  if (now === unitsShown || $('units').contains(document.activeElement) && document.activeElement.matches('select, input[type=range], input[type=number]')) return;
  unitsShown = now;
  const options = [['', 'Nothing'], ...Object.entries(server.displays).map(([k, d]) => [k, d.name])];
  const act = (fn) => attempt(async () => { await fn(); await poll(); });
  $('units').replaceChildren(
    ...server.pending.map((u) => h('div', { className: 'card wait' }, h('strong', { textContent: 'New screen' }), h('div', { className: 'code', textContent: u.code }),
      h('small', { textContent: 'Link it only if the screen shows this same code.' }),
      h('div', { className: 'buttons' }, h('button', { className: 'primary', textContent: 'Link', onclick: act(async () => {
        const name = await ask('Name for this screen, for example Kitchen', { value: '', ok: 'Link' });
        if (name) await api('units/' + u.id, 'POST', { name });
      }) })))),
    ...server.units.map((u) => h('div', { className: 'card' }, h('strong', { textContent: u.name }), h('small', { textContent: u.online ? 'Connected' : 'Not connected' }),
      select(options, u.display || '', (v) => act(() => { document.activeElement.blur(); return api('units/' + u.id, 'POST', { display: v || null }); })()),
      power(u), transition(u), h('div', { className: 'buttons' },
        h('button', { textContent: 'Rename', onclick: act(async () => { const name = await ask('New name. Scripts that use the old name need changing too.', { value: u.name, ok: 'Rename' }); if (name && name !== u.name) await api('units/' + u.id, 'POST', { name }); }) }),
        h('button', { textContent: 'Unlink', className: 'danger', onclick: act(async () => { if (await ask(`Unlink "${u.name}"?`, { ok: 'Unlink', danger: true })) await api('units/' + u.id, 'DELETE'); }) })))),
    ...(server.devices === false && server.units.length ? [h('p', { className: 'hint', textContent: 'Set up MQTT in Home Assistant to control screens from automations.' })] : []),
    ...(server.units.length + server.pending.length ? [] : [h('p', { className: 'hint', textContent: 'No screens yet. Start the player on the Pi and it will appear here.' })]));
}
let offline = false;
async function poll() {
  const s = await api('state');
  server = s; units(); popups(); picker();
  if (offline || !s.connected) status(s.connected ? (dirty() ? 'Not saved' : '') : 'Waiting for Home Assistant', !s.connected);
  offline = !s.connected;
}

// ---- Start
$('pick').onchange = async () => { const to = $('pick').value; if (!await okToLeave()) return picker(); saved = json(server.displays[to]); open(to, server.displays[to]); };
$('new').onclick = $('first').onclick = create;
$('import').onclick = () => $('file').click();
$('file').onchange = attempt(async () => { const f = $('file').files[0]; $('file').value = ''; if (f) await importDisplay(f); });
$('undo').onclick = undo; $('redo').onclick = redo; $('save').onclick = attempt(save);
addEventListener('beforeunload', (e) => { if (dirty()) e.preventDefault(); });
addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase(), cmd = e.ctrlKey || e.metaKey;
  if (cmd && k === 's') { e.preventDefault(); return attempt(save)(); }
  if (!display || $('dialog').open || e.target.matches('input, select, textarea')) return;
  if (cmd && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (cmd && k === 'y') { e.preventDefault(); return redo(); }
  if (cmd && k === 'a') { e.preventDefault(); group = [...display.widgets]; selected = group.length - 1; boxes(); settings(); return; }
  const w = display.widgets[selected];
  if (!w) return;
  const by = { arrowleft: ['x', -1], arrowright: ['x', 1], arrowup: ['y', -1], arrowdown: ['y', 1] }[k];
  if (by) { e.preventDefault(); for (const x of chosen()) { x[by[0]] += by[1] * (e.shiftKey ? 10 : 1); keepReachable(x); } change('nudge' + selected); }
  else if (k === 'delete' || k === 'backspace') { e.preventDefault(); removePiece(); }
  else if (cmd && k === 'd') { e.preventDefault(); copyPiece(); }
  else if (k === 'escape') { selected = -1; boxes(); settings(); }
});
attempt(async () => {
  [server, choices] = await Promise.all([api('state'), api('choices')]);
  const weights = { light: '300', regular: '400', medium: '500', bold: '700' };
  await Promise.all(choices.fonts.map(async (file) => { // Oswald-Light.ttf -> Oswald, 300
    const [name, style = 'Regular'] = file.replace(/\.[^.]+$/, '').split('-');
    const face = new FontFace(name, `url("static/fonts/${encodeURIComponent(file)}")`, { weight: weights[style.toLowerCase()] || '400' });
    document.fonts.add(await face.load());
    if (!families.includes(name)) families.push(name);
  }));
  const first = Object.keys(server.displays)[0];
  saved = first ? json(server.displays[first]) : 'null';
  open(first || null, server.displays[first]); units(); poll();
})();
setInterval(() => poll().catch((e) => { offline = true; status(e.message, true); }), 3000);
setInterval(refreshData, 10000);
// Pick up entities and photo folders added since the page opened.
addEventListener('focus', () => api('choices').then((c) => { choices = c; }, () => {}));
