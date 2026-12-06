# NOVA · Partículas WebGL

**Demo en vivo:** https://chuchivic.github.io/nova-particles/

Aplicación web interactiva de partículas de alto rendimiento: **hasta 150.000 partículas a 60 FPS**.
Toda la simulación ocurre en la GPU (un único `THREE.Points` con `ShaderMaterial` en GLSL), con
bloom suave, estelas aditivas y cuatro modos que se mezclan suavemente.

---

## 1. Estructura de carpetas

```
demoparticulas/
├── index.html      # Canvas a pantalla completa + panel de control (glassmorphism)
├── style.css       # Estética oscura, sliders neón, panel colapsable y responsive
├── main.js         # Escena Three.js, composer (estela + bloom), interacción, audio, UI
├── shaders.js      # Vertex/Fragment shader: simplex + curl noise, 4 modos en GPU
└── README.md       # Este documento
```

---

## 2. Cómo ejecutarlo (2 pasos)

Los módulos ES no pueden cargarse abriendo el archivo con `file://`, así que se sirve con un
servidor estático cualquiera. Desde la raíz del proyecto:

**Paso 1**

```cmd
cd c:/Users/chuchivic/Documents/development/demoparticulas
```

**Paso 2** (elige UNA de las dos opciones)

```cmd
npx serve .
```

o, si tienes Python instalado:

```cmd
python -m http.server 8000
```

Y abre en el navegador:

- con `npx serve` → la URL que muestre la consola (normalmente `http://localhost:3000`)
- con Python → `http://localhost:8000`

> Alternativa con Vite: `npm create vite@latest . -- --template vanilla` y pega los archivos en
> `src/`, pero este proyecto ya funciona tal cual con el import map de Three.js (CDN).

---

## 3. Modos de simulación

| Modo | Descripción |
| --- | --- |
| **Gravedad / Nebulosa** | Órbitas lentas + atracción/repulsión del cursor. Clic en el lienzo fija un **pozo gravitatorio**; `Shift + clic` (o botón derecho) crea un **repulsor**. Hasta 8 pozos persistentes, `C` los limpia. |
| **Vórtice de fluido** | Curl noise (simplex 3D) para un movimiento orgánico tipo humo/tinta. El cursor remueve las corrientes. |
| **Morphing** | Las partículas viajan a una **esfera**, un **toroide** o un **texto** (muestreado de un canvas 2D oculto). El cursor abre un hueco y las partículas regresan al alejarse. |
| **Audio reactivo** | Botón 🎙 para pedir micrófono (`AnalyserNode`). Graves → radio, brillo y bloom; agudos → turbulencia y color. Sin permisos se usa un **pulso demo**. |

---

## 4. Controles

- **Panel colapsable** (esquina superior derecha): modo, figura, texto, cantidad de partículas
  (10.000 – 150.000), velocidad/turbulencia, fuerza del cursor, tamaño, estela, paleta y acciones.
- **Paletas**: Cyberpunk Neón · Supernova Fuego · Océano Bioluminiscente · Oro Estelar.
- **Teclas**: `H` oculta/muestra toda la UI (modo inmersivo) · `C` limpia los pozos.
- **Ratón**: arrastrar atrae (o repele según el toggle) · rueda = zoom.
- **Táctil**: mismo comportamiento mediante pointer events; un toque fija un pozo.
- **⤓ Guardar PNG**: descarga una captura del frame actual.

---

## 5. Notas de rendimiento

- Un solo `THREE.Points` + `BufferGeometry` (sin un mesh por partícula).
- `vertexShader` hace toda la física: 4 modos calculados por partícula y mezclados con pesos
  uniformes; los modos inactivos se saltan con ramas uniformes (coherentes en GPU).
- El material usa `THREE.AdditiveBlending`, `depthWrite: false` y sprites circulares
  procedurales en el fragment shader (sin texturas por partícula).
- Post-proceso: `AfterimagePass` (estela) + `UnrealBloomPass` (bloom) + `OutputPass`.
- `devicePixelRatio` limitado a 2 para evitar costes desproporcionados en pantallas 4K.

---

## 6. Publicación en GitHub Pages

El repositorio `chuchivic/nova-particles` publica la rama `main` (raíz) con GitHub Pages.
No hay paso de build: es un sitio estático y Three.js se carga por CDN.

- URL pública: https://chuchivic.github.io/nova-particles/
- Cada `git push` a `main` regenera el sitio automáticamente en ~30–60 s.

```cmd
git add -A
git commit -m "mi cambio"
git push
```
