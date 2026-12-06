/**
 * ============================================================================
 *  NOVA · main.js
 *  Aplicación de partículas WebGL con Three.js.
 *
 *  - Simulación 100% en GPU (ver shaders.js): un único THREE.Points puede
 *    animar 150.000 partículas manteniendo 60 FPS.
 *  - 4 modos que se mezclan suavemente: Gravedad, Fluido (curl noise),
 *    Morphing (esfera / toroide / texto) y Audio reactivo.
 *  - Post-proceso: estela (AfterimagePass) + bloom (UnrealBloomPass).
 * ============================================================================
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { AfterimagePass } from 'three/addons/postprocessing/AfterimagePass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { vertexShader, fragmentShader } from './shaders.js';

/* ============================================================================
   1 · Configuración y estado
   ============================================================================ */

const PALETTES = {
  cyberpunk: { label: 'Cyberpunk Neón', colors: ['#00e5ff', '#ff2be0', '#8b5cff'] },
  supernova: { label: 'Supernova Fuego', colors: ['#ff3b00', '#ffb400', '#fff3c4'] },
  ocean: { label: 'Océano Bioluminiscente', colors: ['#00ffb2', '#0066ff', '#b6fbff'] },
  gold: { label: 'Oro Estelar', colors: ['#ffb300', '#ffe9a8', '#ff5e00'] },
};

/* ----------------------------------------------------------------------------
   Detección de móvil / táctil
   - Móviles: menos partículas y DPR limitado para mantener 60 FPS.
   - ?mobile=1 fuerza el modo móvil (útil para verificar en escritorio).
   ---------------------------------------------------------------------------- */
const FORCE_MOBILE = new URLSearchParams(window.location.search).get('mobile') === '1';
const IS_COARSE_POINTER = window.matchMedia
  ? window.matchMedia('(pointer: coarse)').matches
  : false;
const IS_MOBILE =
  FORCE_MOBILE ||
  IS_COARSE_POINTER ||
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

// El CSS reutiliza esta clase para agrandar controles y quitar blur costoso
document.body.classList.toggle('is-mobile', IS_MOBILE);

const state = {
  mode: 'gravity', // gravity | fluid | morph | audio
  shape: 'sphere', // sphere | torus | text
  // En móvil arrancamos con menos partículas; el slider permite subir
  count: IS_MOBILE ? 35000 : 60000,
  speed: 1,
  force: 1,
  size: 1.1,
  trails: 0.45,
  palette: 'cyberpunk',
  repel: false,
  text: 'NOVA',
};

const MODE_TARGETS = {
  gravity: [1, 0, 0, 0],
  fluid: [0, 1, 0, 0],
  morph: [0, 0, 1, 0],
  audio: [0, 0, 0, 1],
};

const BASE_RADIUS = 34; // radio de la nube inicial
const MAX_ATTRACTORS = 8; // pozos gravitatorios simultáneos
const CAMERA_FOV = 55;
const CAMERA_Z = 62; // distancia de cámara en escritorio
const CAMERA_MIN_Z = 34; // límite de zoom (rueda / pellizco)
const CAMERA_MAX_Z = 110;
// DPR máximo: en móvil 1.5 basta para verse nítido y ahorra mucha GPU
const MAX_PIXEL_RATIO = IS_MOBILE ? 1.5 : 2;

const getPixelRatio = () => Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);

// En móvil vertical la FOV recorta la nube: alejamos la cámara lo justo
// para que la esfera inicial (radio BASE_RADIUS) quepa con margen.
const MOBILE_FRAME_Z = Math.max(
  CAMERA_Z,
  (BASE_RADIUS * 1.12) / Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV) / 2)
);

/* ============================================================================
   2 · Referencias del DOM
   ============================================================================ */

const $ = (id) => document.getElementById(id);

const canvas = $('scene');
const textCanvas = $('text-canvas');
const ui = $('ui');
const hintEl = $('hint');
const toastEl = $('toast');
const fpsEl = $('fps');

const modeSelect = $('mode');
const shapeButtons = $('shape-buttons');
const textInput = $('text-input');

