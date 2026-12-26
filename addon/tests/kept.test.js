// Leaving out unchanged pieces must give the same picture as working out everything, at every moment and after every change.
const assert = require('assert'), path = require('path'), WD = require(path.resolve('addon/wall_display/static/render.js'));
const host = { measure: (t, f, s, w) => t.length * s * 0.5, capHeight: (f, s) => s * 0.7, cap: (f, s) => s * 0.7 };
let types = ['clock', 'date', 'text', 'value', 'weather', 'forecast', 'doors', 'calendar', 'graph', 'countdown', 'box', 'lights', 'snow', 'sparkle', 'confetti', 'fireworks', 'camera', 'photos', 'button', 'drift', 'row', 'birthday'];
assert.deepStrictEqual(types.slice().sort(), Object.keys(WD.TYPES).sort());
const at = (d, h, m, s) => new Date(2026, 11, d, h, m, s || 0).getTime(), iso = (t) => new Date(t).toISOString();
const set = { value: { entity: 'sensor.a' }, weather: { entity: 'weather.a', sensor: 'sensor.a' }, forecast: { entity: 'weather.a' }, doors: { entities: [{ entity: 'binary_sensor.a', lock: 'lock.a' }] }, calendar: { entities: [{ entity: 'calendar.a', color: '#7CB342' }], hidePast: true },
  graph: { entity: 'sensor.a', hours: 24 }, countdown: { on: '12-25' }, birthday: { list: 'Ann 12-23, Bob 12-24' }, camera: { entity: 'camera.a' }, button: { entity: 'light.a', rules: [] }, clock: { seconds: true } };
const display = { width: 1080, height: 1920, widgets: types.map((t, i) => Object.assign(WD.create(t), { x: 10 * i, y: 60 * i, w: 600, h: 200 }, set[t])) };
display.widgets.push(Object.assign({}, display.widgets[7], { hidePast: false }));
const s = (state, more) => ({ state, attributes: more || {} });
let data = { states: { 'sensor.a': s('30'), 'binary_sensor.a': s('off'), 'lock.a': s('locked'), 'light.a': s('on'), 'sun.sun': s('above_horizon'), 'weather.a': s('snowy', { temperature: 30 }) }, forecasts: { 'weather.a': [{ datetime: iso(at(23, 12, 0)), condition: 'snowy', temperature: 30, templow: 20 }] },
  calendars: { 'calendar.a': [{ summary: 'Zoo', start: { dateTime: iso(at(23, 15, 0)) }, end: { dateTime: iso(at(23, 21, 0)) } }, { summary: 'Trip', start: { date: '2026-12-25' }, end: { date: '2027-01-02' } }] }, history: { 'sensor.a|24': [[at(23, 1, 0), 20], [at(23, 9, 0), 28]] }, photos: {} };
WD.setDisplay(JSON.stringify(display)); WD.setData(JSON.stringify(data));
const have = {}; let left = 0;
const check = (t, why) => {
  const out = JSON.parse(WD.frame(t, host, true)).cmds, full = JSON.parse(WD.frame(t, host, false)).cmds; let got = [], open = null, n = 0;
  for (const c of out) {
    if (c.op === 'same') { got = got.concat(have[c.index]); n++; continue; }
    if (c.op === 'clip' && 'keep' in c) open = have[c.keep] = [];
    got.push(c); if (open) open.push(c); if (c.op === 'unclip') open = null;
  }
  const clean = (l) => l.map((c) => { const d = { ...c }; delete d.keep; return d; });
  // the graph's line may be up to a minute old
  const drop = (l) => { let g = [], skip = false; for (const c of clean(l)) { if (c.op === 'clip') skip = c.x === 80 && c.y === 480; if (!skip) g.push(c); if (c.op === 'unclip') skip = false; } return g; };
  assert.deepStrictEqual(drop(got), drop(full), why); left = n; return full;
};
check(at(23, 20, 58, 1), 'first'); check(at(23, 20, 58, 2), 'a second later'); assert(left >= 11, 'most are left out: ' + left);
const words = (l) => l.filter((c) => c.op === 'text').map((c) => c.text).join(' ');
const zoo = (t) => words(check(t)).split('Zoo').length - 1;
assert(zoo(at(23, 20, 59, 59)) === 2 && zoo(at(23, 21, 0, 1)) === 1, 'past events go on time');
check(at(23, 23, 59, 59)); check(at(24, 0, 0, 1), 'next day');
for (const change of [(d) => { d.states['sensor.a'].state = '55'; }, (d) => { d.states['lock.a'].state = 'unlocked'; }, (d) => { d.calendars['calendar.a'][1].summary = 'Cruise'; }, (d) => { d.calendars['calendar.a'].push({ summary: 'New', start: { dateTime: iso(at(24, 9, 0)) }, end: { dateTime: iso(at(24, 10, 0)) } }); }, (d) => { d.forecasts['weather.a'][0].temperature = 31; }, (d) => { d.calendars = {}; }, (d) => { d.states = {}; }]) {
  change(data); WD.setData(JSON.stringify(data)); check(at(24, 0, 0, 2), String(change));
}
WD.forgetWidths(); check(at(24, 0, 0, 3), 'fonts'); assert(left === 0, 'all again after the fonts change');
display.widgets.reverse(); WD.setDisplay(JSON.stringify(display)); check(at(24, 0, 0, 4), 'another display');
console.log('kept ok');
