import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { StaticNeuralBrainCrest } from './StaticCrests';
import { supportsWebGL } from './WebGLErrorBoundary';

const DESKTOP_PARTICLE_COUNT = 32000;
const MOBILE_PARTICLE_COUNT = 16000;
const CORTEX_REGIONS = new Set([
  'Frontal lobe',
  'Temporal lobe',
  'Parietal lobe',
  'Occipital lobe',
  'Telencephalon',
]);

type SurfaceKind = 'cortex' | 'cerebellum' | 'brainstem';

interface BrainSampleSet {
  count: number;
  brainPos: Float32Array;
  brainNormal: Float32Array;
  scatterPos: Float32Array;
  scatterPosOut: Float32Array;
  seed: Float32Array;
  size: Float32Array;
}

declare global {
  interface Window {
    __jobbeesBrainMetrics?: {
      mode: 'webgl' | 'static-fallback';
      drawCalls: number;
      instanceCount: number;
      progress: number;
      hoverStrength: number;
      modelLoaded: boolean;
      error: string | null;
    };
  }
}

function classifyBrainMesh(obj: THREE.Object3D): SurfaceKind | null {
  let cursor: THREE.Object3D | null = obj;
  let cat: string | undefined;
  let region: string | undefined;
  while (cursor) {
    if (!cat && typeof cursor.userData?.bx_cat === 'string') cat = cursor.userData.bx_cat;
    if (!region && typeof cursor.userData?.bx_region === 'string') region = cursor.userData.bx_region;
    cursor = cursor.parent;
  }
  if (cat === 'cortex' && region && CORTEX_REGIONS.has(region)) return 'cortex';
  if (cat === 'cerebellum') {
    if (/peduncle|nucleus|fastig|dentate|globose|emboliform/i.test(obj.name)) return null;
    return 'cerebellum';
  }
  if (cat === 'brainstem') {
    if (/pons|medulla|midbrain|basis|cerebral_crus|tectum|tegmentum/i.test(obj.name) && !/nucleus/i.test(obj.name)) {
      return 'brainstem';
    }
    return null;
  }
  return null;
}

const _areaA = new THREE.Vector3();
const _areaB = new THREE.Vector3();
const _areaC = new THREE.Vector3();
const _areaAb = new THREE.Vector3();
const _areaAc = new THREE.Vector3();

function computeWorldSurfaceArea(mesh: THREE.Mesh): number {
  const pos = mesh.geometry.getAttribute('position');
  if (!pos) return 0;
  const idx = mesh.geometry.getIndex();
  const count = idx ? idx.count : pos.count;
  let area = 0;

  for (let i = 0; i < count; i += 3) {
    const i0 = idx ? idx.getX(i) : i;
    const i1 = idx ? idx.getX(i + 1) : i + 1;
    const i2 = idx ? idx.getX(i + 2) : i + 2;
    _areaA.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
    _areaB.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
    _areaC.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
    _areaAb.subVectors(_areaB, _areaA);
    _areaAc.subVectors(_areaC, _areaA);
    area += _areaAb.cross(_areaAc).length() * 0.5;
  }
  return area;
}

function deterministicRand(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453123;
  return x - Math.floor(x);
}

function populateScatterAndSeedAttributes(actualCount: number) {
  const scatterPos = new Float32Array(actualCount * 3);
  const scatterPosOut = new Float32Array(actualCount * 3);
  const seed = new Float32Array(actualCount * 4);
  const sizeAttr = new Float32Array(actualCount);

  for (let writeIdx = 0; writeIdx < actualCount; writeIdx++) {
    const i3 = writeIdx * 3;
    const i4 = writeIdx * 4;
    const r1 = deterministicRand(writeIdx * 1.13 + 0.37);
    const r2 = deterministicRand(writeIdx * 2.71 + 1.91);
    const r3 = deterministicRand(writeIdx * 4.19 + 3.13);
    const r4 = deterministicRand(writeIdx * 6.07 + 5.41);

    const isForegroundBokeh = r4 > 0.9962;
    scatterPos[i3] = (r1 - 0.5) * 8.6;
    scatterPos[i3 + 1] = (r2 - 0.5) * 5.6;
    scatterPos[i3 + 2] = isForegroundBokeh ? 1.55 + r3 * 1.15 : -4.4 + r3 * 5.0;

    scatterPosOut[i3] = (deterministicRand(writeIdx * 3.37 + 9.2) - 0.5) * 9.0;
    scatterPosOut[i3 + 1] = (deterministicRand(writeIdx * 5.11 + 2.8) - 0.5) * 5.8;
    scatterPosOut[i3 + 2] = isForegroundBokeh ? 1.55 + r2 * 1.1 : -4.0 + r1 * 5.0;

    seed[i4] = r1;
    seed[i4 + 1] = r2;
    seed[i4 + 2] = r3;
    seed[i4 + 3] = r4;
    sizeAttr[writeIdx] = isForegroundBokeh ? 1.95 + r1 * 1.25 : 0.72 + r2 * 0.72;
  }

  return { scatterPos, scatterPosOut, seed, size: sizeAttr };
}