const countSlider = $('count');
const countVal = $('count-val');
const speedSlider = $('speed');
const speedVal = $('speed-val');
const forceSlider = $('force');
const forceVal = $('force-val');
const pointerMode = $('pointer-mode');
const sizeSlider = $('size');
const sizeVal = $('size-val');
const trailsSlider = $('trails');
const trailVal = $('trail-val');
const paletteSelect = $('palette');

const btnMic = $('btn-mic');
const btnShot = $('btn-shot');
const btnHide = $('btn-hide');
const btnClear = $('btn-clear');
const btnCollapse = $('btn-collapse');
const btnShow = $('btn-show');

const fmtInt = new Intl.NumberFormat('es-ES');
const fmt2 = (v) => Number(v).toFixed(2);

/* ============================================================================
   3 · Renderer, escena y cámara
   ============================================================================ */

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false, // el bloom suaviza bordes; ahorramos GPU
  alpha: false,
  preserveDrawingBuffer: true, // necesario para exportar PNG
  powerPreference: 'high-performance',
});

renderer.setPixelRatio(getPixelRatio());
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setClearColor(0x03040a, 1);

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(
  CAMERA_FOV,
  window.innerWidth / window.innerHeight,
  0.1,
  900
);

// userZoomed evita que un resize (barra de URL del móvil) pise el zoom manual
let userZoomed = false;
const getFramedZ = () => (IS_MOBILE ? MOBILE_FRAME_Z : CAMERA_Z);

camera.position.set(0, 0, getFramedZ());
camera.lookAt(0, 0, 0);

/* ============================================================================
   4 · Uniforms compartidos con los shaders
   ============================================================================ */

const uniforms = {
  uTime: { value: 0 },
  uPixelRatio: { value: renderer.getPixelRatio() },
  uSize: { value: state.size },
  uSpeed: { value: state.speed },
  uPointerForce: { value: state.force },
  uPointer: { value: new THREE.Vector3(0, 0, 0) },
  uPointerActive: { value: 0 },
  uWeights: { value: new THREE.Vector4(1, 0, 0, 0) },
  uShape: { value: new THREE.Vector3(1, 0, 0) },
  uMorphProgress: { value: 1 },
  uBass: { value: 0 },
  uTreble: { value: 0 },
  uColorA: { value: new THREE.Color(PALETTES[state.palette].colors[0]) },
  uColorB: { value: new THREE.Color(PALETTES[state.palette].colors[1]) },
  uColorC: { value: new THREE.Color(PALETTES[state.palette].colors[2]) },
  uAttractors: {
    value: Array.from({ length: MAX_ATTRACTORS }, () => new THREE.Vector3(99999, 99999, 99999)),
  },
  uAttractorStrength: { value: new Array(MAX_ATTRACTORS).fill(0) },
};

// Colores objetivo de cada paleta (para interpolar suavemente)
const paletteTargets = {};
for (const key of Object.keys(PALETTES)) {
  paletteTargets[key] = PALETTES[key].colors.map((hex) => new THREE.Color(hex));
}

/* ============================================================================
   5 · Muestreo de texto (canvas 2D oculto -> atributo aText)
   ============================================================================ */

function sampleTextPoints(text, count) {
  const W = 1400;
  const H = 400;

  textCanvas.width = W;
  textCanvas.height = H;

  const ctx = textCanvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const label = (text || 'NOVA').toUpperCase().slice(0, 12) || 'NOVA';

  // Ajuste automático del tamaño de fuente para que quepa en el canvas
  let fontSize = 300;
  ctx.font = `bold ${fontSize}px "Helvetica Neue", Arial, sans-serif`;
  while (ctx.measureText(label).width > W - 80 && fontSize > 48) {
    fontSize -= 10;
    ctx.font = `bold ${fontSize}px "Helvetica Neue", Arial, sans-serif`;
  }

  ctx.fillText(label, W / 2, H / 2);

  // Muestreo de píxeles encendidos
  const data = ctx.getImageData(0, 0, W, H).data;
  const pixels = [];
  const step = 3;
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      if (data[(y * W + x) * 4] > 128) {
        pixels.push(x, y);
      }
    }
  }

  // Ancho del texto en unidades de mundo, adaptado al viewport
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const visibleHeight = 2 * Math.tan(vFov / 2) * CAMERA_Z;
  const visibleWidth = visibleHeight * camera.aspect;
  const worldWidth = THREE.MathUtils.clamp(visibleWidth * 0.85, 18, 38);
  const scale = worldWidth / W;

  const out = new Float32Array(count * 3);
  const pixelCount = pixels.length / 2;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;

    if (pixelCount === 0) {
      // Fallback improbable (texto vacío / ilegible)
      out[i3] = (Math.random() - 0.5) * worldWidth;
      out[i3 + 1] = (Math.random() - 0.5) * worldWidth * 0.3;
      out[i3 + 2] = (Math.random() - 0.5) * 1.0;
      continue;
    }

    const idx = ((Math.random() * pixelCount) | 0) * 2;
    out[i3] = (pixels[idx] - W / 2) * scale + (Math.random() - 0.5) * 0.35;
    out[i3 + 1] = -(pixels[idx + 1] - H / 2) * scale + (Math.random() - 0.5) * 0.35;
    out[i3 + 2] = (Math.random() - 0.5) * 1.2;
  }

  return out;
}

