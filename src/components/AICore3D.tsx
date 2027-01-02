import React, { useRef, useMemo, useState, useEffect, Component } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import * as THREE from 'three';
import { AICore } from './AICore';
import { MinimalCinematicHUD } from './hud/MinimalCinematicHUD';
import { AssistantState, ReminderItem } from '../types';
import { HudMessage } from '../hooks/useVoiceAssistant';
import { getAdaptiveRenderProfile, computeResponsivePlanetLayout } from '../utils/deviceTier';

function checkWebGLAvailable(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return false;
    try {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {}
    return true;
  } catch {
    return false;
  }
}

class WebGLCanvasBoundary extends Component<
  { children: React.ReactNode; onError: () => void },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err: unknown) {
    console.warn('[AICore3D] WebGL Canvas fallback activated:', err);
    this.props.onError();
  }
  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

class PostProcessBoundary extends Component<{ children: React.ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch() {
    // Skip Bloom gracefully if GPU/WebGL2 does not support HalfFloat render targets
  }
  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

interface AICore3DProps {
  state: AssistantState;
  analyser: AnalyserNode | null;
  outputAnalyser: AnalyserNode | null;
  toggleConnection: () => void;
  hudMessages: HudMessage[];
  systemLogs: string[];
  pipelineStage: number;
  isConnected: boolean;
  isMicActive?: boolean;
  micWarning?: string | null;
  liveTranscript?: string;
  isTranscriptFinal?: boolean;
  requestMicAccess?: () => Promise<boolean>;
  sendTextPrompt?: (text: string) => void;
  showHud?: boolean;
  onOpenMenu?: () => void;
  dueReminder?: ReminderItem | null;
  onDismissDueReminder?: () => void;
  onOpenReminders?: () => void;
  isActive?: boolean;
}

const starVertexShader = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute float aPhase;

uniform float uTime;
uniform float uPixelRatio;

varying float vAlpha;

void main() {
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  float dist = max(-mvPosition.z, 1.0);

  float twinkle = 0.72 + 0.28 * sin(uTime * (0.45 + aSize * 0.55) + aPhase);
  vAlpha = aAlpha * twinkle;

  float size = aSize * uPixelRatio * (18.0 / dist);
  gl_PointSize = clamp(size, 0.7, 3.2);
  gl_Position = projectionMatrix * mvPosition;
}
`;

const starFragmentShader = /* glsl */ `
varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - vec2(0.5);
  float d = length(uv);
  if (d > 0.5) discard;

