import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { screenPointerController, ScreenPointerState } from '../services/ScreenPointerController';

export function ScreenPointerOverlay() {
  const [pointer, setPointer] = useState<ScreenPointerState>({
    visible: false,
    x: 200,
    y: 350,
    actionKind: 'idle',
    label: '',
    rippleKey: 0,
  });

  useEffect(() => {
    return screenPointerController.subscribe(setPointer);
  }, []);

  const isPressed =
    pointer.actionKind === 'tap' ||
    pointer.actionKind === 'double_tap' ||
    pointer.actionKind === 'long_press';

  return (
    <div
      className="fixed inset-0 z-[9999] pointer-events-none select-none overflow-hidden"
      aria-hidden="true"
    >
      <AnimatePresence>
        {pointer.visible && (
          <>
            {/* Swipe motion tracer when swiping/scrolling */}
            {pointer.actionKind === 'swipe' &&
              pointer.fromX !== undefined &&
              pointer.fromY !== undefined && (
                <svg className="fixed inset-0 w-full h-full pointer-events-none">
                  <motion.line
                    key={`swipe-line-${pointer.rippleKey}`}
                    x1={pointer.fromX}
                    y1={pointer.fromY}
                    x2={pointer.x}
                    y2={pointer.y}
                    stroke="rgba(255, 255, 255, 0.55)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeDasharray="4 4"
                    initial={{ opacity: 0.85 }}
                    animate={{ opacity: 0 }}
                    transition={{ duration: 0.65, ease: 'easeOut' }}
                  />
                </svg>
              )}

            {/* Tap / Gesture expanding ring ripple */}
            {pointer.rippleKey > 0 && (
              <motion.div
                key={`ripple-${pointer.rippleKey}`}
                initial={{
                  x: pointer.x - 16,
                  y: pointer.y - 16,
                  scale: 0.45,
                  opacity: 0.85,
                }}
                animate={{
                  x: pointer.x - 16,
                  y: pointer.y - 16,
                  scale: 2.1,
                  opacity: 0,
                }}
                transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
                className="fixed top-0 left-0 w-8 h-8 rounded-full border border-white/80 shadow-[0_0_12px_rgba(255,255,255,0.4)]"
              />
            )}

            {/* Sleek Small Screen Pointer Cursor */}
            <motion.div
              initial={{
                opacity: 0,
                scale: 0.6,
                x: pointer.x - 8,
                y: pointer.y - 8,
              }}
              animate={{
                opacity: 1,
                scale: isPressed ? 0.82 : 1,
                x: pointer.x - 8,
                y: pointer.y - 8,
              }}
              exit={{ opacity: 0, scale: 0.55 }}
              transition={{
                x: { type: 'spring', stiffness: 460, damping: 32, mass: 0.55 },
                y: { type: 'spring', stiffness: 460, damping: 32, mass: 0.55 },
                scale: { duration: 0.14 },
                opacity: { duration: 0.18 },
              }}
              className="fixed top-0 left-0 flex flex-col items-center"
            >
              {/* Small high-contrast pointer core + crisp outer ring */}
              <div className="relative w-4 h-4 flex items-center justify-center">
                <span className="absolute inset-0 rounded-full bg-white/25 blur-[3px]" />
                <span className="relative w-3.5 h-3.5 rounded-full bg-white border border-black/75 shadow-[0_2px_10px_rgba(255,255,255,0.75)] flex items-center justify-center">
                  {pointer.actionKind === 'type' && (
                    <span className="w-[1.5px] h-2 bg-black animate-pulse rounded-full" />
                  )}
                </span>
              </div>

              {/* Tiny unobtrusive action label below the pointer dot */}
              {pointer.label && (
                <div className="mt-1.5 px-2 py-0.5 rounded-md bg-black/75 backdrop-blur-md border border-white/20 text-[10px] font-medium text-white/95 whitespace-nowrap shadow-md">
                  {pointer.label}
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