/* ============================================================================
   6 · Construcción de la geometría (atributos por partícula)
   ============================================================================ */

function buildGeometry(count) {
  const positions = new Float32Array(count * 3);
  const randoms = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  const sphere = new Float32Array(count * 3);
  const torus = new Float32Array(count * 3);

  const SPHERE_R = 14;
  const TORUS_R = 12.5;
  const TORUS_TUBE = 4.2;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;

    // Dirección aleatoria uniforme sobre la esfera unidad
    const u = Math.random() * 2 - 1;
    const theta = Math.random() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const dx = s * Math.cos(theta);
    const dy = u;
    const dz = s * Math.sin(theta);

    // Nube inicial: esfera ligeramente hueca (evita un núcleo demasiado denso)
    const r = BASE_RADIUS * (0.35 + 0.65 * Math.pow(Math.random(), 0.65));
    positions[i3] = dx * r;
    positions[i3 + 1] = dy * r;
    positions[i3 + 2] = dz * r;

    // Aleatorios y semilla
    randoms[i3] = Math.random();
    randoms[i3 + 1] = Math.random();
    randoms[i3 + 2] = Math.random();
    seeds[i] = Math.random();

    // Destino: esfera (superficie con una fina cáscara)
    const sr = SPHERE_R * (0.94 + Math.random() * 0.12);
    sphere[i3] = dx * sr;
    sphere[i3 + 1] = dy * sr;
    sphere[i3 + 2] = dz * sr;

    // Destino: toroide en el plano XY
    const tu = Math.random() * Math.PI * 2;
    const tv = Math.random() * Math.PI * 2;
    const cr = TORUS_R + TORUS_TUBE * Math.cos(tv);
    torus[i3] = cr * Math.cos(tu);
    torus[i3 + 1] = cr * Math.sin(tu);
    torus[i3 + 2] = TORUS_TUBE * Math.sin(tv);
  }

  const text = sampleTextPoints(state.text, count);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aRandom', new THREE.BufferAttribute(randoms, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  geometry.setAttribute('aSphere', new THREE.BufferAttribute(sphere, 3));
  geometry.setAttribute('aTorus', new THREE.BufferAttribute(torus, 3));
  geometry.setAttribute('aText', new THREE.BufferAttribute(text, 3));
  // Evita que el culling descarte el objeto cuando las partículas se dispersan
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 400);

  return geometry;
}

/* ============================================================================
   7 · Material, Points y post-proceso
   ============================================================================ */

const material = new THREE.ShaderMaterial({
  uniforms,
  vertexShader,
  fragmentShader,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.AdditiveBlending, // glow aditivo
});

const points = new THREE.Points(buildGeometry(state.count), material);
points.frustumCulled = false;
scene.add(points);

const composer = new EffectComposer(renderer);
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(window.innerWidth, window.innerHeight);

const renderPass = new RenderPass(scene, camera);

// Estela: mezcla el frame anterior con el actual
const afterimagePass = new AfterimagePass(0.71);
afterimagePass.enabled = state.trails > 0.02;

// Bloom suave para que las partículas parezcan energía pura
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.7, // strength
  0.5, // radius
  0.2 // threshold
);

// Convierte de lineal a sRGB al final de la cadena
const outputPass = new OutputPass();

composer.addPass(renderPass);
composer.addPass(afterimagePass);
composer.addPass(bloomPass);
composer.addPass(outputPass);