async function loadBakedBrainParticles(targetCount: number): Promise<BrainSampleSet> {
  const res = await fetch('/models/brain-particles.bin');
  if (!res.ok) throw new Error(`Baked brain binary HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 12) throw new Error('Invalid baked brain header');
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'JBN2') throw new Error(`Unsupported brain cache magic: ${magic}`);

  const totalBaked = dv.getUint32(4, true);
  const posScale = dv.getFloat32(8, true);
  const actualCount = Math.min(targetCount, totalBaked);
  const posI16 = new Int16Array(buf, 12, totalBaked * 3);
  const normI8 = new Int8Array(buf, 12 + totalBaked * 6, totalBaked * 3);

  const brainPos = new Float32Array(actualCount * 3);
  const brainNormal = new Float32Array(actualCount * 3);
  const posFactor = posScale / 32767;
  const normFactor = 1 / 127;

  for (let i = 0; i < actualCount * 3; i++) {
    brainPos[i] = posI16[i] * posFactor;
    brainNormal[i] = normI8[i] * normFactor;
  }

  const aux = populateScatterAndSeedAttributes(actualCount);
  return { count: actualCount, brainPos, brainNormal, ...aux };
}

async function sampleBrainFromGlb(targetCount: number): Promise<BrainSampleSet> {
  const [{ GLTFLoader }, { DRACOLoader }, { MeshSurfaceSampler }] = await Promise.all([
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/loaders/DRACOLoader.js'),
    import('three/examples/jsm/math/MeshSurfaceSampler.js'),
  ]);
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('/draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);

  try {
    const gltf = await loader.loadAsync('/models/brain.glb');
    gltf.scene.updateMatrixWorld(true);

    const bounds = new THREE.Box3();
    const candidates: Array<{ mesh: THREE.Mesh; kind: SurfaceKind; weight: number }> = [];

    gltf.scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const kind = classifyBrainMesh(obj);
      if (!kind) return;
      const area = computeWorldSurfaceArea(obj);
      if (area <= 0) return;
      const weight =
        kind === 'cerebellum' ? area * 0.62 : kind === 'brainstem' ? area * 0.36 : area;
      candidates.push({ mesh: obj, kind, weight });
      bounds.expandByObject(obj);
    });

    if (candidates.length === 0) {
      throw new Error('No anatomical cortex/cerebellum meshes found in /models/brain.glb');
    }

    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    bounds.getCenter(center);
    bounds.getSize(size);
    const scale = 2.08 / Math.max(size.x, size.y, size.z);
    const totalWeight = candidates.reduce((acc, c) => acc + c.weight, 0);

    const allocations = candidates.map((c) => Math.max(1, Math.round((c.weight / totalWeight) * targetCount)));
    const actualCount = allocations.reduce((a, b) => a + b, 0);

    const brainPos = new Float32Array(actualCount * 3);
    const brainNormal = new Float32Array(actualCount * 3);
    const sampleP = new THREE.Vector3();
    const sampleN = new THREE.Vector3();
    const normalMatrix = new THREE.Matrix3();
    let writeIdx = 0;

    candidates.forEach((candidate, mIdx) => {
      const countForMesh = allocations[mIdx];
      const sampler = new MeshSurfaceSampler(candidate.mesh).build();
      normalMatrix.getNormalMatrix(candidate.mesh.matrixWorld);

      for (let i = 0; i < countForMesh; i++) {
        sampler.sample(sampleP, sampleN);
        sampleP.applyMatrix4(candidate.mesh.matrixWorld).sub(center).multiplyScalar(scale);
        sampleN.applyMatrix3(normalMatrix).normalize();

        const i3 = writeIdx * 3;
        brainPos[i3] = sampleP.x;
        brainPos[i3 + 1] = sampleP.y + 0.08;
        brainPos[i3 + 2] = sampleP.z;

        brainNormal[i3] = sampleN.x;
        brainNormal[i3 + 1] = sampleN.y;
        brainNormal[i3 + 2] = sampleN.z;
        writeIdx++;
      }
    });

    // Dispose temporary GLTF scene geometries, materials, and any embedded textures
    gltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (!m) return;
          for (const val of Object.values(m)) {
            if (val && typeof (val as THREE.Texture).dispose === 'function') {
              (val as THREE.Texture).dispose();
            }
          }
          m.dispose?.();
        });
      }
    });

    const aux = populateScatterAndSeedAttributes(actualCount);
    return { count: actualCount, brainPos, brainNormal, ...aux };
  } finally {
    dracoLoader.dispose();
  }
}

async function loadBrainSamples(targetCount: number): Promise<BrainSampleSet> {
  const forceGlb = typeof window !== 'undefined' && window.location.search.includes('sample=glb');
  if (!forceGlb) {
    try {
      return await loadBakedBrainParticles(targetCount);
    } catch {
      // Fallback transparently to runtime GLB surface sampling
    }
  }
  return sampleBrainFromGlb(targetCount);
}

const VERTEX_SHADER = /* glsl */ `
attribute vec3 aBarycentric;
attribute vec3 aBrainPos;
attribute vec3 aBrainNormal;
attribute vec3 aScatterPos;
attribute vec3 aScatterPosOut;
attribute vec4 aSeed;
attribute float aSize;

uniform float uProgress;
uniform float uTime;
uniform vec2 uResolution;
uniform vec3 uRayOrigin;
uniform vec3 uRayDir;
uniform float uHoverStrength;
uniform float uDesktopCenterX;
uniform float uCameraZ;
uniform float uDpr;

varying vec3 vBarycentric;
varying float vFresnel;
varying float vFacing;
varying float vUnderside;
varying float vHover;
varying float vScatterBlend;
varying vec4 vSeed;
varying float vSulcusMask;
varying float vIsForeground;

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

// Smooth trig-based 3D curl-like vector field (GPU cheap, divergence-free feel)
vec3 curlField(vec3 p, float t) {
  vec3 q = p * 0.75 + vec3(t * 0.16, -t * 0.12, t * 0.19);
  float cx = sin(q.y * 1.9 + cos(q.z * 1.7 + t * 0.35)) - cos(q.z * 2.1 + sin(q.x * 1.5));
  float cy = sin(q.z * 1.7 + cos(q.x * 2.0 - t * 0.28)) - cos(q.x * 1.8 + sin(q.y * 1.6));
  float cz = sin(q.x * 2.0 + cos(q.y * 1.8 + t * 0.31)) - cos(q.y * 1.9 + sin(q.z * 1.4));
  return vec3(cx, cy, cz) * 0.28;
}

mat3 rotateYMat(float a) {
  float c = cos(a);
  float s = sin(a);
  // Column-major Y rotation matching Three.js (x' = c*x + s*z, z' = -s*x + c*z)
  return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c);
}

mat3 rotateXMat(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat3(1.0, 0.0, 0.0, 0.0, c, -s, 0.0, s, c);
}

mat3 rotateAxisMat(vec3 axis, float angle) {
  vec3 a = normalize(axis + vec3(1e-4));
  float c = cos(angle);
  float s = sin(angle);
  float oc = 1.0 - c;
  return mat3(
    oc * a.x * a.x + c,           oc * a.x * a.y - a.z * s,  oc * a.z * a.x + a.y * s,
    oc * a.x * a.y + a.z * s,     oc * a.y * a.y + c,        oc * a.y * a.z - a.x * s,
    oc * a.z * a.x - a.y * s,     oc * a.y * a.z + a.x * s,  oc * a.z * a.z + c
  );
}

float easeInOutCubic(float x) {
  x = clamp(x, 0.0, 1.0);
  return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) * 0.5;
}

