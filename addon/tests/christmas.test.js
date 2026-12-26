// Countdown, lights and snow. Run: node addon/tests/christmas.test.js
'use strict';
const assert = require('assert'), WD = require('../wall_display/static/render.js');
const host = { measure: (t, f, s) => t.length * s * 0.5, cap: (f, s) => s * 0.7 };
const at = (...d) => new Date(...d).getTime();
const make = (type, more) => Object.assign(WD.create(type), { x: 0, y: 0, w: 1080, h: 1920 }, more);
const show = (w) => ({ width: 1080, height: 1920, background: '#000000', widgets: [].concat(w) });
const say = (when, more) => (WD.render(show(make('countdown', Object.assign({ h: 50 }, more))), {}, when, host).find((c) => c.op === 'text') || {}).text;
assert.equal(say(at(2026, 11, 23, 18, 40)), '2 days until Christmas');
assert.equal(say(at(2026, 11, 24, 23, 59)), '1 day until Christmas');
assert.equal(say(at(2026, 11, 25, 0, 0)), 'Merry Christmas!');
assert.equal(say(at(2026, 11, 26, 12), { stay: 2 }), 'Merry Christmas!');
assert.equal(say(at(2026, 11, 26, 12)), '364 days until Christmas');
assert.equal(say(at(2026, 5, 1), { on: '1/1', name: 'New Year' }), '214 days until New Year');
assert.equal(say(at(2027, 0, 2), { on: '12-31', stay: 5, onDay: 'Happy New Year' }), 'Happy New Year');
assert.ok(/month-day/.test(say(at(2026, 5, 1), { on: 'soon' })));

// The year in a text works itself out
const says = (when, text) => WD.render(show(make('text', { h: 50, text })), {}, when, host).find((c) => c.op === 'text').text;
for (const [when, year] of [[at(2026, 11, 27), 2027], [at(2026, 11, 31, 23, 59, 59), 2027], [at(2027, 0, 1), 2027], [at(2027, 0, 4), 2027], [at(2027, 11, 27), 2028], [at(2028, 0, 1), 2028]]) assert.equal(says(when, 'Happy New Year {new year}'), 'Happy New Year ' + year);
assert.equal(says(at(2026, 11, 31), '{year} {Year} {other}'), '2026 2026 {other}'); assert.equal(says(at(2026, 5, 1), 'Text'), 'Text');

