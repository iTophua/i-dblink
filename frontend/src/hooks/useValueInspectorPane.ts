import { useCallback, useState } from 'react';
import { useResizableWidth } from './useResizableWidth';

const OPEN_KEY = 'idblink-value-inspector-open';

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * 单元格检视器侧栏的开关和宽度（表数据页、查询结果共用一套，记在 localStorage 里）。
 * 默认关闭：和对象页的详情侧栏一样，由用户自己打开。
 */
export function useValueInspectorPane() {
  const [open, setOpen] = useState(readOpen);

  const toggle = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(OPEN_KEY, next ? '1' : '0');
      } catch {
        // 存不下也不影响本次使用
      }
      return next;
    });
  }, []);

  const { width, resizerProps } = useResizableWidth({
    storageKey: 'idblink-value-inspector-width',
    defaultWidth: 320,
    minWidth: 240,
    maxWidth: 640,
    edge: 'left',
  });

  return { open, toggle, width, resizerProps };
}