/* ============================================================================
   8 · Agujeros negros / pozos gravitatorios (sprites + uniforms)
   ============================================================================ */

function makeGlowTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;

  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.22, 'rgba(180,235,255,0.75)');
  g.addColorStop(0.55, 'rgba(90,160,255,0.22)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const glowTexture = makeGlowTexture();
const sprites = [];

for (let i = 0; i < MAX_ATTRACTORS; i++) {
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture,
      color: '#7fdcff',
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    })
  );
  sprite.visible = false;
  sprite.userData.baseScale = 6;
  sprites.push(sprite);
  scene.add(sprite);
}

const attractorList = []; // [{ pos: THREE.Vector3, strength: number }]

function syncAttractors() {
  const posArr = uniforms.uAttractors.value;
  const strArr = uniforms.uAttractorStrength.value;

  for (let i = 0; i < MAX_ATTRACTORS; i++) {
    const sprite = sprites[i];

    if (i < attractorList.length) {
      const a = attractorList[i];
      posArr[i].copy(a.pos);
      strArr[i] = a.strength;

      const positive = a.strength > 0;
      sprite.visible = true;
      sprite.position.copy(a.pos);
      sprite.material.color.set(positive ? '#7fdcff' : '#ff6b8a');
      sprite.userData.baseScale = positive ? 7 : 5.5;
      sprite.scale.setScalar(sprite.userData.baseScale);
    } else {
      posArr[i].set(99999, 99999, 99999);
      strArr[i] = 0;
      sprite.visible = false;
    }
  }

  hintEl.style.opacity = attractorList.length ? '0.35' : '';
}

function addAttractor(position, sign) {
  attractorList.push({ pos: position.clone(), strength: 0.9 * sign });
  while (attractorList.length > MAX_ATTRACTORS) attractorList.shift();
  syncAttractors();
  toast(sign > 0 ? 'Pozo gravitatorio fijado' : 'Repulsor fijado');
}

function clearAttractors() {
  if (!attractorList.length) return;
  attractorList.length = 0;
  syncAttractors();
  toast('Pozos eliminados');
}

/* ============================================================================
   9 · Interacción: ratón + táctil (pointer events)
   ============================================================================ */

const pointerState = {
  ndc: new THREE.Vector2(0, 0),
  target: new THREE.Vector3(0, 0, 0),
  world: new THREE.Vector3(0, 0, 0),
  active: 0,
  targetActive: 0,
  downX: 0,
  downY: 0,
  downTime: 0,
  downButton: 0,
  downShift: false,
};

const raycaster = new THREE.Raycaster();
const pointerPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const tmpHit = new THREE.Vector3();

function updatePointerFromEvent(clientX, clientY) {
  pointerState.ndc.x = (clientX / window.innerWidth) * 2 - 1;
  pointerState.ndc.y = -(clientY / window.innerHeight) * 2 + 1;

  raycaster.setFromCamera(pointerState.ndc, camera);
  if (raycaster.ray.intersectPlane(pointerPlane, tmpHit)) {
    pointerState.target.copy(tmpHit);
  }
}

// Seguimiento de punteros activos: permite el pellizco con dos dedos
const activePointers = new Map(); // pointerId -> { x, y }
let pinchStartDist = 0;
let pinchStartZ = CAMERA_Z;
let suppressTap = false; // un gesto con 2+ dedos no fija pozos

function getPinchDistance() {
  const pts = [...activePointers.values()];
  if (pts.length < 2) return 0;
  return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
}

