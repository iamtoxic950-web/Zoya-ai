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

// Ultra-smooth low-frequency harmonic liquid-cushion motion (little bouncy & plump, keeping silhouette crystal-clear & round)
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
  // 1. Calm subtle breath (Idle / Standby)
  float idleWave = sin(dir.y * 1.65 + t * 0.75) * 0.005
                 + cos(dir.x * 1.45 - t * 0.55) * 0.003
                 + snoise(dir * 0.8 + vec3(0.0, t * 0.14, 0.0)) * 0.004;

  // 2. Listening: gentle responsive ripple
  float listenWave = (sin(dir.y * 2.1 - t * 2.3) * 0.55 + snoise(dir * 0.88 + vec3(0.0, t * 0.4, 0.0)) * 0.45)
                   * (0.009 + amp * 0.022);

  // 3. Thinking: slow sculpted orb motion
  float thinkWave = (sin(dir.x * 1.7 + t * 1.25) * cos(dir.y * 1.6 - t * 1.0) * 0.55
                  + snoise(dir * 0.85 + vec3(sin(t * 0.45) * 0.55, cos(t * 0.35) * 0.55, t * 0.25)) * 0.45)
                  * 0.022;

  // 4. Speaking: sleek, subtle JARVIS-like harmonic ripple (tightly clamped so silhouette stays crisp & round)
  float speakPrimary = snoise(dir * 0.88 + vec3(0.0, t * 1.35, -t * 0.85)) * (0.009 + bass * 0.024 + amp * 0.018);
  float speakSecondary = sin(dir.y * 2.35 - t * 3.8) * (0.004 + mid * 0.012 + amp * 0.007)
                       + cos(dir.x * 1.9 + dir.z * 1.85 + t * 3.1) * (0.003 + treble * 0.008);
  float speakTotal = clamp(speakPrimary + speakSecondary, -0.042, 0.042);

  // 5. Connecting / Interrupted: smooth breathing transition
  float pulseWave = sin(dir.y * 1.9 - t * 2.2) * 0.014 + snoise(dir * 0.85 + t * 0.45) * 0.008;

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
varying vec3 vGeoWorldNormal;
varying float vDisp;

void main() {
  vec3 dir = normalize(position);
  float radius = length(position);

  float disp = getDisplacement(
    dir, uTime, uIdleW, uListenW, uThinkW, uSpeakW, uPulseW,
    uAmp, uBass, uMid, uTreble
  );

  // Lightweight singularity-free 3-sample tangent finite difference for silky smooth normals
  float eps = 0.035;
  vec3 refAxis = abs(dir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(refAxis, dir));
  vec3 bitangent = normalize(cross(dir, tangent));

  float dT = getDisplacement(normalize(dir + tangent * eps), uTime, uIdleW, uListenW, uThinkW, uSpeakW, uPulseW, uAmp, uBass, uMid, uTreble) - disp;
  float dB = getDisplacement(normalize(dir + bitangent * eps), uTime, uIdleW, uListenW, uThinkW, uSpeakW, uPulseW, uAmp, uBass, uMid, uTreble) - disp;

  vec3 tangentGrad = (tangent * (dT / eps) + bitangent * (dB / eps));
  vec3 displacedNormal = normalize(dir - (tangentGrad / max(radius + disp, 0.1)) * 0.72);

  vec3 posC = dir * (radius + disp);

  vObjPos = dir;
  vDisp = disp;

  vec4 worldPosition = modelMatrix * vec4(posC, 1.0);
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * displacedNormal);
  // Pure sphere normal guarantees razor-sharp, hole-free optical edge AA
  vGeoWorldNormal = normalize(mat3(modelMatrix) * dir);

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
varying vec3 vGeoWorldNormal;
varying float vDisp;

