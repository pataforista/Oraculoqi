import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { Renderer, Program, Mesh, Geometry } from 'ogl';

import { categoryLabel, sourceLabel } from './labels.js';
import { dailyCardFor } from './daily.js';

import '../Galaxy.css';
import '../ElectricBorder.css';
import '../ProfileCard.css';

const readStorage = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : raw;
  } catch {
    return fallback;
  }
};

const writeStorage = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* almacenamiento bloqueado o lleno: la app sigue funcionando */
  }
};

const readFavorites = () => {
  try {
    const parsed = JSON.parse(readStorage('trozos_sabiduria_favorites', '[]'));
    return Array.isArray(parsed) ? parsed.filter(f => f && f.id && f.categoria && f.frase) : [];
  } catch {
    return [];
  }
};

const localDateKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

const isCoarsePointer = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;

const dayDiff = (a, b) => Math.round((new Date(`${a}T12:00:00`) - new Date(`${b}T12:00:00`)) / 86400000);

const readObject = (key) => {
  try {
    const v = JSON.parse(readStorage(key, 'null'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

// Historial: fecha local (AAAA-MM-DD) -> id de la carta del día desvelada.
// Sustituye a la racha de días seguidos: contar días del mes no castiga una interrupción.
const readHistory = () => {
  const h = { ...readObject('oraculoqi_history') };
  const old = readObject('oraculoqi_streak'); // migración desde la racha antigua
  if (typeof old.last === 'string' && old.last && !(old.last in h)) h[old.last] = '';
  return h;
};

// Notas personales: id de carta -> { text, updated }. Solo en este dispositivo.
const readNotes = () => readObject('oraculoqi_notes');

// Cartas retiradas del sorteo: siguen disponibles para guardadas, notas e historial.
const allCards = () => [...(window.TAOISTA_DATASET?.cards ?? []), ...(window.TAOISTA_DATASET?.retiradas ?? [])];

// Pide al navegador que no borre los datos por falta de espacio. Sin servidor, es la única copia.
let persistAsked = false;
const keepStorage = () => {
  if (persistAsked || !navigator.storage?.persist) return;
  persistAsked = true;
  navigator.storage.persist().catch(() => {});
};

// Carta de vuelta: la última carta del día anterior (máx. 7 días) sin nota todavía.
const findFollowUp = (history, notes, deck, today, dismissedOn) => {
  if (dismissedOn === today) return null;
  const prev = Object.keys(history).filter(k => k < today && history[k]).sort().pop();
  if (!prev) return null;
  const diff = dayDiff(today, prev);
  if (diff < 1 || diff > 7) return null;
  const card = deck.find(c => c.id === history[prev]);
  if (!card || notes[card.id]?.text) return null;
  return { card, when: diff === 1 ? 'Ayer' : `Hace ${diff} días` };
};

const downloadBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const buildReminderICS = (time) => {
  const [hh, mm] = time.split(':').map(Number);
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hh, mm, 0);
  const stamp = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Oraculo Taoista//ES',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:sincronia-diaria@oraculo-taoista',
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(start)}`,
    'RRULE:FREQ=DAILY',
    'SUMMARY:Oráculo Taoísta: tu carta de hoy',
    `URL:${window.location.origin}/?reveal=true`,
    'BEGIN:VALARM',
    'TRIGGER:PT0S',
    'ACTION:DISPLAY',
    'DESCRIPTION:Desvela tu carta de hoy',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');
};

/* --- IMAGEN PARA COMPARTIR (canvas nativo) ---
   Se dibuja directamente con la API 2D, sin capturar el DOM: cada línea se parte por palabras
   y se pinta como una cadena completa, de modo que los espacios no dependen del navegador. */
const SHARE_W = 1080, SHARE_H = 1920;

const wrapLines = (ctx, text, maxWidth) => {
  const lines = [];
  let line = '';
  for (const word of String(text).trim().split(/\s+/)) {
    const test = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(test).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines;
};

// Texto con tracking manual (no depende de ctx.letterSpacing, ausente en Safari antiguo).
const drawTracked = (ctx, text, x, y, tracking, align = 'left') => {
  const chars = [...text];
  const widths = chars.map(ch => ctx.measureText(ch).width + tracking);
  const total = widths.reduce((a, b) => a + b, 0) - tracking;
  let cx = align === 'center' ? x - total / 2 : x;
  ctx.textAlign = 'left';
  chars.forEach((ch, i) => { ctx.fillText(ch, cx, y); cx += widths[i]; });
};

const roundRect = (ctx, x, y, w, h, r) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

const loadShareImage = (src) => new Promise(resolve => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => resolve(null);
  img.src = src;
});

const ensureShareFonts = async () => {
  if (!document.fonts?.load) return;
  await Promise.all([
    document.fonts.load('500 64px "EB Garamond"'),
    document.fonts.load('400 36px Inter'),
    document.fonts.load('700 26px Inter')
  ]).catch(() => {});
  if (document.fonts.ready) await document.fonts.ready;
};

const composeShareCanvas = async (card) => {
  await ensureShareFonts();
  const css = getComputedStyle(document.documentElement);
  const v = (name, fb) => css.getPropertyValue(name).trim() || fb;
  const bg = v('--bg-primary', '#0a090c'), panel = v('--bg-secondary', '#121015');
  const inkP = v('--ink-primary', '#f0e9d8'), inkS = v('--ink-secondary', '#c9bfab'), inkM = v('--ink-muted', '#8a8375');
  const accent = v('--accent-text', '#eb94b3'), red = v('--ritual-red', '#d64d65');
  const SERIF = '"EB Garamond", Georgia, serif', SANS = 'Inter, system-ui, -apple-system, sans-serif';

  const out = document.createElement('canvas');
  out.width = SHARE_W; out.height = SHARE_H;
  const ctx = out.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, SHARE_W, SHARE_H);
  const glow = ctx.createRadialGradient(SHARE_W / 2, SHARE_H / 2, 80, SHARE_W / 2, SHARE_H / 2, SHARE_H * 0.6);
  glow.addColorStop(0, 'rgba(125, 92, 138, 0.28)'); glow.addColorStop(1, 'rgba(125, 92, 138, 0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, SHARE_W, SHARE_H);

  const PX = 80, PW = SHARE_W - PX * 2, PAD = 64, TW = PW - PAD * 2;
  const category = categoryLabel(card.categoria).toUpperCase();
  const source = sourceLabel(card.nota_editorial);
  const maxPanelH = 1240;

  // Medir con una escala que se reduce hasta que el contenido cabe en la hoja.
  let k = 1, layout;
  for (; k >= 0.6; k -= 0.05) {
    const fs = { frase: 66 * k, body: 38 * k, label: 26 * k, cat: 28 * k };
    ctx.font = `500 ${fs.frase}px ${SERIF}`;
    const frase = wrapLines(ctx, `“${card.frase}”`, TW);
    ctx.font = `400 ${fs.body}px ${SANS}`;
    const interp = wrapLines(ctx, card.interpretacion, TW);
    const prac = wrapLines(ctx, card.practica_hoy, TW - 40);
    const lh = { frase: fs.frase * 1.25, body: fs.body * 1.55 };
    const h = PAD + fs.cat * 2.4 + frase.length * lh.frase + 48 + interp.length * lh.body + 64
      + fs.label * 2 + prac.length * lh.body + PAD + 90;
    layout = { fs, lh, frase, interp, prac, h };
    if (h <= maxPanelH) break;
  }
  const { fs, lh, frase, interp, prac, h } = layout;
  const PY = Math.max(300, (SHARE_H - h) / 2);

  ctx.fillStyle = panel;
  roundRect(ctx, PX, PY, PW, h, 28); ctx.fill();
  ctx.strokeStyle = 'rgba(240, 233, 216, 0.14)'; ctx.lineWidth = 2; ctx.stroke();

  let y = PY + PAD + fs.cat;
  ctx.fillStyle = accent; ctx.font = `700 ${fs.cat}px ${SANS}`;
  drawTracked(ctx, category, PX + PAD, y, 7);
  y += fs.cat * 1.4;

  ctx.fillStyle = inkP; ctx.font = `500 ${fs.frase}px ${SERIF}`; ctx.textAlign = 'left';
  for (const l of frase) { y += lh.frase; ctx.fillText(l, PX + PAD, y); }
  y += 48;

  ctx.fillStyle = inkS; ctx.font = `400 ${fs.body}px ${SANS}`;
  for (const l of interp) { y += lh.body; ctx.fillText(l, PX + PAD, y); }
  y += 64;

  const barTop = y - fs.label * 0.2;
  ctx.fillStyle = red; ctx.font = `700 ${fs.label}px ${SANS}`;
  drawTracked(ctx, 'INVITACIÓN HOY', PX + PAD + 28, y + fs.label, 4);
  y += fs.label * 1.9;
  ctx.fillStyle = inkP; ctx.font = `400 ${fs.body}px ${SANS}`;
  for (const l of prac) { y += lh.body; ctx.fillText(l, PX + PAD + 28, y); }
  ctx.fillStyle = red; ctx.fillRect(PX + PAD, barTop, 4, y + fs.body * 0.35 - barTop);

  const logo = await loadShareImage('icons/enso-8bit.png');
  if (logo) {
    const sz = 84;
    ctx.save();
    ctx.beginPath(); ctx.arc(PX + PW - PAD - sz / 2, PY + h - PAD - sz / 2 + 10, sz / 2, 0, Math.PI * 2); ctx.clip();
    ctx.drawImage(logo, PX + PW - PAD - sz, PY + h - PAD - sz + 10, sz, sz);
    ctx.restore();
  }

  if (source) {
    ctx.fillStyle = inkM; ctx.font = `400 30px ${SANS}`; ctx.textAlign = 'center';
    let label = `Fuente: ${source}`;
    while (ctx.measureText(label).width > PW && label.length > 12) label = `${label.slice(0, -2).trimEnd()}…`;
    ctx.fillText(label, SHARE_W / 2, PY + h + 70);
  }

  ctx.fillStyle = accent; ctx.font = `500 40px ${SERIF}`;
  drawTracked(ctx, 'ORÁCULO TAOÍSTA', SHARE_W / 2, 200, 10, 'center');
  ctx.fillStyle = inkM; ctx.font = `400 28px ${SANS}`;
  drawTracked(ctx, window.location.host.toUpperCase(), SHARE_W / 2, SHARE_H - 150, 4, 'center');
  return out;
};

const haptic = (type = 'light') => {
  if (typeof navigator === 'undefined' || !navigator.vibrate) return;
  const patterns = { light: [10], medium: [25], success: [10, 50, 10] };
  navigator.vibrate(patterns[type] || patterns.light);
};

const HeartBurst = ({ active }) => {
  if (!active) return null;
  return (
    <div className="heart-burst" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="heart-particle" style={{ '--i': i }} />
      ))}
    </div>
  );
};

class Triangle extends Geometry {
  constructor(gl) {
    super(gl, {
      position: { size: 2, data: new Float32Array([-1, -1, 3, -1, -1, 3]) },
      uv: { size: 2, data: new Float32Array([0, 0, 2, 0, 0, 2]) }
    });
  }
}

/* --- GALAXY COMPONENT --- */
const vertexShader = `
attribute vec2 uv;
attribute vec2 position;
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 0, 1);
}`;

const fragmentShader = `
precision highp float;
uniform float uTime;
uniform vec3 uResolution;
uniform vec2 uFocal;
uniform vec2 uRotation;
uniform float uStarSpeed;
uniform float uDensity;
uniform float uHueShift;
uniform float uSpeed;
uniform vec2 uMouse;
uniform float uGlowIntensity;
uniform float uSaturation;
uniform bool uMouseRepulsion;
uniform float uTwinkleIntensity;
uniform float uRotationSpeed;
uniform float uRepulsionStrength;
uniform float uMouseActiveFactor;
uniform float uAutoCenterRepulsion;
uniform bool uTransparent;
varying vec2 vUv;

#define NUM_LAYER 2.0
#define STAR_COLOR_CUTOFF 0.2
#define MAT45 mat2(0.7071, -0.7071, 0.7071, 0.7071)
#define PERIOD 3.0

float Hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float tri(float x) { return abs(fract(x) * 2.0 - 1.0); }
float tris(float x) { float t = fract(x); return 1.0 - smoothstep(0.0, 1.0, abs(2.0 * t - 1.0)); }
float trisn(float x) { float t = fract(x); return 2.0 * (1.0 - smoothstep(0.0, 1.0, abs(2.0 * t - 1.0))) - 1.0; }
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

float Star(vec2 uv, float flare) {
  float d = length(uv);
  float m = (0.05 * uGlowIntensity) / d;
  float rays = smoothstep(0.0, 1.0, 1.0 - abs(uv.x * uv.y * 1000.0));
  m += rays * flare * uGlowIntensity;
  uv *= MAT45;
  rays = smoothstep(0.0, 1.0, 1.0 - abs(uv.x * uv.y * 1000.0));
  m += rays * 0.3 * flare * uGlowIntensity;
  m *= smoothstep(1.0, 0.2, d);
  return m;
}

vec3 StarLayer(vec2 uv) {
  vec3 col = vec3(0.0);
  vec2 gv = fract(uv) - 0.5;
  vec2 id = floor(uv);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 offset = vec2(float(x), float(y));
      vec2 si = id + vec2(float(x), float(y));
      float seed = Hash21(si);
      float size = fract(seed * 345.32);
      float glossLocal = tri(uStarSpeed / (PERIOD * seed + 1.0));
      float flareSize = smoothstep(0.9, 1.0, size) * glossLocal;
      float red = smoothstep(STAR_COLOR_CUTOFF, 1.0, Hash21(si + 1.0)) + STAR_COLOR_CUTOFF;
      float blu = smoothstep(STAR_COLOR_CUTOFF, 1.0, Hash21(si + 3.0)) + STAR_COLOR_CUTOFF;
      float grn = min(red, blu) * seed;
      vec3 base = vec3(red, grn, blu);
      float hue = atan(base.g - base.r, base.b - base.r) / (2.0 * 3.14159) + 0.5;
      hue = fract(hue + uHueShift / 360.0);
      float sat = length(base - vec3(dot(base, vec3(0.299, 0.587, 0.114)))) * uSaturation;
      float val = max(max(base.r, base.g), base.b);
      base = hsv2rgb(vec3(hue, sat, val));
      vec2 pad = vec2(tris(seed * 34.0 + uTime * uSpeed / 10.0), tris(seed * 38.0 + uTime * uSpeed / 30.0)) - 0.5;
      float star = Star(gv - offset - pad, flareSize);
      vec3 color = base;
      float twinkle = trisn(uTime * uSpeed + seed * 6.2831) * 0.5 + 1.0;
      twinkle = mix(1.0, twinkle, uTwinkleIntensity);
      star *= twinkle;
      col += star * size * color;
    }
  }
  return col;
}

