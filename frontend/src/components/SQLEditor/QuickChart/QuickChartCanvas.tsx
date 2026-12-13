/**
 * QuickChartCanvas — Canvas 2D 手绘的柱状图 / 折线图 / 饼图的交互画布（hover 提示）。
 * 画图的逻辑在 quickChartRender.ts（和导出 PNG 共用）。
 * - 画布宽度跟随容器（ResizeObserver），按 devicePixelRatio 放大保证清晰；重绘合并到一帧里（rAF）。
 * - hover 提示是 DOM（样式走 CSS 变量），canvas 只画图。
 */
import {
  type JSX,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent } from 'react';
import { useSettingsStore } from '../../../stores/settingsStore';
import type { ChartData, QuickChartType } from './quickChartData';
import type { QuickChartColors, QuickChartLayout } from './quickChartRender';
import {
  DEFAULT_HEIGHT,
  MAX_DPR,
  TOOLTIP_OFFSET,
  drawQuickChart,
  findSurfaceColor,
  hitTestQuickChart,
  resolveChartColors,
  tooltipContent,
} from './quickChartRender';

// ---------------------------------------------------------------------------

export interface QuickChartCanvasProps {
  data: ChartData;
  type: QuickChartType;
  isDark: boolean;
  stacked?: boolean;
  /** 画布的基准高度（px），默认 320；画布区比它高时跟着撑满 */
  height?: number;
  ariaLabel?: string;
  /** 图里「无数据」的文案：canvas 里的字不走 i18n，由上层传进来 */
  emptyText?: string;
}

interface HoverState {
  index: number;
  /** 相对画布容器的坐标 */
  x: number;
  y: number;
}

interface DrawSpec {
  data: ChartData;
  type: QuickChartType;
  stacked: boolean;
  height: number;
  colors: QuickChartColors;
  emptyText?: string;
}

function requestFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(() => callback());
  // 这条只是没有 rAF 时的兜底，测试里不会走到，所以不怕 vi.useFakeTimers 替换不到 window.setTimeout
  return window.setTimeout(callback, 16);
}

function cancelFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else window.clearTimeout(handle);
}

const TOOLTIP_STYLE: CSSProperties = {
  position: 'absolute',
  left: 0,
  top: 0,
  visibility: 'hidden',
  zIndex: 10,
  pointerEvents: 'none',
  maxWidth: 300,
  padding: '6px 10px',
  borderRadius: 8,
  background: 'var(--background-card)',
  border: '1px solid var(--border)',
  boxShadow: 'var(--shadow-overlay)',
  color: 'var(--text-primary)',
  fontSize: 12,
  lineHeight: 1.5,
  whiteSpace: 'nowrap',
};

/**
 * 画布 + hover 提示。`isDark` 决定配色（文字、网格线、系列色跟着主题走），
 * 宽度跟随容器，`data` / `type` / `isDark` / `stacked` / 尺寸变了都会重绘。
 */
