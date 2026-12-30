import React, { useRef, useMemo, useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { AssistantState } from '../types';
import { PLANET_GROUP_SCALE } from '../utils/deviceTier';

// Compact 3D Simplex noise + layered fBM for organic planetary surface & bubble waves
const sharedNoiseGLSL = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
             i.z + vec4(0.0, i1.z, i2.z, 1.0))
           + i.y + vec4(0.0, i1.y, i2.y, 1.0))
           + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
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
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float fbm(vec3 p) {
  float sum = 0.0;
  float amp = 0.52;
  float freq = 1.0;
  for (int i = 0; i < 4; i++) {
    sum += amp * snoise(p * freq);
    freq *= 2.05;
    amp *= 0.48;
  }
  return sum;
}
`;

// Shared displacement function evaluated in vertex shader with finite-difference normal rebuild
const planetDisplacementGLSL = /* glsl */ `
float getDisplacement(
  vec3 dir,
  float t,
  float idleW,
  float listenW,
  float thinkW,
  float speakW,
  float pulseW,
  float amp,
  float bass,
  float mid,
  float treble
) {
  // 1. Calm planetary breath (Idle / Standby)
  float idleWave = (sin(dir.y * 2.2 + t * 0.45) * 0.5 + snoise(dir * 1.3 + t * 0.14) * 0.5) * 0.014;

  // 2. Listening: gentle concentric bubble ripples radiating like soundwaves on still water
  float listenRing1 = sin(length(dir.xy) * 6.5 - t * 3.1) * 0.5;
  float listenRing2 = cos(dir.z * 5.0 - t * 2.2) * 0.35;
  float listenBubble = snoise(dir * 2.1 + vec3(0.0, t * 0.55, 0.0)) * 0.65;
  float listenWave = (listenRing1 + listenRing2 + listenBubble) * (0.042 + amp * 0.11);

  // 3. Thinking: smooth rotating harmonic bubble lobes shifting mass deliberately
  float thinkLobe1 = sin(dir.x * 2.8 + t * 1.65) * cos(dir.y * 2.6 - t * 1.25);
  float thinkLobe2 = sin(dir.z * 3.2 + t * 1.15) * 0.65;
  float thinkSwirl = snoise(dir * 1.75 + vec3(sin(t * 0.55) * 0.9, cos(t * 0.45) * 0.9, t * 0.38));
  float thinkWave = (thinkLobe1 * 0.55 + thinkLobe2 * 0.45 + thinkSwirl * 0.6) * 0.095;

  // 4. Speaking / Responding: expressive layered liquid bubble waves reactive to vocal spectrum
  float speakSwell = snoise(dir * 1.8 + vec3(0.0, t * 1.2, -t * 0.85)) * (0.065 + bass * 0.18 + amp * 0.09);
  float speakBubbles = snoise(dir * 3.35 - vec3(t * 1.5, -t * 1.1, t * 0.7)) * (0.032 + mid * 0.11);
  float speakWave = sin(dir.y * 7.0 - t * 4.4) * (0.015 + mid * 0.045)
                  + sin(dir.x * 5.2 + dir.z * 4.8 + t * 3.6) * (0.012 + treble * 0.036);
  float speakTotal = speakSwell + speakBubbles + speakWave;

  // 5. Connecting / Interrupted: clean single-crest transitional breathing wave
  float pulseWave = sin(dir.y * 3.8 - t * 2.8) * 0.055 + snoise(dir * 1.6 + t * 0.7) * 0.032;

  return idleWave * idleW
       + listenWave * listenW
       + thinkWave * thinkW
       + speakTotal * speakW
       + pulseWave * pulseW;
}
`;

const planetVertexShader = /* glsl */ `
${sharedNoiseGLSL}
${planetDisplacementGLSL}