void main() {
  // Crystal-clear frosted liquid-pearl / ChatGPT-Gemini glass orb shading
  vec3 N = normalize(vWorldNormal);
  vec3 GN = normalize(vGeoWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);

  float flowT = uTime * 0.16;
  float rotA = uTime * 0.035;
  float ca = cos(rotA);
  float sa = sin(rotA);
  vec3 texDir = vec3(
    vObjPos.x * ca - vObjPos.z * sa,
    vObjPos.y,
    vObjPos.x * sa + vObjPos.z * ca
  );

  // Silky domain-warped internal currents (evaluated per-pixel for razor 4K clarity)
  vec3 warp = vec3(
    snoise(texDir * 1.1 + vec3(flowT, 0.0, -flowT * 0.65)),
    snoise(texDir * 1.1 + vec3(0.0, -flowT * 0.75, flowT * 0.85)),
    snoise(texDir * 1.1 + vec3(-flowT * 0.55, flowT * 0.5, 0.0))
  );
  float silk1 = fbm(texDir * 1.25 + warp * 0.62 + vec3(0.0, flowT * 0.25, 0.0));
  float silk2 = snoise(texDir * 2.0 - warp * 0.42 - vec3(flowT * 0.18, 0.0, 0.0));
  float internalFlow = smoothstep(-0.6, 0.68, silk1 * 0.68 + silk2 * 0.32);

  // Luminous sculpted pearl palette (rich depth + velvety bright whites, zero muddy foil creases)
  vec3 deepPlatinum = vec3(0.42, 0.45, 0.50);
  vec3 midPearl     = vec3(0.84, 0.86, 0.90);
  vec3 pureWhite    = vec3(0.99, 0.995, 1.0);
  vec3 albedo = mix(deepPlatinum, midPearl, smoothstep(0.0, 0.56, internalFlow));
  albedo = mix(albedo, pureWhite, smoothstep(0.48, 0.96, internalFlow));

  // Soft studio key light + gentle cool subsurface fill
  vec3 keyLight = normalize(vec3(0.55, 0.56, 0.62));
  float ndl = dot(N, keyLight);
  float wrapDiffuse = smoothstep(0.0, 1.0, clamp((ndl + 0.58) / 1.58, 0.0, 1.0));
  float sss = pow(clamp(dot(-V, keyLight) * 0.5 + 0.5, 0.0, 1.0), 2.2) * 0.12;

  // Opposite hemisphere studio softbox bounce
  vec3 bounceLight = normalize(vec3(-0.7, -0.42, 0.58));
  float bounce = pow(max(dot(N, bounceLight), 0.0), 1.8) * 0.24;

  // Glassy clearcoat specular highlights for crisp luxury polish
  vec3 H = normalize(keyLight + V);
  float specBroad = pow(max(dot(N, H), 0.0), 16.0) * (0.18 + 0.12 * (uSpeakW + uListenW + uThinkW));
  float specCrisp = pow(max(dot(N, H), 0.0), 84.0) * (0.34 + 0.18 * (uSpeakW + uListenW + uThinkW));

  // Optical Fresnel rim driven by smooth geometric normal for a crystal-clear round border
  float ndv = clamp(max(dot(GN, V), 0.0), 0.0, 1.0);
  float innerRim = pow(1.0 - ndv, 2.0);
  float crispLimb = pow(1.0 - ndv, 4.4);
  float razorEdge = pow(1.0 - ndv, 9.5);

  float crestGlow = smoothstep(0.008, 0.052, vDisp) * (0.12 + uAmp * 0.18);

  vec3 litSurface = albedo * (0.18 + wrapDiffuse * 0.68 + sss + bounce);
  litSurface += vec3(0.98, 0.99, 1.0) * specBroad;
  litSurface += vec3(1.0) * specCrisp;
  litSurface += vec3(0.93, 0.955, 1.0) * innerRim * (0.24 + uListenW * 0.12 + uThinkW * 0.1);
  litSurface += vec3(1.0) * crispLimb * (0.58 + uAmp * 0.28 + uSpeakW * 0.12);
  litSurface += vec3(1.0) * razorEdge * 0.42;
  litSurface += vec3(1.0) * crestGlow;

  float microPulse = 1.0 - uErrorW * (0.14 + 0.07 * sin(uTime * 4.2));
  litSurface *= microPulse;

  // Velvety ACES-like highlight rolloff
  litSurface = (litSurface * (1.0 + litSurface * 0.12)) / (1.0 + litSurface * 0.28);
  litSurface = clamp(litSurface, 0.0, 1.0);

  // Sub-pixel optical silhouette anti-aliasing on pristine sphere normal -> crystal-clear rounded edge
  float edgeAA = smoothstep(0.0, 0.048, ndv);
  gl_FragColor = vec4(litSurface, edgeAA);
}
`;

// Perfectly circular, zero-noise thin outer atmospheric halo hugging the planet cleanly
const atmosphereVertexShader = /* glsl */ `
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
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
  // Smooth tight radial glow fading cleanly to 0.0 well before the sphere edge (zero dark/grey bubble contour)
  float ndv = clamp(dot(-N, V), 0.0, 1.0);
  float glow = pow(smoothstep(0.0, 0.54, ndv), 3.4);

  vec3 keyLight = normalize(vec3(0.55, 0.56, 0.62));
  float sunBias = 0.72 + 0.28 * max(dot(N, keyLight), 0.0);

  float alpha = glow * (0.34 + uAmp * 0.16 + uSpeakW * 0.08 + uListenW * 0.06 + uThinkW * 0.05) * sunBias;
  gl_FragColor = vec4(vec3(0.96, 0.98, 1.0), clamp(alpha, 0.0, 0.46));
}
`;

// Fluffy, bouncy, whisper-thin soap-bubble outer layer hugging right around the planet
const outerShellVertexShader = /* glsl */ `
${sharedNoiseGLSL}