void main() {
  vec2 focalPx = uFocal * uResolution.xy;
  vec2 uv = (vUv * uResolution.xy - focalPx) / uResolution.y;
  vec2 mouseNorm = uMouse - vec2(0.5);
  if (uAutoCenterRepulsion > 0.0) {
    vec2 centerUV = vec2(0.0, 0.0);
    float centerDist = length(uv - centerUV);
    vec2 repulsion = normalize(uv - centerUV) * (uAutoCenterRepulsion / (centerDist + 0.1));
    uv += repulsion * 0.05;
  } else if (uMouseRepulsion) {
    vec2 mousePosUV = (uMouse * uResolution.xy - focalPx) / uResolution.y;
    float mouseDist = length(uv - mousePosUV);
    vec2 repulsion = normalize(uv - mousePosUV) * (uRepulsionStrength / (mouseDist + 0.1));
    uv += repulsion * 0.05 * uMouseActiveFactor;
  } else {
    vec2 mouseOffset = mouseNorm * 0.1 * uMouseActiveFactor;
    uv += mouseOffset;
  }
  float autoRotAngle = uTime * uRotationSpeed;
  mat2 autoRot = mat2(cos(autoRotAngle), -sin(autoRotAngle), sin(autoRotAngle), cos(autoRotAngle));
  uv = autoRot * uv;
  uv = mat2(uRotation.x, -uRotation.y, uRotation.y, uRotation.x) * uv;
  vec3 col = vec3(0.0);
  for (float i = 0.0; i < 1.0; i += 1.0 / NUM_LAYER) {
    float depth = fract(i + uStarSpeed * uSpeed);
    float scale = mix(20.0 * uDensity, 0.5 * uDensity, depth);
    float fade = depth * smoothstep(1.0, 0.9, depth);
    col += StarLayer(uv * scale + i * 453.32) * fade;
  }
  if (uTransparent) {
    float alpha = length(col);
    alpha = smoothstep(0.0, 0.3, alpha);
    alpha = min(alpha, 1.0);
    gl_FragColor = vec4(col, alpha);
  } else {
    gl_FragColor = vec4(col, 1.0);
  }
}`;

const GALAXY_FOCAL = [0.5, 0.5];
const GALAXY_ROTATION = [1.0, 0.0];

const Galaxy = React.memo(function Galaxy({ focal = GALAXY_FOCAL, rotation = GALAXY_ROTATION, starSpeed = 0.5, density = 1, hueShift = 140, disableAnimation = false, speed = 1.0, mouseInteraction = true, glowIntensity = 0.3, saturation = 0.0, mouseRepulsion = true, repulsionStrength = 2, twinkleIntensity = 0.3, rotationSpeed = 0.1, autoCenterRepulsion = 0, transparent = true, ...rest }) {
  const [activated, setActivated] = useState(false);
  const ctnDom = useRef(null);
  const targetMousePos = useRef({ x: 0.5, y: 0.5 });
  const smoothMousePos = useRef({ x: 0.5, y: 0.5 });
  const targetMouseActive = useRef(0.0);
  const smoothMouseActive = useRef(0.0);

  useEffect(() => {
    let idleId;
    const activate = () => {
      setActivated(true);
      cleanup();
    };
    const cleanup = () => {
      window.removeEventListener('click', activate);
      window.removeEventListener('touchstart', activate);
      window.removeEventListener('mousemove', activate);
      if (idleId) {
        if ('cancelIdleCallback' in window) {
          window.cancelIdleCallback(idleId);
        } else {
          clearTimeout(idleId);
        }
      }
    };

    window.addEventListener('click', activate, { once: true });
    window.addEventListener('touchstart', activate, { once: true });
    window.addEventListener('mousemove', activate, { once: true });

    if ('requestIdleCallback' in window) {
      idleId = window.requestIdleCallback(activate, { timeout: 2000 });
    } else {
      idleId = setTimeout(activate, 2000);
    }

    return cleanup;
  }, []);

  useEffect(() => {
    if (!activated || !ctnDom.current) return;
    const ctn = ctnDom.current;
    let renderer;
    try {
      renderer = new Renderer({ alpha: transparent, premultipliedAlpha: false, dpr: isCoarsePointer() ? 0.6 : 1 });
    } catch (err) {
      // Sin WebGL el fondo es prescindible; el error no debe desmontar la app.
      console.warn('Fondo animado no disponible:', err);
      return;
    }
    const gl = renderer.gl;
    if (transparent) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0, 0, 0, 0);
    } else {
      gl.clearColor(0, 0, 0, 1);
    }

    let program, mesh;
    function resize() {
      const scale = 1;
      renderer.setSize(ctn.offsetWidth * scale, ctn.offsetHeight * scale);
      if (program) {
        program.uniforms.uResolution.value = [gl.canvas.width, gl.canvas.height, gl.canvas.width / gl.canvas.height];
        if (!animateId && mesh) renderer.render({ scene: mesh });
      }
    }
    window.addEventListener('resize', resize, false);
    resize();

    const geometry = new Triangle(gl);
    program = new Program(gl, {
      vertex: vertexShader,
      fragment: fragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uResolution: { value: [gl.canvas.width, gl.canvas.height, gl.canvas.width / gl.canvas.height] },
        uFocal: { value: new Float32Array(focal) },
        uRotation: { value: new Float32Array(rotation) },
        uStarSpeed: { value: starSpeed },
        uDensity: { value: density },
        uHueShift: { value: hueShift },
        uSpeed: { value: speed },
        uMouse: { value: new Float32Array([smoothMousePos.current.x, smoothMousePos.current.y]) },
        uGlowIntensity: { value: glowIntensity },
        uSaturation: { value: saturation },
        uMouseRepulsion: { value: mouseRepulsion },
        uTwinkleIntensity: { value: twinkleIntensity },
        uRotationSpeed: { value: rotationSpeed },
        uRepulsionStrength: { value: repulsionStrength },
        uMouseActiveFactor: { value: 0.0 },
        uAutoCenterRepulsion: { value: autoCenterRepulsion },
        uTransparent: { value: transparent }
      }
    });

    mesh = new Mesh(gl, { geometry, program });
    let animateId = 0;
    const animate = !disableAnimation;
    function update(t) {
      animateId = animate ? requestAnimationFrame(update) : 0;
      if (!disableAnimation) {
        program.uniforms.uTime.value = t * 0.001;
        program.uniforms.uStarSpeed.value = (t * 0.001 * starSpeed) / 10.0;
      }

      const lerpFactor = 0.05;
      smoothMousePos.current.x += (targetMousePos.current.x - smoothMousePos.current.x) * lerpFactor;
      smoothMousePos.current.y += (targetMousePos.current.y - smoothMousePos.current.y) * lerpFactor;
      smoothMouseActive.current += (targetMouseActive.current - smoothMouseActive.current) * lerpFactor;
      program.uniforms.uMouse.value[0] = smoothMousePos.current.x;
      program.uniforms.uMouse.value[1] = smoothMousePos.current.y;
      program.uniforms.uMouseActiveFactor.value = smoothMouseActive.current;
      renderer.render({ scene: mesh });
    }
    animateId = requestAnimationFrame(update);
    ctn.appendChild(gl.canvas);

    // Pausar el render cuando la pestaña no se ve: ahorra batería.
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(animateId);
        animateId = 0;
      } else if (animate && !animateId) {
        animateId = requestAnimationFrame(update);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    function handleMouseMove(e) {
      const rect = ctn.getBoundingClientRect();
      targetMousePos.current = {
        x: (e.clientX - rect.left) / rect.width,
        y: 1.0 - (e.clientY - rect.top) / rect.height
      };
      targetMouseActive.current = 1.0;
    }

    function handleMouseLeave() {
      targetMouseActive.current = 0.0;
    }

    if (mouseInteraction) {
      ctn.addEventListener('mousemove', handleMouseMove);
      ctn.addEventListener('mouseleave', handleMouseLeave);
    }

    return () => {
      cancelAnimationFrame(animateId);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', resize);
      if (mouseInteraction) {
        ctn.removeEventListener('mousemove', handleMouseMove);
        ctn.removeEventListener('mouseleave', handleMouseLeave);
      }
      ctn.removeChild(gl.canvas);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
  }, [activated, focal, rotation, starSpeed, density, hueShift, disableAnimation, speed, mouseInteraction, glowIntensity, saturation, mouseRepulsion, twinkleIntensity, rotationSpeed, repulsionStrength, autoCenterRepulsion, transparent]);

  return <div ref={ctnDom} className="galaxy-container" aria-hidden="true" {...rest} />;
});

/* --- ELECTRIC BORDER COMPONENT --- */
const ElectricBorder = ({ children, color = '#c5a059', speed = 1, chaos = 0.12, borderRadius = 6, className, style }) => {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const animationRef = useRef(null);
  const timeRef = useRef(0);
  const lastFrameTimeRef = useRef(0);
  const mountedRef = useRef(true);

  const random = useCallback(x => (Math.sin(x * 12.9898) * 43758.5453) % 1, []);
  const noise2D = useCallback((x, y) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    const a = random(i + j * 57), b = random(i + 1 + j * 57), c = random(i + (j + 1) * 57), d = random(i + 1 + (j + 1) * 57);
    const ux = fx * fx * (3.0 - 2.0 * fx), uy = fy * fy * (3.0 - 2.0 * fy);
    return a * (1 - ux) * (1 - uy) + b * ux * (1 - uy) + c * (1 - ux) * uy + d * ux * uy;
  }, [random]);

  const octavedNoise = useCallback((x, oct, lac, gn, bAmp, bFreq, time, seed, bFlat) => {
    let y = 0, amp = bAmp, freq = bFreq;
    for (let i = 0; i < oct; i++) {
      let oAmp = amp;
      if (i === 0) oAmp *= bFlat;
      y += oAmp * noise2D(freq * x + seed * 100, time * freq * 0.3);
      freq *= lac;
      amp *= gn;
    }
    return y;
  }, [noise2D]);

  const getCornerPoint = useCallback((cx, cy, radius, startAngle, arcLength, progress) => {
    const angle = startAngle + progress * arcLength;
    return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
  }, []);

  const getRoundedRectPoint = useCallback((t, left, top, width, height, radius) => {
    const sw = width - 2 * radius, sh = height - 2 * radius, ca = (Math.PI * radius) / 2, tp = 2 * sw + 2 * sh + 4 * ca, d = t * tp;
    let acc = 0;
    if (d <= acc + sw) return { x: left + radius + ((d - acc) / sw) * sw, y: top };
    acc += sw;
    if (d <= acc + ca) return getCornerPoint(left + width - radius, top + radius, radius, -Math.PI / 2, Math.PI / 2, (d - acc) / ca);
    acc += ca;
    if (d <= acc + sh) return { x: left + width, y: top + radius + ((d - acc) / sh) * sh };
    acc += sh;
    if (d <= acc + ca) return getCornerPoint(left + width - radius, top + height - radius, radius, 0, Math.PI / 2, (d - acc) / ca);
    acc += ca;
    if (d <= acc + sw) return { x: left + width - radius - ((d - acc) / sw) * sw, y: top + height };
    acc += sw;
    if (d <= acc + ca) return getCornerPoint(left + radius, top + height - radius, radius, Math.PI / 2, Math.PI / 2, (d - acc) / ca);
    acc += ca;
    if (d <= acc + sh) return { x: left, y: top + height - radius - ((d - acc) / sh) * sh };
    acc += sh;
    return getCornerPoint(left + radius, top + radius, radius, Math.PI, Math.PI / 2, (d - acc) / ca);
  }, [getCornerPoint]);

  useEffect(() => {
    mountedRef.current = true;
    const canvas = canvasRef.current, ctn = containerRef.current;
    if (!canvas || !ctn) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const updateSize = () => {
      const rect = ctn.getBoundingClientRect(), width = rect.width + 120, height = rect.height + 120, dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(dpr, dpr);
      return { width, height };
    };
    const reduceMotion = prefersReducedMotion();
    let { width, height } = updateSize();

    const draw = ts => {
      if (!mountedRef.current) return;
      // ~30 fps bastan para este trazo y alivian los móviles modestos.
      if (!reduceMotion && ts - lastFrameTimeRef.current < 30) {
        animationRef.current = requestAnimationFrame(draw);
        return;
      }
      const dt = (ts - lastFrameTimeRef.current) / 1000;
      timeRef.current += dt * speed;
      lastFrameTimeRef.current = ts;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.scale(dpr, dpr);
      ctx.strokeStyle = getComputedStyle(canvas).color; // canvas no resuelve var(--…)
      ctx.lineWidth = 1;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const left = 60, top = 60, bw = width - 120, bh = height - 120, rad = Math.min(borderRadius, Math.min(bw, bh) / 2), ap = 2 * (bw + bh) + 2 * Math.PI * rad, sc = Math.floor(ap / 3);
      ctx.beginPath();
      for (let i = 0; i <= sc; i++) {
        const p = i / sc, pt = getRoundedRectPoint(p, left, top, bw, bh, rad), xN = octavedNoise(p * 8, 6, 1.6, 0.7, chaos, 10, timeRef.current, 0, 0), yN = octavedNoise(p * 8, 6, 1.6, 0.7, chaos, 10, timeRef.current, 1, 0);
        if (i === 0) ctx.moveTo(pt.x + xN * 60, pt.y + yN * 60);
        else ctx.lineTo(pt.x + xN * 60, pt.y + yN * 60);
      }
      ctx.closePath();
      ctx.stroke();
      animationRef.current = reduceMotion || document.hidden ? 0 : requestAnimationFrame(draw);
    };

    const onVisibility = () => {
      if (!document.hidden && !reduceMotion && !animationRef.current) {
        lastFrameTimeRef.current = performance.now();
        animationRef.current = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const ro = new ResizeObserver(() => {
      if (!mountedRef.current) return;
      const sz = updateSize();
      width = sz.width;
      height = sz.height;
      if (reduceMotion) requestAnimationFrame(draw);
    });
    ro.observe(ctn);
    animationRef.current = requestAnimationFrame(draw);

    return () => {
      mountedRef.current = false;
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
      document.removeEventListener('visibilitychange', onVisibility);
      ro.disconnect();
    };
  }, [color, speed, chaos, borderRadius, octavedNoise, getRoundedRectPoint]);

  return (
    <div ref={containerRef} className={`electric-border ${className ?? ''}`} style={{ '--electric-border-color': color, borderRadius, ...style }}>
      <div className="eb-canvas-container"><canvas ref={canvasRef} className="eb-canvas" style={{ color }} /></div>
      <div className="eb-layers"><div className="eb-glow-1" /><div className="eb-glow-2" /><div className="eb-background-glow" /></div>
      <div className="eb-content">{children}</div>
    </div>
  );
};

/* --- HISTORIAL DE DÍAS --- */
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const WEEKDAYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

const DaysView = ({ history, notes, deck, month, setMonth, onOpen }) => {
  const [y, m] = month.split('-').map(Number);
  const byId = useMemo(() => new Map(deck.map(c => [c.id, c])), [deck]);
  const today = localDateKey();
  const daysIn = new Date(y, m, 0).getDate();
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7; // semana desde el lunes
  const shift = (n) => {
    const d = new Date(y, m - 1 + n, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  const isCurrent = month >= today.slice(0, 7);
  const visitedKeys = Object.keys(history).filter(k => k.startsWith(month)).sort();
  const entries = visitedKeys.filter(k => byId.has(history[k])).reverse();

  const cells = [];
  for (let i = 0; i < offset; i++) cells.push(<span key={`e${i}`} className="day-cell is-empty" />);
  for (let d = 1; d <= daysIn; d++) {
    const key = `${month}-${String(d).padStart(2, '0')}`;
    const c = byId.get(history[key]);
    const cls = `day-cell${key in history ? ' is-visited' : ''}${c && notes[c.id]?.text ? ' has-note' : ''}${key === today ? ' is-today' : ''}`;
    // El calendario es atajo visual; la lista de abajo es el camino accesible por teclado y lector.
    cells.push(c
      ? <button key={key} className={cls} tabIndex={-1} onClick={() => onOpen(c)}>{d}</button>
      : <span key={key} className={cls}>{d}</span>);
  }

  return (
    <div className="days-view" onClick={(e) => e.stopPropagation()}>
      <div className="days-nav">
        <button className="ghost-btn" onClick={() => shift(-1)} aria-label="Mes anterior">‹</button>
        <h3 className="days-month" aria-live="polite">{MONTHS[m - 1]} {y}</h3>
        <button className="ghost-btn" onClick={() => shift(1)} aria-label="Mes siguiente" disabled={isCurrent}>›</button>
      </div>
      <div className="days-grid" aria-hidden="true">
        {WEEKDAYS.map(w => <span key={w} className="day-head">{w}</span>)}
        {cells}
      </div>
      <p className="days-summary">
        {visitedKeys.length === 0 ? 'Sin consultas en este mes.' : `${visitedKeys.length} ${visitedKeys.length === 1 ? 'día' : 'días'} con consulta.`}
      </p>
      {entries.length > 0 && (
        <ul className="days-list">
          {entries.map(k => {
            const c = byId.get(history[k]);
            const note = notes[c.id]?.text;
            return (
              <li key={k}>
                <button className="codex-item-main" onClick={() => onOpen(c)}>
                  <span className="codex-item-cat">{Number(k.slice(8))} de {MONTHS[m - 1]} · {categoryLabel(c.categoria)}</span>
                  <span className="codex-item-frase">“{c.frase}”</span>
                  {note && <span className="codex-item-note">✎ {note.slice(0, 80)}{note.length > 80 ? '…' : ''}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

/* --- NOTAS --- */
// Todas las notas, también las de cartas exploradas que no están guardadas ni en el historial.
const NotesView = ({ notes, deck, onOpen }) => {
  const byId = useMemo(() => new Map(deck.map(c => [c.id, c])), [deck]);
  const items = Object.entries(notes)
    .filter(([id, n]) => byId.has(id) && n?.text)
    .sort(([, a], [, b]) => String(b.updated ?? '').localeCompare(String(a.updated ?? '')));
  if (items.length === 0) {
    return <p className="codex-no-results">Aún no tienes notas. Toca «Nota» debajo de una carta para escribir la primera.</p>;
  }
  return (
    <ul className="days-list notes-list" onClick={(e) => e.stopPropagation()}>
      {items.map(([id, n]) => {
        const c = byId.get(id);
        const d = n.updated ? new Date(n.updated) : null;
        return (
          <li key={id}>
            <button className="codex-item-main" onClick={() => onOpen(c)}>
              <span className="codex-item-cat">
                {d && !Number.isNaN(d.getTime()) ? `${d.toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' })} · ` : ''}{categoryLabel(c.categoria)}
              </span>
              <span className="notes-text">{n.text.length > 240 ? `${n.text.slice(0, 240).trimEnd()}…` : n.text}</span>
              <span className="codex-item-frase">“{c.frase}”</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
};

