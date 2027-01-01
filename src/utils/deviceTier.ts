export type DevicePerformanceTier = 'low' | 'balanced' | 'high';

export interface AdaptiveRenderProfile {
  tier: DevicePerformanceTier;
  isSoftwareGl: boolean;
  dpr: [number, number];
  antialias: boolean;
  sphereSegments: number;
  atmoSegments: number;
  torusSegments: number;
  starCount: number;
  dustCount: number;
  ambientDustCount: number;
  enableBloom: boolean;
  bloomMultisampling: number;
  reducedMotion: boolean;
  cameraBaseDistance: number;
}

function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export interface ResponsivePlanetLayout {
  distance: number;
  minDistance: number;
  maxDistance: number;
  targetY: number;
  aspect: number;
  isPortrait: boolean;
  isCompactHeight: boolean;
}

/** Single source of truth for the NEC planet assembly scale in AICore.tsx */
export const PLANET_GROUP_SCALE = 0.78;
/** Outer visual radius of the planet + delicate orbital rings at scale 1.0 */
const BASE_OUTER_RING_RADIUS = 2.18;
/** Effective hero radius after uniform planet scale */
const HERO_FIT_RADIUS = BASE_OUTER_RING_RADIUS * PLANET_GROUP_SCALE;

/**
 * Computes exact camera distance and subtle optical vertical centering so the
 * planet and its orbital rings sit cleanly inside any viewport — phones
 * (portrait/landscape), foldables, tablets, laptops, and ultrawide desktops.
 */
export function computeResponsivePlanetLayout(
  width: number,
  height: number,
  fovDeg = 42
): ResponsivePlanetLayout {
  const safeW = Math.max(width, 1);
  const safeH = Math.max(height, 1);
  const aspect = safeW / safeH;
  const isPortrait = aspect < 0.9;
  const isCompactHeight = safeH < 520;

  const vFovRad = (fovDeg * Math.PI) / 180;
  const tanHalfV = Math.tan(vFovRad / 2);
  const tanHalfH = tanHalfV * aspect;

  // Keep both orbital rings comfortably inside horizontal bounds on narrow screens,
  // and leave extra vertical breathing room on short landscape phones / tall HUDs.
  const fillH = isPortrait ? 0.88 : aspect < 1.25 ? 0.82 : 0.78;
  const fillV = isCompactHeight ? 0.56 : isPortrait ? 0.6 : 0.62;

  const distForH = HERO_FIT_RADIUS / (fillH * Math.max(tanHalfH, 0.08));
  const distForV = HERO_FIT_RADIUS / (fillV * Math.max(tanHalfV, 0.08));
  const distance = Math.max(distForH, distForV);

  // Subtle upward optical centering so the planet rests visually centered
  // in the free space above the bottom subtitle & NEC signature.
  const visibleWorldHeight = 2 * distance * tanHalfV;
  const verticalBiasRatio = isCompactHeight ? -0.028 : isPortrait ? -0.02 : -0.015;
  const targetY = visibleWorldHeight * verticalBiasRatio;

  return {
    distance,
    minDistance: Math.max(2.2, distance * 0.45),
    maxDistance: Math.max(18, distance * 2.3),
    targetY,
    aspect,
    isPortrait,
    isCompactHeight
  };
}

/**
 * Automatically selects a smooth rendering profile for low-end phones,
 * high-end smartphones, tablets, laptops, browsers, and ultrawide desktops.
 */
export function getAdaptiveRenderProfile(): AdaptiveRenderProfile {
  if (typeof window === 'undefined') {
    return {
      tier: 'balanced',
      isSoftwareGl: false,
      dpr: [1, 1.5],
      antialias: true,
      sphereSegments: 112,
      atmoSegments: 80,
      torusSegments: 160,
      starCount: 1450,
      dustCount: 820,
      ambientDustCount: 440,
      enableBloom: true,
      bloomMultisampling: 0,
      reducedMotion: false,
      cameraBaseDistance: computeResponsivePlanetLayout(1280, 720).distance
    };
  }

  const width = window.visualViewport?.width || window.innerWidth;
  const height = window.visualViewport?.height || window.innerHeight;
  const isTablet = Math.min(width, height) >= 600 && Math.max(width, height) <= 1280;
  const isSmallMobile = width < 640;

  const cores = navigator.hardwareConcurrency || 4;
  const deviceMemory = (navigator as any).deviceMemory || 4;
  const reducedMotion = Boolean(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const isSoftwareGl = detectSoftwareWebGL();

  // Classify hardware tier conservatively so Android phones stay smooth & cool
  let tier: DevicePerformanceTier = 'balanced';
  if (cores <= 4 && deviceMemory <= 3) {
    tier = 'low';
  } else if (isSmallMobile && (cores <= 4 || deviceMemory <= 4)) {
    tier = 'low';
  } else if (!isSmallMobile && cores >= 8 && deviceMemory >= 6 && !reducedMotion) {
    tier = 'high';
  } else if (!isSmallMobile && !isTablet && cores >= 6 && deviceMemory >= 6) {
    tier = 'high';
  }

  const cameraBaseDistance = computeResponsivePlanetLayout(width, height).distance;

  if (isSoftwareGl) {
    return {
      tier,
      isSoftwareGl: true,
      dpr: [1, 1],
      antialias: false,
      sphereSegments: 96,
      atmoSegments: 64,
      torusSegments: 128,
      starCount: 950,
      dustCount: 520,
      ambientDustCount: 280,
      enableBloom: false,
      bloomMultisampling: 0,
      reducedMotion,
      cameraBaseDistance
    };
  }

  if (tier === 'low') {
    return {
      tier,
      isSoftwareGl: false,
      dpr: [1, 1.35],
      antialias: true,
      sphereSegments: 88,
      atmoSegments: 64,
      torusSegments: 128,
      starCount: 950,
      dustCount: 520,
      ambientDustCount: 280,
      enableBloom: !reducedMotion,
      bloomMultisampling: 0,
      reducedMotion,
      cameraBaseDistance
    };
  }

  if (tier === 'high') {
    return {
      tier,
      isSoftwareGl: false,
      dpr: [1, 2],
      antialias: true,
      sphereSegments: 144,
      atmoSegments: 96,
      torusSegments: 224,
      starCount: 1950,
      dustCount: 1150,
      ambientDustCount: 620,
      enableBloom: !reducedMotion,
      bloomMultisampling: 2,
      reducedMotion,
      cameraBaseDistance
    };
  }

  return {
    tier,
    isSoftwareGl: false,
    dpr: [1, 1.65],
    antialias: true,
    sphereSegments: 112,
    atmoSegments: 80,
    torusSegments: 160,
    starCount: 1450,
    dustCount: 820,
    ambientDustCount: 440,
    enableBloom: !reducedMotion,
    bloomMultisampling: 0,
    reducedMotion,
    cameraBaseDistance
  };
}