uniform float uTime;
uniform float uIdleW;
uniform float uListenW;
uniform float uThinkW;
uniform float uSpeakW;
uniform float uPulseW;
uniform float uAmp;
uniform float uBass;
uniform float uMid;
uniform float uTreble;

varying vec3 vObjPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewNormal;
varying float vDisp;

void main() {
  vec3 dir = normalize(position);
  float radius = length(position);

  float disp = getDisplacement(
    dir, uTime, uIdleW, uListenW, uThinkW, uSpeakW, uPulseW,
    uAmp, uBass, uMid, uTreble
  );

  // Build orthonormal tangent frame on the sphere for accurate perturbed normal
  vec3 refAxis = abs(dir.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 tangent = normalize(cross(refAxis, dir));
  vec3 bitangent = normalize(cross(dir, tangent));

  float eps = 0.035;
  vec3 dT = normalize(dir + tangent * eps);
  vec3 dB = normalize(dir + bitangent * eps);

  float dispT = getDisplacement(
    dT, uTime, uIdleW, uListenW, uThinkW, uSpeakW, uPulseW,
    uAmp, uBass, uMid, uTreble
  );
  float dispB = getDisplacement(
    dB, uTime, uIdleW, uListenW, uThinkW, uSpeakW, uPulseW,
    uAmp, uBass, uMid, uTreble
  );

  vec3 posC = dir * (radius + disp);
  vec3 posT = dT * (radius + dispT);
  vec3 posB = dB * (radius + dispB);

  vec3 displacedNormal = normalize(cross(posT - posC, posB - posC));
  if (dot(displacedNormal, dir) < 0.0) {
    displacedNormal = -displacedNormal;
  }

  vObjPos = dir;
  vDisp = disp;

  vec4 worldPosition = modelMatrix * vec4(posC, 1.0);
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * displacedNormal);
  vViewNormal = normalize(normalMatrix * displacedNormal);

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const planetFragmentShader = /* glsl */ `
${sharedNoiseGLSL}

uniform float uTime;
uniform float uAmp;
uniform float uSpeakW;
uniform float uListenW;
uniform float uThinkW;
uniform float uErrorW;

varying vec3 vObjPos;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vViewNormal;
varying float vDisp;

void main() {
  // Ultra-smooth liquid-pearl / frosted-opal currents
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);

  float flowT = uTime * 0.14;
  float rotA = uTime * 0.032;
  float ca = cos(rotA);
  float sa = sin(rotA);
  vec3 texDir = vec3(
    vObjPos.x * ca - vObjPos.z * sa,
    vObjPos.y,
    vObjPos.x * sa + vObjPos.z * ca
  );

  // Domain-warped silky pearl internal currents (no rocky gray spots)
  vec3 warp = vec3(
    snoise(texDir * 1.15 + vec3(flowT, 0.0, -flowT * 0.7)),
    snoise(texDir * 1.15 + vec3(0.0, -flowT * 0.8, flowT)),
    snoise(texDir * 1.15 + vec3(-flowT * 0.6, flowT * 0.5, 0.0))
  );
  float silk1 = fbm(texDir * 1.35 + warp * 0.55 + vec3(0.0, flowT * 0.25, 0.0));
  float silk2 = fbm(texDir * 2.1 - warp * 0.35 - vec3(flowT * 0.2, 0.0, 0.0));
  float internalFlow = smoothstep(-0.62, 0.68, silk1 * 0.65 + silk2 * 0.35);

  // Ultra-clean permanent pure-white & soft platinum pearl palette
  vec3 coreShade    = vec3(0.56, 0.58, 0.62);
  vec3 midPearl     = vec3(0.86, 0.875, 0.90);
  vec3 pureWhite    = vec3(0.99, 0.995, 1.0);
  vec3 albedo = mix(coreShade, midPearl, smoothstep(0.0, 0.55, internalFlow));
  albedo = mix(albedo, pureWhite, smoothstep(0.42, 0.96, internalFlow));

  // Soft studio key sunlight + gentle cool fill for cinematic ChatGPT/Gemini dimensionality
  vec3 keyLight = normalize(vec3(0.58, 0.52, 0.63));
  float ndl = dot(N, keyLight);
  // Wrap diffuse creates smooth frosted-glass subsurface scatter across the terminator
  float wrapDiffuse = clamp((ndl + 0.55) / 1.55, 0.0, 1.0);
  wrapDiffuse = smoothstep(0.0, 1.0, wrapDiffuse);
  float sss = pow(clamp(dot(-V, keyLight) * 0.5 + 0.5, 0.0, 1.0), 2.0) * 0.14;

  // Soft secondary rim bounce from opposite bottom-left hemisphere
  vec3 bounceLight = normalize(vec3(-0.72, -0.45, 0.52));
  float bounce = pow(max(dot(N, bounceLight), 0.0), 1.6) * 0.22;

  // Silk-soft liquid specular lobe sweeping smoothly over active bubble crests
  vec3 H = normalize(keyLight + V);
  float specBroad = pow(max(dot(N, H), 0.0), 14.0) * (0.20 + 0.18 * (uSpeakW + uListenW + uThinkW));
  float specCrisp = pow(max(dot(N, H), 0.0), 48.0) * (0.22 + 0.24 * (uSpeakW + uListenW + uThinkW));

  // Multi-layered optical Fresnel scatter (frosted glass pearl limb)
  float ndv = clamp(max(dot(N, V), 0.0), 0.0, 1.0);
  float innerRim = pow(1.0 - ndv, 1.65);
  float outerFresnel = pow(1.0 - ndv, 3.2);
  float edgeSheen = pow(1.0 - ndv, 5.2);

  // Subtle pearlescent wave-crest lift during listening/thinking/speaking
  float crestGlow = smoothstep(0.012, 0.13, vDisp) * (0.20 + uAmp * 0.34);

  // Compose silky sculptural luminance
  float deepFloor = 0.13;
  vec3 litSurface = albedo * (deepFloor + wrapDiffuse * 0.72 + sss + bounce);
  litSurface += vec3(0.98, 0.99, 1.0) * specBroad;
  litSurface += vec3(1.0) * specCrisp;
  litSurface += vec3(0.94, 0.96, 0.99) * innerRim * (0.26 + uListenW * 0.14 + uThinkW * 0.12);
  litSurface += vec3(1.0) * outerFresnel * (0.62 + uAmp * 0.38 + uSpeakW * 0.16);
  litSurface += vec3(1.0) * edgeSheen * (0.24 + uSpeakW * 0.14 + uListenW * 0.12);
  litSurface += vec3(1.0) * crestGlow;

  // Whisper-subtle dimming pulse on connection error (stays strictly monochrome)
  float microPulse = 1.0 - uErrorW * (0.14 + 0.07 * sin(uTime * 4.2));
  litSurface *= microPulse;

  // Gentle ACES-like highlight rolloff so bright whites stay velvety and crisp
  litSurface = (litSurface * (1.0 + litSurface * 0.12)) / (1.0 + litSurface * 0.28);
  litSurface = clamp(litSurface, 0.0, 1.0);

  gl_FragColor = vec4(litSurface, 1.0);
}
`;

const atmosphereVertexShader = /* glsl */ `
${sharedNoiseGLSL}
uniform float uTime;
uniform float uAmp;
uniform float uListenW;
uniform float uThinkW;
uniform float uSpeakW;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  vec3 dir = normalize(position);
  float subtle = snoise(dir * 1.65 + uTime * 0.45) * (0.015 + uAmp * 0.055 + uSpeakW * 0.022 + uThinkW * 0.018 + uListenW * 0.02);
  vec3 pos = position + dir * subtle;

  vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const atmosphereFragmentShader = /* glsl */ `
uniform float uAmp;
uniform float uSpeakW;
uniform float uListenW;
uniform float uThinkW;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  // Soft volumetric white halo dissolving cleanly into pure obsidian space
  float rim = clamp(0.66 - dot(-N, V), 0.0, 1.0);
  float intensity = pow(rim, 3.8);

  vec3 keyLight = normalize(vec3(0.58, 0.52, 0.63));
  float sunBias = 0.62 + 0.38 * max(dot(N, keyLight), 0.0);

  float alpha = intensity * (0.24 + uAmp * 0.22 + uSpeakW * 0.09 + uListenW * 0.08 + uThinkW * 0.06) * sunBias;
  gl_FragColor = vec4(vec3(0.96, 0.975, 1.0), clamp(alpha, 0.0, 0.50));
}
`;

const gossamerRingVertexShader = /* glsl */ `
varying vec3 vLocalPos;
varying vec3 vWorldPos;

