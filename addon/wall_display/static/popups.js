'use strict';
// Camera pop-ups in the builder. Uses the helpers of builder.js, which calls popups() when the state changes.
const POPUP_START = { label: '', camera: '', sensor: '', size: 'large', corner: 'bottom-right', shape: '4:3', seconds: 45, quietFrom: '', quietTo: '', units: null, enabled: true };
let popupsShown = '';
const nameOf = (id) => (choices.entities.find((e) => e.id === id) || { name: id + ' (missing)' }).name;

function popups() {
  const list = Object.entries(server.popups || {}), now = json([list, server.units.map((u) => [u.id, u.name]), !!choices]);
  if (now === popupsShown || !choices) return;
  popupsShown = now;
  $('popups').replaceChildren(
    ...list.map(([id, p]) => h('div', { className: 'card' }, h('strong', { textContent: p.label || nameOf(p.camera) }),
      h('small', { textContent: (p.enabled ? '' : 'Turned off. ') + `Opens with ${nameOf(p.sensor)}` }),
      h('div', { className: 'buttons' },
        h('button', { textContent: 'Edit', onclick: () => editPopup(id, p) }),
        h('button', { textContent: 'Test', title: 'Show it on the screens now', onclick: attempt(async () => {
          const { screens } = await api(`popups/${id}/test`, 'POST', {});
          status(screens.length ? `Showing on ${screens.join(', ')}` : 'No screen can show it now: each is off, not connected or without a display.', !screens.length);
        }) }),
        h('button', { textContent: 'Delete', className: 'danger', onclick: attempt(async () => {
          if (await ask(`Delete the pop-up "${p.label || nameOf(p.camera)}"?`, { ok: 'Delete', danger: true })) { await api('popups/' + id, 'DELETE'); await poll(); }
        }) })))),
    h('button', { textContent: 'New pop-up', onclick: () => editPopup(newId(), null) }));
}

function editPopup(id, old) {
  const p = { ...POPUP_START, ...old }, d = $('dialog'), problem = h('p', { className: 'problem', role: 'alert' });
  const field = (key, props) => { const e = h('input', { value: p[key], ...props }); e.oninput = () => { p[key] = e.type === 'number' ? +e.value : e.value; }; return e; };
  const check = (text, on, set) => { const e = h('input', { type: 'checkbox', checked: on }); e.onchange = () => set(e.checked); return h('label', { className: 'check' }, e, text); };
  const draw = () => {
    const form = h('form', {}, h('h2', { textContent: old ? 'Edit pop-up' : 'New pop-up' }),
      row('Camera', select(choices.entities.filter((e) => e.id.startsWith('camera.')).map((e) => [e.id, e.name]), p.camera, (v) => { p.camera = v; })),
      row('Opens when this goes on (a doorbell, person or motion sensor)', entityInput('', p.sensor, (v) => { p.sensor = v; })),
      row('Text above the picture', field('label', { maxLength: 80, placeholder: "Someone's at the door" })),
      h('div', { className: 'pos' },
        row('Size', select([['large', 'Large'], ['small', 'Small, in a corner']], p.size, (v) => { p.size = v; draw(); })),
        p.size === 'small' ? row('Corner', select([['top-left', 'Top left'], ['top-right', 'Top right'], ['bottom-left', 'Bottom left'], ['bottom-right', 'Bottom right']], p.corner, (v) => { p.corner = v; })) : h('span'),
        row('Picture shape', select([['4:3', '4:3'], ['16:9', '16:9 (wide)'], ['1:1', 'Square'], ['3:4', '3:4 (tall)'], ['9:16', '9:16 (very tall)']], p.shape, (v) => { p.shape = v; })),
        row('Seconds it stays up after', field('seconds', { type: 'number', min: 1, max: 300, required: true })),
        row('Quiet hours from', field('quietFrom', { type: 'time' })), row('until', field('quietTo', { type: 'time' }))),
      h('p', { className: 'hint', textContent: 'It never shows on a screen that is off. A tap closes it.' }),
      check('On every screen', p.units === null, (on) => { p.units = on ? null : server.units.map((u) => u.id); draw(); }),
      ...(p.units === null ? [] : server.units.map((u) => check(u.name, p.units.includes(u.id), (on) => { p.units = on ? [...p.units, u.id] : p.units.filter((x) => x !== u.id); }))),
      check('Turned on', p.enabled, (on) => { p.enabled = on; }), problem,
      h('div', { className: 'buttons' }, h('button', { className: 'primary', textContent: 'Save' }), h('button', { type: 'button', textContent: 'Cancel', onclick: () => d.close() })));
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { await api('popups/' + id, 'PUT', p); d.close(); await poll(); } catch (err) { problem.textContent = err.message; }
    };
    d.replaceChildren(form);
  };
  draw(); d.showModal();
}