uniform float uTime;
uniform float uAmp;
uniform float uBass;
uniform float uMid;
uniform float uSpeakW;
uniform float uListenW;
uniform float uThinkW;
uniform float uBounce;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying float vBubbleWave;

float getBubbleDisp(vec3 dir) {
  float energy = 0.08 + uAmp * 0.62 + uBass * 0.42 + uSpeakW * 0.12 + uListenW * 0.12 + uThinkW * 0.10;
  float lobeA = sin(dir.y * 2.1 - uTime * 2.4) * cos(dir.x * 1.8 + uTime * 1.7);
  float lobeB = snoise(dir * 0.86 + vec3(uTime * 0.42, -uTime * 0.55, uTime * 0.34));
  float lobeC = sin(dir.z * 2.35 + uTime * 3.0) * (0.20 + uMid * 0.45);
  float springFlex = uBounce * (0.65 + 0.35 * sin(dir.y * 2.2 + uTime * 2.8));
  float wave = (lobeA * 0.45 + lobeB * 0.40 + lobeC * 0.18) * (0.010 + energy * 0.032) + springFlex * 0.022;
  return clamp(wave, -0.046, 0.052);
}

void main() {
  vec3 dir = normalize(position);
  float baseRadius = length(position);
  float disp = getBubbleDisp(dir);

  float eps = 0.04;
  vec3 refAxis = abs(dir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(refAxis, dir));
  vec3 bitangent = normalize(cross(dir, tangent));

  float dT = getBubbleDisp(normalize(dir + tangent * eps)) - disp;
  float dB = getBubbleDisp(normalize(dir + bitangent * eps)) - disp;
  vec3 tangentGrad = tangent * (dT / eps) + bitangent * (dB / eps);
  vec3 bentNormal = normalize(dir - (tangentGrad / max(baseRadius + disp, 0.1)) * 0.78);

  vec3 posC = dir * (baseRadius + disp);
  vec4 worldPosition = modelMatrix * vec4(posC, 1.0);
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * bentNormal);
  vBubbleWave = disp;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const outerShellFragmentShader = /* glsl */ `
uniform float uTime;
uniform float uAmp;
uniform float uSpeakW;
uniform float uListenW;
uniform float uThinkW;
uniform float uBounce;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying float vBubbleWave;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndv = clamp(max(dot(N, V), 0.0), 0.0, 1.0);

  // Sleek thin outer membrane with soft cushiony edge glow (never bulky)
  float thinRim = pow(1.0 - ndv, 6.2);
  float fluffyPillow = pow(1.0 - ndv, 3.2) * (0.14 + uAmp * 0.10);
  float edgeAA = smoothstep(0.0, 0.075, ndv);

  // Clean JARVIS-like luminous shimmer synced to speech
  float swellLift = smoothstep(-0.02, 0.045, vBubbleWave) * (0.08 + uAmp * 0.26 + abs(uBounce) * 0.16);
  float sheen = 0.92 + 0.08 * sin(vWorldPos.y * 2.4 - uTime * 2.2);

  float alpha = (thinRim * 0.82 + fluffyPillow) * edgeAA * (0.36 + uAmp * 0.34 + uSpeakW * 0.10 + uListenW * 0.08 + uThinkW * 0.06 + swellLift) * sheen;
  gl_FragColor = vec4(vec3(0.97, 0.985, 1.0), clamp(alpha, 0.0, 0.72));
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
  torusSegments?: number;
  dustCount?: number;
  reducedMotion?: boolean;
}

export const AICore = React.memo(function AICore({
  state,
  analyser,
  outputAnalyser,
  toggleConnection,
  sphereSegments = 112,
  atmoSegments = 80,
  torusSegments = 160,
  dustCount = 820,
  reducedMotion = false
}: AICoreProps) {
  const { gl } = useThree();
  const groupRef = useRef<THREE.Group>(null);
  const planetRef = useRef<THREE.Mesh>(null);
  const atmoRef = useRef<THREE.Mesh>(null);
  const outerShellRef = useRef<THREE.Mesh>(null);
  const dustRef = useRef<THREE.Points>(null);
  const ringPrimaryRef = useRef<THREE.Mesh>(null);
  const ringSecondaryRef = useRef<THREE.Mesh>(null);

  // Audio smoothing & elastic spring bounce refs (zero per-frame allocations)
  const ampRef = useRef(0);
  const bassRef = useRef(0);
  const midRef = useRef(0);
  const trebleRef = useRef(0);
  const scaleRef = useRef(1);
  const planetBounceRef = useRef(0);
  const planetBounceVelRef = useRef(0);
  const shellScaleRef = useRef(1);
  const shellScaleVelRef = useRef(0);
  const shellBounceRef = useRef(0);
  const shellBounceVelRef = useRef(0);
  const speakSilentTimeRef = useRef(0);
  const hasRealOutputAudioRef = useRef(false);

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

  const pixelRatio = useMemo(() => Math.min(gl.getPixelRatio() || 1, 2.25), [gl]);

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
        transparent: true,
        depthWrite: true,
        toneMapped: false
      }),
    []
  );

  // Tight pure-white atmospheric corona (perfect circle, zero noisy wobble)
  const atmoMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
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

  // Fluffy, bouncy, whisper-thin soap-bubble outer layer hugging right around the planet
  const outerShellMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uAmp: { value: 0 },
          uBass: { value: 0 },
          uMid: { value: 0 },
          uListenW: { value: 0 },
          uThinkW: { value: 0 },
          uSpeakW: { value: 0 },
          uBounce: { value: 0 }
        },
        vertexShader: outerShellVertexShader,
        fragmentShader: outerShellFragmentShader,
        transparent: true,
        side: THREE.FrontSide,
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
      outerShellMaterial.dispose();
      dustMaterial.dispose();
      ringPrimaryMaterial.dispose();
      ringSecondaryMaterial.dispose();
    };
  }, [planetMaterial, atmoMaterial, outerShellMaterial, dustMaterial, ringPrimaryMaterial, ringSecondaryMaterial]);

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
        targetBass = Math.min(1.0, (bSum / (Math.max(bEnd, 1) * 255.0)) * 2.1);

        let mSum = 0;
        const mEnd = Math.min(44, binCount - 1);
        for (let i = 9; i <= mEnd; i++) mSum += freqDataBuffer.current[i];
        targetMid = Math.min(1.0, (mSum / (Math.max(mEnd - 9 + 1, 1) * 255.0)) * 2.3);

        let tSum = 0;
        const tEnd = Math.min(120, binCount - 1);
        for (let i = 45; i <= tEnd; i++) tSum += freqDataBuffer.current[i];
        targetTreble = Math.min(1.0, (tSum / (Math.max(tEnd - 45 + 1, 1) * 255.0)) * 2.4);

        const liveSpeechSignal = Math.min(1.0, rms * 5.6 + targetMid * 0.65);
        if (rms > 0.008 || targetBass > 0.05) {
          hasRealOutputAudioRef.current = true;
          speakSilentTimeRef.current = 0;
          targetAmp = liveSpeechSignal;
        } else if (!hasRealOutputAudioRef.current) {
          // If Web Speech API fallback is speaking (bypasses AudioContext), animate natural vocal syllable cadence
          speakSilentTimeRef.current += dt;
          if (speakSilentTimeRef.current > 0.18) {
            const syllable = Math.max(
              0,
              Math.sin(time * 7.2) * 0.55 + Math.sin(time * 11.4 + 1.1) * 0.35 + Math.cos(time * 3.8) * 0.25
            );
            targetAmp = 0.2 + syllable * 0.65;
            targetBass = 0.18 + syllable * 0.62;
            targetMid = 0.2 + syllable * 0.55;
            targetTreble = 0.12 + syllable * 0.38;
          }
        } else {
          // Authentic pause between spoken words -> let orb relax naturally
          targetAmp = liveSpeechSignal;
        }
      } catch {
        targetAmp = 0.35;
      }
    } else if (state === 'SPEAKING') {
      // Fallback vocal syllable wave when no outputAnalyser is attached
      const syllable = Math.max(
        0,
        Math.sin(time * 7.2) * 0.55 + Math.sin(time * 11.4 + 1.1) * 0.35 + Math.cos(time * 3.8) * 0.25
      );
      targetAmp = 0.22 + syllable * 0.65;
      targetBass = 0.2 + syllable * 0.6;
      targetMid = 0.2 + syllable * 0.5;
    } else {
      hasRealOutputAudioRef.current = false;
      speakSilentTimeRef.current = 0;
      if (state === 'LISTENING' && analyser) {
        try {
          if (freqDataBuffer.current.length !== analyser.frequencyBinCount) {
            freqDataBuffer.current = new Uint8Array(analyser.frequencyBinCount);
          }
          analyser.getByteFrequencyData(freqDataBuffer.current);
          let sum = 0;
          const end = Math.min(36, freqDataBuffer.current.length);
          for (let i = 2; i < end; i++) sum += freqDataBuffer.current[i];
          const micLevel = sum / (Math.max(end - 2, 1) * 255.0);
          targetAmp = Math.min(1.0, micLevel * 2.2);
          targetBass = targetAmp * 0.75;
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
    }

    // 2. Snappy attack on vocal syllables + smooth organic decay between words
    const ampLambda = targetAmp > ampRef.current ? 24.0 : 10.5;
    const bassLambda = targetBass > bassRef.current ? 22.0 : 9.5;
    ampRef.current = THREE.MathUtils.damp(ampRef.current, targetAmp, ampLambda, dt);
    bassRef.current = THREE.MathUtils.damp(bassRef.current, targetBass, bassLambda, dt);
    midRef.current = THREE.MathUtils.damp(midRef.current, targetMid, 16.0, dt);
    trebleRef.current = THREE.MathUtils.damp(trebleRef.current, targetTreble, 16.0, dt);

    const w = weightsRef.current;
    w.idle = THREE.MathUtils.damp(w.idle, state === 'IDLE' || state === 'DISCONNECTED' ? 1 : 0, 4.5, dt);
    w.listen = THREE.MathUtils.damp(w.listen, state === 'LISTENING' ? 1 : 0, 6.0, dt);
    w.think = THREE.MathUtils.damp(w.think, state === 'THINKING' ? 1 : 0, 4.2, dt);
    w.speak = THREE.MathUtils.damp(w.speak, state === 'SPEAKING' ? 1 : 0, 12.0, dt);
    w.pulse = THREE.MathUtils.damp(w.pulse, state === 'CONNECTING' || state === 'INTERRUPTED' ? 1 : 0, 5.0, dt);
    w.error = THREE.MathUtils.damp(w.error, state === 'ERROR' ? 1 : 0, 4.5, dt);

    const amp = ampRef.current;
    const bass = bassRef.current;
    const mid = midRef.current;
    const treble = trebleRef.current;

    const motionMult = reducedMotion ? 0.2 : 1.0;

    // Tight, refined JARVIS-style vocal bounce (~4-7% pulse — crisp, spherical, never bloated)
    const targetScale =
      1.0 +
      w.speak * (0.008 + bass * 0.036 + amp * 0.026) +
      w.listen * (0.006 + amp * 0.022) +
      w.think * (0.008 + Math.sin(time * 2.0) * 0.010) +
      w.idle * (Math.sin(time * 1.35) * 0.005) +
      w.pulse * (Math.sin(time * 2.4) * 0.012);

    // Crisp damped spring for subtle JARVIS-like responsiveness without excessive stretch
    const pForce = (targetScale - scaleRef.current) * 140.0 - planetBounceVelRef.current * 14.0;
    planetBounceVelRef.current += pForce * dt;
    scaleRef.current += planetBounceVelRef.current * dt;
    const s = scaleRef.current;

    const targetSquash =
      ((targetScale - 1.0) * 0.16 + (amp - 0.15) * 0.012 * w.speak + Math.sin(time * 2.0) * (0.003 + amp * 0.006)) *
      motionMult;
    planetBounceRef.current = THREE.MathUtils.damp(planetBounceRef.current, targetSquash, 14.0, dt);

    // Thin outer bubble layer: slightly bouncier than inner orb, hugging tightly (~6-8% max expansion)
    const targetShellScale =
      1.0 +
      w.speak * (0.014 + bass * 0.052 + amp * 0.038) +
      w.listen * (0.010 + amp * 0.032) +
      w.think * (0.012 + Math.sin(time * 2.0 - 0.3) * 0.014) +
      w.idle * (Math.sin(time * 1.35 - 0.25) * 0.008) +
      w.pulse * (Math.sin(time * 2.4 - 0.25) * 0.016);

    const sForce = (targetShellScale - shellScaleRef.current) * 115.0 - shellScaleVelRef.current * 10.2;
    shellScaleVelRef.current += sForce * dt;
    shellScaleRef.current += shellScaleVelRef.current * dt;
    const shellS = shellScaleRef.current;

    const targetBubbleWobble =
      ((targetShellScale - 1.0) * 1.4 + Math.sin(time * 2.4) * (0.015 + amp * 0.045)) * motionMult;
    const bForce = (targetBubbleWobble - shellBounceRef.current) * 105.0 - shellBounceVelRef.current * 9.0;
    shellBounceVelRef.current += bForce * dt;
    shellBounceRef.current += shellBounceVelRef.current * dt;

    if (groupRef.current) {
      // Subtle weightless float
      groupRef.current.position.y =
        (Math.sin(time * 1.4) * 0.012 + (s - 1.0) * 0.12) * motionMult;
    }

    // 3. Update primary white morphing planet (sleek round silhouette + tight voice bounce)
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
      const pStretchY = s * (1.0 + planetBounceRef.current);
      const pStretchXZ = s * (1.0 - planetBounceRef.current * 0.4);
      planetRef.current.scale.set(pStretchXZ, pStretchY, pStretchXZ);
      // Graceful axial rotation like a real floating planet
      const spinSpeed = (0.055 + w.think * 0.14 + w.speak * (0.05 + amp * 0.06)) * motionMult;
      planetRef.current.rotation.y += dt * spinSpeed;
      planetRef.current.rotation.x = Math.sin(time * 0.25) * (reducedMotion ? 0.015 : 0.045);
    }

    // 4. Update tight circular atmospheric halo + sleek bouncy thin bubble outer layer
    const aU = atmoMaterial.uniforms;
    aU.uAmp.value = amp;
    aU.uListenW.value = w.listen;
    aU.uThinkW.value = w.think;
    aU.uSpeakW.value = w.speak;

    if (atmoRef.current) {
      const atmoScale = shellS * (1.0 + amp * 0.025);
      atmoRef.current.scale.set(atmoScale, atmoScale, atmoScale);
    }

    const oU = outerShellMaterial.uniforms;
    oU.uTime.value = time;
    oU.uAmp.value = amp;
    oU.uBass.value = bass;
    oU.uMid.value = mid;
    oU.uListenW.value = w.listen;
    oU.uThinkW.value = w.think;
    oU.uSpeakW.value = w.speak;
    oU.uBounce.value = shellBounceRef.current;

    if (outerShellRef.current) {
      const wobbleSquash = shellBounceRef.current * 0.08;
      const shY = shellS * (1.0 + wobbleSquash);
      const shXZ = shellS * (1.0 - wobbleSquash * 0.42);
      outerShellRef.current.scale.set(shXZ, shY, shXZ);
      outerShellRef.current.rotation.y -= dt * 0.04 * motionMult;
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
      {/* Primary luminous white crystal-smooth pearl planet */}
      <mesh ref={planetRef} material={planetMaterial} renderOrder={1}>
        <sphereGeometry args={[1.06, sphereSegments, sphereSegments]} />
      </mesh>

      {/* Tight soft circular atmospheric glow (zero detached bubble edge) */}
      <mesh ref={atmoRef} material={atmoMaterial} renderOrder={2}>
        <sphereGeometry args={[1.24, atmoSegments, atmoSegments]} />
      </mesh>

      {/* Whisper-thin sleek concentric glass outer layer ring */}
      <mesh ref={outerShellRef} material={outerShellMaterial} renderOrder={2}>
        <sphereGeometry args={[1.135, atmoSegments, atmoSegments]} />
      </mesh>

      {/* Delicate shader-faded gossamer orbital arcs */}
      <mesh ref={ringPrimaryRef} material={ringPrimaryMaterial} renderOrder={3}>
        <torusGeometry args={[1.68, 0.0032, 12, torusSegments]} />
      </mesh>

      <mesh ref={ringSecondaryRef} material={ringSecondaryMaterial} renderOrder={3}>
        <torusGeometry args={[2.08, 0.0022, 12, torusSegments]} />
      </mesh>

      {/* Fine high-quality white orbital micro-dust */}
      <points ref={dustRef} material={dustMaterial} renderOrder={4}>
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