void main() {
  vLocalPos = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const gossamerRingFragmentShader = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform float uPhaseOffset;

varying vec3 vLocalPos;
varying vec3 vWorldPos;

void main() {
  float angle = atan(vLocalPos.y, vLocalPos.x);
  // Smooth organic arc sweep that gently brightens along opposite limbs and dissolves cleanly
  float arc1 = 0.5 + 0.5 * sin(angle * 2.0 + uTime * 0.38 + uPhaseOffset);
  float arc2 = 0.5 + 0.5 * cos(angle - uTime * 0.22);
  float fade = smoothstep(0.12, 0.95, arc1) * (0.45 + 0.55 * arc2);

  // Subtle depth softness so ring melts behind planet gracefully
  float depthFade = smoothstep(-2.4, 1.6, vWorldPos.z);
  float alpha = uOpacity * fade * (0.35 + 0.65 * depthFade);
  gl_FragColor = vec4(vec3(0.96, 0.975, 1.0), clamp(alpha, 0.0, 0.42));
}
`;

const fineParticlesVertexShader = /* glsl */ `
attribute float aScale;
attribute float aPhase;

uniform float uTime;
uniform float uPixelRatio;
uniform float uAmp;
uniform float uEnergy;

varying float vAlpha;

void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  float dist = max(-mvPosition.z, 0.5);

  float twinkle = 0.68 + 0.32 * sin(uTime * (0.9 + aScale * 0.7) + aPhase);
  vAlpha = (0.28 + 0.58 * aScale) * twinkle * (0.85 + uEnergy * 0.35);

  // Tiny high-DPI crisp points, attenuated smoothly by perspective distance
  float pointSize = (0.9 + aScale * 1.95) * uPixelRatio * (5.2 / dist);
  gl_PointSize = clamp(pointSize * (1.0 + uAmp * 0.18), 0.75, 4.2);

  gl_Position = projectionMatrix * mvPosition;
}
`;

const fineParticlesFragmentShader = /* glsl */ `
varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv);
  if (d > 0.5) discard;

  // Crisp bright pinprick center with smooth silky optical falloff
  float core = smoothstep(0.5, 0.0, d);
  float glow = pow(core, 2.4);
  gl_FragColor = vec4(vec3(0.97, 0.98, 1.0), glow * vAlpha);
}
`;

interface AICoreProps {
  state: AssistantState;
  analyser?: AnalyserNode | null;
  outputAnalyser: AnalyserNode | null;
  toggleConnection: () => void;
  sphereSegments?: number;
  atmoSegments?: number;
  dustCount?: number;
  reducedMotion?: boolean;
}

export const AICore = React.memo(function AICore({
  state,
  analyser,
  outputAnalyser,
  toggleConnection,
  sphereSegments = 96,
  atmoSegments = 48,
  dustCount = 1200,
  reducedMotion = false
}: AICoreProps) {
  const { gl } = useThree();
  const groupRef = useRef<THREE.Group>(null);
  const planetRef = useRef<THREE.Mesh>(null);
  const atmoRef = useRef<THREE.Mesh>(null);
  const dustRef = useRef<THREE.Points>(null);
  const ringPrimaryRef = useRef<THREE.Mesh>(null);
  const ringSecondaryRef = useRef<THREE.Mesh>(null);

  // Audio smoothing refs (zero per-frame allocations)
  const ampRef = useRef(0);
  const bassRef = useRef(0);
  const midRef = useRef(0);
  const trebleRef = useRef(0);
  const scaleRef = useRef(1);

  // Smooth morph weights per assistant state
  const weightsRef = useRef({
    idle: 1,
    listen: 0,
    think: 0,
    speak: 0,
    pulse: 0,
    error: 0
  });

  const timeDataBuffer = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(512));
  const freqDataBuffer = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(256));

  const pixelRatio = useMemo(() => Math.min(gl.getPixelRatio() || 1, 2), [gl]);

  // High-density sphere material for silky bubble-wave morphing
  const planetMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uIdleW: { value: 1 },
          uListenW: { value: 0 },
          uThinkW: { value: 0 },
          uSpeakW: { value: 0 },
          uPulseW: { value: 0 },
          uErrorW: { value: 0 },
          uAmp: { value: 0 },
          uBass: { value: 0 },
          uMid: { value: 0 },
          uTreble: { value: 0 }
        },
        vertexShader: planetVertexShader,
        fragmentShader: planetFragmentShader,
        toneMapped: false
      }),
    []
  );

  // Soft white planetary atmospheric corona
  const atmoMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uAmp: { value: 0 },
          uListenW: { value: 0 },
          uThinkW: { value: 0 },
          uSpeakW: { value: 0 }
        },
        vertexShader: atmosphereVertexShader,
        fragmentShader: atmosphereFragmentShader,
        transparent: true,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
    []
  );

  // Fine high-quality planetary dust shell around the white planet (adaptive count per device)
  const dustData = useMemo(() => {
    const count = dustCount;
    const positions = new Float32Array(count * 3);
    const scales = new Float32Array(count);
    const phases = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // Half concentrate into a delicate tilted equatorial orbital belt, half form a spherical haze
      const isBelt = i < count * 0.55;
      if (isBelt) {
        const theta = Math.random() * Math.PI * 2;
        const r = 1.48 + Math.pow(Math.random(), 1.4) * 2.15;
        const thickness = (Math.random() - 0.5) * 0.24 * (0.4 + r * 0.2);
        positions[i * 3] = Math.cos(theta) * r;
        positions[i * 3 + 1] = thickness;
        positions[i * 3 + 2] = Math.sin(theta) * r;
        scales[i] = 0.25 + Math.pow(Math.random(), 2.2) * 0.75;
      } else {
        const u = Math.random();
        const v = Math.random();
        const theta = u * Math.PI * 2;
        const phi = Math.acos(2 * v - 1);
        const r = 1.42 + Math.pow(Math.random(), 1.55) * 3.8;
        positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
        positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
        positions[i * 3 + 2] = r * Math.cos(phi);
        scales[i] = 0.2 + Math.pow(Math.random(), 2.5) * 0.65;
      }
      phases[i] = Math.random() * Math.PI * 2;
    }

    return { positions, scales, phases, count };
  }, [dustCount]);

  const dustMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uPixelRatio: { value: pixelRatio },
          uAmp: { value: 0 },
          uEnergy: { value: 0 }
        },
        vertexShader: fineParticlesVertexShader,
        fragmentShader: fineParticlesFragmentShader,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
    [pixelRatio]
  );

  // Sync pixel ratio uniform cleanly if renderer DPR changes
  useEffect(() => {
    dustMaterial.uniforms.uPixelRatio.value = pixelRatio;
  }, [dustMaterial, pixelRatio]);

  // Soft shader-faded gossamer orbital arcs (zero stiff CGI wire rings)
  const ringPrimaryMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOpacity: { value: 0.24 },
          uPhaseOffset: { value: 0.0 }
        },
        vertexShader: gossamerRingVertexShader,
        fragmentShader: gossamerRingFragmentShader,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
    []
  );

  const ringSecondaryMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOpacity: { value: 0.14 },
          uPhaseOffset: { value: Math.PI * 0.65 }
        },
        vertexShader: gossamerRingVertexShader,
        fragmentShader: gossamerRingFragmentShader,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
    []
  );

  // Explicit shader material disposal on unmount
  useEffect(() => {
    return () => {
      planetMaterial.dispose();
      atmoMaterial.dispose();
      dustMaterial.dispose();
      ringPrimaryMaterial.dispose();
      ringSecondaryMaterial.dispose();
    };
  }, [planetMaterial, atmoMaterial, dustMaterial, ringPrimaryMaterial, ringSecondaryMaterial]);

  useFrame((stateObj, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const time = stateObj.clock.elapsedTime;

    // 1. Sample voice input/output audio energy without GC allocations
    let targetAmp = 0;
    let targetBass = 0;
    let targetMid = 0;
    let targetTreble = 0;

    if (state === 'SPEAKING' && outputAnalyser) {
      try {
        if (timeDataBuffer.current.length !== outputAnalyser.fftSize) {
          timeDataBuffer.current = new Uint8Array(outputAnalyser.fftSize);
        }
        outputAnalyser.getByteTimeDomainData(timeDataBuffer.current);

        let sumSquares = 0;
        const tLen = timeDataBuffer.current.length;
        for (let i = 0; i < tLen; i++) {
          const norm = (timeDataBuffer.current[i] - 128) / 128.0;
          sumSquares += norm * norm;
        }
        const rms = Math.sqrt(sumSquares / tLen);

        if (freqDataBuffer.current.length !== outputAnalyser.frequencyBinCount) {
          freqDataBuffer.current = new Uint8Array(outputAnalyser.frequencyBinCount);
        }
        outputAnalyser.getByteFrequencyData(freqDataBuffer.current);

        const binCount = freqDataBuffer.current.length;
        let bSum = 0;
        const bEnd = Math.min(8, binCount - 1);
        for (let i = 1; i <= bEnd; i++) bSum += freqDataBuffer.current[i];
        targetBass = bSum / (Math.max(bEnd, 1) * 255.0);

        let mSum = 0;
        const mEnd = Math.min(44, binCount - 1);
        for (let i = 9; i <= mEnd; i++) mSum += freqDataBuffer.current[i];
        targetMid = mSum / (Math.max(mEnd - 9 + 1, 1) * 255.0);

        let tSum = 0;
        const tEnd = Math.min(120, binCount - 1);
        for (let i = 45; i <= tEnd; i++) tSum += freqDataBuffer.current[i];
        targetTreble = tSum / (Math.max(tEnd - 45 + 1, 1) * 255.0);

        targetAmp = Math.min(1.0, rms * 3.4 + targetMid * 0.75);
        if (targetAmp < 0.015) targetAmp = 0.04;
      } catch {
        targetAmp = 0.16;
      }
    } else if (state === 'LISTENING' && analyser) {
      try {
        if (freqDataBuffer.current.length !== analyser.frequencyBinCount) {
          freqDataBuffer.current = new Uint8Array(analyser.frequencyBinCount);
        }
        analyser.getByteFrequencyData(freqDataBuffer.current);
        let sum = 0;
        const end = Math.min(36, freqDataBuffer.current.length);
        for (let i = 2; i < end; i++) sum += freqDataBuffer.current[i];
        const micLevel = sum / (Math.max(end - 2, 1) * 255.0);
        targetAmp = Math.min(1.0, micLevel * 1.45);
        targetMid = targetAmp * 0.7;
      } catch {
        targetAmp = 0;
      }
    } else if (state === 'THINKING') {
      // Smooth internal contemplative wave cadence
      targetAmp = 0.22 + 0.1 * Math.sin(time * 2.2);
      targetMid = 0.35 + 0.12 * Math.cos(time * 1.8);
      targetTreble = 0.25;
    } else if (state === 'CONNECTING' || state === 'INTERRUPTED') {
      targetAmp = 0.18 + 0.08 * Math.sin(time * 3.0);
    }

    // 2. Smooth exponential damping for silky liquid motion
    ampRef.current = THREE.MathUtils.damp(ampRef.current, targetAmp, 8.5, dt);
    bassRef.current = THREE.MathUtils.damp(bassRef.current, targetBass, 7.5, dt);
    midRef.current = THREE.MathUtils.damp(midRef.current, targetMid, 9.0, dt);
    trebleRef.current = THREE.MathUtils.damp(trebleRef.current, targetTreble, 10.0, dt);

    const w = weightsRef.current;
    w.idle = THREE.MathUtils.damp(w.idle, state === 'IDLE' || state === 'DISCONNECTED' ? 1 : 0, 4.2, dt);
    w.listen = THREE.MathUtils.damp(w.listen, state === 'LISTENING' ? 1 : 0, 4.8, dt);
    w.think = THREE.MathUtils.damp(w.think, state === 'THINKING' ? 1 : 0, 3.8, dt);
    w.speak = THREE.MathUtils.damp(w.speak, state === 'SPEAKING' ? 1 : 0, 5.2, dt);
    w.pulse = THREE.MathUtils.damp(w.pulse, state === 'CONNECTING' || state === 'INTERRUPTED' ? 1 : 0, 4.5, dt);
    w.error = THREE.MathUtils.damp(w.error, state === 'ERROR' ? 1 : 0, 4.0, dt);

    const amp = ampRef.current;
    const bass = bassRef.current;
    const mid = midRef.current;
    const treble = trebleRef.current;

    // Gentle planetary breathing scale
    const targetScale =
      1.0 +
      w.speak * (0.02 + bass * 0.14 + amp * 0.05) +
      w.listen * (0.015 + amp * 0.06) +
      w.think * (0.025 + Math.sin(time * 1.9) * 0.025) +
      w.pulse * (Math.sin(time * 2.6) * 0.022);
    scaleRef.current = THREE.MathUtils.damp(scaleRef.current, targetScale, 7.0, dt);
    const s = scaleRef.current;

    // 3. Update primary white morphing planet
    const pU = planetMaterial.uniforms;
    pU.uTime.value = time;
    pU.uIdleW.value = w.idle;
    pU.uListenW.value = w.listen;
    pU.uThinkW.value = w.think;
    pU.uSpeakW.value = w.speak;
    pU.uPulseW.value = w.pulse;
    pU.uErrorW.value = w.error;
    pU.uAmp.value = amp;
    pU.uBass.value = bass;
    pU.uMid.value = mid;
    pU.uTreble.value = treble;

    if (planetRef.current) {
      planetRef.current.scale.set(s, s, s);
      // Graceful axial rotation like a real floating planet
      const motionMult = reducedMotion ? 0.2 : 1.0;
      const spinSpeed = (0.055 + w.think * 0.16 + w.speak * 0.06) * motionMult;
      planetRef.current.rotation.y += dt * spinSpeed;
      planetRef.current.rotation.x = Math.sin(time * 0.25) * (reducedMotion ? 0.015 : 0.06);
    }

    // 4. Update atmospheric halo
    const aU = atmoMaterial.uniforms;
    aU.uTime.value = time;
    aU.uAmp.value = amp;
    aU.uListenW.value = w.listen;
    aU.uThinkW.value = w.think;
    aU.uSpeakW.value = w.speak;

    if (atmoRef.current) {
      const atmoScale = s * (1.2 + amp * 0.08);
      atmoRef.current.scale.set(atmoScale, atmoScale, atmoScale);
    }

    // 5. Update ultra-fine orbital dust belt
    const dU = dustMaterial.uniforms;
    dU.uTime.value = time;
    dU.uAmp.value = amp;
    dU.uEnergy.value = w.speak + w.listen * 0.6 + w.think * 0.7;

    if (dustRef.current) {
      dustRef.current.rotation.y = time * (0.03 + w.think * 0.045);
      dustRef.current.rotation.x = 0.22 + Math.sin(time * 0.18) * 0.04;
      const dScale = 1.0 + bass * 0.06 + w.listen * (amp * 0.03);
      dustRef.current.scale.set(dScale, dScale, dScale);
    }

    // 6. Update whisper-thin shader-faded gossamer orbital arcs
    ringPrimaryMaterial.uniforms.uTime.value = time;
    ringPrimaryMaterial.uniforms.uOpacity.value = 0.22 + amp * 0.16 + w.think * 0.08 + w.listen * 0.06;
    if (ringPrimaryRef.current) {
      ringPrimaryRef.current.rotation.z = time * (0.025 + w.think * 0.08);
      ringPrimaryRef.current.rotation.x = Math.PI * 0.42 + Math.sin(time * 0.28) * 0.06;
      const rScale = 1.0 + bass * 0.08 + w.listen * amp * 0.05;
      ringPrimaryRef.current.scale.set(rScale, rScale, rScale);
    }

    ringSecondaryMaterial.uniforms.uTime.value = time * 0.85;
    ringSecondaryMaterial.uniforms.uOpacity.value = 0.13 + amp * 0.1 + w.listen * 0.06 + w.speak * 0.04;
    if (ringSecondaryRef.current) {
      ringSecondaryRef.current.rotation.z = -time * (0.018 + w.think * 0.05);
      ringSecondaryRef.current.rotation.x = Math.PI * 0.38 + Math.cos(time * 0.22) * 0.08;
      ringSecondaryRef.current.rotation.y = 0.28;
      const r2Scale = 1.0 + mid * 0.07 + w.speak * 0.04;
      ringSecondaryRef.current.scale.set(r2Scale, r2Scale, r2Scale);
    }
  });

  return (
    <group
      ref={groupRef}
      scale={PLANET_GROUP_SCALE}
      onClick={(e) => {
        if (e.delta <= 5) {
          e.stopPropagation();
          toggleConnection();
        }
      }}
    >
      {/* Primary luminous white morphing planet */}
      <mesh ref={planetRef} material={planetMaterial}>
        <sphereGeometry args={[1.08, sphereSegments, sphereSegments]} />
      </mesh>

      {/* Soft pure-white atmospheric corona */}
      <mesh ref={atmoRef} material={atmoMaterial}>
        <sphereGeometry args={[1.1, atmoSegments, atmoSegments]} />
      </mesh>

      {/* Delicate shader-faded gossamer orbital arcs */}
      <mesh ref={ringPrimaryRef} material={ringPrimaryMaterial}>
        <torusGeometry args={[1.68, 0.0032, 12, 192]} />
      </mesh>

      <mesh ref={ringSecondaryRef} material={ringSecondaryMaterial}>
        <torusGeometry args={[2.08, 0.0022, 12, 192]} />
      </mesh>

      {/* Fine high-quality white orbital micro-dust */}
      <points ref={dustRef} material={dustMaterial}>
        <bufferGeometry key={dustData.count}>
          <bufferAttribute
            attach="attributes-position"
            args={[dustData.positions, 3]}
          />
          <bufferAttribute
            attach="attributes-aScale"
            args={[dustData.scales, 1]}
          />
          <bufferAttribute
            attach="attributes-aPhase"
            args={[dustData.phases, 1]}
          />
        </bufferGeometry>
      </points>
    </group>
  );
});
