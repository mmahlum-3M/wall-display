'use strict';
// The remote for a phone: what each linked screen shows, on or off, brightness and transition.
const $ = (id) => document.getElementById(id);
const POLL = 3000, PICTURES = 20000, FRAME = { w: 100, h: 132 };
let server = { displays: {}, units: [], pending: [], popups: {} }, transitions = [['', 'Set by the display']];
const cards = new Map();     // screen id -> its card
const pictures = new Map();  // display id -> { canvas, data }

function h(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}
async function api(path, body) {
  let r;
  try {
    r = await fetch('api/' + path, body && { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  } catch { throw new Error('Can’t reach Wall Display. Trying again…'); }
  if (!r.ok) throw new Error((r.status < 500 && !(r.headers.get('Content-Type') || '').includes('html') && (await r.text()).slice(0, 200)) || 'Can’t reach Wall Display. Trying again…');
  return r.json();
}
let heldUntil = 0;
function problem(text, seconds = 0) { // one with seconds stays that long, even if all is well again
  if (!seconds && Date.now() < heldUntil) return;
  heldUntil = Date.now() + seconds * 1000;
  $('problem').textContent = text; $('problem').hidden = !text;
}

// ---- Changes: show them at once, then send them. One that fails is put back.
let changes = 0, sending = 0;
async function change(id, body) {
  const unit = server.units.find((u) => u.id === id);
  if (!unit) return;
  const old = Object.fromEntries(Object.keys(body).map((k) => [k, unit[k]]));
  Object.assign(unit, body);
  changes++; sending++;
  show();
  let failed = '';
  try { await api('units/' + id, body); } catch (e) {
    failed = e.message;
    for (const k in body) if (unit[k] === body[k]) unit[k] = old[k]; // unless it was changed again meanwhile
    show();
  }
  sending--;
  await poll();
  if (failed) problem(failed, 6);
}

// ---- One screen
function card(id) {
  const send = (body) => change(id, body);
  const name = h('h2'), state = h('p', { className: 'state' });
  const power = h('input', { type: 'checkbox', className: 'power', onchange: () => send({ on: power.checked }) });
  power.setAttribute('role', 'switch');
  const displays = h('div', { className: 'displays' });
  const percent = h('output');
  const level = h('input', { type: 'range', className: 'level', min: 5, max: 100 });
  const showLevel = () => { percent.textContent = level.value + '%'; level.style.setProperty('--at', (level.value - 5) / 95 * 100 + '%'); };
  let sliding = false;
  level.oninput = () => { sliding = true; showLevel(); };
  level.onchange = () => { sliding = false; send({ brightness: +level.value }); };
  const kind = h('select', { onchange: () => send({ transition: kind.value }) });
  const time = h('select', { onchange: () => send({ seconds: +time.value }) });
  const timeRow = h('label', { textContent: 'Time it takes' }, time);
  const summary = h('span');
  const buttons = h('div', { className: 'tests' }), told = h('p', { className: 'told' });
  told.setAttribute('role', 'status');
  const tests = h('details', {}, h('summary', { textContent: 'Test a pop-up' }), buttons, told);
  async function test(key, button) {
    const u = server.units.find((x) => x.id === id), p = server.popups[key];
    if (!u || !p) return;
    const why = !u.online ? 'This screen is not connected.' : !u.on ? 'This screen is off. Pop-ups only show on a screen that is on.'
      : !u.display ? 'This screen shows nothing. Choose a display first.' : '';
    if (why) { told.textContent = why; return; }
    button.disabled = true;
    try {
      const { screens } = await api(`popups/${key}/test`, { unit: id });
      told.textContent = screens.includes(u.name) ? `Showing “${popupName(p)}” on ${u.name}. A tap on the screen closes it.` : 'The pop-up did not open. Try again.';
    } catch (e) { told.textContent = e.message; }
    button.disabled = false;
  }
  const root = h('section', { className: 'screen' }, h('div', { className: 'top' }, h('div', {}, name, state), power), displays,
    h('div', { className: 'label' }, 'Brightness', percent), level,
    h('details', {}, h('summary', {}, 'Transition: ', summary), h('label', { textContent: 'How the screen changes display' }, kind), timeRow), tests);
  let tiles = '', popups = '';

  function update(u) {
    name.textContent = u.name;
    state.textContent = !u.online ? 'Not connected. Changes apply when it’s back.' : u.on ? 'On' : 'Off';
    state.classList.toggle('warn', !u.online);
    root.classList.toggle('off', !u.on);
    power.checked = u.on;
    power.setAttribute('aria-label', `${u.name} on`);
    level.setAttribute('aria-label', `${u.name} brightness`);
    if (!sliding) { level.value = u.brightness; showLevel(); }

    const list = [...Object.entries(server.displays).map(([k, d]) => [k, d.name, d.width, d.height]), ['', 'Nothing', 0, 0]];
    if (tiles !== JSON.stringify(list)) {
      tiles = JSON.stringify(list);
      displays.replaceChildren(...list.map(([key, text]) => {
        const tile = h('button', { type: 'button', className: 'display', title: text, onclick: () => send({ display: key || null }) },
          h('span', { className: 'frame' }, ...(key ? [h('canvas')] : [])), h('span', { className: 'name', textContent: text }));
        tile.dataset.display = key;
        return tile;
      }));
      root.dataset.scroll = 'yes';
      for (const key of pictures.keys()) copyPicture(key);
    }
    for (const tile of displays.children) {
      const on = tile.dataset.display === (u.display || '');
      tile.setAttribute('aria-pressed', on);
      if (on && root.dataset.scroll && root.isConnected) { // start with the current one in view
        delete root.dataset.scroll;
        displays.scrollLeft = tile.offsetLeft - displays.offsetLeft - (displays.clientWidth - tile.offsetWidth) / 2;
      }
    }

    const mine = Object.entries(server.popups).filter(([, p]) => !p.units || p.units.includes(id)).map(([k, p]) => [k, popupName(p)]);
    if (popups !== JSON.stringify(mine)) {
      popups = JSON.stringify(mine);
      told.textContent = '';
      buttons.replaceChildren(...mine.map(([key, text]) => {
        const b = h('button', { type: 'button', textContent: text, onclick: () => test(key, b) });
        return b;
      }));
    }
    tests.hidden = !mine.length;

    const times = [...new Set([0, 0.5, 1, 1.5, 2, 3, 5, 10, u.seconds])].sort((a, b) => a - b);
    fill(kind, transitions, u.transition);
    fill(time, times.map((s) => [String(s), s ? `${s} second${s === 1 ? '' : 's'}` : 'Set by the display']), String(u.seconds));
    timeRow.hidden = u.transition === 'none';
    summary.textContent = kind.selectedOptions[0].textContent + (u.seconds && u.transition !== 'none' ? `, ${u.seconds} s` : '');
  }
  return { root, update };
}
const popupName = (p) => p.label || p.camera.replace('camera.', '').replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
function fill(select, options, value) {
  const now = JSON.stringify(options);
  if (select.dataset.options !== now) {
    select.dataset.options = now;
    select.replaceChildren(...options.map(([v, text]) => h('option', { value: v, textContent: text })));
  }
  if (select.value !== value) select.value = value;
}

function show() {
  const ids = server.units.map((u) => u.id);
  for (const [id, c] of cards) if (!ids.includes(id)) { c.root.remove(); cards.delete(id); }
  for (const u of server.units) if (!cards.has(u.id)) cards.set(u.id, card(u.id));
  const roots = server.units.map((u) => cards.get(u.id).root);
  if (roots.length ? roots.some((r, i) => $('screens').children[i] !== r) : !$('screens').querySelector('.none')) {
    $('screens').replaceChildren(...(roots.length ? roots : [h('p', { className: 'note none', textContent: 'No screens are linked yet. Link one in the builder, and it will appear here.' })]));
  }
  for (const u of server.units) cards.get(u.id).update(u);
  $('waiting').hidden = !server.pending.length;
}

let asked = 0;
async function poll() {
  const mine = ++asked, before = changes;
  let s;
  try { s = await api('state'); } catch (e) { return problem(e.message); }
  if (mine !== asked || before !== changes || sending) return; // older than what the card already shows
  const old = server;
  server = s;
  show();
  problem(s.connected ? '' : 'Waiting for Home Assistant. The screens still work, but the pictures may be out of date.');
  const altered = Object.keys(s.displays).filter((k) => JSON.stringify(s.displays[k]) !== JSON.stringify(old.displays[k]));
  for (const k of pictures.keys()) if (!s.displays[k]) pictures.delete(k);
  refreshPictures(altered);
}

// ---- A small picture of each display, drawn once and copied to every screen's row
const { host, paint } = WDPaint(() => { for (const key of pictures.keys()) draw(key); });
async function refreshPictures(keys) {
  await Promise.all(keys.map(async (key) => {
    const display = server.displays[key];
    if (!display) return;
    let data;
    try { data = await api('data', display); } catch { return; } // the next round tries again
    if (server.displays[key]?.name === undefined) return;
    for (const f in data.photos) data.photos[f] = data.photos[f].slice(0, 1); // one photo is enough, and saves mobile data
    pictures.set(key, { canvas: pictures.get(key)?.canvas || h('canvas'), data });
    draw(key);
  }));
}
function draw(key) {
  const d = server.displays[key], p = pictures.get(key);
  if (!d || !p) return;
  const fit = Math.min(FRAME.w / d.width, FRAME.h / d.height), k = fit * Math.min(3, devicePixelRatio || 1);
  p.canvas.width = Math.max(1, Math.round(d.width * k)); p.canvas.height = Math.max(1, Math.round(d.height * k));
  p.canvas.style.width = d.width * fit + 'px';
  const ctx = p.canvas.getContext('2d');
  ctx.setTransform(k, 0, 0, k, 0, 0);
  paint(ctx, WD.render(d, p.data, Date.now(), host));
  copyPicture(key);
}
function copyPicture(key) {
  const from = pictures.get(key).canvas;
  for (const to of document.querySelectorAll(`[data-display="${key}"] canvas`)) {
    to.width = from.width; to.height = from.height; to.style.width = from.style.width;
    to.getContext('2d').drawImage(from, 0, 0);
  }
}

// ---- Start. Nothing is asked for while the page is out of sight.
const visible = () => document.visibilityState === 'visible';
(async () => {
  const setup = api('remote').then(async (c) => { transitions = c.transitions; if (server.units.length) show(); await loadFonts(c.fonts); }).catch(() => {});
  await poll();
  await setup;
  for (const key of pictures.keys()) draw(key); // again, now with the right fonts
})();
setInterval(() => { if (visible()) poll(); }, POLL);
setInterval(() => { if (visible()) refreshPictures(Object.keys(server.displays)); }, PICTURES);
document.addEventListener('visibilitychange', () => { if (visible()) { poll(); refreshPictures(Object.keys(server.displays)); } });
