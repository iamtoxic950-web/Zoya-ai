export type DevicePerformanceTier = 'low' | 'balanced' | 'high';

export interface AdaptiveRenderProfile {
  tier: DevicePerformanceTier;
  dpr: [number, number];
  antialias: boolean;
  sphereSegments: number;
  atmoSegments: number;
  starCount: number;
  dustCount: number;
  ambientDustCount: number;
  enableBloom: boolean;
  reducedMotion: boolean;
  cameraBaseDistance: number;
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
      dpr: [1, 1.5],
      antialias: true,
      sphereSegments: 96,
      atmoSegments: 48,
      starCount: 1900,
      dustCount: 1050,
      ambientDustCount: 650,
      enableBloom: true,
      reducedMotion: false,
      cameraBaseDistance: computeResponsivePlanetLayout(1280, 720).distance
    };
  }

  const width = window.visualViewport?.width || window.innerWidth;
  const height = window.visualViewport?.height || window.innerHeight;
  const isTablet = Math.min(width, height) >= 600 && Math.max(width, height) <= 1280;
  const isSmallMobile = width < 480;

  const cores = navigator.hardwareConcurrency || 4;
  const deviceMemory = (navigator as any).deviceMemory || 4;
  const reducedMotion = Boolean(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  // Classify hardware tier conservatively so low-end phones stay smooth & cool
  let tier: DevicePerformanceTier = 'balanced';
  if (cores <= 4 && deviceMemory <= 3) {
    tier = 'low';
  } else if (isSmallMobile && (cores <= 4 || deviceMemory <= 4)) {
    tier = 'low';
  } else if (cores >= 8 && deviceMemory >= 6 && !reducedMotion) {
    tier = 'high';
  } else if (!isSmallMobile && !isTablet && cores >= 6 && deviceMemory >= 6) {
    tier = 'high';
  }

  const cameraBaseDistance = computeResponsivePlanetLayout(width, height).distance;

  if (tier === 'low') {
    return {
      tier,
      dpr: [1, 1.5],
      antialias: true,
      sphereSegments: 128,
      atmoSegments: 64,
      starCount: 2400,
      dustCount: 1500,
      ambientDustCount: 850,
      enableBloom: !reducedMotion,
      reducedMotion,
      cameraBaseDistance
    };
  }

  if (tier === 'high') {
    return {
      tier,
      dpr: [1, 2],
      antialias: true,
      sphereSegments: 128,
      atmoSegments: 64,
      starCount: 2600,
      dustCount: 1600,
      ambientDustCount: 900,
      enableBloom: !reducedMotion,
      reducedMotion,
      cameraBaseDistance
    };
  }

  return {
    tier,
    dpr: [1, 1.75],
    antialias: true,
    sphereSegments: 128,
    atmoSegments: 64,
    starCount: 2500,
    dustCount: 1550,
    ambientDustCount: 880,
    enableBloom: !reducedMotion,
    reducedMotion,
    cameraBaseDistance
  };
}
