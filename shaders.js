/**
 * ============================================================================
 *  NOVA · shaders.js
 *  Vertex + Fragment shader del sistema de partículas.
 *
 *  Idea clave de rendimiento: NO se mueve ninguna partícula desde JavaScript.
 *  Toda la simulación vive en el vertex shader y depende de uniforms
 *  (tiempo, cursor, pesos de modo, audio). Así 150.000 partículas siguen
 *  siendo una sola llamada de dibujo (un único THREE.Points).
 *
 *  Modos (se mezclan suavemente con uWeights):
 *    x -> Campo gravitatorio / nebulosa (órbitas + atracción del cursor + pozos)
 *    y -> Vórtice de fluido (curl noise)
 *    z -> Morphing (esfera / toroide / texto)
 *    w -> Audio reactivo (graves = radio y brillo, agudos = turbulencia)
 * ============================================================================
 */

export const vertexShader = /* glsl */ `
precision highp float;

// ---------------------------------------------------------------------------
// Uniforms compartidos con JavaScript
// ---------------------------------------------------------------------------
uniform float uTime;              // Tiempo acumulado (segundos)
uniform float uPixelRatio;        // devicePixelRatio usado por el renderer
uniform float uSize;              // Tamaño base de partícula
uniform float uSpeed;             // Velocidad / turbulencia global
uniform float uPointerForce;      // Fuerza del cursor (negativo = repulsión)
uniform vec3  uPointer;           // Posición del cursor en el plano Z = 0
uniform float uPointerActive;     // 0..1, suavizado al entrar/salir del canvas
uniform vec4  uWeights;           // Pesos de los 4 modos (suman ~1)
uniform vec3  uShape;             // Pesos de figura: esfera / toroide / texto
uniform float uMorphProgress;     // 0..1 progreso del morphing
uniform float uBass;              // Graves suavizados 0..1
uniform float uTreble;            // Agudos suavizados 0..1
uniform vec3  uColorA;            // Paleta (color 1)
uniform vec3  uColorB;            // Paleta (color 2)
uniform vec3  uColorC;            // Paleta (color 3)
uniform vec3  uAttractors[8];     // Pozos gravitatorios fijados con clic
uniform float uAttractorStrength[8]; // +1 atrae, -1 repele, 0 inactivo

// ---------------------------------------------------------------------------
// Attributes por partícula
// ---------------------------------------------------------------------------
attribute vec3  aRandom;   // Valores aleatorios 0..1
attribute float aSeed;     // Semilla 0..1 (fases independientes)
attribute vec3  aSphere;   // Destino: esfera
attribute vec3  aTorus;    // Destino: toroide
attribute vec3  aText;     // Destino: texto muestreado de un canvas 2D

// ---------------------------------------------------------------------------
// Varyings hacia el fragment shader
// ---------------------------------------------------------------------------
varying vec3  vColor;
varying float vAlpha;

/* ===========================================================================
   Simplex Noise 3D — Ashima Arts / Stefan Gustavson (dominio público)
   =========================================================================== */
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

  // Primera esquina
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);

  // Otras esquinas
  vec3 g  = step(x0.yzx, x0.xyz);
  vec3 l  = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);

  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;

  // Permutaciones
  i = mod289(i);
  vec4 p = permute(permute(permute(
              i.z + vec4(0.0, i1.z, i2.z, 1.0))
            + i.y + vec4(0.0, i1.y, i2.y, 1.0))
            + i.x + vec4(0.0, i1.x, i2.x, 1.0));

  // Gradientes
  float n_ = 0.142857142857; // 1/7
  vec3 ns = n_ * D.wyz - D.xzx;

  vec4 j  = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);

  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);

  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);

  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));

  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);

  // Normalización
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;

  // Contribución final
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

// Campo vectorial de ruido (3 muestras desfasadas)
vec3 snoiseVec3(vec3 x) {
  return vec3(
    snoise(x),
    snoise(x + vec3(19.1, 33.4, 47.2)),
    snoise(x + vec3(-11.7, 7.3, 23.9))
  );
}

/* ---------------------------------------------------------------------------
   Curl Noise
   Rotacional de un potencial de ruido -> campo de velocidades sin divergencia.
   Es el truco clásico para simular humo / tinta líquida de forma orgánica.
   --------------------------------------------------------------------------- */
vec3 curlNoise(vec3 p) {
  const float e = 0.1;
  vec3 dx = vec3(e, 0.0, 0.0);
  vec3 dy = vec3(0.0, e, 0.0);
  vec3 dz = vec3(0.0, 0.0, e);

  vec3 p_x0 = snoiseVec3(p - dx);
  vec3 p_x1 = snoiseVec3(p + dx);
  vec3 p_y0 = snoiseVec3(p - dy);
  vec3 p_y1 = snoiseVec3(p + dy);
  vec3 p_z0 = snoiseVec3(p - dz);
  vec3 p_z1 = snoiseVec3(p + dz);

  float cX = (p_y1.z - p_y0.z) - (p_z1.y - p_z0.y);
  float cY = (p_z1.x - p_z0.x) - (p_x1.z - p_x0.z);
  float cZ = (p_x1.y - p_x0.y) - (p_y1.x - p_y0.x);

  return normalize(vec3(cX, cY, cZ) / (2.0 * e) + vec3(1e-5));
}

/* ===========================================================================
   MODO 1 · Campo gravitatorio / nebulosa
   Órbitas lentas alrededor del eje Y, atracción/repulsión del cursor y pozos
   gravitatorios persistentes (agujeros negros) colocados con clic.
   =========================================================================== */
vec3 gravityMode(vec3 p, vec3 rnd, float seed) {
  float tt = uTime * 0.16 * uSpeed;

  // Rotación orbital alrededor del eje Y
  float ang = tt * (0.5 + rnd.x) + seed * 6.28318;
  float ca = cos(ang);
  float sa = sin(ang);
  mat2 rot = mat2(ca, -sa, sa, ca);

  vec3 pos = p;
  pos.xz = rot * pos.xz;

  // Respiración vertical para dar volumen de nebulosa
  pos.y += sin(tt * 2.2 + seed * 12.0) * (0.8 + rnd.y * 1.6);

  // ---- Influencia del cursor ----
  vec3 toP = uPointer - pos;
  float dP = length(toP) + 0.001;
  float infl = uPointerActive * smoothstep(42.0, 0.0, dP) * uPointerForce;

  // Atrae/empuja con intensidad limitada (evita desplomes extraños)
  pos += (toP / dP) * infl * min(dP, 8.0);

  // Pequeño remolino tangencial alrededor del cursor
  vec3 tangP = normalize(cross(toP, vec3(0.0, 0.0, 1.0)) + vec3(1e-4));
  pos += tangP * infl * 3.2;

  // ---- Pozos gravitatorios ----
  for (int i = 0; i < 8; i++) {
    float strength = uAttractorStrength[i];
    if (strength == 0.0) continue;

    vec3 toA = uAttractors[i] - pos;
    float dA = length(toA) + 0.001;

    // Caída suave: influencia plena en el centro y nula lejos del pozo
    float inf = clamp(1.0 - dA / 62.0, 0.0, 1.0);
    inf = inf * inf;
    float pull = strength * inf;

    pos += (toA / dA) * min(dA, 10.0) * pull;

    // Remolino orbital alrededor del pozo
    vec3 tangA = normalize(cross(toA, vec3(0.0, 1.0, 0.0)) + vec3(1e-4));
    pos += tangA * pull * 3.0;
  }

  return pos;
}

/* ===========================================================================
   MODO 2 · Vórtice de fluido (Curl Noise)
   =========================================================================== */
vec3 fluidMode(vec3 p, vec3 rnd, float seed) {
  float tt = uTime * 0.25 * uSpeed;

  // Campo de flujo dependiente del tiempo
  vec3 flow = curlNoise(p * 0.055 + vec3(0.0, 0.0, tt) + seed * 0.35);
  vec3 pos = p + flow * (6.0 + rnd.x * 9.0);

  // Latido radial global
  pos += normalize(p + vec3(1e-4)) * sin(uTime * 0.6 + seed * 6.28318) * 1.6;

  // Perturbación del cursor: empuja y hace remolino (tinta removida)
  vec3 toP = pos - uPointer;
  float dP = length(toP) + 0.001;
  vec3 dir = toP / dP;
  float infl = uPointerActive * uPointerForce * smoothstep(40.0, 0.0, dP);

  pos += dir * infl * 13.0;
  pos += normalize(cross(dir, vec3(0.0, 1.0, 0.0)) + vec3(1e-4)) * infl * 9.0;

  // Turbulencia extra con los agudos
  pos += curlNoise(pos * 0.12 + tt * 3.0) * uTreble * 6.0 * uSpeed;

  return pos;
}

/* ===========================================================================
   MODO 3 · Morphing (esfera / toroide / texto)
   Cada partícula interpola desde su posición dispersa a su destino, con un
   retardo por semilla. El cursor "abre un hueco" y las partículas regresan
   cuando se aleja (el destino es fijo y se recalcula cada frame).
   =========================================================================== */
vec3 morphMode(vec3 p, vec3 rnd, float seed) {
  // Destino = mezcla de las 3 figuras con los pesos de uShape
  vec3 target = uShape.x * aSphere + uShape.y * aTorus + uShape.z * aText;

  // Retardo escalonado para que el viaje sea orgánico
  float delay = rnd.y * 0.45;
  float k = clamp((uMorphProgress - delay) / (1.0 - 0.45), 0.0, 1.0);
  k = k * k * (3.0 - 2.0 * k); // ease in-out

  vec3 pos = mix(p, target, k);

  // Flotación suave para que la figura parezca viva
  pos += vec3(
    sin(uTime * 0.9 + seed * 20.0),
    cos(uTime * 1.1 + seed * 17.0),
    sin(uTime * 0.7 + seed * 13.0)
  ) * 0.35 * k;

  // Dispersión al pasar el cursor cerca
  vec3 toP = pos - uPointer;
  float dP = length(toP) + 0.001;
  float infl = uPointerActive * smoothstep(22.0, 0.0, dP);
  float force = clamp(abs(uPointerForce), 0.15, 3.0);

  pos += (toP / dP) * infl * force * 14.0;

  return pos;
}

/* ===========================================================================
   MODO 4 · Audio reactivo
   Graves -> escala radial, brillo y latido.
   Agudos  -> turbulencia (curl noise) y color.
   =========================================================================== */
vec3 audioMode(vec3 p, vec3 rnd, float seed) {
  // Ligera variación de radio por partícula
  float wobble = snoise(vec3(seed * 41.0, seed * 17.0, uTime * 0.3));
  float radiusScale = 1.0 + uBass * 0.9 + wobble * 0.12;

  vec3 pos = p * radiusScale;

  // Latido radial por partícula
  pos += normalize(p + vec3(1e-4)) * sin(uTime * 1.6 + seed * 6.28318) * uBass * 4.0;

  // Turbulencia con agudos
  pos += curlNoise(pos * 0.09 + vec3(0.0, uTime * 0.4, 0.0)) * uTreble * 9.0;

  return pos;
}

/* ===========================================================================
   MAIN
   =========================================================================== */
void main() {
  vec3 base = position;
  vec3 rnd  = aRandom;
  float seed = aSeed;

  // Posiciones candidatas (solo se calculan los modos activos)
  vec3 posGravity = base;
  vec3 posFluid   = base;
  vec3 posMorph   = base;
  vec3 posAudio   = base;

  if (uWeights.x > 0.001) posGravity = gravityMode(base, rnd, seed);
  if (uWeights.y > 0.001) posFluid   = fluidMode(base, rnd, seed);
  if (uWeights.z > 0.001) posMorph   = morphMode(base, rnd, seed);
  if (uWeights.w > 0.001) posAudio   = audioMode(base, rnd, seed);

  // Mezcla suave entre modos (crossfade)
  vec3 pos =
      posGravity * uWeights.x +
      posFluid   * uWeights.y +
      posMorph   * uWeights.z +
      posAudio   * uWeights.w;

  // "Velocidad" aproximada: cuánto se ha desplazado de su posición base
  float speedF = clamp(length(pos - base) * 0.02, 0.0, 1.2);

  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  // Tamaño dinámico según distancia + aleatoriedad + velocidad + graves
  float dist = max(-mvPosition.z, 0.1);
  float size = uSize * uPixelRatio * (240.0 / dist)
             * (0.45 + rnd.x * 0.9)
             * (1.0 + speedF * 0.6 + uBass * 0.25);
  gl_PointSize = clamp(size, 0.6, 64.0);

  // ---- Color con gradiente suave dentro de la paleta ----
  float mixT = clamp(0.5 + 0.5 * sin(uTime * 0.25 + seed * 6.28318 + pos.y * 0.05), 0.0, 1.0);
  mixT = mix(mixT, rnd.y, 0.45);

  vec3 color = mix(uColorA, uColorB, mixT);
  color = mix(color, uColorC, smoothstep(0.25, 1.0, rnd.z) * (0.55 + uTreble * 0.8));
  color *= (0.75 + uBass * 1.1);

  vColor = color;

  // Desvanecido por profundidad + variación por partícula.
  // Alpha moderado: suficiente para brillar, bajo para que el núcleo
  // denso no se convierta en un disco blanco con miles de adiciones.
  float depthFade = smoothstep(240.0, 60.0, dist);
  vAlpha = clamp((0.18 + 0.42 * rnd.x) * depthFade, 0.0, 1.0);

  // Compensación de densidad por figura: el texto concentra decenas de
  // partículas por píxel y sin esto se satura a blanco puro.
  float tightness = uShape.x * 0.55 + uShape.y * 0.55 + uShape.z * 0.10;
  vAlpha *= mix(1.0, tightness, uWeights.z);
}
`;

export const fragmentShader = /* glsl */ `
precision highp float;

varying vec3  vColor;
varying float vAlpha;

void main() {
  // Sprite circular calculado proceduralmente (sin texturas)
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv);

  if (d > 0.5) discard;

  // Halo suave + núcleo brillante => sensación de energía/glow
  float halo = smoothstep(0.5, 0.0, d);
  float core = pow(halo, 4.0);

  vec3 col = vColor * (0.65 + core * 2.0);
  float alpha = (halo * 0.45 + core * 0.65) * vAlpha;

  // AdditiveBlending: color * alpha se suma al framebuffer
  gl_FragColor = vec4(col, alpha);
}
`;