canvas.addEventListener('pointermove', (event) => {
  if (activePointers.has(event.pointerId)) {
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  // Dos dedos = zoom de cámara (no movemos el cursor de partículas)
  if (activePointers.size >= 2) {
    const dist = getPinchDistance();
    if (dist > 0 && pinchStartDist > 0) {
      camera.position.z = THREE.MathUtils.clamp(
        pinchStartZ * (pinchStartDist / dist),
        CAMERA_MIN_Z,
        CAMERA_MAX_Z
      );
      userZoomed = true;
    }
    return;
  }

  updatePointerFromEvent(event.clientX, event.clientY);
  pointerState.targetActive = 1;
});

canvas.addEventListener('pointerdown', (event) => {
  if (canvas.setPointerCapture) {
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch (e) {
      /* ignorado */
    }
  }

  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

  // Segundo dedo: empieza el pellizco y anulamos cualquier "tap"
  if (activePointers.size === 2) {
    pinchStartDist = getPinchDistance();
    pinchStartZ = camera.position.z;
    suppressTap = true;
    pointerState.targetActive = 0;
    return;
  }

  if (activePointers.size > 2) {
    suppressTap = true;
    return;
  }

  updatePointerFromEvent(event.clientX, event.clientY);
  pointerState.targetActive = 1;
  pointerState.downX = event.clientX;
  pointerState.downY = event.clientY;
  pointerState.downTime = performance.now();
  pointerState.downButton = event.button;
  pointerState.downShift = event.shiftKey;
});

canvas.addEventListener('pointerup', (event) => {
  activePointers.delete(event.pointerId);

  // Toca/clic "limpio" -> fija un pozo (se ignora si venía de un pellizco)
  if (!suppressTap && activePointers.size === 0) {
    updatePointerFromEvent(event.clientX, event.clientY);

    const dx = event.clientX - pointerState.downX;
    const dy = event.clientY - pointerState.downY;
    const moved = Math.hypot(dx, dy);
    const elapsedMs = performance.now() - pointerState.downTime;

    // Shift, botón derecho o modo "Repeler" -> repulsor
    if (moved < 10 && elapsedMs < 420) {
      const repel =
        pointerState.downShift ||
        pointerState.downButton === 2 ||
        event.shiftKey ||
        state.repel;
      // Usa la posición objetivo (recién calculada) para no ir un frame por detrás
      addAttractor(pointerState.target, repel ? -1 : 1);
    }
  }

  if (activePointers.size < 2) pinchStartDist = 0;

  if (activePointers.size === 0) {
    suppressTap = false;
    if (event.pointerType === 'touch') pointerState.targetActive = 0;
  }
});

canvas.addEventListener('pointerleave', (event) => {
  activePointers.delete(event.pointerId);
  if (activePointers.size === 0) suppressTap = false;
  pointerState.targetActive = 0;
});

canvas.addEventListener('pointercancel', (event) => {
  activePointers.delete(event.pointerId);
  if (activePointers.size === 0) suppressTap = false;
  pointerState.targetActive = 0;
});

canvas.addEventListener('contextmenu', (event) => event.preventDefault());

// Zoom con la rueda (escritorio)
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    userZoomed = true;
    camera.position.z = THREE.MathUtils.clamp(
      camera.position.z + event.deltaY * 0.03,
      CAMERA_MIN_Z,
      CAMERA_MAX_Z
    );
  },
  { passive: false }
);

/* ============================================================================
   10 · Audio reactivo (micrófono con fallback a pulso demo)
   ============================================================================ */

const audio = {
  ctx: null,
  analyser: null,
  data: null,
  source: null,
  stream: null,
  enabled: false,
};

async function toggleMic() {
  if (audio.enabled) {
    disableMic();
    return;
  }

  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('getUserMedia no disponible');
    }

    // iOS/Safari exige crear y reanudar el AudioContext DENTRO del gesto
    // del usuario; por eso va antes de pedir permiso al micrófono.
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error('AudioContext no disponible');
    audio.ctx = audio.ctx || new AudioCtx();
    if (audio.ctx.state === 'suspended') await audio.ctx.resume();

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    audio.source = audio.ctx.createMediaStreamSource(stream);
    audio.analyser = audio.ctx.createAnalyser();
    audio.analyser.fftSize = 2048;
    audio.analyser.smoothingTimeConstant = 0.75;
    audio.source.connect(audio.analyser);
    audio.data = new Uint8Array(audio.analyser.frequencyBinCount);
    audio.stream = stream;
    audio.enabled = true;

    btnMic.textContent = '🎙 Micrófono ON';
    btnMic.classList.add('active');
    toast('Micrófono activo · habla o pon música');
    if (state.mode !== 'audio') setMode('audio');
  } catch (err) {
    audio.enabled = false;
    btnMic.textContent = '🎙 Demo (sin mic)';
    btnMic.classList.remove('active');
    toast('Sin acceso al micrófono · usando pulso demo');
    if (state.mode !== 'audio') setMode('audio');
    console.warn('[NOVA] Micrófono no disponible:', err);
  }
}