/* --- NOTA PERSONAL --- */
const NoteEditor = ({ cardId, initial, onSave, label, autoFocus = false }) => {
  const [text, setText] = useState(initial ?? '');
  const [status, setStatus] = useState('');
  const pending = useRef(null);
  const timer = useRef(null);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (pending.current) {
      saveRef.current(pending.current.id, pending.current.text);
      pending.current = null;
    }
  }, []);

  useEffect(() => flush, [flush]); // guarda lo pendiente al cerrar

  const onChange = (e) => {
    const v = e.target.value;
    setText(v);
    setStatus('');
    pending.current = { id: cardId, text: v };
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      flush();
      setStatus(v.trim() ? 'Guardada en este dispositivo' : '');
    }, 600);
  };

  const fieldId = `note-${cardId}`;
  return (
    <div className="note-editor">
      <label htmlFor={fieldId} className="note-label">{label}</label>
      <textarea
        id={fieldId}
        className="note-textarea"
        rows={3}
        maxLength={2000}
        value={text}
        onChange={onChange}
        onBlur={flush}
        autoFocus={autoFocus}
      />
      <span className="note-status" aria-live="polite">{status}</span>
    </div>
  );
};

/* --- WISDOM CARD COMPONENT --- */
const clamp = (v, min = 0, max = 100) => Math.min(Math.max(v, min), max);
const round = (v, pr = 3) => parseFloat(v.toFixed(pr));
const adjust = (v, f1, f2, t1, t2) => round(t1 + ((t2 - t1) * (v - f1)) / (f2 - f1));

