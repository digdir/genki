import { createContext, useContext, useEffect, useRef, useState } from 'react';

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const flakeCount = 60;
const frameMs = 1000 / 30;

const prefersReducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia(reducedMotionQuery).matches;

export const useReducedMotion = () => {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(reducedMotionQuery);
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
};

type Flake = { x: number; y: number; r: number; speed: number; drift: number; phase: number };

const newFlake = (width: number, height: number, top = false): Flake => ({
  x: Math.random() * width,
  y: top ? -4 : Math.random() * height,
  r: 1.2 + Math.random() * 2.2,
  speed: 0.25 + Math.random() * 0.45,
  drift: 0.2 + Math.random() * 0.4,
  phase: Math.random() * Math.PI * 2,
});

const SnowCanvas = () => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let width = 0;
    let height = 0;
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    resize();
    const flakes = Array.from({ length: flakeCount }, () => newFlake(width, height));
    let colour = getComputedStyle(canvas).color;
    let frame = 0;
    let last = 0;
    let ticks = 0;
    const draw = (time: number) => {
      frame = window.requestAnimationFrame(draw);
      if (time - last < frameMs) return;
      last = time;
      if (ticks++ % 30 === 0) colour = getComputedStyle(canvas).color;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = colour;
      ctx.beginPath();
      for (const [i, f] of flakes.entries()) {
        f.y += f.speed;
        f.phase += 0.01;
        const x = f.x + Math.sin(f.phase) * f.drift * 12;
        if (f.y > height + 4) flakes[i] = newFlake(width, height, true);
        ctx.moveTo(x + f.r, f.y);
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
      }
      ctx.fill();
    };
    const start = () => {
      if (!frame && !document.hidden) frame = window.requestAnimationFrame(draw);
    };
    const stop = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    start();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return <canvas ref={ref} className="christmas-snow" aria-hidden="true" />;
};

export const Snow = () => (useReducedMotion() ? null : <SnowCanvas />);

const bulbs = Array.from({ length: 28 }, (_, i) => i);

const twinkleMs = 900;

export const ChristmasLights = () => {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    const lights = ref.current;
    if (reduced || !lights) return;
    let timer = 0;
    const twinkle = () => {
      const now = Date.now();
      if (!document.hidden) lights.dataset.phase = String((Math.floor(now / twinkleMs) % 4) + 1);
      timer = window.setTimeout(twinkle, twinkleMs - (now % twinkleMs));
    };
    timer = window.setTimeout(twinkle, twinkleMs - (Date.now() % twinkleMs));
    return () => {
      window.clearTimeout(timer);
      delete lights.dataset.phase;
    };
  }, [reduced]);
  return (
    <div ref={ref} className="christmas-lights" aria-hidden="true">
      {bulbs.map((i) => (
        <i key={i} />
      ))}
    </div>
  );
};

export const ChristmasTree = ({ size = 14 }: { size?: number | undefined }) => (
  <svg
    className="christmas-tree"
    viewBox="0 0 16 18"
    width={size}
    height={Math.round((size * 18) / 16)}
    aria-hidden="true"
  >
    <path d="M8 1l3 4H9.5l3 4H11l3.5 5h-13L5 9H3.5l3-4H5z" fill="currentColor" />
    <rect x="7" y="14" width="2" height="3" fill="currentColor" />
  </svg>
);

export const ChristmasShown = createContext(false);

export const SeasonalTree = ({ size }: { size?: number | undefined }) =>
  useContext(ChristmasShown) ? <ChristmasTree size={size} /> : null;
