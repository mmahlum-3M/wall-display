// node addon/tests/calendar.test.js
const assert = require('assert');
const WD = require('../wall_display/static/render.js');
const host = { measure: (t, f, s) => t.length * s * 0.5, cap: (f, s) => s * 0.7 };
const now = new Date(2026, 11, 22, 12).getTime(); // a Tuesday
const screen = { width: 1080, height: 1920 };
const at = (day, h) => ({ dateTime: new Date(2026, 11, day, h).toISOString() });
const events = (day, n) => Array.from({ length: n }, (_, i) => ({ summary: 'Event ' + i, start: at(day, 8 + i % 12), end: at(day, 9 + i % 12) }));
const run = (list, extra) => {
  const w = Object.assign(WD.create('calendar'), { x: 0, y: 900, w: 1080, h: 700, entities: [{ entity: 'calendar.a' }] }, extra);
  const data = { calendars: { 'calendar.a': list } };
  const texts = WD.render({ ...screen, widgets: [w] }, data, now, host).filter((c) => c.op === 'text');
  return { box: WD.bounds(w, screen, data, now, host), texts: texts.map((c) => c.text), bottom: Math.max(...texts.map((c) => c.y)) };
};
const quiet = run([]), some = run(events(23, 3)), busy = run(events(23, 7)), over = run([...events(23, 60), ...events(29, 2)]);
assert(quiet.box.h < some.box.h && some.box.h < busy.box.h, 'grows with events');
assert.strictEqual(run(events(21, 9)).box.h, quiet.box.h, 'past days take no room');
assert.strictEqual(busy.box.y, 900);
assert(!busy.texts.some((t) => /more/.test(t)) && busy.texts.filter((t) => /Event/.test(t)).length === 7, 'everything shown while it fits');
assert(over.box.y + over.box.h <= 1920.01 && over.texts.some((t) => /^\+\d+ more/.test(t)), 'stops at the bottom of the display');
assert.strictEqual(over.texts.filter((t) => /Event/.test(t)).length + parseInt(over.texts.find((t) => /more/.test(t)).slice(1), 10), 62, 'nothing lost, and the quiet week is whole');
for (const r of [quiet, some, busy, over]) assert(r.bottom <= r.box.y + r.box.h, 'text stays inside');
const up = run(events(23, 7), { resize: 'up' });
assert(Math.abs(up.box.y + up.box.h - 1600) < 0.01 && Math.abs(up.box.h - busy.box.h) < 0.01, 'grows up from its bottom edge');
assert.strictEqual(run(events(23, 7), { resize: 'fixed' }).box.h, 700);
assert(run(events(23, 7), { textSize: 60 }).box.h < busy.box.h);
// Larger dates
const font = (extra) => { const w = Object.assign(WD.create('calendar'), { x: 0, y: 0, w: 1080, h: 700 }, extra);
  const c = WD.render({ ...screen, widgets: [w] }, {}, now, host); return { date: c.find((x) => x.text === '22').size, letter: c.find((x) => x.text === 'S').size, circle: c.find((x) => x.op === 'rect' && x.r > 20).w }; };
const usual = font({}), large = font({ dateSize: 130 }), most = font({ dateSize: 200 });
assert(Math.abs(large.date / usual.date - 1.3) < 0.01 && Math.abs(large.letter / usual.letter - 1.3) < 0.01);
assert(most.date > large.date && most.circle <= 1080 / 7, 'dates stay in their column');
for (const r of [run(events(23, 7), { dateSize: 200, textSize: 200 })]) assert(r.bottom <= r.box.y + r.box.h);
// Order of all-day events: new ones first, then the shorter, then as the calendars are listed
const whole = (summary, from, to) => ({ summary, start: { date: from }, end: { date: to } });
const list = run([whole('Break', '2026-12-23', '2026-12-31'), whole('Trip', '2026-12-25', '2026-12-31'), whole('Xmas', '2026-12-25', '2026-12-26')]).texts;
assert(list.lastIndexOf('Xmas') >= 0);
const fri = list.slice(list.indexOf('Xmas'), list.indexOf('Xmas') + 3);
assert.deepStrictEqual(fri, ['Xmas', 'Trip', 'Break']);
// A shadow is a dark copy underneath; long door names shrink to fit
const drawn = (w) => WD.render({ ...screen, widgets: [w] }, {}, now, host).filter((c) => c.op === 'text');
const shade = drawn(Object.assign(WD.create('text'), { x: 0, y: 0, w: 400, h: 50, shadow: true }));
assert(shade.length === 2 && shade[0].color === '#000000' && shade[1].color === '#FFFFFF' && shade[0].x > shade[1].x);
const doors = drawn(Object.assign(WD.create('doors'), { x: 0, y: 0, w: 1040, h: 142, entities: ['Front', 'A Yard Garage Door Too'].concat(Array(4).fill('Back')).map((name) => ({ entity: 'x.' + name, name })) }));
assert(doors.some((c) => c.text === 'A Yard Garage Door Too') && new Set(doors.filter((c) => c.y < 40).map((c) => c.size)).size === 1);
// Doors: the picture follows the kind of sensor and whether it is open; unknown is never shown as shut
const picture = (kind, state) => JSON.stringify(WD.render({ ...screen, widgets: [Object.assign(WD.create('doors'), { x: 0, y: 0, w: 200, h: 142, entities: [{ entity: 'x.a', name: 'A' }] })] },
  { states: state ? { 'x.a': { state, attributes: { device_class: kind } } } : {} }, now, host).filter((c) => c.op === 'path').map((c) => c.d));
