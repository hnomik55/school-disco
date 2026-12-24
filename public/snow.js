(() => {
  const canvas = document.getElementById('snow-canvas');
  if (!canvas) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const isDjPage = document.body.dataset.page === 'dj';
  const baseCount = isDjPage ? 32 : 55;
  let width = 0;
  let height = 0;
  let flakes = [];

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function createFlake(randomY) {
    const r = 1.4 + Math.random() * 3.2;
    return {
      x: Math.random() * width,
      y: randomY ? Math.random() * height : -10 - Math.random() * 20,
      r,
      speedY: 0.45 + Math.random() * 1.15,
      driftPhase: Math.random() * Math.PI * 2,
      driftSpeed: 0.008 + Math.random() * 0.015,
      driftAmp: 0.35 + Math.random() * 0.75,
      alpha: 0.22 + Math.random() * 0.55,
      tinted: Math.random() < 0.3,
      crystal: r > 3.1
    };
  }

  function initFlakes() {
    const count = width < 640 ? Math.round(baseCount * 0.7) : baseCount;
    flakes = Array.from({ length: count }, () => createFlake(true));
  }

  function drawCrystal(x, y, r, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const angle = (Math.PI / 3) * i;
      const dx = Math.cos(angle) * r * 1.35;
      const dy = Math.sin(angle) * r * 1.35;
      ctx.moveTo(x - dx, y - dy);
      ctx.lineTo(x + dx, y + dy);
    }
    ctx.stroke();
  }

  function tick() {
    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      f.y += f.speedY;
      f.driftPhase += f.driftSpeed;
      f.x += Math.sin(f.driftPhase) * f.driftAmp;

      if (f.y > height + 12) {
        flakes[i] = createFlake(false);
        continue;
      }
      if (f.x > width + 12) f.x = -10;
      if (f.x < -12) f.x = width + 10;

      const color = f.tinted
        ? `rgba(75, 243, 230, ${f.alpha})`
        : `rgba(238, 249, 250, ${f.alpha})`;

      if (f.crystal) {
        drawCrystal(f.x, f.y, f.r, color);
      } else {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    requestAnimationFrame(tick);
  }

  resize();
  initFlakes();
  window.addEventListener('resize', () => {
    resize();
    initFlakes();
  });

  requestAnimationFrame(tick);
})();