function disableMic() {
  if (audio.stream) audio.stream.getTracks().forEach((track) => track.stop());
  audio.enabled = false;
  audio.stream = null;
  audio.source = null;
  audio.analyser = null;
  audio.data = null;
  btnMic.textContent = '🎙 Micrófono';
  btnMic.classList.remove('active');
  toast('Micrófono desactivado');
}

/* ============================================================================
   11 · Toasts y utilidades de UI
   ============================================================================ */

let toastTimer = null;

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2100);
}

function setMode(mode) {
  state.mode = mode;
  modeSelect.value = mode;
  if (mode === 'morph') triggerMorph();
}

function setShape(shape) {
  state.shape = shape;
  shapeButtons.querySelectorAll('button[data-shape]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.shape === shape);
  });
  if (state.mode === 'morph') triggerMorph();
}

let elapsed = 0;
let morphStartedAt = -10;

function triggerMorph() {
  morphStartedAt = elapsed;
  uniforms.uMorphProgress.value = 0;
}

function refreshTextTargets() {
  const attr = points.geometry.getAttribute('aText');
  if (!attr) return;
  const data = sampleTextPoints(state.text, attr.count);
  attr.array.set(data);
  attr.needsUpdate = true;
}

function rebuildParticles(count) {
  const geometry = buildGeometry(count);
  points.geometry.dispose();
  points.geometry = geometry;
  state.count = count;
  // Mantén el morphing resuelto tras el cambio de densidad
  morphStartedAt = elapsed - 2;
  uniforms.uMorphProgress.value = 1;
}

function saveScreenshot() {
  // Renderiza un frame fresco (preserveDrawingBuffer permite leer el canvas)
  composer.render(0.016);

  canvas.toBlob((blob) => {
    if (!blob) {
      toast('No se pudo generar el PNG');
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nova-particles-${Date.now()}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('PNG guardado');
  }, 'image/png');
}

function toggleUI() {
  document.body.classList.toggle('ui-hidden');
}

/* ============================================================================
   12 · Cableado de la interfaz
   ============================================================================ */

modeSelect.addEventListener('change', (e) => setMode(e.target.value));

shapeButtons.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-shape]');
  if (btn) setShape(btn.dataset.shape);
});

let textDebounce = null;
textInput.addEventListener('input', () => {
  state.text = textInput.value;
  clearTimeout(textDebounce);
  textDebounce = setTimeout(() => {
    refreshTextTargets();
    if (state.mode === 'morph') {
      setShape('text');
      triggerMorph();
    }
  }, 220);
});

countSlider.addEventListener('input', () => {
  countVal.textContent = fmtInt.format(Number(countSlider.value));
});

countSlider.addEventListener('change', () => {
  const count = Number(countSlider.value);
  rebuildParticles(count);
  countVal.textContent = fmtInt.format(count);
  toast(`${fmtInt.format(count)} partículas`);
});

speedSlider.addEventListener('input', () => {
  state.speed = Number(speedSlider.value);
  uniforms.uSpeed.value = state.speed;
  speedVal.textContent = fmt2(state.speed);
});

forceSlider.addEventListener('input', () => {
  state.force = Number(forceSlider.value);
  forceVal.textContent = fmt2(state.force);
});

pointerMode.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-repel]');
  if (!btn) return;
  state.repel = btn.dataset.repel === 'true';
  pointerMode.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b === btn);
  });
});

sizeSlider.addEventListener('input', () => {
  state.size = Number(sizeSlider.value);
  uniforms.uSize.value = state.size;
  sizeVal.textContent = fmt2(state.size);
});

trailsSlider.addEventListener('input', () => {
  state.trails = Number(trailsSlider.value);
  trailVal.textContent = fmt2(state.trails);

  const damp = THREE.MathUtils.clamp(0.28 + state.trails * 0.62, 0, 0.95);
  afterimagePass.uniforms.damp.value = damp;
  afterimagePass.enabled = state.trails > 0.02;
});

paletteSelect.addEventListener('change', (e) => {
  state.palette = e.target.value;
});

btnMic.addEventListener('click', toggleMic);
btnShot.addEventListener('click', saveScreenshot);
btnClear.addEventListener('click', clearAttractors);