const WisdomCard = React.forwardRef(({ card }, ref) => {
  const wrapRef = useRef(null);
  const shellRef = useRef(null);

  const tiltEngineRef = useRef(null);
  if (!tiltEngineRef.current) {
    let rafId = null, running = false, lastTs = 0, curX = 0, curY = 0, tarX = 0, tarY = 0, initUntil = 0;
    const step = ts => {
      if (!running) return;
      if (lastTs === 0) lastTs = ts;
      const dt = (ts - lastTs) / 1000;
      lastTs = ts;
      const tau = ts < initUntil ? 0.6 : 0.14, k = 1 - Math.exp(-dt / tau);
      curX += (tarX - curX) * k;
      curY += (tarY - curY) * k;

      const s = shellRef.current, w = wrapRef.current;
      if (s && w) {
        const wd = s.clientWidth || 1, h = s.clientHeight || 1, px = clamp((100 / wd) * curX), py = clamp((100 / h) * curY), cx = px - 50, cy = py - 50;
        const props = {
          '--pointer-x': `${px}%`,
          '--pointer-y': `${py}%`,
          '--background-x': `${adjust(px, 0, 100, 35, 65)}%`,
          '--background-y': `${adjust(py, 0, 100, 35, 65)}%`,
          '--pointer-from-center': `${clamp(Math.hypot(cy, cx) / 50, 0, 1)}`,
          '--pointer-from-top': `${py / 100}`,
          '--pointer-from-left': `${px / 100}`,
          '--rotate-x': `${round(-(cx / 5))}deg`,
          '--rotate-y': `${round(cy / 4)}deg`
        };
        for (const [k, v] of Object.entries(props)) w.style.setProperty(k, v);
      }
      if (Math.abs(tarX - curX) > 0.05 || Math.abs(tarY - curY) > 0.05) {
        rafId = requestAnimationFrame(step);
      } else {
        running = false;
        lastTs = 0;
      }
    };
    const start = () => { if (!running) { running = true; lastTs = 0; rafId = requestAnimationFrame(step); } };
    tiltEngineRef.current = {
      setImmediate(x, y) { curX = x; curY = y; },
      setTarget(x, y) { tarX = x; tarY = y; start(); },
      toCenter() { const s = shellRef.current; if (s) this.setTarget(s.clientWidth / 2, s.clientHeight / 2); },
      beginInitial(ms) { initUntil = performance.now() + ms; start(); },
      getCurrent() { return { x: curX, y: curY, tx: tarX, ty: tarY }; },
      cancel() { if (rafId) cancelAnimationFrame(rafId); running = false; }
    };
  }
  const tiltEngine = tiltEngineRef.current;

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const onEnter = e => { const r = shell.getBoundingClientRect(); tiltEngine.setTarget(e.clientX - r.left, e.clientY - r.top); };
    const onMove = e => { const r = shell.getBoundingClientRect(); tiltEngine.setTarget(e.clientX - r.left, e.clientY - r.top); };
    const onLeave = () => { tiltEngine.toCenter(); };
    shell.addEventListener('pointerenter', onEnter);
    shell.addEventListener('pointermove', onMove);
    shell.addEventListener('pointerleave', onLeave);

    tiltEngine.setImmediate(shell.clientWidth / 2, shell.clientHeight / 2);
    tiltEngine.toCenter();
    tiltEngine.beginInitial(1200);

    return () => {
      shell.removeEventListener('pointerenter', onEnter);
      shell.removeEventListener('pointermove', onMove);
      shell.removeEventListener('pointerleave', onLeave);
      tiltEngine.cancel();
    };
  }, [tiltEngine]);

  return (
    <div ref={wrapRef} className="pc-card-wrapper">
      <div className="pc-behind" style={{ '--behind-glow-size': '70%' }} />
      <div ref={shellRef} className="pc-card-shell">
        <section className="pc-card" ref={ref} tabIndex={-1} aria-label="Carta">
          <div className="pc-inside">
            <div className="pc-shine" /><div className="pc-glare" />
            <div className="pc-content">
              <span className="pc-wisdom-category">{categoryLabel(card.categoria)}</span>
              <h2 className="pc-frase">“{card.frase}”</h2>
              <p className="pc-interpretacion">{card.interpretacion}</p>
              <div className="pc-practica">
                <span className="pc-practica-label">Invitación hoy</span>
                <p>{card.practica_hoy}</p>
              </div>
              <div className="pc-card-footer">
                <p className="pc-source">
                  {sourceLabel(card.nota_editorial) && (<><span className="pc-source-k">Fuente</span> {sourceLabel(card.nota_editorial)}</>)}
                </p>
                <img src="icons/enso-8bit.png" className="pc-card-logo" alt="" aria-hidden="true" />
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
});

