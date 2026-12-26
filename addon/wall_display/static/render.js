// Draws a display. Shared by the builder (browser canvas) and the Pi player (Qt's
// JavaScript engine), so both show the same thing. Rules for this file:
//   - no DOM, and nothing newer than ES2016 (no ?. ?? or object spread)
//   - it only returns drawing commands; the host carries them out
//   - the host supplies measure(text, font, size, weight) and cap(font, size, weight)
var WD = (function () {
  'use strict';
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];
  var FADE = 1000, ARMED = 4000;

  // ---- What each widget is and which settings it has (the builder makes its form from this)
  var COLOR = { key: 'color', label: 'Color', type: 'color', value: '#FFFFFF' };
  var FONT = { key: 'font', label: 'Font', type: 'font', value: 'Sans' };
  var WEIGHT = { key: 'weight', label: 'Weight', type: 'select', value: '400',
    options: [['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['700', 'Bold']] };
  var ALIGN = { key: 'align', label: 'Text position in its box', type: 'select', value: 'center',
    options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']] };
  var STYLE = [COLOR, FONT, WEIGHT, { key: 'shadow', label: 'Shadow, for text over photos', type: 'bool', value: false }];
  var FIT = { key: 'fit', label: 'Fit', type: 'select', value: 'fill',
    options: [['fill', 'Fill (crop edges)'], ['fit', 'Whole picture']] };
  var ICONS = [['', 'None'], ['bulb', 'Light bulb'], ['power', 'Power'], ['lock', 'Lock'], ['garage', 'Garage'],
    ['play', 'Play'], ['star', 'Star'], ['drop', 'Water drop'], ['gauge', 'Gauge'], ['sunrise', 'Sunrise'],
    ['sunny', 'Sun'], ['clear-night', 'Moon']];
  function growing(w) { return w.type === 'calendar' && w.resize !== 'fixed'; }
  var GLITTERS = [['goldsilver', 'Gold and silver'], ['gold', 'Gold'], ['silver', 'Silver'], ['bright', 'Many colors'], ['usa', 'Red, white and blue'], ['pink', 'Pink and red'], ['pastel', 'Pastel'], ['halloween', 'Orange and purple']];
  var TYPES = {
    clock: { name: 'Clock', w: 0.6, h: 0.1, props: [
      { key: 'h24', label: '24-hour', type: 'bool', value: false },
      { key: 'seconds', label: 'Show seconds', type: 'bool', value: true }].concat(STYLE, ALIGN) },
    date: { name: 'Date', w: 0.6, h: 0.04, props: [
      { key: 'format', label: 'Format', type: 'select', value: 'long', options: [
        ['long', 'Monday, December 21'], ['short', 'Mon, Dec 21'], ['day', 'Monday'],
        ['date', 'December 21'], ['year', 'December 21, 2026']] }].concat(STYLE, ALIGN) },
    text: { name: 'Text', w: 0.4, h: 0.04, props: [
      { key: 'text', label: 'Text ({new year} and {year} fill in the year)', type: 'text', value: 'Text' }].concat(STYLE, ALIGN) },
    value: { name: 'Sensor value', w: 0.2, h: 0.04, props: [
      { key: 'entity', label: 'Entity', type: 'entity', value: '' },
      { key: 'attribute', label: 'Attribute (blank = state)', type: 'attribute', value: '' },
      { key: 'format', label: 'Show as', type: 'select', value: 'auto',
        options: [['auto', 'As is'], ['number', 'Number'], ['time', 'Time of day']] },
      { key: 'decimals', label: 'Decimals', type: 'number', value: 0 },
      { key: 'before', label: 'Text before', type: 'text', value: '' },
      { key: 'after', label: 'Text after', type: 'text', value: '' },
      { key: 'units', label: 'Show unit', type: 'bool', value: true },
      { key: 'friendly', label: 'Friendly wording', type: 'bool', value: true },
      { key: 'wording', label: 'Own wording, like on=Busy, off=Free', type: 'text', value: '' },
      { key: 'icon', label: 'Icon', type: 'select', value: '', options: ICONS },
      { key: 'iconSide', label: 'Icon position', type: 'select', value: 'left', options: [['left', 'Before the text'], ['right', 'After the text']] }].concat(STYLE, ALIGN) },
    button: { name: 'Button', w: 0.28, h: 0.09, props: [
      { key: 'action', label: 'When tapped', type: 'select', value: 'toggle', options: [
        ['toggle', 'Turn on or off'], ['on', 'Turn on'], ['off', 'Turn off'], ['run', 'Run scene, script or automation'],
        ['lock', 'Lock'], ['unlock', 'Unlock'], ['open', 'Open'], ['close', 'Close'], ['display', 'Show another display']] },
      { key: 'entity', label: 'Entity', type: 'entity', value: '' },
      { key: 'target', label: 'Display to show', type: 'display', value: '' },
      { key: 'label', label: 'Label (blank = entity name)', type: 'text', value: '' },
      { key: 'icon', label: 'Icon', type: 'select', value: 'bulb', options: ICONS },
      { key: 'showState', label: 'Show state', type: 'bool', value: true },
      { key: 'confirm', label: 'Ask for a second tap', type: 'bool', value: false },
      { key: 'onColor', label: 'Color when on', type: 'color', value: '#FFC857' },
      { key: 'radius', label: 'Corner radius', type: 'number', value: 24, min: 0, max: 500 }].concat(STYLE) },
    camera: { name: 'Camera', w: 0.6, h: 0.18, props: [
      { key: 'entity', label: 'Camera', type: 'entity', domain: 'camera', value: '' },
      { key: 'interval', label: 'Seconds between pictures', type: 'number', value: 10, min: 1, max: 3600 },
      { key: 'fade', label: 'Fade when the picture changes, for a slideshow', type: 'bool', value: false }, FIT] },
    graph: { name: 'Graph', w: 0.6, h: 0.12, props: [
      { key: 'entity', label: 'Entity (a number)', type: 'entity', value: '' },
      { key: 'hours', label: 'Hours', type: 'number', value: 24, min: 1, max: 168 },
      { key: 'line', label: 'Line width', type: 'number', value: 4, min: 1, max: 40 },
      { key: 'fill', label: 'Shade below the line', type: 'bool', value: true },
      { key: 'labels', label: 'Show high and low', type: 'bool', value: true }].concat(STYLE) },
    weather: { name: 'Weather now', w: 0.24, h: 0.05, props: [
      { key: 'entity', label: 'Weather entity', type: 'entity', domain: 'weather', value: '' },
      { key: 'sensor', label: 'Temperature from your own sensor (blank = weather service)', type: 'entity', value: '' }
    ].concat(STYLE, ALIGN) },
    forecast: { name: 'Forecast', w: 0.42, h: 0.11, props: [
      { key: 'entity', label: 'Weather entity', type: 'entity', domain: 'weather', value: '' },
      { key: 'days', label: 'Days', type: 'number', value: 4, min: 1, max: 10 }].concat(STYLE) },
    doors: { name: 'Doors', w: 0.95, h: 0.07, props: [
      { key: 'entities', label: 'Doors and windows', type: 'entities', named: true, locks: true, value: [] },
      { key: 'openColor', label: 'Open / unlocked / unknown color', type: 'color', value: '#FF9F43' }
    ].concat(STYLE) },
    calendar: { name: 'Calendar', w: 1, h: 0.48, props: [
      { key: 'entities', label: 'Calendars', type: 'entities', domain: 'calendar', colored: true, value: [] },
      { key: 'weeks', label: 'Weeks', type: 'number', value: 2, min: 1, max: 6 },
      { key: 'hidePast', label: 'Hide events once they are over', type: 'bool', value: false },
      { key: 'resize', label: 'Height', type: 'select', value: 'down', options: [
        ['down', 'Follows events, grows down'], ['up', 'Follows events, grows up'], ['fixed', 'Stays as I set it']] },
      { key: 'stop', label: 'Stop growing at', type: 'select', value: 'edge', when: growing, options: [
        ['edge', 'Edge of the screen'], ['middle', 'Middle of the screen'], ['line', 'A line I set']] },
      { key: 'stopAt', label: 'Line, measured from the top', type: 'number', value: 480, min: 0, max: 8000,
        when: function (w) { return growing(w) && w.stop === 'line'; } },
      { key: 'textSize', label: 'Event text size %', type: 'number', value: 100, min: 50, max: 250 },
      { key: 'dateSize', label: 'Date and weekday size %', type: 'number', value: 100, min: 50, max: 200 },
      { key: 'header', label: 'Show weekday letters', type: 'bool', value: true },
      { key: 'todayColor', label: 'Today color', type: 'color', value: '#B3261E' }].concat(STYLE) },
    photos: { name: 'Photos', w: 1, h: 0.5, props: [
      { key: 'folder', label: 'Media folder', type: 'folder', value: '' },
      { key: 'interval', label: 'Seconds per photo', type: 'number', value: 30, min: 3, max: 86400 },
      FIT,
      { key: 'shuffle', label: 'Shuffle', type: 'bool', value: true }] },
    countdown: { name: 'Countdown', w: 0.6, h: 0.03, props: [
      { key: 'name', label: 'Counting down to', type: 'text', value: 'Christmas' },
      { key: 'on', label: 'Date each year, as month-day', type: 'text', value: '12-25' },
      { key: 'onDay', label: 'Text on the day', type: 'text', value: 'Merry Christmas!' },
      { key: 'stay', label: 'Days to keep that text', type: 'number', value: 1, min: 1, max: 60 }].concat(STYLE, ALIGN) },
    lights: { name: 'String of lights', w: 1, h: 1, through: true, props: [
      { key: 'colors', label: 'Bulbs', type: 'select', value: 'classic', options: [['classic', 'Red, green, gold, blue and warm white'],
        ['redgreen', 'Red and green'], ['warm', 'Warm white'], ['ice', 'Ice blue and white'], ['usa', 'Red, white and blue'], ['pink', 'Pink and red'], ['pastel', 'Pastel'], ['halloween', 'Orange and purple'], ['autumn', 'Autumn']] },
      { key: 'where', label: 'Hang them', type: 'select', value: 'around', options: [['around', 'All the way around'], ['top', 'Along the top'], ['sides', 'Top and sides']] },
      { key: 'size', label: 'Bulb size', type: 'number', value: 42, min: 16, max: 200 },
      { key: 'speed', label: 'Twinkle', type: 'select', value: 'slow', options: [['slow', 'Slow'], ['fast', 'Faster'], ['still', 'Steady, no twinkle']] }] },
    snow: { name: 'Falling snow', w: 1, h: 1, through: true, props: [
      { key: 'amount', label: 'Flakes', type: 'number', value: 60, min: 1, max: 300 },
      { key: 'size', label: 'Flake size', type: 'number', value: 10, min: 3, max: 60 },
      { key: 'speed', label: 'Falls', type: 'select', value: 'slow', options: [['slow', 'Slowly'], ['fast', 'Faster']] },
      { key: 'opacity', label: 'Brightness %', type: 'number', value: 80, min: 5, max: 100 }] },
    sparkle: { name: 'Sparkling edges', w: 1, h: 1, through: true, props: [
      { key: 'colors', label: 'Colors', type: 'select', value: 'goldsilver', options: GLITTERS },
      { key: 'where', label: 'Sparkle', type: 'select', value: 'around', options: [['around', 'All the way around'], ['top', 'Along the top'], ['sides', 'Top and sides'], ['all', 'Everywhere']] },
      { key: 'amount', label: 'Sparkles', type: 'number', value: 90, min: 1, max: 300 },
      { key: 'size', label: 'Sparkle size', type: 'number', value: 40, min: 8, max: 120 },
      { key: 'speed', label: 'Twinkle', type: 'select', value: 'slow', options: [['slow', 'Slow'], ['fast', 'Faster']] }] },
    confetti: { name: 'Falling confetti', w: 1, h: 1, through: true, props: [
      { key: 'colors', label: 'Colors', type: 'select', value: 'goldsilver', options: GLITTERS },
      { key: 'amount', label: 'Pieces', type: 'number', value: 45, min: 1, max: 200 },
      { key: 'size', label: 'Size', type: 'number', value: 16, min: 4, max: 60 },
      { key: 'speed', label: 'Falls', type: 'select', value: 'slow', options: [['slow', 'Slowly'], ['fast', 'Faster']] },
      { key: 'opacity', label: 'Brightness %', type: 'number', value: 90, min: 5, max: 100 }] },
    fireworks: { name: 'Fireworks', w: 1, h: 1, through: true, props: [
      { key: 'when', label: 'Show them', type: 'select', value: 'date', options: [['date', 'On the date below'], ['always', 'All the time']] },
      { key: 'on', label: 'Date each year, as month-day', type: 'text', value: '01-01' },
      { key: 'start', label: 'Start at, 24-hour time', type: 'text', value: '00:00' },
      { key: 'minutes', label: 'Minutes they last', type: 'number', value: 15, min: 1, max: 1440 },
      { key: 'colors', label: 'Colors', type: 'select', value: 'bright', options: GLITTERS },
      { key: 'size', label: 'Burst size', type: 'number', value: 260, min: 40, max: 800 }] },
    drift: { name: 'Drifting shapes', w: 1, h: 1, through: true, props: [
      { key: 'shape', label: 'Shape', type: 'select', value: 'hearts', options: [['hearts', 'Hearts, rising'], ['balloons', 'Balloons, rising'], ['shamrocks', 'Shamrocks, falling'], ['petals', 'Petals, falling'], ['leaves', 'Autumn leaves, falling'], ['bats', 'Bats, flying across']] },
      { key: 'amount', label: 'How many', type: 'number', value: 24, min: 1, max: 120 },
      { key: 'size', label: 'Size', type: 'number', value: 44, min: 8, max: 200 },
      { key: 'speed', label: 'Moves', type: 'select', value: 'slow', options: [['slow', 'Slowly'], ['fast', 'Faster']] },
      { key: 'opacity', label: 'Brightness %', type: 'number', value: 90, min: 5, max: 100 }] },
    row: { name: 'Row of shapes', w: 0.9, h: 0.05, props: [
      { key: 'shape', label: 'Shape', type: 'select', value: 'pumpkins', options: [['jacks', 'Pumpkins with faces'], ['pumpkins', 'Pumpkins'], ['eggs', 'Easter eggs'], ['hearts', 'Hearts'], ['shamrocks', 'Shamrocks'], ['leaves', 'Autumn leaves']] },
      { key: 'gap', label: 'Space between %', type: 'number', value: 20, min: 0, max: 500 },
      { key: 'opacity', label: 'Brightness %', type: 'number', value: 100, min: 5, max: 100 }] },
    birthday: { name: 'Birthday greeting', w: 0.6, h: 0.03, props: [
      { key: 'text', label: 'Greeting', type: 'text', value: 'Happy Birthday' },
      { key: 'list', label: 'Names with month-day, like Ann 3-14, Bob 7-2', type: 'text', value: '' }].concat(STYLE, ALIGN) },
    box: { name: 'Box or line', w: 0.95, h: 0.004, props: [COLOR,
      { key: 'opacity', label: 'Opacity %', type: 'number', value: 100, min: 0, max: 100 },
      { key: 'radius', label: 'Corner radius', type: 'number', value: 0, min: 0, max: 500 }] }
  };

  // Any piece can change color or hide depending on an entity.
  Object.keys(TYPES).forEach(function (t) {
    TYPES[t].props.push({ key: 'rules', label: 'Conditions', type: 'rules', value: [] });
  });

  // ---- Helpers
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function isNum(v) { return v !== null && v !== undefined && v !== '' && isFinite(v); }
  function num(v, decimals) { return isNum(v) ? Number(v).toFixed(decimals || 0).replace(/^-(0(\.0*)?)$/, '$1') : '--'; }
  function clockText(d, h24) {
    return h24 ? two(d.getHours()) + ':' + two(d.getMinutes())
      : (d.getHours() % 12 || 12) + ':' + two(d.getMinutes());
  }
  function timeText(d) { return clockText(d) + (d.getHours() < 12 ? 'am' : 'pm'); }
  function localDate(s) { // "2026-12-21" as local midnight; Date() would read it as UTC
    var p = s.split('-');
    return new Date(+p[0], p[1] - 1, +p[2]);
  }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }

  function stateOf(data, id) { return (id && data.states && data.states[id]) || null; }

  // Anything not recognised is Unknown, never Closed.
  function doorState(s) {
    var v = s ? s.state : null;
    if (v === 'off' || v === 'closed') return 'Closed';
    if (v === 'on' || v === 'open' || v === 'opening' || v === 'closing') return 'Open';
    return 'Unknown';
  }

  // Padlock for a door's lock. On its way or jammed counts as unlocked; not known gets the question mark.
  function lockIcon(s) { return !s || missing(s.state) ? '?' : s.state === 'locked' ? 'lock' : 'unlocked'; }
  // Picture for a door, garage door or window, by the kind of sensor. Unknown gets the question mark.
  function doorIcon(s, state) {
    if (state === 'Unknown') return '?';
    var kind = s.attributes && s.attributes.device_class;
    return (kind === 'garage_door' || kind === 'garage' ? 'garage' : kind === 'window' ? 'window' : 'door') + (state === 'Open' ? '-open' : '');
  }

  // Wording for on / off, by the kind of sensor
  var WORDS = { door: 'Open|Closed', garage_door: 'Open|Closed', window: 'Open|Closed', opening: 'Open|Closed',
    motion: 'Motion|Clear', occupancy: 'Occupied|Clear', presence: 'Home|Away', moisture: 'Wet|Dry', smoke: 'Smoke|Clear',
    gas: 'Gas|Clear', carbon_monoxide: 'CO found|Clear', battery: 'Low|Normal', battery_charging: 'Charging|Not charging',
    connectivity: 'Connected|Disconnected', plug: 'Plugged in|Unplugged', lock: 'Unlocked|Locked', problem: 'Problem|OK',
    safety: 'Unsafe|Safe', tamper: 'Tampering|Clear', vibration: 'Vibration|Clear', sound: 'Sound|Quiet', light: 'Light|Dark',
    cold: 'Cold|Normal', heat: 'Hot|Normal', moving: 'Moving|Still', running: 'Running|Not running', power: 'Power|No power',
    update: 'Update ready|Up to date' };
  function missing(v) { return v === null || v === undefined || v === '' || v === 'unavailable' || v === 'unknown'; }
  function friendly(v, s, own) {
    var i, pair, list = (own || '').split(',');
    for (i = 0; i < list.length; i++) {
      pair = list[i].split('=');
      if (pair.length === 2 && pair[0].trim().toLowerCase() === String(v).toLowerCase()) return pair[1].trim();
    }
    var w = s && WORDS[s.attributes.device_class];
    if (w && (v === 'on' || v === 'off')) return w.split('|')[v === 'on' ? 0 : 1];
    if (v === 'not_home') return 'Away';
    if (!/^[a-z][a-z0-9_]*$/.test(v)) return String(v); // already written for people
    v = v.replace(/_/g, ' ');
    return v.charAt(0).toUpperCase() + v.slice(1);
  }

  // With no current value, only "has no value" is true: missing news is not good news.
  function holds(r, data) {
    var s = stateOf(data, r.entity), v = s ? (r.attribute ? s.attributes[r.attribute] : s.state) : null;
    if (r.op === 'missing') return missing(v);
    if (missing(v)) return false;
    var want = String(r.value === undefined ? '' : r.value).trim().toLowerCase();
    if (r.op === 'above') return want !== '' && isNum(v) && Number(v) > Number(want);
    if (r.op === 'below') return want !== '' && isNum(v) && Number(v) < Number(want);
    var same = String(v).toLowerCase() === want || (!r.attribute && friendly(String(v), s).toLowerCase() === want)
      || (want !== '' && isNum(v) && isNum(want) && Number(v) === Number(want));
    return r.op === 'isnot' ? !same : same;
  }
  // The piece with its defaults and conditions applied, or null when hidden.
  function settle(w, data) {
    var o = create(w.type), k, hidden = false;
    for (k in w) o[k] = w[k];
    o.rules.forEach(function (r) {
      if (!r.entity) return;
      var yes = holds(r, data);
      if (r.then === 'show' ? !yes : r.then === 'hide' && yes) hidden = true;
      if (r.then === 'color' && yes) { o.color = r.color; o.onColor = r.color; }
    });
    return hidden ? null : o;
  }

  // ---- Icons: shapes in a 100 x 100 box.
  // M move, L line, C curve, A arc (cx, cy, r, from, to in degrees, clockwise), Z close
  function circle(x, y, r) { return [['M', x + r, y], ['A', x, y, r, 0, 360], ['Z']]; }
  function cloud(x, y, w) {
    var r = 0.17 * w;
    return [['M', x + r, y + 0.27 * w], ['L', x + w - r, y + 0.27 * w],
      ['A', x + w - r, y + 0.27 * w + r, r, -90, 90], ['L', x + r, y + 0.27 * w + 2 * r],
      ['A', x + r, y + 0.27 * w + r, r, 90, 270], ['Z']]
      .concat(circle(x + 0.42 * w, y + 0.25 * w, 0.25 * w), circle(x + 0.71 * w, y + 0.31 * w, 0.17 * w));
  }
  function moon(x, y, r) {
    return [['M', x + r * 0.17, y - r * 0.985], ['A', x, y, r, -80, -350],
      ['C', x + r * 0.62, y + r * 0.62, x - r * 0.42, y - r * 0.1, x + r * 0.17, y - r * 0.985], ['Z']];
  }
  function lines(list) {
    var d = [];
    list.forEach(function (s) { d.push(['M', s[0], s[1]], ['L', s[2], s[3]]); });
    return d;
  }
  function sun(x, y, r) {
    var rays = [];
    for (var i = 0; i < 8; i++) {
      var c = Math.cos(i * Math.PI / 4), s = Math.sin(i * Math.PI / 4);
      rays.push([x + 1.45 * r * c, y + 1.45 * r * s, x + 1.9 * r * c, y + 1.9 * r * s]);
    }
    return [{ fill: circle(x, y, r) }, { stroke: lines(rays), lw: 6 }];
  }
  function flake(x, y) {
    var out = [];
    for (var i = 0; i < 3; i++) {
      var c = 6 * Math.cos(i * Math.PI / 3), s = 6 * Math.sin(i * Math.PI / 3);
      out.push([x - c, y - s, x + c, y + s]);
    }
    return out;
  }
  function icon(name, night) {
    var top = { fill: cloud(8, 4, 84) };
    var rain = [[32, 68, 27, 84], [53, 68, 48, 84], [74, 68, 69, 84]];
    var bolt = { stroke: [['M', 54, 64], ['L', 43, 79], ['L', 57, 79], ['L', 46, 95]], lw: 5 };
    if (/^wind(?!ow)/.test(name)) name = 'windy'; // the National Weather Service sometimes says just "wind_"
    switch (name) {
      case 'sunny': return sun(50, 50, 23);
      case 'clear-night': return [{ fill: moon(50, 50, 36) }];
      case 'cloudy': return [{ fill: cloud(0, 10, 66), alpha: 0.5 }, { fill: cloud(20, 36, 80) }];
      case 'partlycloudy': return (night ? [{ fill: moon(68, 30, 24), alpha: 0.7 }]
        : sun(66, 32, 16).map(function (s) { s.alpha = 0.7; return s; })).concat([{ fill: cloud(4, 42, 78) }]);
      case 'rainy': return [top, { stroke: lines(rain), lw: 5 }];
      case 'pouring': return [top, { stroke: lines([[28, 66, 20, 94], [44, 66, 36, 94], [60, 66, 52, 94], [76, 66, 68, 94]]), lw: 5 }];
      case 'snowy': return [top, { stroke: lines(flake(28, 74).concat(flake(50, 87), flake(72, 74))), lw: 3.5 }];
      case 'snowy-rainy': return [top, { stroke: lines([rain[0], rain[2]].concat(flake(50, 80))), lw: 4 }];
      case 'hail': return [top, { fill: circle(28, 74, 5).concat(circle(50, 87, 5), circle(72, 74, 5)) }];
      case 'lightning': return [top, bolt];
      case 'lightning-rainy': return [top, bolt, { stroke: lines([[28, 68, 23, 84], [78, 68, 73, 84]]), lw: 5 }];
      case 'fog': return [top, { stroke: lines([[12, 68, 88, 68], [22, 80, 78, 80], [12, 92, 88, 92]]), lw: 5 }];
      case 'windy': return [{ lw: 6, stroke: [
        ['M', 8, 38], ['L', 62, 38], ['A', 62, 28, 10, 90, -130],
        ['M', 8, 54], ['L', 82, 54], ['A', 82, 44, 10, 90, -130],
        ['M', 8, 70], ['L', 54, 70], ['A', 54, 80, 10, -90, 130]] }];
      case 'bulb': return [{ fill: [['M', 36, 70], ['C', 36, 58, 20, 54, 20, 34], ['A', 50, 34, 30, 180, 360],
        ['C', 80, 54, 64, 58, 64, 70], ['Z']] }, { stroke: lines([[39, 81, 61, 81], [44, 93, 56, 93]]), lw: 7 }];
      case 'power': return [{ stroke: [['M', 29.8, 27], ['A', 50, 54, 34, -127, -413], ['M', 50, 10], ['L', 50, 50]], lw: 9 }];
      case 'lock': case 'unlocked': return [{ fill: [['M', 27, 44], ['L', 73, 44], ['C', 80, 44, 84, 48, 84, 55], ['L', 84, 85], ['C', 84, 92, 80, 96, 73, 96],
          ['L', 27, 96], ['C', 20, 96, 16, 92, 16, 85], ['L', 16, 55], ['C', 16, 48, 20, 44, 27, 44], ['Z']] },
        { stroke: name === 'lock' ? [['M', 31, 44], ['L', 31, 26], ['A', 50, 26, 19, 180, 360], ['L', 69, 44]]
          : [['M', 31, 44], ['L', 31, 24], ['A', 50, 24, 19, 180, 335]], lw: 10 },
        { fill: circle(50, 65, 7), color: '#000000' }, { stroke: lines([[50, 66, 50, 80]]), lw: 6, color: '#000000' }];
      case 'garage': return [{ stroke: [['M', 10, 90], ['L', 10, 40], ['L', 50, 12], ['L', 90, 40], ['L', 90, 90]], lw: 8 },
        { stroke: lines([[28, 54, 72, 54], [28, 71, 72, 71], [28, 88, 72, 88]]), lw: 8 }];
      case 'play': return [{ fill: [['M', 24, 10], ['L', 86, 50], ['L', 24, 90], ['Z']] }];
      case 'star': return [{ fill: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (i) {
        var r = i % 2 ? 19 : 46, a = (i * 36 - 90) * Math.PI / 180;
        return [i ? 'L' : 'M', 50 + r * Math.cos(a), 53 + r * Math.sin(a)];
      }).concat([['Z']]) }];
      case 'drop': return [{ fill: [['M', 50, 2], ['C', 60, 25, 84, 45, 84, 66], ['C', 84, 86, 68, 98, 50, 98],
        ['C', 32, 98, 16, 86, 16, 66], ['C', 16, 45, 40, 25, 50, 2], ['Z']] }];
      case 'gauge': return [{ stroke: [['M', 16.2, 80], ['A', 50, 58, 40, 147, 393]], lw: 11 },
        { stroke: lines([[50, 60, 68, 36]]), lw: 10 }];
      case 'sunrise': return [{ fill: [['M', 26, 78], ['A', 50, 78, 24, 180, 360], ['Z']] },
        { stroke: lines([[6, 90, 94, 90], [50, 8, 50, 40], [50, 8, 38, 20], [50, 8, 62, 20]]), lw: 6 }];
      case 'garage-open': return [{ stroke: [['M', 10, 90], ['L', 10, 40], ['L', 50, 12], ['L', 90, 40], ['L', 90, 90]], lw: 8 },
        { stroke: lines([[28, 50, 72, 50]]), lw: 8 }];
      case 'door': return [{ fill: [['M', 22, 94], ['L', 22, 5], ['L', 78, 5], ['L', 78, 94], ['Z']] },
        { stroke: lines([[8, 94, 92, 94]]), lw: 6 }, { fill: circle(66, 52, 5), color: '#000000' }];
      case 'door-open': return [{ stroke: [['M', 8, 94], ['L', 22, 94], ['L', 22, 6], ['L', 78, 6], ['L', 78, 94], ['L', 92, 94]], lw: 6 },
        { fill: [['M', 22, 6], ['L', 56, 20], ['L', 56, 100], ['L', 22, 94], ['Z']] }, { fill: circle(48, 60, 4.5), color: '#000000' }];
      case 'window': return [{ stroke: [['M', 18, 8], ['L', 82, 8], ['L', 82, 92], ['L', 18, 92], ['Z']].concat(lines([[18, 50, 82, 50], [50, 8, 50, 92]])), lw: 7 }];
      case 'window-open': return [{ stroke: [['M', 18, 8], ['L', 82, 8], ['L', 82, 92], ['L', 18, 92], ['Z']].concat(lines([[18, 40, 82, 40], [18, 52, 82, 52]])), lw: 7 }];
      case 'exceptional': return [{ stroke: circle(50, 50, 47).concat(lines([[50, 24, 50, 56]])), lw: 7 }, { fill: circle(50, 74, 6) }];
      default: return [{ stroke: circle(50, 50, 47), lw: 5 }, // question mark
        { stroke: [['M', 36, 40], ['A', 50, 40, 14, 180, 395], ['C', 57, 53, 50, 54, 50, 62]], lw: 6 },
        { fill: circle(50, 75, 4.5) }];
    }
  }

  // ---- Drawing
  var widths = {}, widthCount = 0;
  function Painter(host) { this.host = host; this.out = []; }
  Painter.prototype = {
    text: function (st, x, y, size, text, align, extra) { // y is the baseline
      var c = { op: 'text', x: x, y: y, text: text, font: st.font, size: size,
        weight: +st.weight || 400, color: st.color, align: align || 'left', alpha: 1 };
      if (extra) for (var k in extra) c[k] = extra[k];
      if (this.shadow) {
        var s = {}, by = Math.max(1, size * 0.035);
        for (k in c) s[k] = c[k];
        s.x += by; s.y += by; s.color = '#000000'; s.alpha = 0.6 * c.alpha;
        this.out.push(s);
      }
      this.out.push(c);
    },
    width: function (st, size, text) { // widths are remembered: a full calendar asks for hundreds
      var key = (st.font || 'Sans') + '|' + (+st.weight || 400) + '|' + text;
      if (widths[key] === undefined) {
        if (++widthCount > 5000) { widths = {}; widthCount = 0; }
        widths[key] = this.host.measure(text, st.font || 'Sans', 100, +st.weight || 400);
      }
      return widths[key] * size / 100;
    },
    cap: function (st, size) { return this.host.cap(st.font || 'Sans', size, +st.weight || 400); },
    rect: function (x, y, w, h, fill, r, alpha) {
      this.out.push({ op: 'rect', x: x, y: y, w: w, h: h, fill: fill, r: r || 0, alpha: alpha === undefined ? 1 : alpha });
    },
    icon: function (name, x, y, s, color, night) {
      var self = this;
      var put = function (by, shade) {
        icon(name, night).forEach(function (i) {
          self.out.push({ op: 'path', x: x + by, y: y + by, s: s / 100, d: i.fill || i.stroke, fill: !!i.fill,
            lw: i.lw || 0, color: shade || i.color || color, alpha: (i.alpha || 1) * (shade ? 0.4 : 1) });
        });
      };
      if (this.shadow) put(Math.max(1, s * 0.025), '#000000');
      put(0);
    },
    // Largest size at which text fits in w x h, by capital height.
    fit: function (st, text, w, h) {
      return Math.max(1, Math.min(h / (this.cap(st, 100) / 100) * 0.94, w / (this.width(st, 100, text) / 100 || 1)));
    },
    clipText: function (st, size, text, w) {
      if (this.width(st, size, text) <= w) return text;
      while (text && this.width(st, size, text + '…') > w) text = text.slice(0, -1);
      return text.replace(/\s+$/, '') + '…';
    },
    wrap: function (st, size, text, w, max, indent) { // indent: room taken at the start of the first row
      var rows = [], row = '', words = text.split(/\s+/);
      for (var i = 0; i < words.length; i++) {
        var next = row ? row + ' ' + words[i] : words[i];
        if (row && this.width(st, size, next) > w - (rows.length ? 0 : indent || 0)) {
          if (rows.length === max - 1) { row = row + ' ' + words.slice(i).join(' '); break; }
          rows.push(row);
          row = words[i];
        } else row = next;
      }
      rows.push(row);
      var self = this;
      return rows.map(function (r, i) { return self.clipText(st, size, r, w - (i ? 0 : indent || 0)); });
    }
  };

  function startX(o, total) {
    return o.align === 'left' ? o.x : o.align === 'right' ? o.x + o.w - total : o.x + (o.w - total) / 2;
  }

  // One line that fills its box. "ref" is the widest text expected, so the size stays put.
  function line(p, o, text, ref) {
    var size = p.fit(o, ref && p.width(o, 100, ref) > p.width(o, 100, text) ? ref : text, o.w, o.h);
    p.text(o, startX(o, p.width(o, size, text)), o.y + (o.h + p.cap(o, size)) / 2, size, text);
  }

  // ---- Pieces that move all the time. Each gives small parts, every part with the box it stays inside,
  // so the Pi repaints only the parts that changed instead of the whole screen.
  var BULBS = { classic: ['#FF3B30', '#2FD15B', '#FFC23D', '#3F8CFF', '#FFE2B0'], redgreen: ['#FF3B30', '#2FD15B'],
    warm: ['#FFD9A0'], ice: ['#8FD3FF', '#F2FAFF'], usa: ['#FF3B40', '#F6F8FF', '#3F74FF'], pink: ['#FF5C8A', '#FFC2D4', '#FF2F4E'],
    pastel: ['#FFB3CF', '#FFE9A3', '#A9E8C0', '#A9D4FF', '#D3B8FF'], halloween: ['#FF8A1F', '#A95BFF'], autumn: ['#FF8A2B', '#E2502B', '#FFC23D', '#B5651D'] };
  function chance(i, k) { var v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); } // the same every time
  function shade(color, by) {
    return '#' + [1, 3, 5].map(function (i) { return two16(Math.round(parseInt(color.substr(i, 2), 16) * by)); }).join('');
  }
  function two16(n) { return (n < 16 ? '0' : '') + n.toString(16); }
  // Where the bulbs hang: u runs along the wire, v points into the display.
  var hung = {}; // worked out once: it stays the same until the piece is changed
  function strings(o) {
    var key = [o.x, o.y, o.w, o.h, o.where, o.size].join();
    if (hung.key !== key) hung = { key: key, list: hang(o) };
    return hung.list;
  }
  function hang(o) {
    var x = o.x, y = o.y, r = o.x + o.w, b = o.y + o.h, all = [
      { len: o.w, at: function (u, v) { return [x + u, y + v]; } }, { len: o.h, at: function (u, v) { return [r - v, y + u]; } },
      { len: o.w, at: function (u, v) { return [r - u, b - v]; } }, { len: o.h, at: function (u, v) { return [x + v, b - u]; } }];
    var use = o.where === 'top' ? [0] : o.where === 'sides' ? [0, 1, 3] : [0, 1, 2, 3], n = 0;
    return use.map(function (k) {
      var s = all[k], z = Math.max(8, +o.size || 42), skip = k % 2 ? z * 1.2 : 0, room = s.len - 2 * skip; // the sides leave the corners to the top and bottom
      var count = Math.max(1, Math.round(room / (z * 1.75)));
      s.bulbs = [];
      for (var i = 0; i < count; i++) {
        var b = { u: skip + (i + 0.5) * room / count, n: n++ };
        b.glass = glass(s, b.u, z).map(function (c) { return c.map(function (v) { return isNum(v) ? Math.round(v * 10) / 10 : v; }); });
        s.bulbs.push(b);
      }
      return s;
    });
  }
  function glass(s, u, z) {
    var at = function (a, v) { return s.at(u + a * z, v * z); }, c = function (a, b, d) { return ['C'].concat(a, b, d); };
    return [['M'].concat(at(-0.13, 0.36)), c(at(-0.38, 0.5), at(-0.34, 0.82), at(0, 1.1)), c(at(0.34, 0.82), at(0.38, 0.5), at(0.13, 0.36)), ['Z']];
  }
  // sprites: what moves, drawn around its own middle. moves: where each one is now, as sprite, x, y, strength, and so on.
  var LIVE = {
    lights: {
      sprites: function (o) {
        var out = [], z = Math.max(8, +o.size || 42), colors = BULBS[o.colors] || BULBS.classic;
        strings(o).forEach(function (s) {
          s.bulbs.forEach(function (b) {
            var c = s.at(b.u, 0.7 * z), r = z * 1.05, shine = s.at(b.u - 0.09 * z, 0.62 * z), q = z * 0.07, color = colors[b.n % colors.length];
            out[b.n] = { box: [c[0] - r, c[1] - r, 2 * r, 2 * r], cmds: [
              { op: 'glow', x: c[0], y: c[1], r: r, core: 0, color: color, alpha: 0.6 },
              { op: 'path', x: 0, y: 0, s: 1, d: b.glass, fill: true, lw: 0, color: color, alpha: 1 },
              { op: 'glow', x: shine[0], y: shine[1], r: 2.4 * q, core: 0.2, color: '#FFFFFF', alpha: 0.75 }] };
          });
        });
        return out;
      },
      moves: function (o, t) {
        var out = [], pace = o.speed === 'fast' ? 0.45 : 1;
        strings(o).forEach(function (s) {
          s.bulbs.forEach(function (b) {
            var long = (3.5 + 4 * chance(b.n, 1)) * pace, wave = 0.5 + 0.5 * Math.sin(2 * Math.PI * (t / 1000 / long + chance(b.n, 2)));
            out.push(b.n, 0, 0, o.speed === 'still' ? 1 : Math.round((0.12 + 0.88 * wave) * 20) / 20); // in steps, so not every bulb changes each time
          });
        });
        return out;
      }
    },
    snow: {
      sprites: function (o) {
        var out = [], many = flakes(o), bright = Math.max(0.05, Math.min(1, (+o.opacity || 80) / 100));
        for (var i = 0; i < many; i++) {
          var near = chance(i, 3), r = Math.max(2, +o.size || 10) * (0.35 + 0.65 * near); // near flakes are larger and fall faster
          out.push({ box: [-r, -r, 2 * r, 2 * r], cmds: [{ op: 'glow', x: 0, y: 0, r: r, core: 0.35, color: '#FFFFFF', alpha: bright * (0.45 + 0.55 * near) }] });
        }
        return out;
      },
      moves: function (o, t) {
        var out = [], many = flakes(o), size = Math.max(2, +o.size || 10), pace = o.speed === 'fast' ? 2.2 : 1;
        for (var i = 0; i < many; i++) {
          var near = chance(i, 3), r = size * (0.35 + 0.65 * near), way = o.h + 2 * r;
          var gone = t / 1000 * (22 + 34 * near) * pace + chance(i, 4) * way, turn = Math.floor(gone / way);
          var x = o.x + chance(i + turn % 997 * 7, 5) * o.w + Math.sin(t / 1000 * (0.25 + 0.4 * chance(i, 6)) + 6.3 * chance(i, 7)) * size * 2.2;
          out.push(i, Math.round(x * 100) / 100, Math.round((o.y - r + gone % way) * 100) / 100, 1);
        }
        return out;
      }
    },
    // Stars that light up near the edges, go out, and come back somewhere else.
    sparkle: {
      sprites: function (o) {
        var out = [], z = Math.max(4, (+o.size || 40) / 2);
        GLITTER(o).forEach(function (color) {
          STARS.forEach(function (part) {
            var r = z * part, c = r * 0.1;
            out.push({ box: [-r, -r, 2 * r, 2 * r], cmds: [
              { op: 'glow', x: 0, y: 0, r: r * 0.75, core: 0, color: color, alpha: 0.45 },
              { op: 'path', x: 0, y: 0, s: 1, d: [['M', 0, -r], ['C', c, -c, c, -c, r, 0], ['C', c, c, c, c, 0, r], ['C', -c, c, -c, c, -r, 0], ['C', -c, -c, -c, -c, 0, -r], ['Z']], fill: true, lw: 0, color: color, alpha: 1 },
              { op: 'glow', x: 0, y: 0, r: r * 0.28, core: 0.3, color: '#FFFFFF', alpha: 0.95 }] });
          });
        });
        return out;
      },
      moves: function (o, t) {
        var out = [], many = Math.max(1, Math.min(300, +o.amount || 90)), kinds = GLITTER(o).length * STARS.length, deep = Math.max(4, +o.size || 40) * 1.7;
        var sides = o.where === 'top' ? [o.w] : o.where === 'sides' ? [o.w, o.h, o.h] : [o.w, o.h, o.h, o.w], all = sides.reduce(function (a, b) { return a + b; }, 0);
        for (var i = 0; i < many; i++) {
          var long = (2.6 + 3.4 * chance(i, 1)) * (o.speed === 'fast' ? 0.45 : 1), gone = t / 1000 / long + chance(i, 2), turn = Math.floor(gone) % 9973, k = i + turn * 31;
          var u = chance(k, 3) * all, v = Math.pow(chance(k, 4), 1.8) * deep + 3, side = 0, x, y;
          while (side < sides.length - 1 && u >= sides[side]) u -= sides[side++];
          if (o.where === 'all') { x = chance(k, 3) * o.w; y = chance(k, 4) * o.h; }
          else if (side === 0) { x = u; y = v; }
          else if (side === 3) { x = u; y = o.h - v; }
          else { x = side === 1 ? v : o.w - v; y = u; }
          var light = Math.pow(Math.sin(Math.PI * (gone - Math.floor(gone))), 2);
          out.push(Math.floor(chance(k, 5) * kinds) % kinds, Math.round(o.x + x), Math.round(o.y + y), Math.round(light * 20) / 20);
        }
        return out;
      }
    },
    // Bits of paper that turn over as they fall. Each way they can lie is a sprite.
    confetti: {
      sprites: function (o) {
        var out = [], bright = Math.max(0.05, Math.min(1, (+o.opacity || 90) / 100));
        GLITTER(o).forEach(function (color) {
          PAPERS.forEach(function (part) {
            for (var f = 0; f < TURNS; f++) {
              var z = Math.max(4, +o.size || 16) * part, flat = Math.cos(2 * Math.PI * f / TURNS), a = Math.PI * f / TURNS;
              var w = z / 2, h = z * 0.3 * Math.max(0.12, Math.abs(flat)), r = z * 0.6, cos = Math.cos(a), sin = Math.sin(a);
              var d = [[-w, -h], [w, -h], [w, h], [-w, h]].map(function (c, n) { return [n ? 'L' : 'M', Math.round((c[0] * cos - c[1] * sin) * 100) / 100, Math.round((c[0] * sin + c[1] * cos) * 100) / 100]; });
              out.push({ box: [-r, -r, 2 * r, 2 * r], cmds: [{ op: 'path', x: 0, y: 0, s: 1, d: d.concat([['Z']]), fill: true, lw: 0, color: shade(color, 0.62 + 0.38 * Math.abs(flat)), alpha: bright }] });
            }
          });
        });
        return out;
      },
      moves: function (o, t) {
        var out = [], many = Math.max(1, Math.min(200, +o.amount || 45)), kinds = GLITTER(o).length, size = Math.max(4, +o.size || 16), pace = o.speed === 'fast' ? 2.2 : 1;
        for (var i = 0; i < many; i++) {
          var near = Math.floor(chance(i, 3) * PAPERS.length), r = size * PAPERS[near] * 0.6, way = o.h + 2 * r;
          var gone = t / 1000 * (30 + 26 * chance(i, 8)) * pace + chance(i, 4) * way, turn = Math.floor(gone / way);
          var x = o.x + chance(i + turn % 997 * 7, 5) * o.w + Math.sin(t / 1000 * (0.5 + 0.6 * chance(i, 6)) + 6.3 * chance(i, 7)) * size * 1.6;
          var lie = Math.floor(t / 1000 * (7 + 6 * chance(i, 9)) * pace + chance(i, 10) * TURNS) % TURNS;
          out.push((i % kinds * PAPERS.length + near) * TURNS + lie, Math.round(x * 100) / 100, Math.round((o.y - r + gone % way) * 100) / 100, 1);
        }
        return out;
      }
    },
    fireworks: {
      sprites: function (o) {
        var r = Math.max(3, (+o.size || 260) / 25);
        return GLITTER(o).concat('#FFF1C9').map(function (color) {
          return { box: [-r, -r, 2 * r, 2 * r], cmds: [{ op: 'glow', x: 0, y: 0, r: r, core: 0.3, color: color, alpha: 1 }] };
        });
      },
      moves: function (o, t) {
        var out = [], kinds = GLITTER(o).length, reach = +o.size || 260, UP = 0.24;
        if (!bang(o, t)) return out;
        for (var s = 0; s < 3; s++) {
          var long = 3.1 + 0.5 * s, gone = t / 1000 / long + s / 3, turn = Math.floor(gone) % 9973, part = gone - Math.floor(gone), k = s + turn * 13;
          var x = o.x + o.w * (0.18 + 0.64 * chance(k, 1)), y = o.y + o.h * (0.32 + 0.34 * chance(k, 2)), far = reach * (0.7 + 0.3 * chance(k, 3)), color = Math.floor(chance(k, 4) * kinds) % kinds;
          for (var i = 0; i < SPARKS; i++) {
            if (part < UP) { // on its way up
              var rise = 1 - Math.pow(1 - part / UP, 2), lag = i * 0.02;
              out.push(kinds, Math.round(x), Math.round(y + (o.y + o.h * 0.95 - y) * (1 - Math.max(0, rise - lag))), i < 5 ? Math.round((0.8 - i * 0.15) * 20) / 20 : 0);
              continue;
            }
            var b = (part - UP) / (1 - UP), ring = i % 3 === 2 ? 0.55 : 1, nth = Math.floor(i / 3), a = 2 * Math.PI * ((ring === 1 ? (nth * 2 + i % 3) / 2 : nth + 0.5) + 0.3 * chance(i + k * 7, 5)) / (SPARKS / 3);
            var out1 = far * ring * (0.9 + 0.1 * chance(i, 6)) * (1 - Math.pow(1 - b, 3)), light = Math.min(1, 1.5 * (1 - b));
            out.push(i % 7 === 3 ? kinds : color, Math.round((x + Math.cos(a) * out1) * 4) / 4, Math.round((y + Math.sin(a) * out1 + far * 0.35 * b * b) * 4) / 4, Math.round(light * 20) / 20);
          }
        }
        return out;
      }
    }
  };
  // ---- Shapes, drawn around their middle in a square of 1 by 1. Each gives its parts for a color and a step of its movement.
  function ring(cx, cy, rx, ry, egg) { // a closed outline; an egg is narrower at the top
    var d = [];
    for (var i = 0; i < 24; i++) { var a = 2 * Math.PI * i / 24, y = Math.sin(a); d.push([i ? 'L' : 'M', cx + Math.cos(a) * rx * (1 + (egg || 0) * y), cy + y * ry]); }
    return d.concat([['Z']]);
  }
  function band(y1, y2, wave) { // a stripe across the egg
    var d = [], n = 14, wide = function (y) { var v = y / 0.48; return 0.36 * Math.sqrt(Math.max(0, 1 - v * v)) * (1 + 0.16 * v) * 0.985; };
    for (var k = 0; k < 2; k++) for (var i = 0; i <= n; i++) {
      var u = k ? 1 - 2 * i / n : 2 * i / n - 1, y = (k ? y2 : y1) + wave * (i % 2 ? 1 : -1) * (Math.abs(u) === 1 ? 0 : 1);
      d.push([k || i ? 'L' : 'M', u * wide(y), y]);
    }
    return d.concat([['Z']]);
  }
  var HEART = [['M', 0, 0.46], ['C', -0.2, 0.28, -0.5, 0.08, -0.5, -0.17], ['C', -0.5, -0.38, -0.34, -0.46, -0.24, -0.46], ['C', -0.12, -0.46, -0.03, -0.38, 0, -0.26],
    ['C', 0.03, -0.38, 0.12, -0.46, 0.24, -0.46], ['C', 0.34, -0.46, 0.5, -0.38, 0.5, -0.17], ['C', 0.5, 0.08, 0.2, 0.28, 0, 0.46], ['Z']];
  var MAPLE = [[0, -0.5], [0.09, -0.31], [0.2, -0.36], [0.16, -0.1], [0.3, -0.23], [0.34, -0.14], [0.49, -0.17], [0.43, -0.02], [0.49, 0.04], [0.25, 0.21], [0.28, 0.29], [0.025, 0.26], [0.02, 0.5]];
  MAPLE = MAPLE.concat(MAPLE.slice(1).reverse().map(function (c) { return [-c[0], c[1]]; })).map(function (c, i) { return [i ? 'L' : 'M'].concat(c); }).concat([['Z']]);
  function put(d, s, a, x, y, flat) { // the outline scaled, turned and moved
    var cos = Math.cos(a), sin = Math.sin(a), f = flat === undefined ? 1 : flat;
    return d.map(function (c) {
      var out = [c[0]];
      for (var i = 1; i < c.length; i += 2) out.push(Math.round((x + (c[i] * f * cos - c[i + 1] * sin) * s) * 100) / 100, Math.round((y + (c[i] * f * sin + c[i + 1] * cos) * s) * 100) / 100);
      return out;
    });
  }
  function pumpkin(face) {
    return function (color) {
      var out = [{ d: [['M', -0.05, -0.24], ['C', -0.04, -0.34, -0.02, -0.4, 0.05, -0.47], ['L', 0.13, -0.42], ['C', 0.07, -0.37, 0.06, -0.32, 0.06, -0.24], ['Z']], color: '#5E7D32' }];
      [[-0.29, 0.2, 0.72], [0.29, 0.2, 0.72], [-0.16, 0.21, 0.86], [0.16, 0.21, 0.86], [0, 0.17, 1]].forEach(function (r) { out.push({ d: ring(r[0], 0.1, r[1], 0.36 - (1 - r[2]) * 0.14), color: shade(color, r[2]) }); });
      if (face) [[['M', -0.27, 0.05], ['L', -0.17, -0.12], ['L', -0.07, 0.05], ['Z']], [['M', 0.27, 0.05], ['L', 0.17, -0.12], ['L', 0.07, 0.05], ['Z']], [['M', -0.04, 0.14], ['L', 0, 0.06], ['L', 0.04, 0.14], ['Z']],
        [['M', -0.32, 0.17], ['L', -0.17, 0.23], ['L', -0.12, 0.2], ['L', -0.07, 0.25], ['L', 0.07, 0.25], ['L', 0.12, 0.2], ['L', 0.17, 0.23], ['L', 0.32, 0.17], ['C', 0.22, 0.36, 0.12, 0.38, 0.08, 0.38], ['L', 0.05, 0.32], ['L', -0.05, 0.32], ['L', -0.08, 0.38], ['C', -0.12, 0.38, -0.22, 0.36, -0.32, 0.17], ['Z']]]
        .forEach(function (d) { out.push({ d: d, color: '#FFE27A' }); });
      return out;
    };
  }
  var SHAPES = {
    hearts: { colors: ['#FF4F7B', '#FF9DB8', '#E8274B'], tilt: 0.32, up: true, parts: function (color) { return [{ d: HEART, color: color }]; } },
    shamrocks: { colors: ['#2FA84F', '#57C46E', '#1F8A3D'], tilt: 0.6, parts: function (color) {
      return [{ d: [['M', -0.02, 0], ['C', 0, 0.2, 0.03, 0.34, 0.13, 0.47], ['L', 0.2, 0.42], ['C', 0.1, 0.3, 0.06, 0.18, 0.03, 0], ['Z']], color: shade(color, 0.8) }].concat([0, 1.92, -1.92].map(function (a) {
        return { d: put(HEART, 0.5, a, Math.sin(a) * 0.22, -Math.cos(a) * 0.22 + 0.02), color: color }; }));
    } },
    petals: { colors: ['#FFC4DA', '#FFE3EC', '#FFD9A8', '#D9C6FF'], turns: true, flips: true, parts: function (color) { return [{ d: [['M', 0, 0.45], ['C', -0.42, 0.18, -0.36, -0.36, -0.06, -0.42], ['L', 0, -0.34], ['L', 0.06, -0.42], ['C', 0.36, -0.36, 0.42, 0.18, 0, 0.45], ['Z']], color: color }]; } },
    leaves: { colors: ['#D9541E', '#E8962A', '#B8321F', '#D8B032', '#9A5A24'], turns: true, flips: true, parts: function (color, step, n) {
      return n % 2 ? [{ d: [['M', 0, -0.48], ['C', 0.4, -0.2, 0.32, 0.2, 0.02, 0.36], ['L', 0.02, 0.5], ['L', -0.02, 0.5], ['L', -0.02, 0.36], ['C', -0.32, 0.2, -0.4, -0.2, 0, -0.48], ['Z']], color: color },
        { d: [['M', -0.012, -0.34], ['L', 0.012, -0.34], ['L', 0.018, 0.36], ['L', -0.018, 0.36], ['Z']], color: shade(color, 0.7) }] : [{ d: MAPLE, color: color }];
    } },
    balloons: { colors: ['#FF5A6E', '#58B7FF', '#FFD04A', '#7BD88A', '#C08BFF'], tilt: 0.14, up: true, parts: function (color) {
      return [{ d: [['M', -0.008, 0.14], ['C', 0.05, 0.25, -0.05, 0.36, 0.01, 0.5], ['L', 0.025, 0.5], ['C', -0.03, 0.36, 0.07, 0.25, 0.008, 0.14], ['Z']], color: '#D8D8D8' }, { d: [['M', 0, 0.09], ['L', 0.05, 0.16], ['L', -0.05, 0.16], ['Z']], color: shade(color, 0.8) },
        { d: ring(0, -0.19, 0.25, 0.3, -0.1), color: color }, { d: put(ring(0, 0, 0.045, 0.09), 1, 0.5, -0.11, -0.31), color: '#FFFFFF', alpha: 0.5 }];
    } },
    bats: { colors: ['#7C6A9C', '#5C4C7C'], flaps: true, parts: function (color, step) {
      var up = Math.sin(2 * Math.PI * step) * 0.2, wing = function (m) { return [['M', 0, -0.07], ['C', m * 0.12, -0.12 - up * 0.4, m * 0.22, -0.16 - up, m * 0.5, -0.08 - up * 1.1], ['C', m * 0.44, 0 - up * 0.7, m * 0.42, 0.06 - up * 0.5, m * 0.4, 0.13 - up * 0.6],
        ['C', m * 0.34, 0.05 - up * 0.4, m * 0.27, 0.05 - up * 0.3, m * 0.23, 0.13 - up * 0.3], ['C', m * 0.18, 0.06, m * 0.1, 0.06, 0, 0.14], ['Z']]; };
      return [{ d: wing(1), color: color }, { d: wing(-1), color: color }, { d: ring(0, 0.02, 0.06, 0.13), color: shade(color, 0.8) },
        { d: [['M', -0.06, -0.06], ['L', -0.06, -0.19], ['L', -0.015, -0.12], ['L', 0.015, -0.12], ['L', 0.06, -0.19], ['L', 0.06, -0.06], ['Z']], color: shade(color, 0.8) }];
    } },
    pumpkins: { colors: ['#F08A24', '#E0701A', '#F5A13C'], parts: pumpkin(false) },
    jacks: { colors: ['#F08A24', '#E0701A'], parts: pumpkin(true) },
    eggs: { colors: ['#FFB3CF', '#A9D4FF', '#FFE08A', '#A9E8C0', '#D3B8FF'], parts: function (color, step, n) {
      var light = ['#FFFFFF', '#FFF3B8', '#FF9FBF', '#FFFFFF', '#FFE08A'][n % 5], out = [{ d: ring(0, 0, 0.36, 0.48, 0.16), color: color }];
      if (n % 3 === 2) [[-0.12, -0.2], [0.13, -0.12], [-0.17, 0.05], [0.04, 0.1], [0.2, 0.16], [-0.1, 0.28]].forEach(function (c) { out.push({ d: ring(c[0], c[1], 0.055, 0.055), color: light }); });
      else out.push({ d: band(-0.17, -0.07, n % 3 ? 0 : 0.025), color: light }, { d: band(0.08, 0.2, n % 3 ? 0 : 0.03), color: light });
      return out;
    } }
  };
  var STEPS = 12;
  // One shape as drawing commands. step counts through its movement: turning over, swaying or flapping.
  function shape(kind, n, step, z, a, alpha, x, y) {
    var part = step / STEPS, turn = a + (kind.turns ? 2 * Math.PI * part : kind.tilt ? kind.tilt * Math.sin(2 * Math.PI * part) : 0), flat = kind.flips ? 0.45 + 0.55 * Math.abs(Math.cos(2 * Math.PI * part)) : 1;
    return kind.parts(kind.colors[n], part, n).map(function (c) {
      return { op: 'path', x: 0, y: 0, s: 1, d: put(c.d, z, turn, x || 0, y || 0, flat), fill: true, lw: 0, color: c.color, alpha: alpha * (c.alpha || 1) };
    });
  }
  LIVE.drift = {
    sprites: function (o) {
      var kind = SHAPES[o.shape] || SHAPES.hearts, out = [], bright = Math.max(0.05, Math.min(1, (+o.opacity || 90) / 100)), size = Math.max(8, +o.size || 44);
      kind.colors.forEach(function (color, n) {
        NEAR.forEach(function (near) {
          for (var i = 0; i < STEPS; i++) { var r = size * near * 0.74; out.push({ box: [-r, -r, 2 * r, 2 * r], cmds: shape(kind, n, i, size * near, 0, bright * (0.7 + 0.3 * near)) }); }
        });
      });
      return out;
    },
    moves: function (o, t) {
      var kind = SHAPES[o.shape] || SHAPES.hearts, out = [], size = Math.max(8, +o.size || 44), many = Math.max(1, Math.min(120, +o.amount || 24)), pace = o.speed === 'fast' ? 2.2 : 1;
      for (var i = 0; i < many; i++) {
        var near = Math.floor(chance(i, 3) * NEAR.length), r = size * NEAR[near] * 0.74, across = !!kind.flaps, way = (across ? o.w : o.h) + 2 * r;
        var gone = t / 1000 * ((across ? 46 : 20) + 24 * chance(i, 8)) * (0.6 + 0.4 * NEAR[near]) * pace + chance(i, 4) * way, turn = Math.floor(gone / way) % 997, k = i + turn * 7, on = gone % way - r;
        var sway = Math.sin(t / 1000 * (0.35 + 0.4 * chance(i, 6)) + 6.3 * chance(i, 7)), x, y;
        if (across) { x = chance(k, 9) < 0.5 ? on : o.w - on; y = r + chance(k, 5) * (o.h - 2 * r) + sway * size * 0.7; }
        else { x = chance(k, 5) * o.w + sway * size * (kind.turns ? 1.1 : 0.55); y = kind.up ? o.h - on : on; }
        var step = Math.floor((t / 1000 * (across ? 1.5 + 0.7 * chance(i, 9) : kind.turns ? 0.16 + 0.14 * chance(i, 9) : 0.22 + 0.1 * chance(i, 9)) * pace + chance(i, 10)) * STEPS) % STEPS;
        out.push((i % kind.colors.length * NEAR.length + near) * STEPS + step, Math.round((o.x + x) * 100) / 100, Math.round((o.y + y) * 100) / 100, 1);
      }
      return out;
    }
  };
  var NEAR = [0.55, 0.78, 1];
  var STARS = [0.4, 0.65, 1], PAPERS = [0.7, 1], TURNS = 16, SPARKS = 36;
  function GLITTER(o) {
    return { gold: ['#FFD76A', '#F2B632', '#FFEBB0'], silver: ['#F4F7FB', '#C9D3DF', '#FFFFFF'], bright: ['#FFD04A', '#FF5A6E', '#58C7FF', '#7BE07B', '#C78BFF'],
      usa: BULBS.usa, pink: BULBS.pink, pastel: BULBS.pastel, halloween: BULBS.halloween }[o.colors] || ['#FFD76A', '#E9EEF5', '#F2B632'];
  }
  // Whether it is time for the fireworks.
  function bang(o, t) {
    if (o.when === 'always') return true;
    var m = /^\s*(\d{1,2})\s*[-\/.]\s*(\d{1,2})\s*$/.exec(o.on), at = /^\s*(\d{1,2})\s*:\s*(\d{2})\s*$/.exec(o.start) || [0, 0, 0];
    var from = m && new Date(new Date(t).getFullYear(), m[1] - 1, +m[2], +at[1], +at[2]).getTime();
    return !!m && t >= from && t < from + Math.max(1, +o.minutes || 15) * 60000;
  }
  function flakes(o) { return Math.max(1, Math.min(300, +o.amount || 60)); }
  // The same as whole drawing commands, for the builder.
  function moving(o, t, display) {
    var sprites = LIVE[o.type].sprites(o), moves = places(o, t, display), out = [];
    for (var k = 0; k < moves.length; k += 4) {
      var s = sprites[moves[k]], x = moves[k + 1], y = moves[k + 2];
      out.push({ box: [s.box[0] + x, s.box[1] + y, s.box[2], s.box[3]], cmds: s.cmds.map(function (c) {
        var d = {}, key;
        for (key in c) d[key] = c[key];
        d.x += x; d.y += y; d.alpha *= moves[k + 3];
        return d;
      }) });
    }
    return out;
  }
  // Sparkles make way for fireworks.
  function places(o, t, display) {
    var hide = o.type === 'sparkle' && display.widgets.some(function (w) { return w.type === 'fireworks' && bang(w, t); });
    return hide ? [] : LIVE[o.type].moves(o, t);
  }
  var PACE = { lights: 100, snow: 33, sparkle: 66, confetti: 33, fireworks: 33, drift: 33 };
  // Milliseconds between steps of what moves on this display, or 0 when nothing does.
  function pace(display, nowMs) {
    return display.widgets.reduce(function (least, w) {
      var ms = w.type === 'lights' && w.speed === 'still' || w.type === 'fireworks' && !bang(w, nowMs) ? 0 : PACE[w.type] || 0;
      return ms && (!least || ms < least) ? ms : least;
    }, 0);
  }

  var DRAW = {
    countdown: function (p, o, data, now) {
      var m = /^\s*(\d{1,2})\s*[-\/.]\s*(\d{1,2})\s*$/.exec(o.on), today = addDays(now, 0), k, text = 'Write the date as month-day, like 12-25';
      if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) {
        for (k = -1; k < 2; k++) { // the day last year may still be showing its text
          var day = new Date(now.getFullYear() + k, m[1] - 1, +m[2]), left = Math.round((day - today) / 864e5);
          if (left <= 0 && left > -Math.max(1, +o.stay || 1)) { text = o.onDay; break; }
          if (left > 0) { text = left + (left === 1 ? ' day until ' : ' days until ') + o.name; break; }
        }
      }
      if (text) line(p, o, text);
    },
    lights: function (p, o) { // the wire and the unlit bulbs; LIVE adds the light
      var z = Math.max(8, +o.size || 42), colors = BULBS[o.colors] || BULBS.classic;
      var path = function (d, color, lw) { p.out.push({ op: 'path', x: 0, y: 0, s: 1, d: d, fill: !lw, lw: lw || 0, color: color, alpha: 1 }); };
      strings(o).forEach(function (s) {
        var from = 0, d = [['M'].concat(s.at(0, 0.14 * z))], stops = s.bulbs.map(function (b) { return b.u; }).concat(s.len);
        stops.forEach(function (u) {
          var dip = 0.14 * z + 0.2 * z * Math.min(1, (u - from) / z / 1.75), third = (u - from) / 3;
          d.push(['C'].concat(s.at(from + third, dip), s.at(u - third, dip), s.at(u, 0.14 * z)));
          from = u;
        });
        path(d, '#1F4D33', z * 0.09);
        s.bulbs.forEach(function (b) {
          var at = function (a, v) { return s.at(b.u + a * z, v * z); };
          path(b.glass, shade(colors[b.n % colors.length], 0.3));
          path([['M'].concat(at(-0.15, 0.1)), ['L'].concat(at(0.15, 0.1)), ['L'].concat(at(0.15, 0.4)), ['L'].concat(at(-0.15, 0.4)), ['Z']], '#2A6B47');
        });
      });
    },
    snow: function () { }, sparkle: function () { }, confetti: function () { }, fireworks: function () { }, drift: function () { },
    row: function (p, o) { // along the longer side of its box, standing on the bottom
      var down = o.h > o.w, z = Math.max(4, down ? o.w : o.h), long = down ? o.h : o.w, kinds = SHAPES[o.shape] || SHAPES.pumpkins;
      var many = Math.max(1, Math.floor((long / z + (+o.gap || 0) / 100) / (1 + (+o.gap || 0) / 100) + 1e-6)), step = long / many;
      for (var i = 0; i < many; i++) {
        var c = (i + 0.5) * step, tilt = o.shape === 'leaves' ? 5.2 * chance(i, 1) : (chance(i, 1) - 0.5) * 0.24;
        shape(kinds, i % kinds.colors.length, 0, z * (0.9 + 0.1 * chance(i, 2)), tilt, Math.max(0.05, Math.min(1, (+o.opacity || 100) / 100)), down ? o.x + o.w / 2 : o.x + c, down ? o.y + c : o.y + o.h / 2).forEach(function (cmd) { p.out.push(cmd); });
      }
    },
    birthday: function (p, o, data, now) {
      var names = String(o.list || '').split(/[,;\n]/).map(function (part) { return /^\s*(.+?)\s+(\d{1,2})\s*[-\/.]\s*(\d{1,2})\s*$/.exec(part); })
        .filter(function (m) { return m && +m[2] === now.getMonth() + 1 && +m[3] === now.getDate(); }).map(function (m) { return m[1]; });
      var all = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
      line(p, o, (o.text || 'Happy Birthday') + (all ? ', ' + all : '') + '!');
    },
    clock: function (p, o, data, now) {
      var time = clockText(now, o.h24), K = 0.4;
      var tail = function (size) { return o.seconds ? p.width(o, size * K, '00') + size * 0.05 : 0; };
      var size = Math.min(p.fit(o, '00:00', 1e9, o.h), 100 * o.w / (p.width(o, 100, '00:00') + tail(100)));
      var w = p.width(o, size, time), cap = p.cap(o, size), base = o.y + (o.h + cap) / 2;
      var x = startX(o, w + tail(size)); // fixed room for the seconds, so the clock never shifts
      p.text(o, x, base, size, time);
      if (o.seconds) p.text(o, x + w + size * 0.05, base - cap + p.cap(o, size * K), size * K, two(now.getSeconds()));
    },
    date: function (p, o, data, now) {
      var f = function (day, month, n) {
        var short = o.format === 'short';
        if (short) { day = day.slice(0, 3); month = month.slice(0, 3); }
        return o.format === 'day' ? day : o.format === 'date' ? month + ' ' + n
          : o.format === 'year' ? month + ' ' + n + ', ' + now.getFullYear() : day + ', ' + month + ' ' + n;
      };
      line(p, o, f(DAYS[now.getDay()], MONTHS[now.getMonth()], now.getDate()), f('Wednesday', 'September', 30));
    },
    text: function (p, o, data, now) {
      var year = now.getFullYear(), next = now.getMonth() < 6 ? year : year + 1; // the New Year that is nearest
      if (o.text) line(p, o, String(o.text).replace(/\{\s*new year\s*\}/gi, next).replace(/\{\s*year\s*\}/gi, year));
    },
    value: function (p, o, data) {
      var s = stateOf(data, o.entity), v = s ? (o.attribute ? s.attributes[o.attribute] : s.state) : null;
      var bad = missing(v), unit = o.units && s && !o.attribute && s.attributes.unit_of_measurement;
      var text;
      if (bad) text = '--';
      else if (o.format === 'time') { var d = new Date(v); text = isNaN(d) ? '--' : timeText(d); }
      else if (o.format === 'number' || isNum(v)) text = num(v, Math.max(0, Math.min(6, +o.decimals || 0)));
      else text = o.friendly || o.wording ? friendly(String(v), o.friendly && !o.attribute ? s : null, o.wording) : String(v);
      text = o.before + text + (unit ? (/^[°%]/.test(unit) ? '' : ' ') + unit : '') + o.after;
      if (!o.icon) return line(p, o, text);
      var size = p.fit(o, text, o.w - o.h * 1.15, o.h), w = p.width(o, size, text);
      var side = Math.min(o.h, p.cap(o, size) * 1.15), x = startX(o, w + side * 1.3);
      var after = o.iconSide === 'right';
      p.icon(o.icon, after ? x + w + side * 0.3 : x, o.y + (o.h - side) / 2, side, o.color);
      p.text(o, after ? x : x + side * 1.3, o.y + (o.h + p.cap(o, size)) / 2, size, text);
    },
    weather: function (p, o, data, now) {
      var s = stateOf(data, o.entity), own = stateOf(data, o.sensor);
      var text = num(o.sensor ? own && own.state : s && s.attributes.temperature) + '°';
      var side = Math.min(o.h, o.w * 0.45), size = p.fit(o, '-00°', o.w - side * 1.15, o.h * 0.75);
      var w = p.width(o, size, text), x = startX(o, w + side * 1.15);
      p.text(o, x, o.y + (o.h + p.cap(o, size)) / 2, size, text);
      p.icon(s ? s.state : '?', x + w + side * 0.15, o.y + (o.h - side) / 2, side, o.color,
        isNight(data, now));
    },
    forecast: function (p, o, data, now) {
      var list = (data.forecasts && data.forecasts[o.entity]) || [];
      var n = Math.max(1, Math.min(10, +o.days || 4)), cw = o.w / n;
      var size = Math.min(cw * 0.2, o.h * 0.13);
      var today = addDays(now, 0).getTime();
      list = list.filter(function (f) { return addDays(new Date(f.datetime), 0).getTime() >= today; });
      for (var i = 0; i < n; i++) {
        var f = list[i], cx = o.x + cw * (i + 0.5), d = f ? new Date(f.datetime) : addDays(now, i);
        var isToday = addDays(d, 0).getTime() === today, side = Math.min(o.h * 0.36, cw * 0.6);
        p.text(o, cx, o.y + o.h * 0.13, size, isToday ? 'Today' : DAYS[d.getDay()].slice(0, 3), 'center');
        p.icon(f ? f.condition : '?', cx - side / 2, o.y + o.h * 0.22, side, o.color);
        if (f && isNum(f.precipitation_probability)) {
          var rain = num(f.precipitation_probability) + '%', rs = size * 0.8, drop = rs * 0.8, rw = p.width(o, rs, rain), rx = cx - (rw + drop) / 2;
          p.icon('drop', rx, o.y + o.h * 0.75 - (p.cap(o, rs) + drop) / 2, drop, o.color);
          p.text(o, rx + drop, o.y + o.h * 0.75, rs, rain, 'left', { alpha: 0.8 });
        }
        p.text(o, cx, o.y + o.h * 0.97, size, num(f && f.temperature) + '  ' + num(f && f.templow), 'center');
      }
    },
    doors: function (p, o, data) {
      var n = o.entities.length;
      if (!n) return line(p, o, 'Add doors in the settings');
      var cw = o.w / n, size = Math.min(o.h * 0.19, cw * 0.13), side = Math.min(o.h * 0.4, cw * 0.6);
      var nameOf = function (e) { var s = stateOf(data, e.entity); return e.name || (s && s.attributes.friendly_name) || e.entity; };
      // Shrink all the names alike so the longest fits; below 60 % it is cut off instead.
      var small = size;
      o.entities.forEach(function (e) { small = Math.min(small, size * cw * 0.94 / (p.width(o, size, nameOf(e)) || 1)); });
      small = Math.max(small, size * 0.6);
      o.entities.forEach(function (e, i) {
        var s = stateOf(data, e.entity), st = doorState(s), cx = o.x + cw * (i + 0.5);
        var look = { font: o.font, weight: o.weight, color: st === 'Closed' ? o.color : o.openColor };
        p.text(look, cx, o.y + o.h * 0.17, small, p.clipText(look, small, nameOf(e), cw * 0.96), 'center');
        p.icon(doorIcon(s, st), cx - side / 2, o.y + o.h * 0.51 - side / 2, side, look.color);
        var bolt = e.lock && lockIcon(stateOf(data, e.lock)), key = bolt ? size * 1.05 : 0, word = p.width(look, size * 1.1, st);
        p.text(look, cx - key * 0.65, o.y + o.h * 0.94, size * 1.1, st, 'center');
        if (bolt) p.icon(bolt, cx - key * 0.65 + word / 2 + key * 0.3, o.y + o.h * 0.94 - key * 0.93, key, bolt === 'lock' ? o.color : o.openColor);
      });
    },
    calendar: calendar,
    button: function (p, o, data, now, ui) {
      var s = stateOf(data, o.entity), v = s && s.state, show = o.action === 'display', dead = !show && (!s || v === 'unavailable');
      var domain = o.entity.split('.')[0], stateless = show || ['scene', 'button', 'input_button'].indexOf(domain) >= 0;
      var on = !stateless && !missing(v) && ['off', 'closed', 'locked', 'idle', 'standby', 'paused', 'not_home', 'docked'].indexOf(v) < 0;
      var armed = ui && ui.armed === o.index && now.getTime() - ui.at < ARMED;
      var flash = ui && ui.tapped === o.index && now.getTime() - ui.at < 350;
      var fill = armed ? '#D8572A' : on ? o.onColor : flash ? o.color : '#808C98', solid = armed || on;
      p.rect(o.x, o.y, o.w, o.h, fill, +o.radius || 0, flash ? 0.6 : solid ? 1 : 0.28);
      var st = { font: o.font, weight: o.weight, color: solid ? ink(fill) : o.color }, fade = { alpha: dead ? 0.45 : 1 };
      var label = armed ? 'Tap again' : o.label || (show ? o.target || 'Choose a display' : (s && s.attributes.friendly_name) || o.entity || 'Choose an entity');
      var sub = armed || !o.showState || stateless ? '' : dead ? 'Unavailable' : friendly(String(v), s);
      var pad = Math.min(o.w, o.h) * 0.16, side = o.icon ? Math.min(o.h * 0.5, o.w * 0.25) : 0, left = o.x + pad + (side ? side + pad : 0);
      var room = o.x + o.w - pad - left, size = Math.min(o.h * 0.24, Math.max(o.h * 0.14, p.fit(st, label, room, o.h * 0.3)));
      if (side) p.icon(o.icon, o.x + pad, o.y + (o.h - side) / 2, side, st.color);
      var mid = o.y + o.h / 2, cap = p.cap(st, size);
      p.text(st, left, sub ? mid - size * 0.2 : mid + cap / 2, size, p.clipText(st, size, label, room), 'left', fade);
      if (sub) p.text(st, left, mid + size * 0.95, size * 0.8, p.clipText(st, size * 0.8, sub, room), 'left', { alpha: dead ? 0.4 : 0.75 });
    },
    camera: function (p, o, data) {
      var pop = stateOf(data, POPUP);
      if (pop && pop.attributes.camera === o.entity) return p.rect(o.x, o.y, o.w, o.h, '#26303A'); // it is in the pop-up now
      var st = { font: 'Sans', weight: 400, color: '#9FB0C0' }, t = !o.entity ? 'Choose a camera' : o.fade ? 'Waiting for the photo' : 'No picture from this camera';
      p.rect(o.x, o.y, o.w, o.h, '#26303A');
      p.text(st, o.x + o.w / 2, o.y + o.h / 2, p.fit(st, t, o.w * 0.7, o.h * 0.1), t, 'center');
      if (o.entity) p.out.push({ op: 'camera', x: o.x, y: o.y, w: o.w, h: o.h, entity: o.entity, fit: o.fit,
        interval: Math.max(1, +o.interval || 10), fade: o.fade ? FADE : 0 });
    },
    graph: function (p, o, data, now) {
      var hours = Math.max(1, Math.min(168, +o.hours || 24)), end = now.getTime(), start = end - hours * 3600000;
      var pts = ((data.history && data.history[o.entity + '|' + hours]) || []).filter(function (q) { return q[0] >= start; });
      var s = stateOf(data, o.entity), nums = pts.filter(function (q) { return q[1] !== null; });
      if (s && isNum(s.state)) { pts = pts.concat([[end, Number(s.state)]]); nums.push(pts[pts.length - 1]); }
      if (nums.length < 2) return line(p, { font: o.font, weight: o.weight, color: o.color, align: 'center', x: o.x + o.w * 0.2, y: o.y + o.h * 0.4, w: o.w * 0.6, h: o.h * 0.2 }, 'No history yet');
      var hi = -Infinity, lo = Infinity;
      nums.forEach(function (q) { hi = Math.max(hi, q[1]); lo = Math.min(lo, q[1]); });
      var size = o.labels ? Math.min(o.h * 0.14, o.w * 0.06) : 0, lw = Math.max(1, +o.line || 4), top = size * 1.3 + lw, h = Math.max(1, o.h - top - size * 1.3 - lw);
      var span = hi - lo || 1, runs = [], run = null;
      pts.forEach(function (q) { // a gap in the history stays a gap in the line
        if (q[1] === null) { run = null; return; }
        if (!run) runs.push(run = []);
        run.push([lw / 2 + (o.w - lw) * (q[0] - start) / (end - start), hi === lo ? top + h / 2 : top + h * (hi - q[1]) / span]);
      });
      runs.forEach(function (r) {
        var d = r.map(function (q, i) { return [i ? 'L' : 'M', q[0], q[1]]; });
        if (o.fill) p.out.push({ op: 'path', x: o.x, y: o.y, s: 1, fill: true, lw: 0, color: o.color, alpha: 0.2, d: d.concat([['L', r[r.length - 1][0], top + h], ['L', r[0][0], top + h], ['Z']]) });
        p.out.push({ op: 'path', x: o.x, y: o.y, s: 1, fill: false, lw: lw, color: o.color, alpha: 1, d: d });
      });
      if (o.labels) {
        var places = span < 5 ? 1 : 0, unit = (s && s.attributes.unit_of_measurement) || '';
        p.text(o, o.x + o.w, o.y + size, size, 'High ' + num(hi, places) + unit, 'right', { alpha: 0.8 });
        p.text(o, o.x + o.w, o.y + o.h - size * 0.25, size, 'Low ' + num(lo, places) + unit, 'right', { alpha: 0.8 });
        p.text(o, o.x, o.y + o.h - size * 0.25, size, hours + ' h', 'left', { alpha: 0.8 });
      }
    },
    photos: function (p, o, data, now) {
      var all = (data.photos && data.photos[o.folder]) || [];
      if (!all.length) {
        p.rect(o.x, o.y, o.w, o.h, '#26303A');
        var st = { font: 'Sans', weight: 400, color: '#9FB0C0' }, t = 'No photos in this folder';
        return p.text(st, o.x + o.w / 2, o.y + o.h / 2, p.fit(st, t, o.w * 0.5, o.h * 0.1), t, 'center');
      }
      var ms = Math.max(3, +o.interval || 30) * 1000, i = Math.floor(now.getTime() / ms), age = now.getTime() % ms;
      var pick = function (k) {
        if (!o.shuffle) return all[k % all.length];
        // A different order on each pass, the same on every screen.
        var round = Math.floor(k / all.length), order = all.map(function (_, j) {
          var x = Math.sin((j + 1) * 12.9898 + round * 78.233) * 43758.5453;
          return [x - Math.floor(x), j];
        }).sort(function (a, b) { return a[0] - b[0]; });
        return all[order[k % all.length][1]];
      };
      p.out.push({ op: 'photo', x: o.x, y: o.y, w: o.w, h: o.h, name: pick(i), prev: pick(i - 1),
        next: pick(i + 1), fit: o.fit, alpha: Math.min(1, age / FADE) });
    },
    box: function (p, o) { p.rect(o.x, o.y, o.w, o.h, o.color, +o.radius || 0, (isNum(o.opacity) ? +o.opacity : 100) / 100); }
  };

  // Black or white, whichever reads better on a color
  function ink(hex) {
    var n = parseInt(hex.slice(1), 16);
    return (n >> 16) * 0.299 + (n >> 8 & 255) * 0.587 + (n & 255) * 0.114 > 140 ? '#000000' : '#FFFFFF';
  }

  function isNight(data, now) {
    var sunState = stateOf(data, 'sun.sun');
    return sunState ? sunState.state === 'below_horizon' : now.getHours() < 6 || now.getHours() >= 20;
  }

  function eventsByDay(o, data, first, days, now) {
    var out = [], i;
    for (i = 0; i < days; i++) out.push([]);
    o.entities.forEach(function (c, order) {
      ((data.calendars && data.calendars[c.entity]) || []).forEach(function (e) {
        var allDay = !!e.start.date;
        var from = allDay ? localDate(e.start.date) : new Date(e.start.dateTime);
        var to = allDay ? localDate(e.end.date) : new Date(e.end.dateTime);
        if (o.hidePast && !allDay && Math.max(from, to) <= now) return; // all-day events stay all day
        for (var k = 0; k < days; k++) {
          var day = addDays(first, k), next = addDays(first, k + 1);
          if (from < next && (to > day || (from >= day && to <= from))) {
            out[k].push({ allDay: allDay || (from <= day && to >= next), text: e.summary || 'Busy', color: c.color || '#7CB342',
              from: from >= day ? from : null, to: to < next ? to : null, sort: from.getTime(), end: to.getTime(), order: order });
          }
        }
      });
    });
    out.forEach(function (list) {
      // All-day first, with what is new that day above long ones such as a holiday week; then by time.
      list.sort(function (a, b) {
        return (b.allDay - a.allDay) || (a.allDay ? b.sort - a.sort || a.end - b.end : a.sort - b.sort)
          || a.order - b.order || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0);
      });
    });
    return out;
  }

  // Works out the calendar's text and row heights. "limit" is the tallest it may be, or 0 to
  // keep the height that was set.
  function planCalendar(p, o, data, now, limit, screen) {
    var weeks = Math.max(1, Math.min(6, +o.weeks || 2)), cw = o.w / 7, today = addDays(now, 0);
    var first = addDays(today, -today.getDay()), days = eventsByDay(o, data, first, weeks * 7, now);
    // Text follows the cells when the height is set, otherwise the screen.
    var u = Math.min(cw, limit ? screen * 0.16 : o.h / weeks * 0.7), i;
    var dates = Math.max(50, Math.min(200, +o.dateSize || 100)) / 100;
    // Today's circle is 1.44 times as wide as the dates are tall, and has to stay in its column.
    var big = Math.min(u * 0.48 * dates, cw * 0.66), head = o.header ? big / 0.48 * 0.4 : 0, size = u * 0.115 * Math.max(50, Math.min(250, +o.textSize || 100)) / 100;
    var lh = size * 1.36, pad = u * 0.03, white = { font: o.font, weight: o.weight, color: '#FFFFFF' }, need = [];
    if (!limit) big = Math.min(big, (o.h - head) / weeks * 0.4);
    for (i = 0; i < weeks; i++) need.push(big * 1.6);
    var cells = days.map(function (list, k) {
      if (addDays(first, k) < today) return []; // days gone by take no room
      var tall = big * 1.55 + lh * 0.3;
      var items = list.map(function (e) {
        var rows = e.allDay ? p.wrap(white, size, e.text, cw - pad * 3, 2)
          : p.wrap(o, size, (e.from ? timeText(e.from) + ' ' : '') + e.text, cw - pad * 3, 4, size * 0.7);
        var h = e.allDay ? rows.length * lh + lh * 0.2 : (rows.length + (e.to ? 1 : 0)) * lh + lh * 0.35;
        tall += h + lh * 0.1;
        return { e: e, rows: rows, h: h };
      });
      var w = Math.floor(k / 7);
      if (items.length) need[w] = Math.max(need[w], tall);
      return items;
    });
    var room = (limit || o.h) - head, heights = need;
    if (!limit) heights = need.map(function () { return room / weeks; });
    else if (need.reduce(function (a, b) { return a + b; }, 0) > room) {
      // Too much to fit: quiet weeks keep what they need, busy ones share the rest.
      heights = [];
      need.map(function (h, w) { return [h, w]; }).sort(function (a, b) { return a[0] - b[0]; }).forEach(function (q, n) {
        heights[q[1]] = Math.min(q[0], room / (weeks - n));
        room -= heights[q[1]];
      });
    }
    return { weeks: weeks, cw: cw, u: u, head: head, big: big, size: size, lh: lh, pad: pad, first: first, today: today,
      cells: cells, heights: heights, white: white, total: head + heights.reduce(function (a, b) { return a + b; }, 0) };
  }

  // Where a calendar must stop growing, or null for the edge of the screen. A line behind the
  // side it grows from cannot stop it, so it does not count.
  function stopLine(o, display) {
    var at = o.stop === 'middle' ? display.height / 2 : o.stop === 'line' ? +o.stopAt : NaN;
    if (!growing(o) || !(at > 0 && at < display.height)) return null;
    return (o.resize === 'up' ? at < o.y + o.h : at > o.y) ? at : null;
  }

  // A calendar that follows its events: sets its top and height for what is in it now.
  function stretch(p, o, data, now, display) {
    if (o.type !== 'calendar') return;
    var line = stopLine(o, display), up = o.resize === 'up', bottom = o.y + o.h, screen = Math.min(display.width, display.height);
    var limit = o.resize === 'fixed' ? 0 : Math.max(1, up ? Math.min(bottom, display.height) - (line || 0) : (line || display.height) - o.y);
    o.plan = planCalendar(p, o, data, now, limit, screen);
    if (limit) {
      o.h = Math.min(limit, o.plan.total);
      if (up) o.y = bottom - o.h;
    }
  }

  function calendar(p, o) {
    var c = o.plan, cw = c.cw, big = c.big, size = c.size, lh = c.lh, pad = c.pad, y = o.y + c.head, i;
    if (o.header) for (i = 0; i < 7; i++) p.text(o, o.x + cw * (i + 0.5), o.y + c.head * 0.72, c.head * 0.675, DAYS[i][0], 'center');
    c.cells.forEach(function (list, k) {
      if (k && k % 7 === 0) y += c.heights[k / 7 - 1];
      var d = addDays(c.first, k), x = o.x + cw * (k % 7), past = d < c.today, cy = y + big * 0.72;
      if (d.getTime() === c.today.getTime()) p.rect(x + cw / 2 - big * 0.72, cy - big * 0.72, big * 1.44, big * 1.44, o.todayColor, big * 0.72);
      p.text(o, x + cw / 2, cy + p.cap(o, big) / 2, big, d.getDate() === 1 ? MONTHS[d.getMonth()].slice(0, 3) : String(d.getDate()), 'center', { alpha: past ? 0.45 : 1 });
      var top = y + big * 1.55, end = y + c.heights[Math.floor(k / 7)] - lh * 0.1;
      for (var j = 0; j < list.length; j++) {
        var it = list[j], e = it.e, h = it.h, last = j === list.length - 1;
        if (top + h + (last ? 0 : lh) > end && !fitsRest(list, j, top, end, lh)) {
          p.text(o, x + pad, top + lh * 0.8, size, '+' + (list.length - j) + ' more', 'left', { alpha: 0.7 });
          break;
        }
        if (e.allDay) p.rect(x + pad / 2, top, cw - pad, h - lh * 0.1, e.color, size * 0.15);
        else p.rect(x + pad, top + lh * 0.38, size * 0.45, size * 0.45, e.color, size * 0.23);
        for (i = 0; i < it.rows.length; i++) {
          var indent = !e.allDay && i === 0 ? size * 0.7 : 0;
          p.text(e.allDay ? c.white : o, x + pad * 1.4 + indent, top + lh * (i + 0.8), size, it.rows[i]);
        }
        if (!e.allDay && e.to) p.text(o, x + pad * 1.4 + size * 0.7, top + lh * (it.rows.length + 0.75), size * 0.85, 'to ' + timeText(e.to), 'left', { alpha: 0.7 });
        top += h + lh * 0.1;
      }
    });
  }
  function fitsRest(list, j, top, end, lh) { // everything from j on fits, so no "+ more" line is needed
    for (; j < list.length; j++) top += list[j].h + lh * 0.1;
    return top - lh * 0.1 <= end + 1;
  }

  function create(type) {
    var o = { type: type };
    TYPES[type].props.forEach(function (d) { o[d.key] = JSON.parse(JSON.stringify(d.value)); });
    return o;
  }

  // A camera over the display, when its sensor goes on. The add-on decides when; it arrives among the states.
  var POPUP = 'wall_display.popup';
  function popupBox(display, data, ui) {
    var s = stateOf(data, POPUP);
    if (!s || ui && ui.closed === s.attributes.id) return null;
    var a = s.attributes, W = display.width, H = display.height, large = s.state === 'large';
    var r = String(a.shape || '4:3').split(':'), ratio = r[0] / r[1] || 4 / 3, gap = Math.min(W, H) * 0.03;
    var most = large ? W - 2 * gap : Math.min(W, H) * 0.46, bar = a.label ? Math.min(W, H) * (large ? 0.085 : 0.05) : 0;
    var w = Math.min(most, ((large ? H - 2 * gap : H * 0.46) - bar) * ratio), h = w / ratio + bar;
    var x = large ? (W - w) / 2 : /left/.test(a.corner) ? gap : W - gap - w;
    var y = large ? (H - h) / 2 : /top/.test(a.corner) ? gap : H - gap - h;
    return { x: x, y: y, w: w, h: h, bar: bar, large: large, id: a.id, label: a.label, camera: a.camera, edge: gap * 0.2 };
  }
  function drawPopup(p, display, data, ui) {
    var b = popupBox(display, data, ui), st = { font: 'Sans', weight: 500, color: '#FFFFFF' }, dim = { font: 'Sans', weight: 400, color: '#9FB0C0' };
    if (!b) return;
    if (b.large) p.rect(0, 0, display.width, display.height, '#000000', 0, 0.6);
    p.rect(b.x - b.edge, b.y - b.edge, b.w + 2 * b.edge, b.h + 2 * b.edge, '#F2F5F7', b.edge);
    p.rect(b.x, b.y, b.w, b.h, '#1B232B');
    if (b.bar) {
      var size = Math.min(b.bar * 0.5, p.fit(st, b.label, b.w * 0.92, b.bar)), least = b.bar * 0.32;
      p.text(st, b.x + b.w / 2, b.y + (b.bar + p.cap(st, Math.max(size, least))) / 2, Math.max(size, least), p.clipText(st, Math.max(size, least), b.label, b.w * 0.92), 'center');
    }
    var top = b.y + b.bar, high = b.h - b.bar, t = 'Waiting for the camera';
    p.text(dim, b.x + b.w / 2, top + high / 2, p.fit(dim, t, b.w * 0.6, high * 0.08), t, 'center');
    p.out.push({ op: 'clip', x: b.x, y: top, w: b.w, h: high });
    p.out.push({ op: 'camera', x: b.x, y: top, w: b.w, h: high, entity: b.camera, fit: 'fill', interval: 1, video: true });
    p.out.push({ op: 'unclip' });
  }

  // Pieces that need not be worked out again every second, and what else than their settings changes them.
  // A calendar takes a Pi a tenth of a second, which would stop the snow for a moment.
  var KEPT = ['lights', 'date', 'text', 'value', 'weather', 'forecast', 'doors', 'calendar', 'graph', 'countdown', 'birthday', 'row', 'box'];
  function version(o, data, now) {
    var minute = Math.floor(now.getTime() / 60000);
    if (o.type === 'lights' || o.type === 'box' || o.type === 'row') return 0;
    if (o.type !== 'calendar') return [cur.changes, minute];
    if (o.hidePast && cur.past.at !== minute + '/' + cur.events) {
      cur.past = { at: minute + '/' + cur.events, count: 0 };
      Object.keys(data.calendars || {}).forEach(function (id) {
        (data.calendars[id] || []).forEach(function (e) {
          if (!e.start.date && Math.max(new Date(e.start.dateTime), new Date(e.end.dateTime)) <= now) cur.past.count++;
        });
      });
    }
    return [cur.events, addDays(now, 0).getTime(), o.hidePast ? cur.past.count : 0];
  }

  // apart: leave what moves to the host, which asks for it with live()
  // kept: what the host still has of pieces that need much drawing but seldom change; it gets { op: 'same' } for those
  function render(display, data, nowMs, host, ui, apart, kept) {
    var p = new Painter(host), now = new Date(nowMs);
    p.rect(0, 0, display.width, display.height, display.background || '#000000');
    display.widgets.forEach(function (w, i) {
      var o = DRAW[w.type] && settle(w, data);
      if (!o) return;
      o.index = i;
      var key = kept && KEPT.indexOf(o.type) >= 0 && JSON.stringify([o, version(o, data, now)]);
      if (key && kept[i] === key) {
        p.out.push({ op: 'same', index: i });
        if (LIVE[o.type]) p.out.push({ op: 'live', index: i });
        return;
      }
      if (key) kept[i] = key;
      stretch(p, o, data, now, display);
      // Capitals fill the box of a line of text, so leave room below for letters like g.
      var spill = ['clock', 'date', 'text', 'value', 'countdown', 'birthday'].indexOf(o.type) >= 0 ? o.h * 0.4 : 0;
      p.shadow = !!o.shadow;
      p.out.push({ op: 'clip', x: o.x, y: o.y - spill, w: o.w, h: o.h + 2 * spill });
      if (key) p.out[p.out.length - 1].keep = i;
      try { DRAW[o.type](p, o, data, now, ui); }
      catch (err) { p.text({ font: 'Sans', color: '#FF9F43' }, o.x, o.y + 30, 24, 'Cannot draw this ' + TYPES[o.type].name); }
      if (LIVE[o.type] && !apart) moving(o, nowMs, display).forEach(function (part) { p.out.push.apply(p.out, part.cmds); });
      p.out.push({ op: 'unclip' });
      if (LIVE[o.type] && apart) p.out.push({ op: 'live', index: i });
    });
    p.shadow = false;
    drawPopup(p, display, data, ui);
    if (ui && ui.note && nowMs < ui.noteUntil) {
      var st = { font: 'Sans', weight: 400, color: '#FFFFFF' }, W = display.width, size = Math.min(W, display.height) * 0.03;
      p.rect(0, display.height - size * 3, W, size * 3, '#8C2F1B', 0, 0.95);
      p.text(st, W / 2, display.height - size * 1.15, size, p.clipText(st, size, ui.note, W * 0.94), 'center');
    }
    return p.out;
  }

  // Where a piece really is, for the builder: a calendar's height depends on its events.
  function bounds(w, display, data, nowMs, host) {
    var o = create(w.type), k;
    for (k in w) o[k] = w[k];
    stretch(new Painter(host), o, data, new Date(nowMs), display);
    return { x: o.x, y: o.y, w: o.w, h: o.h };
  }

  // Milliseconds until the picture changes next.
  function wait(display, nowMs, apart) {
    var fading = display.widgets.some(function (w) {
      return w.type === 'photos' && nowMs % (Math.max(3, +w.interval || 30) * 1000) < FADE;
    });
    var next = fading ? 50 : 1002 - nowMs % 1000;
    return apart ? next : Math.min(next, pace(display, nowMs) || next);
  }

  // For the Pi: keep the parsed data here instead of passing it every second.
  var cur = { display: null, data: {}, ui: {}, sent: {}, kept: {}, changes: 0, events: 0, calendars: '', past: {} };
  return {
    TYPES: TYPES, create: create, render: render, bounds: bounds, stopLine: stopLine, wait: wait,
    forgetWidths: function () { widths = {}; widthCount = 0; cur.kept = {}; }, // after fonts change
    doorState: doorState, holds: holds, friendly: friendly,
    setDisplay: function (json) { cur.display = JSON.parse(json); cur.sent = {}; cur.kept = {}; cur.ui.armed = cur.ui.tapped = -1; },
    note: function (text, nowMs) { cur.ui.note = text; cur.ui.noteUntil = nowMs + 5000; },
    // A tap at x, y. Returns the button's action as JSON, or '' when there is nothing to do.
    tap: function (x, y, nowMs) {
      var ui = cur.ui, list = cur.display.widgets, b = popupBox(cur.display, cur.data, ui);
      if (b && (b.large || x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h)) {
        ui.closed = b.id;
        ui.armed = -1;
        return JSON.stringify({ action: 'popup' });
      }
      for (var i = list.length - 1; i >= 0; i--) {
        var w = list[i], o = w.type === 'button' && settle(w, cur.data);
        if (!o || x < o.x || y < o.y || x > o.x + o.w || y > o.y + o.h) continue;
        var second = ui.armed === i && nowMs - ui.at < ARMED;
        ui.at = nowMs;
        if (o.confirm && !second) { ui.armed = i; ui.tapped = -1; return ''; }
        ui.armed = -1; ui.tapped = i;
        return JSON.stringify({ action: o.action, entity: o.entity, target: o.target });
      }
      ui.armed = -1;
      return '';
    },
    setData: function (json) {
      cur.data = JSON.parse(json);
      cur.changes++;
      var calendars = JSON.stringify(cur.data.calendars || {});
      if (calendars !== cur.calendars) { cur.calendars = calendars; cur.events++; }
    },
    frame: function (nowMs, host, keep) {
      return JSON.stringify({ wait: wait(cur.display, nowMs, true), pace: pace(cur.display, nowMs), cmds: render(cur.display, cur.data, nowMs, host, cur.ui, true, keep && cur.kept) });
    },
    // For players before 0.14: what moves, by the index of its piece; 0 when it is as it was the time before. { index: { clip: [x, y, w, h], parts: [{ box, cmds }] } }
    live: function (nowMs, all) {
      var out = {}, every = Math.floor(nowMs / PACE.lights), same = !all && every === cur.lit;
      cur.lit = every;
      cur.display.widgets.forEach(function (w, i) {
        var o = LIVE[w.type] && settle(w, cur.data);
        if (o && w.type === 'lights' && same) out[i] = 0;
        else if (o) out[i] = { clip: [o.x, o.y, o.w, o.h], parts: moving(o, nowMs, cur.display) };
      });
      return JSON.stringify(out);
    },
    // What moves, by the index of its piece: { clip, moves }, with its sprites the first time and when they change.
    // 0 when it is as it was the time before.
    motion: function (nowMs) {
      var out = {}, every = Math.floor(nowMs / PACE.lights);
      cur.display.widgets.forEach(function (w, i) {
        var o = LIVE[w.type] && settle(w, cur.data), key = o && JSON.stringify(o), was = cur.sent[i];
        if (!o) { delete cur.sent[i]; return; }
        var fresh = !was || was.key !== key;
        if (w.type === 'lights' && !fresh && was.at === every) { out[i] = 0; return; }
        cur.sent[i] = { key: key, at: every };
        out[i] = { clip: [o.x, o.y, o.w, o.h], moves: places(o, nowMs, cur.display) };
        if (fresh) out[i].sprites = LIVE[w.type].sprites(o);
      });
      return JSON.stringify(out);
    }
  };
})();
if (typeof module !== 'undefined') module.exports = WD;
