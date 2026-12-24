'use strict';
// Carries out render.js commands on a canvas, for the builder and the phone remote.
// redraw is called when a picture has arrived.
function WDPaint(redraw) {
  const ruler = document.createElement('canvas').getContext('2d');
  const fontOf = (c, size) => `${c.weight} ${size}px ${c.font && c.font !== 'Sans' ? `"${c.font}", ` : ''}Roboto, "Segoe UI", sans-serif`;
  const host = {
    measure(text, font, size, weight) { ruler.font = fontOf({ font, weight }, 100); return ruler.measureText(text).width * size / 100; },
    cap(font, size, weight) { ruler.font = fontOf({ font, weight }, 100); return ruler.measureText('H').actualBoundingBoxAscent * size / 100; },
  };
  const images = new Map();
  function image(name) {
    if (!images.has(name)) {
      if (images.size > 12) images.delete(images.keys().next().value);
      const img = new Image();
      img.onload = redraw;
      img.src = 'photo/' + name.split('/').map(encodeURIComponent).join('/');
      images.set(name, img);
    }
    return images.get(name);
  }
  function photo(ctx, c, img, alpha) {
    if (!img.complete || !img.naturalWidth) return;
    const s = Math[c.fit === 'fit' ? 'min' : 'max'](c.w / img.naturalWidth, c.h / img.naturalHeight);
    const w = img.naturalWidth * s, ht = img.naturalHeight * s;
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, c.x + (c.w - w) / 2, c.y + (c.h - ht) / 2, w, ht);
  }
  const cameras = new Map();
  const small = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  small.canvas.width = small.canvas.height = 24;
  const gist = (img) => { small.drawImage(img, 0, 0, 24, 24); return small.getImageData(0, 0, 24, 24).data.join(); };
  let fading = 0;
  function cameraPicture(c) {
    let cam = cameras.get(c.entity);
    if (!cam) cameras.set(c.entity, cam = { asked: 0, at: 0, img: null, busy: false, gist: '', before: null, changed: 0 });
    if (!cam.busy && Date.now() - cam.asked >= c.interval * 1000) {
      const img = new Image();
      cam.busy = true; cam.asked = Date.now();
      img.onload = () => {
        const now = gist(img);
        if (now !== cam.gist) { cam.before = cam.img; cam.changed = Date.now(); cam.gist = now; }
        cam.busy = false; cam.img = img; cam.at = Date.now(); redraw();
      };
      img.onerror = () => { cam.busy = false; };
      img.src = `camera/${encodeURIComponent(c.entity)}?t=${cam.asked}`;
    }
    return Date.now() - cam.at < Math.max(30, c.interval * 3) * 1000 ? cam.img : null;
  }
  function paint(ctx, commands) {
    for (const c of commands) {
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
      } else if (c.op === 'glow') {
        const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, c.r);
        for (const [at, a] of [[0, 'ff'], [c.core, 'ff'], [c.core + (1 - c.core) * .5, '50'], [1, '00']]) g.addColorStop(at, c.color + a);
        ctx.fillStyle = g; ctx.fillRect(c.x - c.r, c.y - c.r, 2 * c.r, 2 * c.r);
      } else if (c.op === 'photo') {
        ctx.fillStyle = '#000'; ctx.fillRect(c.x, c.y, c.w, c.h);
        if (c.alpha < 1) photo(ctx, c, image(c.prev), 1);
        photo(ctx, c, image(c.name), c.alpha);
      } else if (c.op === 'camera') {
        const img = cameraPicture(c);
        if (img) {
          const cam = cameras.get(c.entity), part = c.fade && cam.before ? (Date.now() - cam.changed) / c.fade : 1;
          ctx.fillStyle = '#000'; ctx.fillRect(c.x, c.y, c.w, c.h);
          if (part < 1) {
            photo(ctx, c, cam.before, 1);
            fading = fading || setTimeout(() => { fading = 0; redraw(); }, 40);
          } else cam.before = null;
          photo(ctx, c, img, Math.min(1, part));
        }
      }
      ctx.globalAlpha = 1;
    }
  }
  return { host, paint };
}

// Loads the add-on's own fonts and gives their names. Oswald-Light.ttf -> Oswald, 300
async function loadFonts(files) {
  const weights = { light: '300', regular: '400', medium: '500', bold: '700' };
  return Promise.all(files.map(async (file) => {
    const [name, style = 'Regular'] = file.replace(/\.[^.]+$/, '').split('-');
    const face = new FontFace(name, `url("static/fonts/${encodeURIComponent(file)}")`, { weight: weights[style.toLowerCase()] || '400' });
    document.fonts.add(await face.load());
    return name;
  }));
}