const inside = (b) => b[0] > -260 && b[1] > -130 && b[0] + b[2] < 1340 && b[1] + b[3] < 2050;
for (const [type, more] of [['lights', {}], ['lights', { where: 'top', colors: 'ice' }], ['lights', { where: 'sides', speed: 'fast' }], ['snow', {}], ['snow', { amount: 300, size: 60, speed: 'fast' }],
  ['sparkle', {}], ['sparkle', { where: 'all', colors: 'bright', speed: 'fast', size: 120, amount: 300 }], ['sparkle', { where: 'top' }], ['confetti', {}], ['confetti', { colors: 'silver', amount: 200, size: 60, speed: 'fast' }], ['fireworks', { when: 'always' }],
  ...['hearts', 'balloons', 'shamrocks', 'petals', 'leaves', 'bats'].map((shape) => ['drift', { shape }]), ['drift', { amount: 120, size: 80, speed: 'fast' }], ['lights', { colors: 'halloween' }], ['sparkle', { colors: 'usa' }]]) {
  const d = show(make(type, more)), t = at(2026, 11, 23, 18);
  WD.setDisplay(JSON.stringify(d)); WD.setData('{}');
  const one = JSON.parse(WD.live(t, true))[0], again = JSON.parse(WD.live(t, true))[0], later = JSON.parse(WD.live(t + 1000))[0];
  assert.deepEqual(one, again); assert.notDeepEqual(one, later);
  assert.ok(one.parts.length && one.parts.every((p) => inside(p.box) && p.cmds.every((c) => c.alpha >= 0 && c.alpha <= 1 && !JSON.stringify(c).includes('null'))));
  if (type === 'lights') { WD.live(t); assert.equal(JSON.parse(WD.live(t + 1))[0], 0); }
  // The Pi: sprites once, then only where they are; together they are the same picture as the builder's
  const first = JSON.parse(WD.motion(t))[0], then = JSON.parse(WD.motion(t + 1000))[0];
  assert.ok(first.sprites.length && !then.sprites && then.moves.length === first.moves.length);
  one.parts.forEach((p, k) => { const [n, x, y, a] = first.moves.slice(k * 4), s = first.sprites[n];
    assert.deepEqual(p.box, [s.box[0] + x, s.box[1] + y, s.box[2], s.box[3]]);
    p.cmds.forEach((c, m) => assert.ok(c.x === s.cmds[m].x + x && c.y === s.cmds[m].y + y && Math.abs(c.alpha - s.cmds[m].alpha * a) < 1e-9)); });
  if (type === 'lights') assert.equal(JSON.parse(WD.motion(t + 1001))[0], 0);
  WD.setDisplay(JSON.stringify(d)); assert.ok(JSON.parse(WD.motion(t + 1002))[0].sprites, 'again for a new display');
  const whole = JSON.parse(WD.frame(t, host, true)).cmds, short = JSON.parse(WD.frame(t, host, true)).cmds;
  assert.equal(short.filter((c) => c.op === 'same').length, type === 'lights' ? 1 : 0);
  assert.deepEqual(whole.filter((c) => c.op === 'live'), short.filter((c) => c.op === 'live'));
  const frame = JSON.parse(WD.frame(t, host)); // the Pi: moving parts apart, still parts once a second
  assert.ok(frame.pace >= 30 && frame.wait > 100 || t % 1000 > 900);
  assert.equal(frame.cmds.filter((c) => c.op === 'live').length, 1); assert.ok(!frame.cmds.some((c) => c.op === 'glow'));
  assert.ok(WD.render(d, {}, t, host).some((c) => c.op === (['confetti', 'drift'].includes(type) ? 'path' : 'glow'))); assert.ok(WD.wait(d, t) <= 100); // the builder: all at once
}
// Fireworks start by themselves and stop again; nothing moves the rest of the year
const party = show([make('fireworks', { minutes: 10 }), make('sparkle')]);
WD.setDisplay(JSON.stringify(party)); WD.setData('{}');
for (const [when, many, pace] of [[at(2026, 11, 31, 23, 59, 59), 0, 0], [at(2027, 0, 1, 0, 0, 0), 1, 33], [at(2027, 0, 1, 0, 9, 59), 1, 33], [at(2027, 0, 1, 0, 10), 0, 0], [at(2027, 5, 1), 0, 0]]) {
  assert.equal(JSON.parse(WD.motion(when))[0].moves.length > 0, !!many); assert.equal(JSON.parse(WD.motion(when))[1].moves.length > 0, !many, 'sparkles make way');
  assert.equal(JSON.parse(WD.frame(when, host)).pace, pace || 66);
}
// Fireworks may start later in the day
const fourth = show(make('fireworks', { on: '07-04', start: '21:00', minutes: 180 }));
WD.setDisplay(JSON.stringify(fourth));
for (const [when, on] of [[at(2027, 6, 4, 0, 0), 0], [at(2027, 6, 4, 20, 59, 59), 0], [at(2027, 6, 4, 21, 0), 1], [at(2027, 6, 4, 23, 59, 59), 1], [at(2027, 6, 5, 0, 0), 0], [at(2027, 6, 3, 22), 0]]) assert.equal(JSON.parse(WD.motion(when))[0].moves.length > 0, !!on);
// Birthdays, by name on their day
const wish = (when, list, text) => WD.render(show(make('birthday', Object.assign({ h: 50, list }, text && { text }))), {}, when, host).find((c) => c.op === 'text').text;
const people = 'Ann 3-14, Mary Ann 7/2; Bob 07-02,Cy 7-2, nonsense';
assert.equal(wish(at(2027, 2, 14, 23, 59), people), 'Happy Birthday, Ann!'); assert.equal(wish(at(2027, 6, 2), people), 'Happy Birthday, Mary Ann, Bob and Cy!');
assert.equal(wish(at(2027, 6, 2), 'Bob 7-2, Cy 7-2', 'Hooray'), 'Hooray, Bob and Cy!'); assert.equal(wish(at(2027, 0, 1), people), 'Happy Birthday!'); assert.equal(wish(at(2027, 0, 1), ''), 'Happy Birthday!');
// Rows stay inside their box, also when they run down
for (const shape of ['jacks', 'pumpkins', 'eggs', 'hearts', 'shamrocks', 'leaves']) for (const [w, h, many] of [[960, 100, 8], [80, 1200, 12], [50, 60, 1]]) {
  const cmds = WD.render(show(make('row', { shape, x: 100, y: 200, w, h })), {}, at(2027, 9, 20), host).filter((c) => c.op === 'path'), z = Math.min(w, h);
  assert.ok(cmds.length >= many, shape + cmds.length);
  for (const c of cmds) for (const part of c.d) for (let i = 1; i < part.length; i += 2) assert.ok(part[i] > 100 - z * 0.15 && part[i] < 100 + w + z * 0.15 && part[i + 1] > 200 - z * 0.15 && part[i + 1] < 200 + h + z * 0.15, shape);
}
const still = show(make('lights', { speed: 'still' }));
WD.setDisplay(JSON.stringify(still));
assert.equal(JSON.parse(WD.frame(0, host)).pace, 0); assert.equal(WD.wait(show([]), 0), 1002);
console.log('christmas ok');