export function QuickChartCanvas({
  data,
  type,
  isDark,
  stacked = false,
  height = DEFAULT_HEIGHT,
  ariaLabel = 'Chart',
  emptyText,
}: QuickChartCanvasProps): JSX.Element {
  // 系列色第一条是主题主色：预设取设置里的，明暗由 isDark 定（和 useThemeColors 取的是同一份 getThemeConfig）
  const preset = useSettingsStore((state) => state.settings.themePreset);
  const colors = useMemo(() => resolveChartColors(isDark, preset), [isDark, preset]);
  const spec = useMemo<DrawSpec>(
    () => ({ data, type, stacked, height, colors, emptyText }),
    [data, type, stacked, height, colors, emptyText]
  );
  const [hover, setHover] = useState<HoverState | null>(null);
  // 数据换了以后旧的 hover 可能指到不存在的类目
  const activeHover = hover && hover.index < data.labels.length ? hover : null;
  const hoverIndex = activeHover ? activeHover.index : null;
  const tooltip = activeHover
    ? tooltipContent(data, type, activeHover.index, colors.primary)
    : null;

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  // 绘制只在 rAF 回调里发生，要画的东西放在 ref 里，回调里拿最新的
  const specRef = useRef<DrawSpec>(spec);
  const hoverIndexRef = useRef<number | null>(hoverIndex);
  const layoutRef = useRef<QuickChartLayout | null>(null);
  const frameRef = useRef<number | null>(null);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const current = specRef.current;
    if (!canvas || !current) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight || current.height;
    // 还没排上版（藏在 display:none 里）：等 ResizeObserver 通知
    if (width < 2 || height < 2) {
      layoutRef.current = null;
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    // 改 width / height 会清空画布，尺寸没变就别重设
    const backingWidth = Math.round(width * dpr);
    const backingHeight = Math.round(height * dpr);
    if (canvas.width !== backingWidth) canvas.width = backingWidth;
    if (canvas.height !== backingHeight) canvas.height = backingHeight;
    const ctx = canvas.getContext('2d');
    // 拿不到 2D 上下文（jsdom、极端环境）：什么都不做
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const surface = findSurfaceColor(canvas, current.colors.surface);
    layoutRef.current = drawQuickChart(ctx, {
      data: current.data,
      type: current.type,
      width,
      height,
      colors: current.colors,
      stacked: current.stacked,
      hoverIndex: hoverIndexRef.current,
      surface,
      emptyText: current.emptyText,
    });
  }, []);

  const schedulePaint = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestFrame(() => {
      frameRef.current = null;
      paint();
    });
  }, [paint]);

  useEffect(() => {
    specRef.current = spec;
    schedulePaint();
  }, [spec, schedulePaint]);

  useEffect(() => {
    hoverIndexRef.current = hoverIndex;
    schedulePaint();
  }, [hoverIndex, schedulePaint]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => schedulePaint());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [schedulePaint]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelFrame(frameRef.current);
        frameRef.current = null;
      }
    },
    []
  );

  // 提示框跟着鼠标走；靠右 / 靠下时翻到另一侧，不被容器裁掉。位置直接写 DOM，不走 state
  useLayoutEffect(() => {
    const node = tooltipRef.current;
    const container = containerRef.current;
    if (!node || !container || !activeHover) return;
    let left = activeHover.x + TOOLTIP_OFFSET;
    if (left + node.offsetWidth > container.clientWidth - 4) {
      left = activeHover.x - TOOLTIP_OFFSET - node.offsetWidth;
    }
    let top = activeHover.y + TOOLTIP_OFFSET;
    if (top + node.offsetHeight > container.clientHeight - 4) {
      top = activeHover.y - TOOLTIP_OFFSET - node.offsetHeight;
    }
    node.style.left = `${Math.round(Math.max(4, left))}px`;
    node.style.top = `${Math.round(Math.max(4, top))}px`;
    node.style.visibility = 'visible';
  }, [activeHover]);

  const handleMouseMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const layout = layoutRef.current;
    const index = layout ? hitTestQuickChart(layout, x, y) : null;
    setHover((previous) => {
      if (index === null) return null;
      // 同一个类目里小幅移动不重渲染
      if (
        previous &&
        previous.index === index &&
        Math.abs(previous.x - x) < 0.5 &&
        Math.abs(previous.y - y) < 0.5
      ) {
        return previous;
      }
      return { index, x, y };
    });
  };

  return (
    <div
      ref={containerRef}
      data-testid="quick-chart-canvas"
      onMouseMove={handleMouseMove}
      onMouseLeave={() => setHover(null)}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        minWidth: 0,
        minHeight: 0,
      }}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={ariaLabel}
        style={{
          display: 'block',
          flex: '1 1 auto',
          width: '100%',
          minWidth: 0,
          minHeight: 0,
          height,
        }}
      >
        {ariaLabel}
      </canvas>
      {tooltip && (
        <div
          ref={tooltipRef}
          role="tooltip"
          data-testid="quick-chart-tooltip"
          style={TOOLTIP_STYLE}
        >
          <div style={{ fontWeight: 600 }}>{tooltip.title}</div>
          {tooltip.rows.map((row) => (
            <div key={row.name} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  flexShrink: 0,
                  width: 8,
                  height: 8,
                  borderRadius: 2,
                  background: row.color,
                }}
              />
              {row.name && <span style={{ color: 'var(--text-secondary)' }}>{row.name}</span>}
              <span>{row.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