const kinds = ['door', 'garage_door', 'window'].flatMap((k) => [picture(k, 'off'), picture(k, 'on')]);
assert.strictEqual(new Set(kinds.concat(picture('door'))).size, 7, 'seven different pictures');
assert(picture('garage', 'closed') === kinds[2] && picture(undefined, 'open') === kinds[1]);
for (const k of ['door', 'garage_door', 'window']) assert(picture(k, 'unavailable') === picture('door') && picture(k, 'unknown') === picture('door'));
// A door's lock: a small padlock after the word, orange unless it is locked
const bolt = (state) => { const w = Object.assign(WD.create('doors'), { x: 0, y: 0, w: 1040, h: 142, color: '#96BCEF', entities: ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => ({ entity: 'x.' + n, name: n, ...(n === 'a' ? { lock: 'lock.a' } : {}) })) });
  const states = { 'x.a': { state: 'off', attributes: {} }, ...(state ? { 'lock.a': { state, attributes: {} } } : {}) }, all = WD.render({ ...screen, widgets: [w] }, { states }, now, host);
  const from = all.findIndex((c) => c.op === 'text' && c.text === 'Closed'), rest = all.slice(from + 1), icon = rest.slice(0, rest.findIndex((c) => c.op === 'text'));
  assert(icon.length && icon[0].x + icon[0].s * 100 < 1040 / 6 && icon[0].x > all[from].x, 'stays in its column'); return icon[0].color + JSON.stringify(icon.map((c) => c.d)); };
assert(bolt('locked').startsWith('#96BCEF') && bolt('unlocked').startsWith('#FF9F43') && bolt('unlocked') === bolt('jammed') && bolt('unlocked') === bolt('locking'));
assert(new Set([bolt('locked'), bolt('unlocked'), bolt('unavailable')]).size === 3 && bolt() === bolt('unknown'));
// Weather: a wind condition cut short is still wind, and only the unheard-of gets a question mark
const sky = (state) => JSON.stringify(WD.render({ ...screen, widgets: [Object.assign(WD.create('weather'), { x: 0, y: 0, w: 260, h: 100, entity: 'weather.a' })] },
  { states: { 'weather.a': { state, attributes: { temperature: 30 } } } }, now, host).filter((c) => c.op === 'path').map((c) => c.d));
assert(sky('wind_') === sky('windy') && sky('windy-variant') === sky('windy') && sky('windy') !== sky('nonsense'));
const known = ['clear-night', 'cloudy', 'fog', 'hail', 'lightning', 'lightning-rainy', 'partlycloudy', 'pouring', 'rainy', 'snowy', 'snowy-rainy', 'sunny', 'windy', 'exceptional'];
assert.strictEqual(new Set(known.concat('nonsense').map(sky)).size, known.length + 1);
// Event text stays inside its own day
for (const c of WD.render({ ...screen, widgets: [Object.assign(WD.create('calendar'), { x: 0, y: 0, w: 1080, h: 900, entities: [{ entity: 'calendar.a' }] })] },
  { calendars: { 'calendar.a': [{ summary: 'DM band abcde concert call time at the school', start: at(23, 17), end: at(23, 19) }] } }, now, host)) {
  if (c.op === 'text' && c.align === 'left') assert(c.x + host.measure(c.text, '', c.size) < 4 * 1080 / 7 - 2, c.text);
}
// Stopping before the edge
const many = events(23, 60), low = { resize: 'up', y: 1220 }; // its bottom is on the bottom edge
const near = (a, b) => assert(Math.abs(a - b) < 0.01, a + ' is not ' + b);
near(run(many, low).box.y, 0);
for (const [extra, top] of [[{ stop: 'middle' }, 960], [{ stop: 'line', stopAt: 400 }, 400]]) {
  const r = run(many, { ...low, ...extra });
  near(r.box.y, top); near(r.box.y + r.box.h, 1920);
  assert(r.texts.some((t) => /^\+\d+ more/.test(t)));
}
near(run(events(23, 3), { ...low, stop: 'middle' }).box.h, some.box.h); // small enough: not affected
const down = run(many, { y: 100, stop: 'middle' });
near(down.box.y + down.box.h, 960);
near(run(many, { y: 1000, stop: 'middle' }).box.h, 920); // the middle is behind it
// Hiding finished events; it is noon on the 22nd
const day = [
  { summary: 'Done', start: at(22, 8), end: at(22, 9) }, { summary: 'Ended', start: at(22, 11), end: at(22, 12) },
  { summary: 'Now', start: at(22, 11), end: at(22, 13) }, { summary: 'Later', start: at(22, 15), end: at(22, 16) },
  { summary: 'Reminder', start: at(22, 10), end: at(22, 10) },
  { summary: 'Holiday', start: { date: '2026-12-22' }, end: { date: '2026-12-23' } }];
const shown = (r) => day.map((e) => e.summary).filter((n) => r.texts.some((t) => t.includes(n)));
const hidden = run(day, { hidePast: true });
assert.deepStrictEqual(shown(hidden), ['Now', 'Later', 'Holiday']);
assert.strictEqual(shown(run(day)).length, 6, 'off unless chosen');
assert(hidden.box.h < run(day).box.h, 'shrinks as events finish');
console.log('calendar ok', [quiet, some, busy, over].map((r) => Math.round(r.box.h)).join(' '));