WisdomCard.displayName = 'WisdomCard';

/* --- MAIN APP COMPONENT --- */
function App() {
  const [card, setCard] = useState(null);
  const [isRevealed, setIsRevealed] = useState(() => new URLSearchParams(window.location.search).get('reveal') === 'true' || readStorage('oraculoqi_last_reveal', '') === localDateKey());
  const [favorites, setFavorites] = useState(readFavorites);
  const [theme, setTheme] = useState(() => {
    const t = readStorage('ritual_theme', 'dark');
    return ['dark', 'light', 'sumi-e'].includes(t) ? t : 'dark';
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [showCodex, setShowCodex] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [isInstalled, setIsInstalled] = useState(window.matchMedia('(display-mode: standalone)').matches);
  const [toasts, setToasts] = useState([]);
  const [cardExiting, setCardExiting] = useState(false);
  const [exitDir, setExitDir] = useState('left');
  const [trail, setTrail] = useState([]); // cartas recorridas al explorar, para poder volver
  const [lastBackup, setLastBackup] = useState(() => readStorage('oraculoqi_last_backup', ''));
  const [favBurst, setFavBurst] = useState(false);
  const [history, setHistory] = useState(readHistory);
  const [notes, setNotes] = useState(readNotes);
  const [dailyCard, setDailyCard] = useState(null);
  const [day, setDay] = useState(() => localDateKey());
  const [followUp, setFollowUp] = useState(null);
  const [followOpen, setFollowOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [codexQuery, setCodexQuery] = useState('');
  const [codexTab, setCodexTab] = useState('saved');
  const [histMonth, setHistMonth] = useState(() => localDateKey().slice(0, 7));
  const [codexCat, setCodexCat] = useState('all');
  const [reminderTime, setReminderTime] = useState(() => {
    const t = readStorage('oraculoqi_reminder', '09:00');
    return /^\d{2}:\d{2}$/.test(t) ? t : '09:00';
  });
  const fileInputRef = useRef(null);
  const reminderRef = useRef(null);
  const openAtReminder = useRef(false);
  const reduceMotion = useMemo(prefersReducedMotion, []);
  const cardRef = useRef(null);
  const touchStartX = useRef(null);
  const touchStartY = useRef(null);
  const exitTimer = useRef(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const showToast = useCallback((msg, action = null) => {
    const id = Math.random().toString(36).substring(2, 9);
    const ms = Math.max(action ? 8000 : 4000, msg.length * 90);
    setToasts(prev => [...prev, { id, msg, ms, action }].slice(-2));
    // Más tiempo para mensajes largos (WCAG 2.2.1: el usuario debe poder leerlos).
    setTimeout(() => {
      if (mountedRef.current) {
        setToasts(prev => prev.filter(t => t.id !== id));
      }
    }, ms);
  }, []);

  useEffect(() => {
    window.showAppUpdateToast = () => {
      showToast("Hay una versión nueva", { label: 'Actualizar', run: () => window.location.reload() });
    };
    return () => {
      delete window.showAppUpdateToast;
    };
  }, [showToast]);

  useEffect(() => {
    if (window.TAOISTA_DATASET) {
      const deck = window.TAOISTA_DATASET.cards, today = day;
      // Si la carta de hoy ya se desveló, se mantiene aunque el mazo cambie de tamaño.
      const daily = (history[today] && allCards().find(c => c.id === history[today])) || dailyCardFor(deck, today);
      setDailyCard(daily);
      setCard(daily);
      setFollowUp(findFollowUp(history, notes, allCards(), today, readStorage('oraculoqi_followup_seen', '')));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  // Si la app sigue abierta tras medianoche, al volver a ella empieza el nuevo día.
  useEffect(() => {
    const onVisible = () => {
      const now = localDateKey();
      if (document.hidden || now === day) return;
      clearTimeout(exitTimer.current);
      setCardExiting(false);
      setNoteOpen(false);
      setFollowOpen(false);
      setIsRevealed(false);
      setTrail([]);
      setDailyCard(null); // evita registrar la carta de ayer con la fecha de hoy
      setHistMonth(now.slice(0, 7));
      setDay(now);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [day]);

  // ?reveal=true solo vale para esta apertura (enlace del recordatorio).
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('reveal')) return;
    url.searchParams.delete('reveal');
    window.history.replaceState(null, '', url);
  }, []);

  // El dataset se depura entre versiones: sincroniza el Codex guardado con el catálogo vigente
  // (texto actualizado y retiro de cartas que ya no existen).
  useEffect(() => {
    if (!window.TAOISTA_DATASET) return;
    const deck = allCards();
    const byId = new Map(deck.map(c => [c.id, c]));
    const next = favorites.filter(f => byId.has(f.id)).map(f => byId.get(f.id));
    const removed = favorites.length - next.length;
    const changed = removed > 0 || next.some((c, i) => JSON.stringify(c) !== JSON.stringify(favorites[i]));
    if (changed) setFavorites(next);
    if (removed > 0) {
      showToast(`${removed} ${removed === 1 ? 'carta' : 'cartas'} del catálogo anterior ya no existe${removed === 1 ? '' : 'n'} y se ${removed === 1 ? 'retiró' : 'retiraron'} de tu Codex`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content', getComputedStyle(document.documentElement).getPropertyValue('--bg-primary').trim());
    writeStorage('ritual_theme', theme);
  }, [theme]);

  useEffect(() => {
    writeStorage('oraculoqi_notes', JSON.stringify(notes));
  }, [notes]);

  const saveNote = useCallback((id, text) => {
    if (text.trim()) keepStorage();
    setNotes(prev => {
      const next = { ...prev };
      if (text.trim()) next[id] = { text, updated: new Date().toISOString() };
      else delete next[id];
      return next;
    });
  }, []);

  useEffect(() => {
    writeStorage('trozos_sabiduria_favorites', JSON.stringify(favorites));
  }, [favorites]);

  useEffect(() => {
    if (!isRevealed || !dailyCard) return;
    const today = localDateKey();
    writeStorage('oraculoqi_last_reveal', today);
    setHistory(prev => {
      if (prev[today] === dailyCard.id) return prev;
      const next = { ...prev, [today]: dailyCard.id };
      const keys = Object.keys(next).sort();
      keys.slice(0, Math.max(0, keys.length - 400)).forEach(k => { delete next[k]; });
      writeStorage('oraculoqi_history', JSON.stringify(next));
      return next;
    });
  }, [isRevealed, dailyCard]);

  // Constancia amable: días con consulta en el mes en curso, sin castigar interrupciones.
  const monthDays = useMemo(() => {
    const month = day.slice(0, 7);
    return Object.keys(history).filter(k => k.startsWith(month)).length;
  }, [history, day]);

  const dismissFollowUp = useCallback(() => {
    writeStorage('oraculoqi_followup_seen', localDateKey());
    setFollowUp(null);
    setFollowOpen(false);
  }, []);

  const formattedDate = useMemo(
    () => new Date(`${day}T12:00:00`).toLocaleDateString('es', { day: 'numeric', month: 'long' }),
    [day]
  );

  // La carta de hoy permanece oculta (también en título y menú) hasta desvelarla.
  const cardVisible = Boolean(card) && (isRevealed || (dailyCard !== null && card.id !== dailyCard.id));

  useEffect(() => {
    if (showCodex) {
      document.title = "El Codex — Oráculo Taoísta";
    } else if (showInfo) {
      document.title = "Sobre el mazo y sus fuentes — Oráculo Taoísta";
    } else if (card && cardVisible) {
      document.title = `Carta: ${categoryLabel(card.categoria).toLowerCase()} — Oráculo Taoísta`;
    } else {
      document.title = "Oráculo Taoísta";
    }
  }, [card, cardVisible, showCodex, showInfo]);

  // Atrás (gesto o botón del teléfono) cierra primero la ventana o el menú abierto, no la app.
  const overlayOpen = showCodex || showInfo || menuOpen;
  const overlayPushed = useRef(false);
  const ownBacks = useRef(0);
  useEffect(() => {
    if (overlayOpen && !overlayPushed.current) {
      overlayPushed.current = true;
      if (ownBacks.current === 0) window.history.pushState({ overlay: true }, '');
    } else if (!overlayOpen && overlayPushed.current) {
      overlayPushed.current = false;
      if (ownBacks.current === 0) {
        ownBacks.current = 1;
        window.history.back();
      }
    }
  }, [overlayOpen]);
  useEffect(() => {
    const onPop = () => {
      if (ownBacks.current > 0) { // retroceso propio al cerrar con la interfaz
        ownBacks.current = 0;
        if (overlayPushed.current) window.history.pushState({ overlay: true }, ''); // se reabrió entretanto
        return;
      }
      if (!overlayPushed.current) return;
      overlayPushed.current = false;
      setShowCodex(false);
      setShowInfo(false);
      setMenuOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const lastActiveElement = useRef(null);
  const codexRef = useRef(null);
  const codexListRef = useRef(null);
  const infoRef = useRef(null);

  useEffect(() => {
    if (showCodex || showInfo) {
      lastActiveElement.current = document.activeElement;
      document.documentElement.classList.add('modal-open');
      setTimeout(() => {
        const modal = showCodex ? codexRef.current : infoRef.current;
        if (openAtReminder.current && reminderRef.current) {
          openAtReminder.current = false;
          reminderRef.current.scrollIntoView({ block: 'start' });
          reminderRef.current.focus({ preventScroll: true });
          return;
        }
        if (modal) {
          const closeBtn = modal.querySelector('.close-btn');
          if (closeBtn) closeBtn.focus();
        }
      }, 50);
    } else {
      document.documentElement.classList.remove('modal-open');
      const prev = lastActiveElement.current;
      lastActiveElement.current = null;
      if (prev) {
        // Los modales se abren desde el menú, que ya está cerrado: el foco vuelve a su botón.
        const usable = prev.isConnected && prev !== document.body && !prev.closest('.menu-options');
        (usable ? prev : document.querySelector('.menu-main-btn'))?.focus();
      }
    }
  }, [showCodex, showInfo]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowCodex(false);
        setShowInfo(false);
        return;
      }
      if (e.key === 'Tab') {
        const modal = (showCodex && codexRef.current) || (showInfo && infoRef.current);
        if (!modal) return;
        // Incluye «Deshacer», que vive fuera del diálogo.
        const focusableElements = [...modal.querySelectorAll('button, [href], input, select, textarea, [tabindex]'), ...document.querySelectorAll('.toast-action')]
          .filter(el => el.tabIndex >= 0 && !el.disabled);
        if (focusableElements.length === 0) return;
        const first = focusableElements[0];
        const last = focusableElements[focusableElements.length - 1];
        if (e.shiftKey) {
          if (document.activeElement === first) {
            last.focus();
            e.preventDefault();
          }
        } else {
          if (document.activeElement === last) {
            first.focus();
            e.preventDefault();
          }
        }
      }
    };
    if (showCodex || showInfo) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showCodex, showInfo]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  useEffect(() => {
    const onBeforeInstallPrompt = (event) => {
      event.preventDefault();
      setInstallPrompt(event);
    };

    const onInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const toggleFavorite = useCallback(() => {
    if (!card) return;
    const exists = favorites.some(x => x.id === card.id);
    if (exists) {
      haptic('light');
      showToast("Carta quitada de tu Codex");
      setFavorites(f => f.filter(x => x.id !== card.id));
    } else {
      haptic('success');
      setFavBurst(true);
      setTimeout(() => setFavBurst(false), 700);
      showToast("Carta guardada en tu Codex");
      setFavorites(f => [...f, card]);
      keepStorage();
    }
  }, [card, favorites, showToast]);

  const changeCard = useCallback((dir, pick) => {
    if (exitTimer.current) return;
    haptic('medium');
    setExitDir(dir);
    setCardExiting(true);
    exitTimer.current = setTimeout(() => {
      exitTimer.current = null;
      pick();
      setNoteOpen(false);
      setCardExiting(false);
    }, 300);
  }, []);

  const refreshCard = useCallback(() => {
    const deck = window.TAOISTA_DATASET?.cards ?? [];
    if (deck.length === 0) return;
    changeCard('left', () => {
      // Sin repetir lo ya recorrido ni adelantar la de hoy si aún no se ha desvelado.
      const seen = new Set([...trail, card].map(c => c?.id));
      const allowed = deck.filter(c => c.id !== card?.id && (isRevealed || c.id !== dailyCard?.id));
      const fresh = allowed.filter(c => !seen.has(c.id));
      const pool = fresh.length ? fresh : allowed;
      if (!pool.length) return;
      setTrail(t => [...t, card]);
      setCard(pool[Math.floor(Math.random() * pool.length)]);
    });
  }, [card, trail, isRevealed, dailyCard, changeCard]);

  const previousCard = useCallback(() => {
    if (trail.length === 0) return;
    changeCard('right', () => {
      setCard(trail[trail.length - 1]);
      setTrail(trail.slice(0, -1));
    });
  }, [trail, changeCard]);

  // Abre una carta guardada sin dar por consultada la de hoy, salvo que sea la misma.
  const openCard = useCallback((c) => {
    setCard(c);
    setTrail([]);
    setShowCodex(false);
    setNoteOpen(false);
    if (c.id === dailyCard?.id) setIsRevealed(true);
  }, [dailyCard]);

  const backToToday = useCallback(() => {
    if (!dailyCard) return;
    haptic('light');
    setCard(dailyCard);
    setTrail([]);
    setNoteOpen(false);
  }, [dailyCard]);

  const cycleTheme = useCallback(() => {
    haptic('light');
    document.documentElement.classList.add('theme-transitioning');
    setTimeout(() => document.documentElement.classList.remove('theme-transitioning'), 400);
    const themes = ['dark', 'light', 'sumi-e'];
    const next = themes[(themes.indexOf(theme) + 1) % themes.length];
    setTheme(next);
    showToast(`Tema: ${next === 'dark' ? 'Oscuro ◉' : next === 'light' ? 'Claro ○' : 'Sumi-e ∿'}`);
  }, [theme, showToast]);

  const shareCard = useCallback(async () => {
    if (!card) return;

    setMenuOpen(false);
    try {
      const finalCanvas = await composeShareCanvas(card);

      const blob = await new Promise((resolve) => finalCanvas.toBlob(resolve, 'image/png'));
      if (!blob) {
        throw new Error("No se pudo generar el blob de la imagen");
      }

      const file = new File([blob], 'oraculo-taoista.png', { type: 'image/png' });
      const data = {
        title: 'Oráculo Taoísta',
        text: `"${card.frase}"\n\n- Oráculo Taoísta`,
        files: [file]
      };

      if (navigator.canShare && navigator.canShare(data)) {
        await navigator.share(data);
        showToast("Carta compartida");
      } else {
        const link = document.createElement('a');
        link.download = 'oraculo-taoista.png';
        link.href = URL.createObjectURL(blob);
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        showToast("Imagen descargada");
      }

    } catch (e) {
      if (e?.name === 'AbortError') return; // la persona cerró el panel de compartir
      console.error("Error al compartir imagen:", e);
      const dataText = {
        title: 'Oráculo Taoísta',
        text: `"${card.frase}"\n\n- Oráculo Taoísta`,
        url: window.location.href
      };
      try {
        if (navigator.share) {
          await navigator.share(dataText);
          showToast("Texto compartido");
        } else {
          await navigator.clipboard.writeText(`${dataText.text}\n${dataText.url}`);
          showToast("No se pudo generar la imagen. Copiamos el texto al portapapeles");
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
        console.error(err);
        showToast("No se pudo compartir. Inténtalo de nuevo");
      }
    }
  }, [card, showToast]);

  const removeFavorite = useCallback((id) => {
    const index = favorites.findIndex(x => x.id === id);
    if (index < 0) return;
    const removed = favorites[index];
    setFavorites(f => f.filter(x => x.id !== id));
    showToast("Carta quitada de tu Codex", {
      label: 'Deshacer',
      run: () => {
        setFavorites(f => f.some(x => x.id === id) ? f : [...f.slice(0, index), removed, ...f.slice(index)]);
        codexListRef.current?.focus({ preventScroll: true });
      }
    });
    codexListRef.current?.focus({ preventScroll: true }); // el botón pulsado ya no existe
  }, [favorites, showToast]);

  const exportFavorites = useCallback(() => {
    const payload = {
      app: 'oraculo-taoista',
      version: 2,
      exportedAt: new Date().toISOString(),
      favorites: favorites.map(f => ({ id: f.id, frase: f.frase })),
      notes,
      history
    };
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `codex-oraculo-${localDateKey()}.json`);
    const today = localDateKey();
    writeStorage('oraculoqi_last_backup', today);
    setLastBackup(today);
    showToast("Respaldo descargado");
  }, [favorites, notes, history, showToast]);

  const importFavorites = useCallback(async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const ids = Array.isArray(data?.favorites) ? data.favorites.map(x => x?.id).filter(Boolean) : [];
      const deck = allCards();
      const byId = new Map(deck.map(c => [c.id, c]));
      const found = ids.map(id => byId.get(id)).filter(Boolean);
      const inNotes = data?.notes && typeof data.notes === 'object' ? Object.entries(data.notes)
        .filter(([id, n]) => byId.has(id) && typeof n?.text === 'string' && n.text.trim()) : [];
      const inHistory = data?.history && typeof data.history === 'object' ? Object.entries(data.history)
        .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && typeof v === 'string') : [];
      if (found.length === 0 && inNotes.length === 0 && inHistory.length === 0) throw new Error('sin cartas válidas');
      setFavorites(prev => {
        const have = new Set(prev.map(x => x.id));
        const fresh = found.filter(c => !have.has(c.id) && have.add(c.id));
        return [...prev, ...fresh];
      });
      // Conserva la versión más reciente de cada nota.
      setNotes(prev => {
        const next = { ...prev };
        for (const [id, n] of inNotes) {
          if (!next[id] || String(n.updated ?? '') > String(next[id].updated ?? '')) next[id] = { text: n.text, updated: n.updated ?? new Date().toISOString() };
        }
        return next;
      });
      if (inHistory.length) {
        setHistory(prev => {
          const next = { ...Object.fromEntries(inHistory), ...prev };
          writeStorage('oraculoqi_history', JSON.stringify(next));
          return next;
        });
      }
      showToast(`Codex restaurado: ${found.length} ${found.length === 1 ? 'carta' : 'cartas'} y ${inNotes.length} ${inNotes.length === 1 ? 'nota' : 'notas'}`);
    } catch (err) {
      console.error(err);
      showToast("No se pudo leer ese respaldo");
    }
  }, [showToast]);

  const addReminder = useCallback(() => {
    downloadBlob(new Blob([buildReminderICS(reminderTime)], { type: 'text/calendar;charset=utf-8' }), 'oraculo-recordatorio.ics');
    writeStorage('oraculoqi_reminder', reminderTime);
    showToast(`Abre el archivo para añadir el aviso de las ${reminderTime} a tu calendario`);
  }, [showToast, reminderTime]);

  const categories = useMemo(
    () => [...new Set(favorites.map(f => f.categoria))].sort(),
    [favorites]
  );

  const visibleFavorites = useMemo(() => {
    const q = codexQuery.trim().toLowerCase();
    const cat = categories.includes(codexCat) ? codexCat : 'all';
    return favorites.filter(f =>
      (cat === 'all' || f.categoria === cat) &&
      (!q || `${f.frase} ${f.interpretacion ?? ''} ${categoryLabel(f.categoria)} ${notes[f.id]?.text ?? ''}`.toLowerCase().includes(q))
    );
  }, [favorites, categories, codexQuery, codexCat, notes]);

  const installApp = useCallback(async () => {
    if (!installPrompt || isInstalled) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }, [installPrompt, isInstalled]);

  const openDonation = useCallback(() => {
    window.open(import.meta.env.VITE_DONATION_URL || "https://buymeacoffee.com/herramente", "_blank", "noopener,noreferrer");
  }, []);

  const handleReveal = () => {
    haptic('medium');
    setIsRevealed(true);
    setTimeout(() => {
      const cardEl = cardRef.current;
      if (cardEl) {
        cardEl.focus({ preventScroll: true }); // el botón de desvelar ya no existe
        cardEl.classList.add('reveal-flash');
        setTimeout(() => cardEl.classList.remove('reveal-flash'), 800);
        cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }, 100);
  };

  const handleTouchStart = useCallback((e) => {
    if (!e.touches[0] || e.touches.length > 1 || e.target.closest?.('textarea, input')) {
      touchStartX.current = null;
      return;
    }
    touchStartX.current = e.touches[0].clientX;
    touchStartY.current = e.touches[0].clientY;
  }, []);

  const handleTouchEnd = useCallback((e) => {
    if (touchStartX.current === null) return;
    const touch = e.changedTouches[0];
    const deltaX = touch.clientX - touchStartX.current;
    const deltaY = Math.abs(touch.clientY - touchStartY.current);
    touchStartX.current = null;
    touchStartY.current = null;
    if (window.getSelection?.()?.toString()) return; // seleccionar texto no es deslizar
    if (Math.abs(deltaX) > 60 && deltaY < 60) {
      if (deltaX < 0) refreshCard();
      else previousCard();
    }
  }, [refreshCard, previousCard]);

  if (!card) return (
    <div className="app-container skeleton-loading">
      <div className="main-content">
        <header className="app-header">
          <div className="skeleton-avatar" />
          <div className="brand-info" style={{ alignItems: 'center', gap: '8px', display: 'flex', flexDirection: 'column' }}>
            <div className="skeleton-line" style={{ width: '180px', height: '2rem' }} />
            <div className="skeleton-line" style={{ width: '110px', height: '0.7rem', marginTop: '4px' }} />
          </div>
        </header>
        <div className="skeleton-card-wrap">
          <div className="skeleton-line" style={{ width: '32%', height: '0.65rem' }} />
          <div className="skeleton-line" style={{ width: '90%', height: '1.8rem', marginTop: '20px' }} />
          <div className="skeleton-line" style={{ width: '68%', height: '1.8rem', marginTop: '10px' }} />
          <div className="skeleton-line" style={{ width: '100%', height: '0.9rem', marginTop: '28px' }} />
          <div className="skeleton-line" style={{ width: '86%', height: '0.9rem', marginTop: '10px' }} />
          <div className="skeleton-line" style={{ width: '62%', height: '0.9rem', marginTop: '10px' }} />
          <div className="skeleton-practica">
            <div className="skeleton-line" style={{ width: '25%', height: '0.65rem' }} />
            <div className="skeleton-line" style={{ width: '100%', height: '0.9rem', marginTop: '10px' }} />
            <div className="skeleton-line" style={{ width: '75%', height: '0.9rem', marginTop: '8px' }} />
          </div>
        </div>
      </div>
    </div>
  );

  const isFav = favorites.some(f => f.id === card.id);
  const hasData = favorites.length > 0 || Object.keys(notes).length > 0 || Object.keys(history).length > 0;

  return (
    <div className="app-container">
      <Galaxy disableAnimation={reduceMotion} mouseInteraction={!reduceMotion} speed={0.4} density={theme === 'dark' ? 0.8 : 0.4} hueShift={theme === 'dark' ? 140 : 200} twinkleIntensity={0.4} />

      <main className="main-content">
        <header className="app-header">
          <img src="icons/enso-8bit.png" className="app-logo" alt="Círculo Enso - Símbolo taoísta de presencia y vacío" />
          <div className="brand-info">
            <h1 className="brand-title">Oráculo Taoísta</h1>
            <p className="sync-label">
              Sincronía · {formattedDate}
              {monthDays >= 2 && (
                <button className="streak-badge" onClick={() => { setCodexTab('days'); setHistMonth(localDateKey().slice(0, 7)); setShowCodex(true); }} aria-label={`${monthDays} días este mes. Ver tus días de consulta`}>
                  ✦ {monthDays} días este mes
                </button>
              )}
            </p>
          </div>
        </header>

        {followUp && (!isRevealed || followOpen) && (
          <section className="followup" aria-labelledby="followup-title">
            <p id="followup-title" className="followup-title">{followUp.when}, tu invitación fue</p>
            <p className="followup-practice">“{followUp.card.practica_hoy}”</p>
            {followOpen && (
              <NoteEditor cardId={followUp.card.id} initial={notes[followUp.card.id]?.text} onSave={saveNote} label="¿Cómo te fue?" autoFocus />
            )}
            <div className="followup-actions">
              {!followOpen && <button className="ghost-btn" onClick={() => setFollowOpen(true)}>Contar cómo me fue</button>}
              <button className="ghost-btn" onClick={dismissFollowUp}>{followOpen ? 'Listo' : 'Ahora no'}</button>
            </div>
          </section>
        )}

        {!cardVisible && Object.keys(history).length === 0 && (
          <p className="welcome">Cada día, una carta: una frase para pensar, una lectura breve y algo pequeño para hacer hoy.</p>
        )}

        <div className="card-stage">
          {!cardVisible ? (
            <div 
              className="card-placeholder" 
              role="button" 
              tabIndex={0} 
              onClick={handleReveal}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleReveal(); } }}
            >
              <ElectricBorder color="var(--ritual-red)" speed={0.6} chaos={0.08} borderRadius={12}>
                <div className="reveal-overlay"><span>Desvelar el Tao</span>{' '}<small className="reveal-hint">Toca para recibir tu carta de hoy</small></div>
              </ElectricBorder>
            </div>
          ) : (
            <div
              className={`revealed-content${cardExiting ? ` exiting-${exitDir}` : ` enter-${exitDir}`}`}
              key={card.id}
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd}
            >
              <WisdomCard card={card} ref={cardRef} />
              
              <div className="card-actions">
                <div className="card-tools">
                  <button className={`ghost-btn tool-btn${isFav ? ' is-fav' : ''}`} aria-pressed={isFav} onClick={toggleFavorite}>
                    <HeartBurst active={favBurst} />
                    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill={isFav ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l8.84-8.84 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" /></svg>
                    {isFav ? 'Guardada' : 'Guardar'}
                  </button>
                  <button className="ghost-btn tool-btn" onClick={shareCard}>
                    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13" /></svg>
                    Compartir
                  </button>
                  <button
                    className="ghost-btn tool-btn note-toggle"
                    aria-expanded={noteOpen}
                    aria-controls="card-note"
                    onClick={() => setNoteOpen(o => !o)}
                  >
                    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
                    {notes[card.id]?.text ? 'Tu nota' : 'Nota'}
                  </button>
                </div>
                {dailyCard && card.id !== dailyCard.id ? (
                  <button className="btn-refresh" onClick={backToToday}>Volver a la carta de hoy</button>
                ) : null}
                {trail.length > 1 && <button className="ghost-btn" onClick={previousCard} aria-label="Anterior carta explorada">Anterior</button>}
                <button className="ghost-btn" onClick={refreshCard}>Explorar otra carta</button>
              </div>
              {noteOpen && (
                <div id="card-note" className="card-note">
                  <NoteEditor key={card.id} cardId={card.id} initial={notes[card.id]?.text} onSave={saveNote} label="Tu nota sobre esta carta" autoFocus />
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* Floating Menu */}
      {menuOpen && <div className="menu-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />}
      <div className={`floating-menu-container ${menuOpen ? 'active' : ''}`}>
        <button 
          className="menu-main-btn" 
          onClick={() => setMenuOpen(o => !o)} 
          aria-expanded={menuOpen} 
          aria-controls="menu-options" 
          aria-label="Menú de acciones" 
          title="Menú"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d={menuOpen ? "M6 6l12 12M18 6L6 18" : "M4 7h16M4 12h16M4 17h16"} /></svg>
        </button>
        <div className="menu-options" id="menu-options">
          <button className="menu-opt-btn" onClick={() => { setMenuOpen(false); setShowCodex(true); }} title="Codex" aria-label="Abrir codex" tabIndex={menuOpen ? 0 : -1}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 0 6.5 22H20M4 19.5V3a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v16.5a2.5 2.5 0 0 0-2.5-2.5H6.5A2.5 2.5 0 0 0 4 19.5z" /></svg>
          </button>
          <button className="menu-opt-btn" onClick={() => { openAtReminder.current = true; setMenuOpen(false); setShowInfo(true); }} title="Recordatorio" aria-label="Recordatorio diario" tabIndex={menuOpen ? 0 : -1}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></svg>
          </button>
          <button className="menu-opt-btn" onClick={cycleTheme} title="Tema" aria-label={`Cambiar tema (actual: ${theme === 'dark' ? 'oscuro' : theme === 'light' ? 'claro' : 'sumi-e'})`} tabIndex={menuOpen ? 0 : -1}>
            {theme === 'dark' && <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></svg>}
            {theme === 'light' && <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="4.5" /><path d="M12 2v2.5M12 19.5V22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2 12h2.5M19.5 12H22M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" /></svg>}
            {theme === 'sumi-e' && <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20.5 3.5L11 13" /><path d="M11 13c-2.6-.4-4.6 1-5 3.6-.2 1.6-1 2.8-2.5 3.4 3.8 1.2 8 .4 8.8-3.2.3-1.500-.2-2.900-1.300-3.800z" /></svg>}
          </button>
          {installPrompt && !isInstalled && (
          <button className="menu-opt-btn" onClick={installApp} title="Instalar app" aria-label="Instalar aplicación" tabIndex={menuOpen ? 0 : -1}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
          </button>
          )}
          <button className="menu-opt-btn" onClick={() => { setMenuOpen(false); setShowInfo(true); }} title="Info" aria-label="Ver información" tabIndex={menuOpen ? 0 : -1}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></svg>
          </button>
          <button className="menu-opt-btn" onClick={openDonation} title="Apoyar" aria-label="Apoyar el proyecto" tabIndex={menuOpen ? 0 : -1}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 8h1a4 4 0 0 1 0 8h-1"></path><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"></path><line x1="6" y1="1" x2="6" y2="4"></line><line x1="10" y1="1" x2="10" y2="4"></line><line x1="14" y1="1" x2="14" y2="4"></line></svg>
          </button>
        </div>
      </div>

      {/* Codex Modal */}
      {showCodex && (
        <div ref={codexRef} className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="codex-title" onClick={() => setShowCodex(false)}>
          <header className="modal-header" onClick={(e) => e.stopPropagation()}>
            <h2 id="codex-title" className="modal-title">El Codex</h2>
            <button className="close-btn" onClick={() => setShowCodex(false)} aria-label="Cerrar modal">&times;</button>
          </header>
          <div className="codex-tabs" role="group" aria-label="Vista del Codex" onClick={(e) => e.stopPropagation()}>
            <button className="chip-btn" aria-pressed={codexTab === 'saved'} onClick={() => setCodexTab('saved')}>Guardadas</button>
            <button className="chip-btn" aria-pressed={codexTab === 'notes'} onClick={() => setCodexTab('notes')}>Notas</button>
            <button className="chip-btn" aria-pressed={codexTab === 'days'} onClick={() => setCodexTab('days')}>Tus días</button>
          </div>
          {codexTab === 'days' ? (
            <DaysView
              history={history}
              notes={notes}
              deck={allCards()}
              month={histMonth}
              setMonth={setHistMonth}
              onOpen={openCard}
            />
          ) : codexTab === 'notes' ? (
            <NotesView notes={notes} deck={allCards()} onOpen={openCard} />
          ) : (
          <>
          {favorites.length > 0 && (
            <div className="codex-tools" onClick={(e) => e.stopPropagation()}>
              <div className="codex-tools-row">
                <input
                  type="search"
                  className="codex-search"
                  placeholder="Buscar en tu Codex…"
                  aria-label="Buscar en tu Codex"
                  value={codexQuery}
                  onChange={(e) => setCodexQuery(e.target.value)}
                />
                <span className="codex-count" aria-live="polite">{visibleFavorites.length} de {favorites.length}</span>
              </div>
              {categories.length > 1 && (
                <div className="codex-tools-row" role="group" aria-label="Filtrar por categoría">
                  <button className="chip-btn" aria-pressed={!categories.includes(codexCat)} onClick={() => setCodexCat('all')}>Todas</button>
                  {categories.map(c => (
                    <button key={c} className="chip-btn" aria-pressed={codexCat === c} onClick={() => setCodexCat(codexCat === c ? 'all' : c)}>
                      {categoryLabel(c)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="codex-list" ref={codexListRef} tabIndex={-1} aria-label="Cartas guardadas" role="group" onClick={(e) => e.stopPropagation()}>
            {favorites.length === 0 ? (
              <div className="codex-empty-state">
                <svg className="codex-empty-icon" width="72" height="72" viewBox="0 0 72 72" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                  <circle cx="36" cy="36" r="30" stroke="currentColor" strokeWidth="1.5" strokeDasharray="5 4" opacity="0.35"/>
                  <path d="M36 18C36 18 24 30 24 39C24 45.627 29.373 51 36 51C42.627 51 48 45.627 48 39C48 30 36 18 36 18Z" stroke="currentColor" strokeWidth="1.5" fill="none" opacity="0.5"/>
                  <circle cx="36" cy="39" r="3.5" fill="currentColor" opacity="0.4"/>
                </svg>
                <h3 className="codex-empty-title">Tu Codex aguarda</h3>
                <p className="codex-empty-desc">Cuando una carta te diga algo, toca «Guardar» debajo de la carta.</p>
                <button className="codex-empty-cta" onClick={() => setShowCodex(false)}>
                  Volver a la carta
                </button>
              </div>
            ) : visibleFavorites.length === 0 ? (
              <p className="codex-no-results">Ninguna carta coincide con tu búsqueda.</p>
            ) : (
              visibleFavorites.map(f => (
                <div key={f.id} className="codex-item">
                  <button
                    className="codex-item-main"
                    onClick={() => openCard(allCards().find(c => c.id === f.id) ?? f)}
                  >
                    <span className="codex-item-cat">{categoryLabel(f.categoria)}</span>
                    <span className="codex-item-frase">“{f.frase}”</span>
                    {notes[f.id]?.text && <span className="codex-item-note">✎ {notes[f.id].text.slice(0, 80)}{notes[f.id].text.length > 80 ? '…' : ''}</span>}
                  </button>
                  <button className="codex-item-remove" onClick={() => removeFavorite(f.id)} aria-label={`Quitar del Codex: ${f.frase.slice(0, 40)}`}>&times;</button>
                </div>
              ))
            )}
          </div>
          </>
          )}
          <section className="codex-backup" aria-labelledby="backup-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="backup-title">Respaldo</h3>
            <p>Tus cartas, notas y días se guardan solo en este dispositivo. Si borras los datos del navegador, se pierden.{lastBackup ? ` Último respaldo: ${new Date(`${lastBackup}T12:00:00`).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' })}.` : ''}</p>
            <div className="codex-tools-row">
              {hasData && <button className="ghost-btn" onClick={exportFavorites}>Descargar respaldo</button>}
              <button className="ghost-btn" onClick={() => fileInputRef.current?.click()}>Restaurar respaldo</button>
            </div>
            <input ref={fileInputRef} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={importFavorites} />
          </section>
        </div>
      )}

      {/* Info Modal */}
      {showInfo && (
        <div ref={infoRef} className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="info-title" onClick={() => setShowInfo(false)}>
          <header className="modal-header" onClick={(e) => e.stopPropagation()}>
            <h2 id="info-title" className="modal-title">Sobre el mazo y sus fuentes</h2>
            <button className="close-btn" onClick={() => setShowInfo(false)} aria-label="Cerrar modal">&times;</button>
          </header>
          <div className="info-content" onClick={(e) => e.stopPropagation()}>
            <h3>Qué contiene</h3>
            <p>{window.TAOISTA_DATASET?.cards.length ?? 'Varios cientos de'} cartas en 12 categorías. Cada una reúne una frase, una interpretación breve y una invitación para hoy.</p>
            <p>El mazo une dos miradas: la tradición taoísta y chan/zen, y la terapia de aceptación y compromiso (ACT), que trabaja con valores y acciones concretas. También hay ideas budistas, estoicas y contemporáneas.</p>
            <h3>De dónde vienen los textos</h3>
            <p>No todo es cita antigua. Al pie de cada carta verás su fuente:</p>
            <ul>
              <li><strong>Textos clásicos:</strong> versiones breves de obras como el Daodejing, el Zhuangzi, el Yijing o el Wumenguan, con el capítulo o caso cuando se conoce.</li>
              <li><strong>Paráfrasis y atribuciones:</strong> frases modernas inspiradas en una tradición o un autor, o cuyo origen no está confirmado.</li>
              <li><strong>Creaciones originales:</strong> escritas para este mazo, a veces con la forma de un diálogo zen o a partir de ideas de ACT.</li>
            </ul>
            <h3>Cómo leerlo</h3>
            <p>Los koans y las estratagemas son imágenes, no instrucciones. Si uno habla de golpes, cortes o batallas, busca lo que señala.</p>
            <p>Las invitaciones son ejercicios breves de reflexión. Adáptalas o déjalas pasar si hoy no te sirven. No sustituyen la atención médica ni psicológica; si el malestar es intenso o persiste, busca ayuda profesional.</p>
            <h3>Contacto</h3>
            <p>Contacto y sugerencias: <a href="mailto:miniappsminisoluciones@gmail.com" style={{color: 'var(--accent-text)'}}>miniapps<wbr />minisoluciones<wbr />@gmail.com</a></p>
            <h3 ref={reminderRef} tabIndex={-1} className="reminder-title">Recordatorio diario</h3>
            <p>Elige una hora y añade el aviso a tu calendario. Al tocarlo se abre tu carta del día.</p>
            <div className="info-actions">
              <label className="reminder-label">
                Hora
                <input type="time" className="reminder-time" value={reminderTime} onChange={(e) => { if (e.target.value) setReminderTime(e.target.value.slice(0, 5)); }} />
              </label>
              <button className="ghost-btn" onClick={addReminder}>Añadir al calendario</button>
            </div>
            <div className="info-modal-version">Oráculo Taoísta v1.4.0</div>
            <div className="support-section">
              <p>Si este oráculo te ha servido de guía, considera apoyar el mantenimiento de este espacio de calma.</p>
              <a href={import.meta.env.VITE_DONATION_URL || "https://buymeacoffee.com/herramente"} target="_blank" rel="noopener noreferrer" className="support-btn">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: '8px' }}><path d="M18 8h1a4 4 0 0 1 0 8h-1"></path><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"></path><line x1="6" y1="1" x2="6" y2="4"></line><line x1="10" y1="1" x2="10" y2="4"></line><line x1="14" y1="1" x2="14" y2="4"></line></svg>
                Invitar un Café
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Toasts Container */}
      <div className="toast-container" role="status" aria-live="polite">
        {toasts.map(t => (
          <div key={t.id} className="toast-notification" style={{ '--toast-ms': `${t.ms}ms` }}>
            <span aria-hidden="true">✧</span>
            <span>{t.msg}</span>
            {t.action && (
              <button className="toast-action" onClick={() => { t.action.run(); setToasts(prev => prev.filter(x => x.id !== t.id)); }}>{t.action.label}</button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const root = createRoot(document.getElementById('root'));
root.render(<App />);