  float core = smoothstep(0.5, 0.0, d);
  float intensity = pow(core, 2.2);
  gl_FragColor = vec4(vec3(0.96, 0.97, 1.0), intensity * vAlpha);
}
`;

function DeepSpaceStarfield({
  outputAnalyser,
  state,
  count = 1900
}: {
  outputAnalyser: AnalyserNode | null;
  state: AssistantState;
  count?: number;
}) {
  const { gl } = useThree();
  const pointsRef = useRef<THREE.Points>(null);
  const dataArray = useRef(new Uint8Array(256));
  const pixelRatio = useMemo(() => Math.min(gl.getPixelRatio() || 1, 2), [gl]);

  const starData = useMemo(() => {
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const alphas = new Float32Array(count);
    const phases = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      // Natural deep-space celestial shell with faint clustered galactic band
      const isBand = i < count * 0.3;
      const radius = 12 + Math.pow(Math.random(), 0.9) * 38;
      if (isBand) {
        const bandPhi = Math.PI * 0.5 + (Math.random() - 0.5) * 0.42;
        positions[i3] = radius * Math.sin(bandPhi) * Math.cos(theta);
        positions[i3 + 1] = radius * Math.cos(bandPhi) * 0.85;
        positions[i3 + 2] = radius * Math.sin(bandPhi) * Math.sin(theta);
      } else {
        positions[i3] = radius * Math.sin(phi) * Math.cos(theta);
        positions[i3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
        positions[i3 + 2] = radius * Math.cos(phi);
      }

      // Most stars are tiny fine pinpricks; rare stars slightly brighter
      const rare = Math.random() > 0.965;
      sizes[i] = rare ? 1.5 + Math.random() * 1.15 : 0.45 + Math.pow(Math.random(), 2.2) * 0.95;
      alphas[i] = rare ? 0.82 + Math.random() * 0.18 : 0.18 + Math.pow(Math.random(), 1.6) * 0.52;
      phases[i] = Math.random() * Math.PI * 2;
    }

    return { positions, sizes, alphas, phases };
  }, [count]);

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uPixelRatio: { value: pixelRatio }
        },
        vertexShader: starVertexShader,
        fragmentShader: starFragmentShader,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
    [pixelRatio]
  );

  useEffect(() => {
    material.uniforms.uPixelRatio.value = pixelRatio;
  }, [material, pixelRatio]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  useFrame((stateObj) => {
    const time = stateObj.clock.elapsedTime;
    material.uniforms.uTime.value = time;

    let subtleDrift = 0;
    if (state === 'SPEAKING' && outputAnalyser) {
      try {
        if (dataArray.current.length !== outputAnalyser.frequencyBinCount) {
          dataArray.current = new Uint8Array(outputAnalyser.frequencyBinCount);
        }
        outputAnalyser.getByteFrequencyData(dataArray.current);
        let sum = 0;
        const end = Math.min(60, dataArray.current.length);
        for (let i = 20; i < end; i++) sum += dataArray.current[i];
        subtleDrift = (sum / (Math.max(end - 20, 1) * 255.0)) * 0.015;
      } catch {
        subtleDrift = 0;
      }
    }

    if (pointsRef.current) {
      pointsRef.current.rotation.y = time * 0.0045 + subtleDrift;
      pointsRef.current.rotation.z = 0.24;
    }
  });

  return (
    <points ref={pointsRef} material={material}>
      <bufferGeometry key={count}>
        <bufferAttribute
          attach="attributes-position"
          args={[starData.positions, 3]}
        />
        <bufferAttribute
          attach="attributes-aSize"
          args={[starData.sizes, 1]}
        />
        <bufferAttribute
          attach="attributes-aAlpha"
          args={[starData.alphas, 1]}
        />
        <bufferAttribute
          attach="attributes-aPhase"
          args={[starData.phases, 1]}
        />
      </bufferGeometry>
    </points>
  );
}

function AmbientSpaceDust({
  outputAnalyser,
  state,
  count = 650
}: {
  outputAnalyser: AnalyserNode | null;
  state: AssistantState;
  count?: number;
}) {
  const { gl } = useThree();
  const pointsRef = useRef<THREE.Points>(null);
  const dataArray = useRef(new Uint8Array(256));
  const pixelRatio = useMemo(() => Math.min(gl.getPixelRatio() || 1, 2), [gl]);

  const dustData = useMemo(() => {
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const alphas = new Float32Array(count);
    const phases = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const r = 3.2 + Math.cbrt(Math.random()) * 11.5;

      positions[i3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      positions[i3 + 2] = r * Math.cos(phi);

      sizes[i] = 0.38 + Math.pow(Math.random(), 2.0) * 0.72;
      alphas[i] = 0.14 + Math.random() * 0.34;
      phases[i] = Math.random() * Math.PI * 2;
    }
    return { positions, sizes, alphas, phases };
  }, [count]);

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uPixelRatio: { value: pixelRatio }
        },
        vertexShader: starVertexShader,
        fragmentShader: starFragmentShader,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
    [pixelRatio]
  );

  useEffect(() => {
    material.uniforms.uPixelRatio.value = pixelRatio;
  }, [material, pixelRatio]);

  useEffect(() => {
    return () => {
      material.dispose();
    };
  }, [material]);

  useFrame((stateObj) => {
    const time = stateObj.clock.elapsedTime;
    material.uniforms.uTime.value = time;

    let pulse = 0;
    if (state === 'SPEAKING' && outputAnalyser) {
      try {
        if (dataArray.current.length !== outputAnalyser.frequencyBinCount) {
          dataArray.current = new Uint8Array(outputAnalyser.frequencyBinCount);
        }
        outputAnalyser.getByteFrequencyData(dataArray.current);
        let sum = 0;
        const end = Math.min(40, dataArray.current.length);
        for (let i = 1; i < end; i++) sum += dataArray.current[i];
        pulse = (sum / (Math.max(end - 1, 1) * 255.0)) * 0.08;
      } catch {
        pulse = 0;
      }
    }

    if (pointsRef.current) {
      pointsRef.current.rotation.y = -time * 0.012;
      pointsRef.current.rotation.x = time * 0.005;
      const sc = 1.0 + pulse;
      pointsRef.current.scale.set(sc, sc, sc);
    }
  });

  return (
    <points ref={pointsRef} material={material}>
      <bufferGeometry key={count}>
        <bufferAttribute
          attach="attributes-position"
          args={[dustData.positions, 3]}
        />
        <bufferAttribute
          attach="attributes-aSize"
          args={[dustData.sizes, 1]}
        />
        <bufferAttribute
          attach="attributes-aAlpha"
          args={[dustData.alphas, 1]}
        />
        <bufferAttribute
          attach="attributes-aPhase"
          args={[dustData.phases, 1]}
        />
      </bufferGeometry>
    </points>
  );
}

const _camDir = new THREE.Vector3();

function SmoothCameraRig({ reducedMotion = false }: { reducedMotion?: boolean }) {
  const { camera, size } = useThree();
  const controlsRef = useRef<any>(null);
  const [isInteracting, setIsInteracting] = useState(false);

  const layout = useMemo(
    () => computeResponsivePlanetLayout(size.width, size.height, 42),
    [size.width, size.height]
  );

  // Track whether we should smoothly auto-fit after mount, resize, or rotation
  const shouldAutoFitRef = useRef(true);
  const lastSizeKeyRef = useRef('');
  const hasMountedRef = useRef(false);

  useEffect(() => {
    const key = `${Math.round(size.width / 8)}x${Math.round(size.height / 8)}`;
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      lastSizeKeyRef.current = key;
      // Snap cleanly on initial load so there is no jarring zoom-in jump
      camera.position.set(0, layout.targetY, layout.distance);
      if (controlsRef.current) {
        controlsRef.current.target.set(0, layout.targetY, 0);
        controlsRef.current.update();
      }
      shouldAutoFitRef.current = false;
      return;
    }

    if (lastSizeKeyRef.current !== key) {
      lastSizeKeyRef.current = key;
      shouldAutoFitRef.current = true;
    }
  }, [camera, layout.distance, layout.targetY, size.width, size.height]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const controls = controlsRef.current;

    if (shouldAutoFitRef.current && !isInteracting && controls) {
      _camDir.subVectors(camera.position, controls.target);
      const currentDist = _camDir.length();
      if (currentDist > 0.001) {
        _camDir.divideScalar(currentDist);
      } else {
        _camDir.set(0, 0, 1);
      }

      const nextDist = reducedMotion
        ? layout.distance
        : THREE.MathUtils.damp(currentDist, layout.distance, 6.5, dt);

      const nextY = reducedMotion
        ? layout.targetY
        : THREE.MathUtils.damp(controls.target.y, layout.targetY, 6.5, dt);
      controls.target.set(0, nextY, 0);
      camera.position.copy(controls.target).addScaledVector(_camDir, nextDist);

      if (
        Math.abs(nextDist - layout.distance) < 0.015 &&
        Math.abs(nextY - layout.targetY) < 0.005
      ) {
        shouldAutoFitRef.current = false;
      }
    }

    if (controls) {
      controls.update();
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      enablePan={false}
      enableZoom={true}
      enableRotate={true}
      zoomSpeed={1.2}
      rotateSpeed={0.75}
      minDistance={layout.minDistance}
      maxDistance={layout.maxDistance}
      touches={{
        ONE: THREE.TOUCH.ROTATE,
        TWO: THREE.TOUCH.DOLLY_ROTATE
      }}
      autoRotate={!isInteracting && !reducedMotion}
      autoRotateSpeed={0.22}
      enableDamping={true}
      dampingFactor={0.06}
      onStart={() => {
        setIsInteracting(true);
        // Yield immediately when the user manually zooms or rotates
        shouldAutoFitRef.current = false;
      }}
      onEnd={() => setIsInteracting(false)}
    />
  );
}

export const AICore3D = React.memo(function AICore3D({
  state,
  analyser,
  outputAnalyser,
  toggleConnection,
  hudMessages,
  systemLogs,
  pipelineStage,
  isConnected,
  isMicActive,
  micWarning,
  liveTranscript,
  isTranscriptFinal,
  requestMicAccess,
  sendTextPrompt,
  showHud = true,
  onOpenMenu,
  dueReminder,
  onDismissDueReminder,
  onOpenReminders,
  isActive = true
}: AICore3DProps) {
  const [profile, setProfile] = useState(() => getAdaptiveRenderProfile());
  const [webglAvailable] = useState(() => checkWebGLAvailable());
  const [contextLost, setContextLost] = useState(false);
  const [canvasFailed, setCanvasFailed] = useState(false);
  const [isPageVisible, setIsPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );

  const showFallbackOrb = !webglAvailable || contextLost || canvasFailed;
  const shouldAnimate = isActive && isPageVisible;

  useEffect(() => {
    const onVisibility = () => {
      setIsPageVisible(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    let orientTimer = 0;
    const onResize = () => setProfile(getAdaptiveRenderProfile());
    const onOrientationChange = () => {
      window.clearTimeout(orientTimer);
      orientTimer = window.setTimeout(onResize, 120);
    };
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onOrientationChange, { passive: true });
    window.visualViewport?.addEventListener('resize', onResize, { passive: true });
    return () => {
      window.clearTimeout(orientTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onOrientationChange);
      window.visualViewport?.removeEventListener('resize', onResize);
    };
  }, []);

  const cameraConfig = useMemo(
    () => ({ position: [0, 0, profile.cameraBaseDistance] as [number, number, number], fov: 42 }),
    [profile.cameraBaseDistance]
  );

  const glConfig = useMemo(
    () => ({
      antialias: profile.antialias,
      alpha: false,
      powerPreference: (profile.tier === 'low' ? 'low-power' : 'high-performance') as WebGLPowerPreference
    }),
    [profile.antialias, profile.tier]
  );

  return (
    <div className="fixed inset-0 w-full h-full bg-[#000000] overflow-hidden select-none touch-none">
      {/* Subtle deep-space obsidian vignette */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, rgba(255,255,255,0.03) 0%, rgba(0,0,0,0.92) 60%, #000000 100%)'
        }}
      />

      {/* Full-bleed adaptive 3D WebGL Deep Space Canvas (protected by ErrorBoundary so it never white-screens) */}
      {!showFallbackOrb && (
        <WebGLCanvasBoundary onError={() => setCanvasFailed(true)}>
          <Canvas
            frameloop={shouldAnimate ? 'always' : 'never'}
            camera={cameraConfig}
            dpr={profile.dpr}
            gl={glConfig}
            onCreated={({ gl }) => {
              const canvas = gl.domElement;
              const handleLost = (e: Event) => {
                e.preventDefault();
                setContextLost(true);
              };
              const handleRestored = () => setContextLost(false);
              canvas.addEventListener('webglcontextlost', handleLost, false);
              canvas.addEventListener('webglcontextrestored', handleRestored, false);
            }}
            className="touch-none"
          >
            <color attach="background" args={['#000000']} />
            <fog attach="fog" args={['#000000', 10, 56]} />

            {/* Crisp fine deep-space starfield */}
            <DeepSpaceStarfield
              outputAnalyser={outputAnalyser}
              state={state}
              count={profile.starCount}
            />

            {/* Delicate floating cosmic micro-dust */}
            <AmbientSpaceDust
              outputAnalyser={outputAnalyser}
              state={state}
              count={profile.ambientDustCount}
            />

            {/* Permanent pure-white morphing planet core */}
            <AICore
              state={state}
              analyser={analyser}
              outputAnalyser={outputAnalyser}
              toggleConnection={toggleConnection}
              sphereSegments={profile.sphereSegments}
              atmoSegments={profile.atmoSegments}
              torusSegments={profile.torusSegments}
              dustCount={profile.dustCount}
              reducedMotion={profile.reducedMotion}
            />

            {/* Isolated postprocessing bloom with adaptive MSAA for smooth edges & mobile GPU speed */}
            {profile.enableBloom && (
              <PostProcessBoundary>
                <EffectComposer multisampling={profile.bloomMultisampling}>
                  <Bloom
                    mipmapBlur
                    luminanceThreshold={0.72}
                    luminanceSmoothing={0.9}
                    intensity={0.34}
                  />
                </EffectComposer>
              </PostProcessBoundary>
            )}

            {/* Smooth touch/mouse orbit controls */}
            <SmoothCameraRig reducedMotion={profile.reducedMotion} />
          </Canvas>
        </WebGLCanvasBoundary>
      )}

      {/* Sleek animated pearl fallback orb if WebGL is unavailable or context is lost */}
      {showFallbackOrb && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="relative flex items-center justify-center">
            <div
              className={`absolute w-[clamp(10rem,36vmin,17rem)] h-[clamp(10rem,36vmin,17rem)] rounded-full border border-white/15 transition-all duration-700 ${
                state === 'SPEAKING' || state === 'LISTENING' || state === 'THINKING'
                  ? 'scale-110 opacity-80'
                  : 'scale-100 opacity-40'
              }`}
            />
            <button
              type="button"
              onClick={toggleConnection}
              aria-label="Activate NEC"
              className={`pointer-events-auto relative w-[clamp(7rem,26vmin,12rem)] h-[clamp(7rem,26vmin,12rem)] rounded-full cursor-pointer transition-transform duration-500 ${
                state === 'SPEAKING'
                  ? 'scale-105'
                  : state === 'LISTENING'
                  ? 'scale-[1.03]'
                  : 'scale-100'
              }`}
              style={{
                background:
                  'radial-gradient(circle at 35% 30%, #ffffff 0%, #e4e7ec 42%, #8d939e 75%, #23262d 100%)',
                boxShadow:
                  state === 'SPEAKING' || state === 'LISTENING'
                    ? '0 0 90px rgba(255,255,255,0.34), inset -12px -18px 34px rgba(0,0,0,0.45)'
                    : '0 0 65px rgba(255,255,255,0.2), inset -12px -18px 34px rgba(0,0,0,0.45)'
              }}
            />
          </div>
        </div>
      )}

      {/* Clean Floating Liquid-Glass HUD Overlay */}
      {showHud && (
        <MinimalCinematicHUD
          state={state}
          logs={systemLogs}
          pipelineStage={pipelineStage}
          analyser={analyser}
          outputAnalyser={outputAnalyser}
          isConnected={isConnected}
          isMicActive={isMicActive}
          micWarning={micWarning}
          liveTranscript={liveTranscript}
          isTranscriptFinal={isTranscriptFinal}
          requestMicAccess={requestMicAccess}
          sendTextPrompt={sendTextPrompt}
          hudMessages={hudMessages}
          toggleConnection={toggleConnection}
          onOpenMenu={onOpenMenu}
          dueReminder={dueReminder}
          onDismissDueReminder={onDismissDueReminder}
          onOpenReminders={onOpenReminders}
        />
      )}
    </div>
  );
});
