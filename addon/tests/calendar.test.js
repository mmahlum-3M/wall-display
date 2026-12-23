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