void main() {
  vBarycentric = aBarycentric;
  vSeed = aSeed;

  // Scroll phases:
  // 0.00 - 0.06: START (scattered field drifting)
  // 0.06 - 0.36: FORM (staggered swarm converges onto brain surface; active at 25%)
  // 0.36 - 0.58: HOLD / INTERACT (idle Y sway +/-15deg, shimmer; centered right at 50%)
  // 0.58 - 0.82: EXIT (rotates ~105deg Y & slides left partly out of frame at 75%)
  // 0.82 - 1.00: DISPERSE (noise-based leading-edge dissolve into scattered field at 100%)

  float formDelay = aSeed.x * 0.14;
  float formRaw = smoothstep(0.05 + formDelay, 0.25 + formDelay * 0.8, uProgress);
  float formAmt = easeInOutCubic(formRaw);

  float exitRaw = smoothstep(0.57, 0.84, uProgress);
  float exitAmt = easeInOutCubic(exitRaw);

  // Leading-edge dissolve (rightward / noise-weighted particles peel off first)
  float radialNoise = sin(aBrainPos.x * 4.3 + aBrainPos.y * 3.7 - aBrainPos.z * 5.1) * 0.5 + 0.5;
  float leadingEdge = clamp(aBrainPos.z * 0.42 + 0.5, 0.0, 1.0);
  float peelScore = mix(leadingEdge, radialNoise, 0.58) * 0.72 + aSeed.w * 0.28;
  float disperseDelay = (1.0 - peelScore) * 0.12;
  float disperseRaw = smoothstep(0.79 + disperseDelay, 0.96 + disperseDelay * 0.35, uProgress);
  float disperseAmt = easeInOutCubic(disperseRaw);

  // Active brain coherence (0 when scattered/dispersed, 1 when assembled)
  float brainCoherence = formAmt * (1.0 - disperseAmt);
  vScatterBlend = 1.0 - brainCoherence;
  vIsForeground = step(0.9962, aSeed.w);

  // Profile base angle (+1.45 rad places frontal lobe facing right, cerebellum lower-left),
  // idle sway (+/-14 deg Y, subtle X tilt), and EXIT Y rotation (-105 deg turning as it exits left)
  float baseYaw = 1.45;
  float swayYaw = sin(uTime * 0.42) * 0.245 * brainCoherence;
  float swayPitch = 0.05 + sin(uTime * 0.31) * 0.04 * brainCoherence;
  float exitYaw = -1.84 * exitAmt; // ~105 deg turn around Y during EXIT

  mat3 brainRot = rotateYMat(baseYaw + swayYaw + exitYaw) * rotateXMat(swayPitch);

  // Horizontal framing: slightly right of text column on FORM/HOLD, slides gently on EXIT without clipping narrow viewports
  float centerX = mix(uDesktopCenterX, -1.05, exitAmt);
  if (uDesktopCenterX < 0.05) {
    centerX = mix(0.0, -0.34, exitAmt);
  }
  vec3 brainCenterOffset = vec3(centerX, mix(0.04, -0.04, exitAmt), mix(0.0, -0.35, exitAmt));

  // Swirl trajectory during swarm FORM / DISPERSE transition
  vec3 targetBrainPos = brainRot * aBrainPos + brainCenterOffset;
  vec3 targetBrainNorm = normalize(brainRot * aBrainNormal);

  float formArc = sin(formAmt * 3.14159265);
  float angleArc = aSeed.y * 6.2831853 + uTime * 0.25;
  vec3 swirlOffset = vec3(cos(angleArc), sin(angleArc * 0.7), sin(angleArc)) * (0.45 * formArc);

  vec3 scatteredIn = aScatterPos + curlField(aScatterPos, uTime);
  vec3 scatteredOut = aScatterPosOut + curlField(aScatterPosOut, uTime + 11.4);

  vec3 posAfterForm = mix(scatteredIn, targetBrainPos, formAmt) + swirlOffset * (1.0 - exitAmt);
  vec3 peelVelocity = (targetBrainNorm * 0.9 + vec3(0.45, 0.15, -0.2) + curlField(targetBrainPos, uTime + 3.0));
  vec3 outArcPos = scatteredOut + peelVelocity * (sin(disperseAmt * 3.14159) * 0.65);

  vec3 worldPos = mix(posAfterForm, outArcPos, disperseAmt);

  // Subtle particle shimmer along normal while assembled
  float shimmer = sin(uTime * 2.7 + aSeed.y * 57.3 + aSeed.z * 29.1) * 0.0085 * brainCoherence;
  worldPos += targetBrainNorm * shimmer;

  // Mouse / touch ray proximity disturbance on assembled brain
  vec3 toParticle = worldPos - uRayOrigin;
  float alongRay = dot(toParticle, uRayDir);
  float rayDist = length(toParticle - uRayDir * alongRay);
  float activeRadius = 0.42;
  float radialProx = 1.0 - smoothstep(0.0, activeRadius, rayDist);

  // Prefer facing & rim particles under cursor rather than far back wall
  vec3 viewDir = normalize(cameraPosition - worldPos);
  float ndvRaw = dot(targetBrainNorm, viewDir);
  float frontBias = smoothstep(-0.32, 0.22, ndvRaw);
  float hover = pow(radialProx, 1.55) * uHoverStrength * brainCoherence * mix(0.28, 1.0, frontBias);
  vHover = hover;

  if (hover > 0.002) {
    float turb = sin(aBrainPos.x * 13.0 + uTime * 3.4) * cos(aBrainPos.z * 13.0 - uTime * 2.9);
    vec3 pushDir = normalize(targetBrainNorm + curlField(worldPos * 2.0, uTime * 1.6) * 0.65);
    worldPos += pushDir * (hover * (0.14 + 0.09 * turb));
  }

  // Blended micro (cortical surface normal) + macro (overall brain silhouette normal) Fresnel
  // so outer rim & underside glow richly gold while facing core triangles stay clean cool white-grey
  vec3 geomRadial = normalize(aBrainPos + vec3(1e-5));
  vec3 macroWorldNorm = normalize(brainRot * geomRadial);
  float macroNdv = abs(dot(macroWorldNorm, viewDir));
  float macroFresnel = pow(1.0 - clamp(macroNdv, 0.0, 1.0), 1.45);
  float microFresnel = pow(1.0 - clamp(abs(ndvRaw), 0.0, 1.0), 1.25);

  vFacing = smoothstep(-0.34, 0.52, ndvRaw);
  vFresnel = clamp(mix(macroFresnel, microFresnel, 0.34), 0.0, 1.0);
  float downNormal = clamp(-macroWorldNorm.y, 0.0, 1.0);
  float downPos = smoothstep(0.12, -0.58, aBrainPos.y);
  vUnderside = clamp(downNormal * 0.85 + downPos * 0.52, 0.0, 1.0);

  float ridgeConv = clamp(dot(geomRadial, aBrainNormal) * 0.5 + 0.5, 0.0, 1.0);
  vSulcusMask = mix(0.36, 1.0, smoothstep(0.16, 0.78, ridgeConv));

  // Individual hollow triangle orientation & continuous slow tumble (accelerates under cursor hover)
  vec3 randAxis = normalize(vec3(aSeed.x - 0.5, aSeed.y - 0.5, aSeed.z - 0.5) + vec3(0.01));
  float tumbleSpeed = mix(0.28, 0.85, aSeed.y) + hover * 3.9;
  float tumbleAngle = aSeed.x * 6.283185 + uTime * tumbleSpeed;
  vec3 localTriPos = rotateAxisMat(randAxis, tumbleAngle) * position;

  // Screen-calibrated particle radius (~3-8px formed, larger foreground depth triangles when scattered,
  // 1.5-2.5x larger inside cursor cluster)
  float baseRadius = 0.0142 * (uCameraZ / 4.25);
  float scatterSizeScale = mix(1.0, 0.86 + aSize * 0.38, vScatterBlend);
  float triSize = baseRadius * mix(clamp(aSize, 0.72, 1.44), aSize, vScatterBlend) * scatterSizeScale * (1.0 + hover * 1.48);

  vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
  mvPos.xyz += localTriPos * triSize;
  gl_Position = projectionMatrix * mvPos;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform float uDpr;

varying vec3 vBarycentric;
varying float vFresnel;
varying float vFacing;
varying float vUnderside;
varying float vHover;
varying float vScatterBlend;
varying vec4 vSeed;
varying float vSulcusMask;
varying float vIsForeground;

void main() {
  // Barycentric outline-only triangle: strictly hollow interior (fill alpha = 0)
  float d = min(min(vBarycentric.x, vBarycentric.y), vBarycentric.z);
  float fw = max(fwidth(d), 0.0005);
  float cssStroke = mix(1.32, 2.25, clamp(vHover * 0.65 + vIsForeground * vScatterBlend, 0.0, 1.0));
  float strokePx = cssStroke * clamp(uDpr, 1.0, 2.0);
  float edge = 1.0 - smoothstep(fw * (strokePx - 0.35), fw * (strokePx + 0.65), d);
  if (edge < 0.03) discard;

  float hueJitter = vSeed.z;
  vec3 coreWhite   = vec3(0.847, 0.863, 0.910); // #D8DCE8 desaturated cool glass core
  vec3 midViolet   = vec3(0.510, 0.345, 1.000); // vivid #8258FF violet
  vec3 midBlue     = vec3(0.282, 0.490, 1.000); // #487DFF blue
  vec3 midTeal     = vec3(0.165, 0.820, 0.720); // subtle teal
  vec3 rimGold     = mix(vec3(1.000, 0.680, 0.000), vec3(1.000, 0.835, 0.220), hueJitter); // #FFAD00 - #FFD538

  vec3 midColor = mix(midViolet, midBlue, smoothstep(0.32, 0.82, hueJitter));
  if (hueJitter > 0.84) {
    midColor = mix(midBlue, midTeal, (hueJitter - 0.84) / 0.16);
  }

  // Dynamic Fresnel surface color (rim/underside gold -> mid violet/blue/teal -> glassy core white-grey)
  float rimShift = vFresnel + (hueJitter - 0.5) * 0.18;
  vec3 brainColor = mix(coreWhite, midColor, smoothstep(0.18, 0.46, rimShift));
  float goldWeight = clamp(smoothstep(0.45, 0.78, vFresnel) * 0.95 + smoothstep(0.28, 0.82, vUnderside) * 0.92 - (1.0 - vFacing) * 0.06, 0.0, 1.0);
  brainColor = mix(brainColor, rimGold, goldWeight);

  // Scattered field palette: gold, violet, blue, teal, and cool white
  vec3 scatterCol = coreWhite;
  if (hueJitter < 0.44) scatterCol = rimGold;
  else if (hueJitter < 0.70) scatterCol = midViolet;
  else if (hueJitter < 0.88) scatterCol = midBlue;
  else scatterCol = midTeal;

  vec3 color = mix(brainColor, scatterCol, smoothstep(0.25, 0.85, vScatterBlend));

  // Cursor interaction: brighter white glow across surface, dense yellow-white patch on underside
  vec3 hotColor = mix(vec3(1.0, 0.99, 0.98), vec3(1.0, 0.93, 0.54), vUnderside);
  color = mix(color, hotColor, clamp(vHover * 1.25, 0.0, 1.0));

  // Opacity: hollow crystalline center, luminous silhouette rim, dim back wall, crisp scatter depth
  float backAtten = mix(0.18, 1.0, vFacing);
  float brainAlpha = mix(0.36, 0.96, vFresnel) * (1.0 + vUnderside * 0.40) * backAtten * vSulcusMask;
  float scatterAlpha = mix(0.24, 0.68, vSeed.y) * (vIsForeground > 0.5 ? 1.22 : 0.72);

  float alpha = mix(brainAlpha, scatterAlpha, vScatterBlend);
  alpha = clamp(alpha + vHover * 0.72, 0.0, 1.0) * edge;

  gl_FragColor = vec4(color * alpha, alpha);
}
`;

export function HollowBrainScene({ scrollRootSelector }: { scrollRootSelector?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [fallbackMode, setFallbackMode] = useState<'none' | 'reduced-motion' | 'no-webgl'>('none');

  useEffect(() => {
    const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncStaticMode = () => {
      if (reducedQuery.matches) {
        setFallbackMode('reduced-motion');
        return true;
      }
      if (!supportsWebGL()) {
        setFallbackMode('no-webgl');
        return true;
      }
      setFallbackMode('none');
      return false;
    };

    if (syncStaticMode()) {
      window.__jobbeesBrainMetrics = {
        mode: 'static-fallback',
        drawCalls: 0,
        instanceCount: 0,
        progress: 0,
        hoverStrength: 0,
        modelLoaded: false,
        error: null,
      };
    }

    const onReducedChange = () => syncStaticMode();
    reducedQuery.addEventListener('change', onReducedChange);
    return () => reducedQuery.removeEventListener('change', onReducedChange);
  }, []);

  useEffect(() => {
    if (fallbackMode !== 'none') {
      window.__jobbeesBrainMetrics = {
        mode: 'static-fallback',
        drawCalls: 0,
        instanceCount: 0,
        progress: 0,
        hoverStrength: 0,
        modelLoaded: false,
        error: null,
      };
      return;
    }

    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let rafId = 0;
    let isVisibleInViewport = true;

    const canvas = document.createElement('canvas');
    canvas.className = 'hollow-brain-webgl-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.pointerEvents = 'none';
    container.appendChild(canvas);

    const gl =
      canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' }) ||
      canvas.getContext('webgl', { alpha: false, antialias: true, powerPreference: 'high-performance' });
    if (!gl) {
      setFallbackMode('no-webgl');
      window.__jobbeesBrainMetrics = {
        mode: 'static-fallback',
        drawCalls: 0,
        instanceCount: 0,
        progress: 0,
        hoverStrength: 0,
        modelLoaded: false,
        error: null,
      };
      canvas.remove();
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        context: gl as WebGLRenderingContext,
        alpha: false,
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch (err) {
      setFallbackMode('no-webgl');
      window.__jobbeesBrainMetrics = {
        mode: 'static-fallback',
        drawCalls: 0,
        instanceCount: 0,
        progress: 0,
        hoverStrength: 0,
        modelLoaded: false,
        error: String(err),
      };
      canvas.remove();
      return;
    }

    renderer.setClearColor(0x000000, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 60);

    const isMobileViewport = () =>
      window.innerWidth < 768 || (navigator.maxTouchPoints > 0 && window.innerWidth < 960);

    const uniforms = {
      uProgress: { value: 0 },
      uTime: { value: 0 },
      uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
      uRayOrigin: { value: new THREE.Vector3(0, 0, 4.25) },
      uRayDir: { value: new THREE.Vector3(0, 0, -1) },
      uHoverStrength: { value: 0 },
      uDesktopCenterX: { value: 0.48 },
      uCameraZ: { value: 4.25 },
      uDpr: { value: Math.min(window.devicePixelRatio || 1, 2) },
    };

    const updateViewportMetrics = () => {
      const w = Math.max(container.clientWidth || window.innerWidth, 1);
      const h = Math.max(container.clientHeight || window.innerHeight, 1);
      const aspect = w / h;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.aspect = aspect;

      // Keep large ~75% vessel height on desktop and prevent horizontal/vertical clipping on narrow mobile portrait
      const halfFovRad = THREE.MathUtils.degToRad(camera.fov * 0.5);
      const minWidthDist = 2.68 / (2 * Math.tan(halfFovRad) * Math.max(aspect, 0.36));
      const baseCamZ = window.innerWidth <= 520 ? 3.85 : 3.55;
      const camZ = aspect >= 1.1 ? baseCamZ : Math.max(baseCamZ, minWidthDist);
      camera.position.set(0, 0, camZ);
      camera.updateProjectionMatrix();

      uniforms.uCameraZ.value = camZ;
      uniforms.uDpr.value = dpr;
      uniforms.uResolution.value.set(w, h);
      uniforms.uDesktopCenterX.value = 0.0;
    };
    updateViewportMetrics();

    const computeScrollProgress = () => {
      const targetEl =
        window.innerWidth >= 1081 && scrollRootSelector
          ? document.querySelector<HTMLElement>(scrollRootSelector) || container
          : container;
      if (targetEl) {
        const rect = targetEl.getBoundingClientRect();
        const vh = Math.max(window.innerHeight, 1);
        const centerY = rect.top + rect.height * 0.5;
        const startY = vh * 1.25;
        const endY = -vh * 0.25;
        return THREE.MathUtils.clamp((startY - centerY) / (startY - endY), 0, 1);
      }
      const maxScroll = Math.max(
        document.documentElement.scrollHeight - window.innerHeight,
        1
      );
      return THREE.MathUtils.clamp(window.scrollY / maxScroll, 0, 1);
    };

    let instGeom: THREE.InstancedBufferGeometry | null = null;
    let shaderMat: THREE.ShaderMaterial | null = null;
    let instMesh: THREE.Mesh | null = null;
    let particleCount = 0;

    // Smoothed animation & pointer states
    let targetProgress = computeScrollProgress();
    let currentProgress = targetProgress;
    const pointerTarget = new THREE.Vector2(0, 0);
    const pointerSmoothed = new THREE.Vector2(0, 0);
    let hoverTarget = 0;
    let hoverSmoothed = 0;
    let elapsedTime = 0;
    let lastTimestamp = performance.now();

    const onScroll = () => {
      targetProgress = computeScrollProgress();
    };

    const setPointerFromClient = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const relX = (clientX - rect.left) / rect.width;
      const relY = (clientY - rect.top) / rect.height;
      if (relX < -0.15 || relX > 1.15 || relY < -0.15 || relY > 1.15) {
        hoverTarget = 0;
        return;
      }
      const ndcX = THREE.MathUtils.clamp(relX * 2 - 1, -1.2, 1.2);
      const ndcY = THREE.MathUtils.clamp(-(relY * 2 - 1), -1.2, 1.2);
      pointerTarget.set(ndcX, ndcY);
      hoverTarget = 1;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (isMobileViewport() && e.pointerType === 'mouse') return;
      setPointerFromClient(e.clientX, e.clientY);
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        setPointerFromClient(t.clientX, t.clientY);
      }
    };

    const clearHover = () => {
      hoverTarget = 0;
    };

    const scheduleFrame = () => {
      if (disposed || rafId !== 0 || document.hidden || !isVisibleInViewport || !instMesh) return;
      lastTimestamp = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      stopLoop();
    };

    const onContextRestored = () => {
      if (!disposed) scheduleFrame();
    };

    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', updateViewportMetrics, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('touchstart', onTouchMove, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', clearHover, { passive: true });
    document.addEventListener('mouseleave', clearHover);
    window.addEventListener('blur', clearHover);

    const raycaster = new THREE.Raycaster();
    let lastMetricSyncAt = 0;
    let lastMetricProgress = -1;
    let lastMetricHover = -1;

    const tick = (now: number) => {
      rafId = 0;
      if (disposed || document.hidden || !isVisibleInViewport || !instMesh) return;
      rafId = requestAnimationFrame(tick);

      const rawDt = Math.max((now - lastTimestamp) / 1000, 0.001);
      const dt = Math.min(rawDt, 0.05);
      const scrollDt = Math.min(rawDt, 0.25);
      lastTimestamp = now;
      elapsedTime += dt;

      // Scrubbed scroll smoothing (~lerp equivalent to GSAP scrub ~0.7s)
      targetProgress = computeScrollProgress();
      const scrollAlpha = 1 - Math.exp(-8.2 * scrollDt);
      currentProgress += (targetProgress - currentProgress) * scrollAlpha;

      // Smoothed cursor lerp (~0.1 per 60fps frame) and exponential release decay
      const mouseLerp = 1 - Math.exp(-7.5 * scrollDt);
      pointerSmoothed.lerp(pointerTarget, mouseLerp);
      const hoverDecayRate = hoverTarget > hoverSmoothed ? 11.0 : 5.5;
      hoverSmoothed += (hoverTarget - hoverSmoothed) * (1 - Math.exp(-hoverDecayRate * scrollDt));

      if (hoverTarget > 0 || hoverSmoothed > 0.001) {
        raycaster.setFromCamera(pointerSmoothed, camera);
        uniforms.uRayOrigin.value.copy(raycaster.ray.origin);
        uniforms.uRayDir.value.copy(raycaster.ray.direction).normalize();
      }
      uniforms.uHoverStrength.value = hoverSmoothed;
      uniforms.uProgress.value = currentProgress;
      uniforms.uTime.value = elapsedTime;

      renderer.render(scene, camera);

      const roundedP = Number(currentProgress.toFixed(4));
      const roundedH = Number(hoverSmoothed.toFixed(4));
      if (
        now - lastMetricSyncAt >= 120 ||
        Math.abs(roundedP - lastMetricProgress) >= 0.004 ||
        Math.abs(roundedH - lastMetricHover) >= 0.005
      ) {
        lastMetricSyncAt = now;
        lastMetricProgress = roundedP;
        lastMetricHover = roundedH;
        window.__jobbeesBrainMetrics = {
          mode: 'webgl',
          drawCalls: renderer.info.render.calls,
          instanceCount: particleCount,
          progress: roundedP,
          hoverStrength: roundedH,
          modelLoaded: true,
          error: null,
        };
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        isVisibleInViewport = entries[0]?.isIntersecting ?? true;
        if (isVisibleInViewport) {
          targetProgress = computeScrollProgress();
          currentProgress = targetProgress;
          scheduleFrame();
        } else {
          stopLoop();
        }
      },
      { threshold: 0.01 }
    );
    observer.observe(container);

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        scheduleFrame();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // Load compact baked brain particles (falling back cleanly to GLB runtime sampler)
    const count = isMobileViewport() ? MOBILE_PARTICLE_COUNT : DESKTOP_PARTICLE_COUNT;
    loadBrainSamples(count)
      .then((samples) => {
        if (disposed) return;

        // Equilateral triangle base (no fill — outlined in fragment via barycentric coordinates)
        const r = 1.0;
        const triVerts = new Float32Array([
          Math.cos(Math.PI / 2) * r,
          Math.sin(Math.PI / 2) * r,
          0,
          Math.cos(Math.PI / 2 + (Math.PI * 2) / 3) * r,
          Math.sin(Math.PI / 2 + (Math.PI * 2) / 3) * r,
          0,
          Math.cos(Math.PI / 2 + (Math.PI * 4) / 3) * r,
          Math.sin(Math.PI / 2 + (Math.PI * 4) / 3) * r,
          0,
        ]);
        const bary = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

        instGeom = new THREE.InstancedBufferGeometry();
        instGeom.setAttribute('position', new THREE.BufferAttribute(triVerts, 3));
        instGeom.setAttribute('aBarycentric', new THREE.BufferAttribute(bary, 3));
        instGeom.setAttribute('aBrainPos', new THREE.InstancedBufferAttribute(samples.brainPos, 3));
        instGeom.setAttribute(
          'aBrainNormal',
          new THREE.InstancedBufferAttribute(samples.brainNormal, 3)
        );
        instGeom.setAttribute('aScatterPos', new THREE.InstancedBufferAttribute(samples.scatterPos, 3));
        instGeom.setAttribute(
          'aScatterPosOut',
          new THREE.InstancedBufferAttribute(samples.scatterPosOut, 3)
        );
        instGeom.setAttribute('aSeed', new THREE.InstancedBufferAttribute(samples.seed, 4));
        instGeom.setAttribute('aSize', new THREE.InstancedBufferAttribute(samples.size, 1));
        instGeom.instanceCount = samples.count;
        particleCount = samples.count;

        shaderMat = new THREE.ShaderMaterial({
          vertexShader: VERTEX_SHADER,
          fragmentShader: FRAGMENT_SHADER,
          uniforms,
          transparent: true,
          depthWrite: false,
          depthTest: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
        });

        instMesh = new THREE.Mesh(instGeom, shaderMat);
        instMesh.frustumCulled = false;
        scene.add(instMesh);

        // Render initial frame synchronously once ready
        lastTimestamp = performance.now();
        renderer.render(scene, camera);
        window.__jobbeesBrainMetrics = {
          mode: 'webgl',
          drawCalls: renderer.info.render.calls,
          instanceCount: particleCount,
          progress: Number(currentProgress.toFixed(4)),
          hoverStrength: 0,
          modelLoaded: true,
          error: null,
        };
        scheduleFrame();
      })
      .catch((err) => {
        if (disposed) return;
        setFallbackMode('no-webgl');
        window.__jobbeesBrainMetrics = {
          mode: 'static-fallback',
          drawCalls: 0,
          instanceCount: 0,
          progress: 0,
          hoverStrength: 0,
          modelLoaded: false,
          error: String(err),
        };
      });

    return () => {
      disposed = true;
      stopLoop();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', updateViewportMetrics);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('touchstart', onTouchMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', clearHover);
      document.removeEventListener('mouseleave', clearHover);
      window.removeEventListener('blur', clearHover);

      instGeom?.dispose();
      shaderMat?.dispose();
      renderer.dispose();
      canvas.remove();
    };
  }, [fallbackMode, scrollRootSelector]);

  return (
    <div ref={containerRef} className="neural-brain-canvas-wrap">
      {fallbackMode === 'none' ? (
        <p className="visually-hidden">
          Interactive 3D anatomical visualization of a human brain rendered from hollow luminous
          gold, violet, and cool-white triangles.
        </p>
      ) : (
        <StaticNeuralBrainCrest />
      )}
    </div>
  );
}
