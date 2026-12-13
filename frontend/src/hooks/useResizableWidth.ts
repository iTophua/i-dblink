import { useState, useRef, useCallback } from 'react';
import type React from 'react';

interface UseResizableWidthOptions {
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  /** 手柄在面板的哪一侧：right（默认，面板在左、向右拖变宽）；left（面板在右、向左拖变宽） */
  edge?: 'left' | 'right';
}

/**
 * 左右分栏面板拖拽调宽 Hook：通过 pointer capture 实现流畅拖动并持久化到 localStorage。
 */
export function useResizableWidth({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
  edge = 'right',
}: UseResizableWidthOptions) {
  const [width, setWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved >= minWidth && saved <= maxWidth) {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return defaultWidth;
  });

  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const latestWidthRef = useRef(width);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: latestWidthRef.current };
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const d = dragRef.current;
      if (!d) return;
      const direction = edge === 'left' ? -1 : 1;
      const next = Math.min(
        maxWidth,
        Math.max(minWidth, Math.round(d.startWidth + direction * (e.clientX - d.startX)))
      );
      latestWidthRef.current = next;
      setWidth(next);
    },
    [maxWidth, minWidth, edge]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      dragRef.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
      try {
        localStorage.setItem(storageKey, String(latestWidthRef.current));
      } catch {
        // ignore storage errors
      }
    },
    [storageKey]
  );

  const resizerProps = {
    role: 'separator' as const,
    'aria-orientation': 'vertical' as const,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: onPointerUp,
    style: {
      width: 5,
      flexShrink: 0,
      cursor: 'col-resize',
      borderLeft: '1px solid var(--border)',
      background: 'transparent',
      userSelect: 'none' as const,
    },
  };

  return { width, resizerProps };
}
