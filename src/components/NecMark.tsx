import React from 'react';

interface NecMarkProps {
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * Minimal geometric emblem + wordmark for NEC.
 * Designed to stay understated and crisp over deep space and liquid glass.
 */
export function NecMark({ size = 'xs', className = '' }: NecMarkProps) {
  const iconSize = size === 'sm' ? 'w-4 h-4' : 'w-3.5 h-3.5';
  const textClass =
    size === 'sm'
      ? 'text-[12px] tracking-[0.34em] text-white/88'
      : 'text-[10px] tracking-[0.38em] text-white/58';

  return (
    <span
      className={`inline-flex items-center gap-2 select-none whitespace-nowrap shrink-0 ${className}`}
      aria-label="NEC"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={`${iconSize} text-current opacity-85`}
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="6.25" stroke="currentColor" strokeWidth="1.25" />
        <ellipse
          cx="12"
          cy="12"
          rx="10.2"
          ry="3.6"
          transform="rotate(-24 12 12)"
          stroke="currentColor"
          strokeWidth="1"
          strokeOpacity="0.65"
        />
        <circle cx="18.8" cy="8.9" r="1.15" fill="currentColor" />
      </svg>
      <span className={`font-medium uppercase leading-none ${textClass}`}>NEC</span>
    </span>
  );
}