btnHide.addEventListener('click', toggleUI);
btnShow.addEventListener('click', toggleUI);

btnCollapse.addEventListener('click', () => {
  const collapsed = ui.classList.toggle('collapsed');
  btnCollapse.textContent = collapsed ? '+' : '−';
});

window.addEventListener('keydown', (event) => {
  const tag = (event.target && event.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

  if (event.key === 'h' || event.key === 'H') toggleUI();
  if (event.key === 'c' || event.key === 'C') clearAttractors();
});

/* ============================================================================
   13 · Responsive
   ============================================================================ */

function onResize() {
  const width = window.innerWidth;
  const height = window.innerHeight;

  camera.aspect = width / height;
  camera.updateProjectionMatrix();

  renderer.setPixelRatio(getPixelRatio());
  renderer.setSize(width, height);

  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(width, height);

  uniforms.uPixelRatio.value = renderer.getPixelRatio();

  // Re-encuadra la nube si el usuario no ha hecho zoom manual
  // (cambio de orientación, barra de URL del móvil, etc.)
  if (!userZoomed) camera.position.z = getFramedZ();
}

let resizeTimeout = null;
window.addEventListener('resize', () => {
  onResize();
  clearTimeout(resizeTimeout);
  resizeTimeout = setTimeout(() => {
    if (state.mode === 'morph' && state.shape === 'text') refreshTextTargets();
  }, 260);
});

// En iOS el tamaño real no está listo justo en el evento de rotación
window.addEventListener('orientationchange', () => {
  setTimeout(onResize, 250);
});

/* ============================================================================
   14 · Valores iniciales de la UI
   ============================================================================ */

countSlider.value = String(state.count);
countVal.textContent = fmtInt.format(state.count);
speedSlider.value = String(state.speed);
speedVal.textContent = fmt2(state.speed);
forceSlider.value = String(state.force);
forceVal.textContent = fmt2(state.force);
sizeSlider.value = String(state.size);
sizeVal.textContent = fmt2(state.size);
trailsSlider.value = String(state.trails);
trailVal.textContent = fmt2(state.trails);
paletteSelect.value = state.palette;
textInput.value = state.text;
modeSelect.value = state.mode;

afterimagePass.uniforms.damp.value = THREE.MathUtils.clamp(
  0.28 + state.trails * 0.62,
  0,
  0.95
);

// En pantallas pequeñas / móvil arranca colapsado para no tapar la escena
if (IS_MOBILE || window.innerWidth < 720) {
  ui.classList.add('collapsed');
  btnCollapse.textContent = '+';
}

syncAttractors();

// Sincroniza los uniforms (y los botones de figura) con el estado inicial,
// para que el primer frame ya represente el modo/figura elegidos.
const initialWeights = MODE_TARGETS[state.mode];
uniforms.uWeights.value.set(
  initialWeights[0],
  initialWeights[1],
  initialWeights[2],
  initialWeights[3]
);

const initialShape =
  state.shape === 'sphere' ? [1, 0, 0] : state.shape === 'torus' ? [0, 1, 0] : [0, 0, 1];
uniforms.uShape.value.set(initialShape[0], initialShape[1], initialShape[2]);

shapeButtons.querySelectorAll('button[data-shape]').forEach((btn) => {
  btn.classList.toggle('active', btn.dataset.shape === state.shape);
});

/* ============================================================================
   15 · Bucle de animación
   ============================================================================ */

const clock = new THREE.Clock();
let fpsFrames = 0;
let fpsAccum = 0;

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  uniforms.uTime.value = elapsed;

  // ---- Cursor suavizado ----
  pointerState.world.lerp(pointerState.target, 1 - Math.exp(-dt * 14));
  pointerState.active +=
    (pointerState.targetActive - pointerState.active) * (1 - Math.exp(-dt * 8));

  uniforms.uPointer.value.copy(pointerState.world);
  uniforms.uPointerActive.value = pointerState.active;
  uniforms.uPointerForce.value = state.force * (state.repel ? -1 : 1);

  // ---- Crossfade entre modos ----
  const modeTarget = MODE_TARGETS[state.mode];
  const weights = uniforms.uWeights.value;
  const kMode = 1 - Math.exp(-dt * 2.4);
  weights.x += (modeTarget[0] - weights.x) * kMode;
  weights.y += (modeTarget[1] - weights.y) * kMode;
  weights.z += (modeTarget[2] - weights.z) * kMode;
  weights.w += (modeTarget[3] - weights.w) * kMode;

  // ---- Transición de figura ----
  const shapeTarget =
    state.shape === 'sphere' ? [1, 0, 0] : state.shape === 'torus' ? [0, 1, 0] : [0, 0, 1];
  const shape = uniforms.uShape.value;
  const kShape = 1 - Math.exp(-dt * 3.2);
  shape.x += (shapeTarget[0] - shape.x) * kShape;
  shape.y += (shapeTarget[1] - shape.y) * kShape;
  shape.z += (shapeTarget[2] - shape.z) * kShape;

  // ---- Progreso del morphing ----
  uniforms.uMorphProgress.value = THREE.MathUtils.clamp(
    (elapsed - morphStartedAt) / 1.7,
    0,
    1
  );

  // ---- Paleta con interpolación suave ----
  const palette = paletteTargets[state.palette];
  const kColor = 1 - Math.exp(-dt * 2.6);
  uniforms.uColorA.value.lerp(palette[0], kColor);
  uniforms.uColorB.value.lerp(palette[1], kColor);
  uniforms.uColorC.value.lerp(palette[2], kColor);

  // ---- Audio: graves y agudos ----
  let bassTarget;
  let trebleTarget;

  if (audio.enabled && audio.analyser) {
    audio.analyser.getByteFrequencyData(audio.data);

    let bass = 0;
    for (let i = 1; i <= 12; i++) bass += audio.data[i];
    bass /= 12 * 255;

    let treble = 0;
    for (let i = 100; i <= 300; i++) treble += audio.data[i];
    treble /= 201 * 255;

    bassTarget = Math.min(1, bass * 1.7);
    trebleTarget = Math.min(1, treble * 2.4);
  } else {
    // Pulso simulado (demo) si no hay micrófono
    const b = 0.5 + 0.5 * Math.sin(elapsed * 2.1);
    const t = 0.5 + 0.5 * Math.sin(elapsed * 5.7 + 1.3);
    bassTarget = 0.28 + 0.55 * b * b;
    trebleTarget = 0.12 + 0.35 * t;
  }

  const audioWeight = weights.w;
  const attackBass = 1 - Math.exp(-dt * (bassTarget > uniforms.uBass.value ? 12 : 4));
  uniforms.uBass.value +=
    (bassTarget * (0.15 + 0.85 * audioWeight) - uniforms.uBass.value) * attackBass;

  const attackTreble =
    1 - Math.exp(-dt * (trebleTarget > uniforms.uTreble.value ? 10 : 4));
  uniforms.uTreble.value +=
    (trebleTarget * (0.15 + 0.85 * audioWeight) - uniforms.uTreble.value) * attackTreble;

  // ---- Bloom reactivo ----
  const bloomTarget = 0.5 + uniforms.uBass.value * 0.45 + audioWeight * 0.12;
  bloomPass.strength += (bloomTarget - bloomPass.strength) * (1 - Math.exp(-dt * 5));

  // ---- Parallax suave de cámara ----
  const kCam = 1 - Math.exp(-dt * 3);
  camera.position.x += (pointerState.ndc.x * 3.0 - camera.position.x) * kCam;
  camera.position.y += (pointerState.ndc.y * 2.2 - camera.position.y) * kCam;
  camera.lookAt(0, 0, 0);

  // ---- Pulso de los sprites de pozos ----
  for (let i = 0; i < MAX_ATTRACTORS; i++) {
    const sprite = sprites[i];
    if (!sprite.visible) continue;
    const pulse =
      1 + Math.sin(elapsed * 2.2 + i * 1.7) * 0.08 + uniforms.uBass.value * 0.16;
    sprite.scale.setScalar(sprite.userData.baseScale * pulse);
  }

  // ---- FPS ----
  fpsFrames++;
  fpsAccum += dt;
  if (fpsAccum >= 0.5) {
    fpsEl.textContent = `${Math.round(fpsFrames / fpsAccum)} FPS`;
    fpsFrames = 0;
    fpsAccum = 0;
  }

  composer.render(dt);
}

animate();
