// A short, silent show each time a section comes into view. The final volley
// settles into an illustration so an open tab never has to animate forever.
const gold = '#ffbc55', ice = '#85caff', pearl = '#ffedc5', copper = '#ff9374';
const end = 3150;

// x, y and radius are relative to the available sky. Keep a gap for the clock.
function program(scene) {
  if (scene.classList.contains('ny-corner')) return [
    [.68, .42, .42, 120, gold], [.31, .56, .27, 660, ice],
    [.64, .41, .43, 2390, gold], [.27, .56, .24, 2610, ice]
  ];
  if (scene.classList.contains('ny-finale')) return [
    [.23, .37, .27, 200, gold], [.79, .28, .25, 510, ice],
    [.47, .22, .21, 930, copper], [.65, .3, .26, 1420, pearl],
    [.32, .39, .16, 2200, ice], [.86, .43, .19, 2280, copper],
    [.17, .29, .31, 2520, gold], [.69, .27, .26, 2590, ice],
    [.48, .18, .17, 2710, pearl]
  ];
  if (scene.classList.contains('ny-midnight')) return [
    [.19, .44, .42, 100, gold], [.75, .4, .4, 480, ice],
    [.88, .54, .29, 1190, copper], [.09, .55, .29, 2190, ice],
    [.90, .62, .25, 2330, pearl], [.23, .38, .39, 2460, gold],
    [.76, .43, .43, 2600, ice]
  ];
  return [
    [.5, .4, .44, 110, ice], [.31, .5, .32, 550, pearl], [.69, .5, .32, 750, gold],
    [.22, .54, .31, 2100, gold], [.78, .56, .3, 2200, ice],
    [.59, .45, .36, 2360, copper], [.43, .37, .42, 2550, pearl]
  ];
}

function glow(ctx, x, y, radius, color, alpha) {
  const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
  light.addColorStop(0, color);
  light.addColorStop(1, color + '00');
  ctx.fillStyle = light;
  ctx.globalAlpha = alpha;
  ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
}

function burst(ctx, x, y, r, age, color, ground) {
  if (age < -420 || age >= 1740) return;
  if (age < 0) {
    const rise = -age / 420;
    const tip = y + (ground - y) * rise ** 1.6;
    const trail = ctx.createLinearGradient(0, tip, 0, tip + r);
    trail.addColorStop(0, pearl);
    trail.addColorStop(1, color + '00');
    ctx.globalAlpha = .9;
    ctx.fillStyle = trail;
    ctx.fillRect(x, tip, 1.25, Math.min(ground - tip, r));
    glow(ctx, x, tip, 5, color, .9);
    return;
  }
  const t = age / 1000;
  const reach = 1 - Math.exp(-3.1 * t);
  const fall = r * .19 * t * t;
  const fade = Math.min(1, (1.74 - t) * 1.24);
  glow(ctx, x, y, r * (reach + .25), color, .24 * fade);
  glow(ctx, x, y, r * .24, pearl, .84 * Math.exp(-2 * t));
  // The golden angle distributes the streaks over the outer shell and inner
  // rings. Use the same initial directions for every frame, including resize.
  const count = r > 42 ? 88 : 48;
  for (let i = 0; i < count; i++) {
    const angle = i * 2.39996 + x * .02;
    const speed = r * (.34 + .66 * Math.abs(Math.sin(i * 17.6)));
    const tail = reach * Math.min(.97, .10 + .41 * t + .12 * (i % 3));
    const vx = Math.cos(angle) * speed, vy = Math.sin(angle) * speed;
    const sx = x + vx * reach, sy = y + vy * reach + fall;
    const shine = fade * (.73 + .27 * Math.sin(i * 9 + t * 6));
    ctx.strokeStyle = i % 5 ? color : pearl;
    ctx.globalAlpha = .8 * shine;
    ctx.beginPath();
    ctx.moveTo(x + vx * tail, y + vy * tail + fall * .12);
    ctx.quadraticCurveTo(x + vx * (reach + tail) * .5, y + vy * (reach + tail) * .5, sx, sy);
    ctx.stroke();
    ctx.globalAlpha = shine;
    ctx.fillStyle = i % 3 ? color : '#fffbe8';
    const size = i % 4 ? 1.5 : 2.2;
    ctx.fillRect(sx - size / 2, sy - size / 2, size, size);
    if (i % 4 === 0) {
      ctx.globalAlpha = .54 * shine;
      ctx.fillRect(x + vx * tail * .72, y + vy * tail * .72 + fall * .08, 1, 1);
      glow(ctx, sx, sy, size * 2, color, .48 * shine);
    }
  }
}

export function play(scenes) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const active = new Map();
  function leave(scene) {
    const show = active.get(scene);
    if (!show) return;
    cancelAnimationFrame(show.frame);
    show.canvas.remove();
    active.delete(scene);
  }
  function enter(scene) {
    leave(scene);
    const w = scene.clientWidth, h = scene.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(scale, scale);
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.05;
    const shots = program(scene);
    const show = { canvas, w, h, frame: 0 };
    active.set(scene, show);
    scene.append(canvas);
    const start = performance.now();
    let previous = -Infinity;
    function draw(now) {
      const elapsed = motion.matches ? end : Math.min(end, now - start);
      if (elapsed < end) show.frame = requestAnimationFrame(draw);
      if (elapsed < end && elapsed - previous < 30) return;
      previous = elapsed;
      ctx.clearRect(0, 0, w, h);
      for (const [x, y, radius, launch, color] of shots) {
        burst(ctx, x * w, y * h, h * radius, elapsed - launch, color, h * .96);
      }
    }
    draw(start);
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) enter(entry.target);
      else leave(entry.target);
    }
  }, { rootMargin: '0px 0px -60px' });
  scenes.forEach(scene => observer.observe(scene));
  function refresh() { [...active.keys()].forEach(enter); }
  function resize() {
    // Mobile browser toolbars can resize the viewport on every scroll.
    for (const [scene, show] of [...active]) {
      if (scene.clientWidth !== show.w || scene.clientHeight !== show.h) enter(scene);
    }
  }
  motion.addEventListener('change', refresh);
  window.addEventListener('resize', resize);
  return () => {
    observer.disconnect();
    motion.removeEventListener('change', refresh);
    window.removeEventListener('resize', resize);
    scenes.forEach(leave);
  };
}
