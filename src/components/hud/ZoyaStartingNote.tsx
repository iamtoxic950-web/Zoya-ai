import React, { useEffect, useRef, useMemo } from 'react';
import { motion } from 'motion/react';

interface ZoyaStartingNoteProps {
  onComplete: () => void;
}

const STAR_COUNT = 64;
const ORBITAL_PARTICLE_COUNT = 16;

export const ZoyaStartingNote = React.memo(function ZoyaStartingNote({
  onComplete,
}: ZoyaStartingNoteProps) {
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const sceneData = useMemo(() => {
    const starX = new Float32Array(STAR_COUNT);
    const starY = new Float32Array(STAR_COUNT);
    const starSize = new Float32Array(STAR_COUNT);
    const starAlpha = new Float32Array(STAR_COUNT);
    const starTwinkleSpeed = new Float32Array(STAR_COUNT);
    const starPhase = new Float32Array(STAR_COUNT);

    for (let i = 0; i < STAR_COUNT; i++) {
      starX[i] = Math.random();
      starY[i] = Math.random();
      starSize[i] = 0.35 + Math.random() * 0.7;
      starAlpha[i] = 0.14 + Math.random() * 0.35;
      starTwinkleSpeed[i] = 0.8 + Math.random() * 1.8;
      starPhase[i] = Math.random() * Math.PI * 2;
    }

    const orbAngle = new Float32Array(ORBITAL_PARTICLE_COUNT);
    const orbSpeed = new Float32Array(ORBITAL_PARTICLE_COUNT);
    const orbRadiusX = new Float32Array(ORBITAL_PARTICLE_COUNT);
    const orbRadiusY = new Float32Array(ORBITAL_PARTICLE_COUNT);
    const orbTilt = new Float32Array(ORBITAL_PARTICLE_COUNT);
    const orbSize = new Float32Array(ORBITAL_PARTICLE_COUNT);

    const ringRadii = [56, 84, 114, 146, 178];
    for (let i = 0; i < ORBITAL_PARTICLE_COUNT; i++) {
      const rBase = ringRadii[i % ringRadii.length];
      orbAngle[i] = (i / ORBITAL_PARTICLE_COUNT) * Math.PI * 2 + Math.random() * 0.5;
      orbSpeed[i] = (i % 2 === 0 ? 1 : -1) * (0.35 + (i % 4) * 0.14);
      const isHorizontalPlane = i % 3 !== 0;
      orbRadiusX[i] = rBase;
      orbRadiusY[i] = isHorizontalPlane ? rBase * 0.28 : rBase * 0.88;
      orbTilt[i] = isHorizontalPlane ? (i % 2 === 0 ? 0.04 : -0.05) : i * 0.4;
      orbSize[i] = 0.8 + (i % 3) * 0.3;
    }

    return {
      starX,
      starY,
      starSize,
      starAlpha,
      starTwinkleSpeed,
      starPhase,
      orbAngle,
      orbSpeed,
      orbRadiusX,
      orbRadiusY,
      orbTilt,
      orbSize,
    };
  }, []);

  useEffect(() => {
    const TOTAL_DURATION_MS = 3000;
    const timer = setTimeout(() => {
      onCompleteRef.current();
    }, TOTAL_DURATION_MS);

    const canvas = canvasRef.current;
    const ctx = canvas ? canvas.getContext('2d', { alpha: false }) : null;

    let width = window.innerWidth;
    let height = window.innerHeight;
    const updateSize = () => {
      if (!canvas) return;
      width = window.innerWidth;
      height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize, { passive: true });

    const startTime = performance.now();
    let rafId: number | null = null;

    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);

    const render = (now: number) => {
      const elapsed = (now - startTime) / 1000;

      if (ctx) {
        const cx = width * 0.5;
        const cy = height * 0.5;
        const scaleFactor = Math.min(width, height) < 500 ? 0.8 : 1.0;

        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, width, height);

        const hazeRadius = Math.max(width, height) * 0.45;
        const bgHaze = ctx.createRadialGradient(cx, cy, 0, cx, cy, hazeRadius);
        bgHaze.addColorStop(0, 'rgba(255, 255, 255, 0.04)');
        bgHaze.addColorStop(0.5, 'rgba(255, 255, 255, 0.015)');
        bgHaze.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = bgHaze;
        ctx.fillRect(0, 0, width, height);

        const {
          starX,
          starY,
          starSize,
          starAlpha,
          starTwinkleSpeed,
          starPhase,
          orbAngle,
          orbSpeed,
          orbRadiusX,
          orbRadiusY,
          orbTilt,
          orbSize,
        } = sceneData;

        // Crisp tiny white starfield
        for (let i = 0; i < STAR_COUNT; i++) {
          const sx = ((starX[i] + elapsed * 0.0006 * ((i % 3) + 1)) % 1) * width;
          const sy = starY[i] * height;
          const twinkle = 0.65 + 0.35 * Math.sin(elapsed * starTwinkleSpeed[i] + starPhase[i]);
          const alpha = starAlpha[i] * twinkle;

          ctx.fillStyle = `rgba(245, 247, 250, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sx, sy, starSize[i], 0, Math.PI * 2);
          ctx.fill();
        }

        const pPoint = easeOutCubic((elapsed - 0.05) / 0.55);
        const pHorizRing = easeOutCubic((elapsed - 0.35) / 0.85);
        const pFormation = easeOutCubic((elapsed - 0.7) / 1.4);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(scaleFactor, scaleFactor);

        // Soft white planet atmosphere awakening
        if (pPoint > 0.01) {
          const coreGlowRadius = 52 + pFormation * 78;
          const coreGlow = ctx.createRadialGradient(0, 0, 0, 0, 0, coreGlowRadius);
          coreGlow.addColorStop(0, `rgba(255, 255, 255, ${(0.18 * pPoint).toFixed(3)})`);
          coreGlow.addColorStop(0.42, `rgba(229, 231, 235, ${(0.07 * pPoint).toFixed(3)})`);
          coreGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = coreGlow;
          ctx.beginPath();
          ctx.arc(0, 0, coreGlowRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        // Delicate white orbital ring ellipses
        if (pHorizRing > 0.01) {
          const hRadiusX = 38 + pHorizRing * 108;
          const hRadiusY = hRadiusX * 0.24;

          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.28 * pHorizRing).toFixed(3)})`;
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          ctx.ellipse(0, 0, hRadiusX, hRadiusY, -0.06, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.16 * pHorizRing).toFixed(3)})`;
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.ellipse(0, 0, hRadiusX * 1.28, hRadiusY * 1.28, 0.09, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Fine white orbiting dust motes
        if (pFormation > 0.01) {
          for (let i = 0; i < ORBITAL_PARTICLE_COUNT; i++) {
            const curAngle = orbAngle[i] + elapsed * orbSpeed[i];
            const rx = orbRadiusX[i] * (0.75 + 0.25 * pFormation);
            const ry = orbRadiusY[i] * (0.75 + 0.25 * pFormation);
            const tilt = orbTilt[i];

            const localX = Math.cos(curAngle) * rx;
            const localY = Math.sin(curAngle) * ry;
            const px = localX * Math.cos(tilt) - localY * Math.sin(tilt);
            const py = localX * Math.sin(tilt) + localY * Math.cos(tilt);

            const particleAlpha = pFormation * (0.45 + 0.45 * Math.sin(elapsed * 2.5 + i));
            if (particleAlpha > 0.02) {
              ctx.fillStyle = `rgba(255, 255, 255, ${particleAlpha.toFixed(3)})`;
              ctx.beginPath();
              ctx.arc(px, py, orbSize[i], 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }

        // Forming white planet sphere with soft crescent terminator shading
        if (pPoint > 0.01) {
          const planetR = 14 + pFormation * 28;
          const sphereGrad = ctx.createRadialGradient(
            -planetR * 0.3,
            -planetR * 0.3,
            planetR * 0.08,
            0,
            0,
            planetR
          );
          sphereGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.98 * pPoint).toFixed(3)})`);
          sphereGrad.addColorStop(0.58, `rgba(220, 224, 230, ${(0.88 * pPoint).toFixed(3)})`);
          sphereGrad.addColorStop(1, `rgba(48, 52, 58, ${(0.72 * pPoint).toFixed(3)})`);
          ctx.fillStyle = sphereGrad;
          ctx.beginPath();
          ctx.arc(0, 0, planetR, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', updateSize);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [sceneData]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.03 }}
      transition={{ duration: 0.75, ease: [0.22, 1, 0.36, 1] }}
      style={{ willChange: 'transform, opacity' }}
      className="fixed inset-0 z-50 bg-[#000000] overflow-hidden select-none pointer-events-auto"
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full pointer-events-none"
      />

      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.9, delay: 0.15 }}
        className="fixed top-6 left-6 sm:top-8 sm:left-9 z-10 pointer-events-none"
      >
        <span className="text-[13px] font-sans font-medium tracking-[0.38em] text-white/85 uppercase">
          Zoya
        </span>
      </motion.div>
    </motion.div>
  );
});
