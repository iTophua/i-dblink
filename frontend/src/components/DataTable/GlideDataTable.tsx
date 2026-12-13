/**
 * GlideDataTable — 基于 Glide Data Grid 的通用数据表格组件
 */
import {
  useMemo,
  useCallback,
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  createContext,
  useContext,
} from 'react';
import type { MutableRefObject } from 'react';
import DataEditor, {
  GridCellKind,
  CompactSelection,
  type GridColumn,
  type GridCell,
  type Item,
  type Theme,
  type GridSelection,
  type DrawHeaderCallback,
  type EditableGridCell,
  type ProvideEditorCallback,
  type ProvideEditorComponent,
  type DataEditorRef,
} from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { Tooltip } from 'antd';
import { useThemeColors } from '../../hooks/useThemeColors';
import { buildGlideTheme } from './glide-theme';
import { editorCommitValue } from './utils';
import { FindReplaceBar, type FindMatch, type FindOptions } from './FindReplaceBar';
import type { FormatRule } from './ConditionalFormattingPanel';

export type GlideRow = Record<string, unknown>;

export interface GlideColumn {
  id: string;
  title: string;
  width?: number;
}

export interface GlideDataTableProps {
  columns: GlideColumn[];
  rows: GlideRow[];
  hiddenColumns?: Set<string>;
  rowStatus?: (row: GlideRow, index: number) => 'new' | 'modified' | 'deleted' | undefined;
  /** 自定义行底色，返回 CSS 颜色值；未提供时默认偶数行浅灰斑马纹 */
  getRowColor?: (row: GlideRow, index: number) => string | undefined;
  isCellModified?: (row: GlideRow, colId: string) => boolean;
  onSelectionChange?: (selectedRows: GlideRow[], gridSelection: GridSelection) => void;
  /** 活动单元格变了（点击 / 键盘移动都算）。col 是数据列下标；没有活动单元格或点在行号列上时为 null */
  onActiveCellChange?: (cell: { col: number; row: number } | null) => void;
  /** 列拖拽完成：上报可见列的新顺序（列 id 数组），隐藏列由调用方自行合并 */
  onColumnOrderChange?: (visibleOrder: string[]) => void;
  onCellEdited?: (col: number, row: number, newValue: string) => void;
  onCellsEdited?: (edits: Array<{ col: number; row: number; value: string }>) => void;
  onCellContextMenu?: (col: number, row: number, bounds: { x: number; y: number }) => void;
  onHeaderClicked?: (colIndex: number) => void;
  onColumnResized?: (col: GridColumn, newWidth: number, colIndex: number) => void;
  onPaste?: (target: Item, values: readonly (readonly string[])[]) => boolean;
  onHeaderContextMenu?: (colIndex: number, bounds: { x: number; y: number }) => void;
  /** 设置后自动滚动到该行（索引基于可见行，不含 rowMarker） */
  scrollToRowIndex?: number;
  rowHeight?: number;
  headerHeight?: number;
  editable?: boolean;
  /** 启用查找替换功能（Ctrl+F / Cmd+F 打开查找栏） */
  enableFindReplace?: boolean;
  /** 外部控制查找栏显隐 */
  findReplaceVisible?: boolean;
  onFindReplaceVisibleChange?: (visible: boolean) => void;
  /** 条件格式化规则 */
  formatRules?: FormatRule[];
}

const FILLER_COL_ID = '__filler__';

// ── Conditional Formatting helpers ──

/** Check if a cell value matches a format rule's condition. */
function matchFormatRule(
  value: unknown,
  rule: FormatRule,
  duplicateSet: Set<string> | undefined
): boolean {
  const { condition } = rule;
  switch (condition) {
    case 'isNull':
      return value == null || value === '';
    case 'isNotNull':
      return value != null && value !== '';
    case 'equals': {
      if (rule.value === '__DUPLICATES__') {
        if (!duplicateSet) return false;
        return duplicateSet.has(String(value ?? ''));
      }
      const target = String(rule.value ?? '');
      return String(value ?? '') === target;
    }
    case 'contains': {
      const needle = String(rule.value ?? '').toLowerCase();
      return String(value ?? '')
        .toLowerCase()
        .includes(needle);
    }
    case 'greaterThan': {
      const num = Number(value);
      const threshold = Number(rule.value);
      return !isNaN(num) && !isNaN(threshold) && num > threshold;
    }
    case 'lessThan': {
      const num = Number(value);
      const threshold = Number(rule.value);
      return !isNaN(num) && !isNaN(threshold) && num < threshold;
    }
    case 'between': {
      const num = Number(value);
      const lo = Number(rule.value);
      const hi = Number(rule.value2);
      return !isNaN(num) && !isNaN(lo) && !isNaN(hi) && num >= lo && num <= hi;
    }
    default:
      return false;
  }
}

/** Build a set of duplicate string values for a given column. */
function buildDuplicateSet(rows: GlideRow[], colId: string): Set<string> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const v = row[colId];
    const key = String(v ?? '');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const dupes = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1 && key !== '') dupes.add(key);
  }
  return dupes;
}

// 范围编辑的运行时状态，通过 React Context 注入到 InlineCellEditor。
// 每个 GlideDataTable 实例持有独立的一份，避免多实例互相污染。
interface RangeEditState {
  editingRange: { x: number; y: number; width: number; height: number } | null;
  liveRangeEditFn: ((value: string) => void) | null;
  wasLiveRangeEdit: boolean;
}

type RangeEditRef = MutableRefObject<RangeEditState>;

const RangeEditContext = createContext<RangeEditRef | null>(null);

function hexWithAlpha(hex: string, alpha: number): string {
  if (hex.startsWith('#') && hex.length === 7) {
    const a = Math.round(alpha * 255)
      .toString(16)
      .padStart(2, '0');
    return hex + a;
  }
  return hex;
}

/**
 * 按可用宽度裁剪文本并补省略号。
 * 未超宽时只花一次 measureText；只有真正溢出的单元格才走二分。
 */
function fitCellText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (!text || maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  if (ctx.measureText(ellipsis).width > maxWidth) return '';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + ellipsis : ellipsis;
}

export function buildGridColumns(columns: GlideColumn[], hiddenColumns: Set<string>): GridColumn[] {
  return columns
    .filter((col) => !hiddenColumns.has(col.id))
    .map((col) => ({
      id: col.id,
      title: col.title,
      width: col.width ?? 130,
    }));
}

/**
 * 网格里 NULL 的编码：valueToGridCell 把空值写成 data='' / displayData='NULL'，
 * 空串则是 data='' / displayData=''。真实字符串 "NULL" 的 data 是 'NULL'，不会被认成空值。
 */
function isNullCell(cell: { displayData?: string; data?: unknown }): boolean {
  return (cell.data ?? '') === '' && cell.displayData === 'NULL';
}

export function valueToGridCell(value: unknown, editable: boolean): GridCell {
  if (typeof value === 'symbol') {
    return {
      kind: GridCellKind.Text,
      data: '',
      displayData: value.description ?? 'DEFAULT',
      allowOverlay: editable,
      readonly: !editable,
    };
  }
  if (value === true || value === false) {
    return {
      kind: GridCellKind.Boolean,
      data: value as boolean,
      allowOverlay: false,
      readonly: !editable,
      contentAlign: 'center',
    };
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return {
      kind: GridCellKind.Number,
      data: value,
      displayData: String(value),
      allowOverlay: editable,
      readonly: !editable,
    };
  }
  return {
    kind: GridCellKind.Text,
    data: value == null ? '' : String(value),
    displayData: value == null ? 'NULL' : String(value),
    allowOverlay: editable,
    readonly: !editable,
  };
}

/** 网格的内联编辑器。导出只为能在测试里直接渲染（画布上的双击编辑在 jsdom 里驱动不了） */
export const InlineCellEditor: ProvideEditorComponent<GridCell> = (p) => {
  const ref = useRef<HTMLInputElement>(null);
  const cancelledRef = useRef(false);
  const committedRef = useRef(false);
  const hasFocusedRef = useRef(false);
  const tc = useThemeColors();
  const rangeEditRef = useContext(RangeEditContext);
  const cellData = (p.value as any).data;
  const targetKey = `${p.target.x},${p.target.y}`;
  const [prevKey, setPrevKey] = useState(targetKey);
  const [val, setVal] = useState(p.initialValue ?? String(cellData ?? ''));
  const valRef = useRef(val);
  valRef.current = val;
  // 编辑框里是否有过输入。Glide 只在用户直接键入时传 initialValue（那时没有 onChange），
  // 其余情况都算没动过，直到 onChange 触发
  const touchedRef = useRef(p.initialValue != null);

  if (prevKey !== targetKey) {
    setPrevKey(targetKey);
    committedRef.current = false;
    cancelledRef.current = false;
    hasFocusedRef.current = false;
    touchedRef.current = p.initialValue != null;
    const newCellData = (p.value as any).data;
    const synced = p.initialValue ?? String(newCellData ?? '');
    valRef.current = synced;
    setVal(synced);
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      if (ref.current) {
        ref.current.focus();
        hasFocusedRef.current = true;
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // 直接键入开启范围编辑时，把首键铺满整个范围（之后的键入由 onChange 实时铺）。
  // 只在 mounted 且未提交/未取消时执行一次（用 valRef 避免闭包捕获旧值）。
  // 双击 / F2 进入编辑时没有任何输入，不能铺——那会把活动单元格的原值写进整个选区。
  const didInitialFillRef = useRef(false);
  useEffect(() => {
    if (didInitialFillRef.current) return;
    didInitialFillRef.current = true;
    if (!touchedRef.current) return;
    const liveFn = rangeEditRef?.current.liveRangeEditFn;
    if (liveFn) liveFn(valRef.current);
  }, [rangeEditRef]);

  const commit = useCallback(
    (v: string) => {
      if (committedRef.current || cancelledRef.current) return;
      const data = editorCommitValue(p.value.kind === GridCellKind.Number, v, touchedRef.current);
      if (data === undefined) {
        cancelledRef.current = true;
        p.onFinishedEditing();
        return;
      }
      committedRef.current = true;
      p.onFinishedEditing({ ...(p.value as any), data } as any);
    },
    [p, targetKey]
  );

  // 组件卸载时自动提交（兜底：onBlur 在卸载时可能不触发）
  // hasFocusedRef 用于区分 StrictMode 模拟卸载（focus 前的假卸载）和真实卸载。
  // 范围编辑状态只在真实卸载时清理，避免 StrictMode 双 mount 导致状态丢失。
  useLayoutEffect(() => {
    return () => {
      const isRealUnmount = hasFocusedRef.current;
      if (isRealUnmount && !committedRef.current && !cancelledRef.current) {
        commit(valRef.current);
      }
      if (isRealUnmount) {
        const rs = rangeEditRef?.current;
        if (
          rs &&
          (rs.editingRange !== null || rs.liveRangeEditFn !== null || rs.wasLiveRangeEdit)
        ) {
          rs.editingRange = null;
          rs.liveRangeEditFn = null;
          rs.wasLiveRangeEdit = false;
        }
      }
    };
  }, [rangeEditRef]);

  return (
    <input
      ref={ref}
      value={val}
      onChange={(e) => {
        touchedRef.current = true;
        setVal(e.target.value);
        rangeEditRef?.current.liveRangeEditFn?.(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.stopPropagation();
          commit(val);
        }
        if (e.key === 'Escape') {
          e.stopPropagation();
          cancelledRef.current = true;
          p.onFinishedEditing();
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          commit(val);
        }
      }}
      onBlur={() => commit(val)}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: p.target.width,
        height: p.target.height,
        border: 'none',
        outline: `1px solid ${tc.primary}`,
        outlineOffset: -1,
        padding: '0 8px',
        margin: 0,
        fontSize: 12,
        fontFamily: 'sans-serif',
        background: tc.backgroundCard,
        color: tc.textPrimary,
        caretColor: tc.textPrimary,
        boxSizing: 'border-box',
      }}
    />
  );
};

export function GlideDataTable({
  columns,
  rows,
  hiddenColumns,
  rowStatus,
  getRowColor,
  isCellModified,
  onSelectionChange,
  onActiveCellChange,
  onColumnOrderChange,
  onCellEdited,
  onCellsEdited,
  onCellContextMenu,
  onHeaderClicked,
  onColumnResized,
  onPaste,
  onHeaderContextMenu,
  scrollToRowIndex,
  rowHeight = 24,
  headerHeight = 28,
  editable = false,
  enableFindReplace = false,
  findReplaceVisible: findReplaceVisibleProp,
  onFindReplaceVisibleChange,
  formatRules,
}: GlideDataTableProps) {
  const tc = useThemeColors();
  const isDark = tc.isDark;
  const hiddenSet = hiddenColumns ?? new Set<string>();

  const theme = useMemo<Partial<Theme>>(() => buildGlideTheme(tc), [tc]);

  // 内部列顺序和宽度（仅在父组件未传回调时使用）
  const [internalColOrder, setInternalColOrder] = useState<string[] | null>(null);
  const [internalColWidths, setInternalColWidths] = useState<Record<string, number>>({});

  // 应用内部列重排和宽度
  const processedColumns = useMemo(() => {
    let result = columns;
    if (!onColumnOrderChange && internalColOrder) {
      const orderSet = new Set(internalColOrder);
      const reordered = internalColOrder
        .map((id) => columns.find((c) => c.id === id))
        .filter(Boolean) as GlideColumn[];
      result = [...reordered, ...columns.filter((c) => !orderSet.has(c.id))];
    }
    if (!onColumnResized) {
      result = result.map((c) => ({
        ...c,
        width: internalColWidths[c.id] ?? c.width,
      }));
    }
    return result;
  }, [columns, onColumnOrderChange, internalColOrder, onColumnResized, internalColWidths]);

  const gridColumns = useMemo<GridColumn[]>(
    () => buildGridColumns(processedColumns, hiddenSet),
    [processedColumns, hiddenSet]
  );

  // 表头 hover tooltip：onItemHovered 记录 col，原生 mousemove 记录鼠标 clientX/Y
  // tooltip trigger 用 fixed + clientX/clientY，彻底避免 glide canvas 坐标系转换问题
  const [hoveredHeaderCol, setHoveredHeaderCol] = useState<number | null>(null);
  const [mouseClient, setMouseClient] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const onItemHovered = useCallback((args: any) => {
    // 只处理 header hover（kind === 'header'）
    if (args?.kind !== 'header') {
      setHoveredHeaderCol(null);
      return;
    }
    const col = args.location?.[0];
    setHoveredHeaderCol(typeof col === 'number' ? col : null);
  }, []);
  const onMouseMove = useCallback((e: React.MouseEvent) => {
    setMouseClient({ x: e.clientX, y: e.clientY });
  }, []);

  const [gridSelection, setGridSelection] = useState<GridSelection>({
    columns: CompactSelection.empty(),
    rows: CompactSelection.empty(),
  });
  const emptyClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentSelectionRef = useRef(gridSelection);
  currentSelectionRef.current = gridSelection;
  const lastRangeRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  // 活动单元格只在真正变化时上报：选区拖动时 current.cell 不变，不必让上层重渲染
  const lastActiveCellRef = useRef<{ col: number; row: number } | null>(null);
  const reportActiveCell = useCallback(
    (cell: { col: number; row: number } | null) => {
      const last = lastActiveCellRef.current;
      if (cell && last) {
        if (cell.col === last.col && cell.row === last.row) return;
      } else if (!cell && !last) {
        return;
      }
      lastActiveCellRef.current = cell;
      onActiveCellChange?.(cell);
    },
    [onActiveCellChange]
  );
  const gridRef = useRef<DataEditorRef>(null);
  const onCellsEditedRef = useRef(onCellsEdited);
  onCellsEditedRef.current = onCellsEdited;
  const gridColumnsRef = useRef(gridColumns);
  gridColumnsRef.current = gridColumns;
  // 范围编辑运行时状态，由本组件实例独占，通过 Context 注入到 InlineCellEditor。
  const rangeEditRef = useRef<RangeEditState>({
    editingRange: null,
    liveRangeEditFn: null,
    wasLiveRangeEdit: false,
  });

  // ===== Find/Replace =====
  const [findInternalVisible, setFindInternalVisible] = useState(false);
  const findVisible = findReplaceVisibleProp ?? findInternalVisible;
  const setFindVisible = useCallback(
    (v: boolean) => {
      if (onFindReplaceVisibleChange) onFindReplaceVisibleChange(v);
      else setFindInternalVisible(v);
    },
    [onFindReplaceVisibleChange]
  );

  const [findMatches, setFindMatches] = useState<FindMatch[]>([]);
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
  const findOptionsRef = useRef<FindOptions>({
    caseSensitive: false,
    useRegex: false,
    wholeWord: false,
  });
  const findTextRef = useRef('');
  const findDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // ===== WKWebView canvas 修复 =====
  // macOS WKWebView 隐藏/遮挡窗口时可能回收 canvas 后备存储，切回后画布内容
  // 变花；快速滚动也可能留残影。通过容器尺寸 1px 微调触发网格内部
  // ResizeObserver → canvas 重建 → 全量重绘
  const [canvasNudge, setCanvasNudge] = useState(false);
  const forceRepaint = useCallback(() => {
    setCanvasNudge(true);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        setCanvasNudge(false);
      })
    );
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) forceRepaint();
    };
    window.addEventListener('focus', forceRepaint);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', forceRepaint);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [forceRepaint]);

  // 滚动停止 150ms 后补一次全量重绘，清掉滚动过程中产生的残影
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ===== 滚动位置记忆 =====
  // tab 切走时面板 display:none → 容器尺寸归零 → glide 内部重排会把滚动状态清零；
  // 记录最后可见区域（含 tx/ty 像素偏移），容器尺寸恢复（tab 切回）后还原滚动
  const lastRegionRef = useRef({ x: 0, y: 0, tx: 0, ty: 0 });
  const wasHiddenRef = useRef(false);
  const handleWheelCapture = useCallback(() => {
    if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current);
    scrollIdleTimerRef.current = setTimeout(forceRepaint, 150);
  }, [forceRepaint]);

  useEffect(() => {
    return () => {
      if (scrollIdleTimerRef.current) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
    };
  }, []);

  // ===== 滚动位置记忆：像素捕获（事件委托）+ 容器尺寸 0 → 恢复时还原 =====
  // glide 隐藏（尺寸归零）会整体卸载 .dvn-scroller，重现时重建全新元素
  //（scrollTop=0）；且本版本 onVisibleRegionChanged 的 tx/ty 恒为 0，
  // 像素偏移只能经 capture 阶段委托监听 wrapper 下的 scroller scroll 事件直接读。
  const scrollPixelRef = useRef({ top: 0, left: 0 });
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const onScrollCapture = (e: Event) => {
      const t = e.target as HTMLElement | null;
      if (!t?.classList?.contains('dvn-scroller')) return;
      scrollPixelRef.current = { top: t.scrollTop, left: t.scrollLeft };
    };
    el.addEventListener('scroll', onScrollCapture, true);
    return () => el.removeEventListener('scroll', onScrollCapture, true);
  }, []);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w <= 0) {
        wasHiddenRef.current = true;
      } else if (wasHiddenRef.current) {
        wasHiddenRef.current = false;
        // 优先像素级还原（capture 阶段捕获的真实 scrollTop/Left）；
        // scroller 由 glide 重建是异步的（React 重渲染），需等它出现；
        // 设置后回读校验，未命中短间隔重试；用户主动滚动/点击立即放弃。
        // 无像素记录时退化用 cell 坐标 scrollTo（region 事件的 x/y 可用）。
        const { top: ty, left: tx } = scrollPixelRef.current;
        const { x, y } = lastRegionRef.current;
        if (ty > 0 || tx > 0) {
          let attempt = 0;
          let cancelled = false;
          const abort = () => {
            cancelled = true;
          };
          el.addEventListener('wheel', abort, { once: true, passive: true });
          el.addEventListener('pointerdown', abort, { once: true, passive: true });
          const tryRestore = () => {
            if (cancelled) return;
            const scroller = el.querySelector('.dvn-scroller') as HTMLElement | null;
            if (!scroller) {
              // glide 尚未重建 scroller，等待
              if (attempt < 25) {
                attempt += 1;
                setTimeout(tryRestore, 60);
              }
              return;
            }
            if (tx > 0) scroller.scrollLeft = tx;
            if (ty > 0) scroller.scrollTop = ty;
            requestAnimationFrame(() => {
              if (cancelled) return;
              const s2 = el.querySelector('.dvn-scroller') as HTMLElement | null;
              if (!s2) {
                if (attempt < 25) {
                  attempt += 1;
                  setTimeout(tryRestore, 60);
                }
                return;
              }
              const okY = ty <= 0 || Math.abs(s2.scrollTop - ty) <= 2;
              const okX = tx <= 0 || Math.abs(s2.scrollLeft - tx) <= 2;
              if ((!okY || !okX) && attempt < 25) {
                attempt += 1;
                setTimeout(tryRestore, 60);
              }
            });
          };
          requestAnimationFrame(() => requestAnimationFrame(tryRestore));
        } else if (x > 0 || y > 0) {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              gridRef.current?.scrollTo(x, y, 'both');
            })
          );
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Ctrl+F / Cmd+F keyboard handler
  useEffect(() => {
    if (!enableFindReplace) return;
    const el = wrapperRef.current;
    if (!el) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        e.stopPropagation();
        setFindVisible(true);
      }
    };
    el.addEventListener('keydown', handler, { capture: true });
    return () => el.removeEventListener('keydown', handler, { capture: true });
  }, [enableFindReplace, setFindVisible]);

  // Scan rows/cells for matches (debounced 200ms)
  const doSearch = useCallback(
    (searchText: string, options: FindOptions) => {
      if (!searchText) {
        setFindMatches([]);
        setCurrentMatchIndex(0);
        return;
      }
      const visibleCols = gridColumns.filter((c) => c.id !== FILLER_COL_ID);
      const results: FindMatch[] = [];
      try {
        let regex: RegExp | null = null;
        if (options.useRegex) {
          regex = new RegExp(searchText, options.caseSensitive ? '' : 'i');
        } else {
          const escaped = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const pattern = options.wholeWord ? `\\b${escaped}\\b` : escaped;
          regex = new RegExp(pattern, options.caseSensitive ? '' : 'i');
        }
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          for (let c = 0; c < visibleCols.length; c++) {
            const col = visibleCols[c];
            if (!col.id) continue;
            const value = row[col.id];
            const str = value == null ? '' : String(value);
            if (regex.test(str)) {
              // Map visible col index back to gridColumns index (accounting for filler)
              const gridColIdx = gridColumns.findIndex((gc) => gc.id === col.id);
              if (gridColIdx >= 0) {
                results.push({ row: r, col: gridColIdx });
              }
            }
          }
        }
      } catch {
        // Invalid regex, show no results
      }
      setFindMatches(results);
      setCurrentMatchIndex(results.length > 0 ? 0 : -1);
      // Scroll to first match
      if (results.length > 0) {
        gridRef.current?.scrollTo(results[0].col, results[0].row, 'both');
      }
    },
    [rows, gridColumns]
  );

  const handleSearchChange = useCallback(
    (searchText: string, options: FindOptions) => {
      findTextRef.current = searchText;
      findOptionsRef.current = options;
      if (findDebounceRef.current) clearTimeout(findDebounceRef.current);
      if (!searchText) {
        doSearch(searchText, options);
        return;
      }
      findDebounceRef.current = setTimeout(() => {
        doSearch(searchText, options);
      }, 200);
    },
    [doSearch]
  );

  const handleFindNavigate = useCallback(
    (direction: 'next' | 'prev') => {
      if (findMatches.length === 0) return;
      let nextIdx: number;
      if (direction === 'next') {
        nextIdx = (currentMatchIndex + 1) % findMatches.length;
      } else {
        nextIdx = (currentMatchIndex - 1 + findMatches.length) % findMatches.length;
      }
      setCurrentMatchIndex(nextIdx);
      const match = findMatches[nextIdx];
      gridRef.current?.scrollTo(match.col, match.row, 'both');
    },
    [findMatches, currentMatchIndex]
  );

  const handleFindClose = useCallback(() => {
    setFindVisible(false);
    setFindMatches([]);
    setCurrentMatchIndex(0);
    findTextRef.current = '';
  }, [setFindVisible]);

  // Build a Set of matched cells for fast lookup in drawCell
  const matchSet = useMemo(() => {
    const s = new Set<string>();
    for (const m of findMatches) {
      s.add(`${m.col},${m.row}`);
    }
    return s;
  }, [findMatches]);

  // ── Conditional Formatting: pre-compute duplicate sets per column ──
  const duplicateSets = useMemo(() => {
    if (!formatRules || formatRules.length === 0) return new Map<string, Set<string>>();
    const hasDuplicate = formatRules.some(
      (r) => r.condition === 'equals' && r.value === '__DUPLICATES__'
    );
    if (!hasDuplicate) return new Map<string, Set<string>>();
    const sets = new Map<string, Set<string>>();
    // Build for wildcard columns
    const wildcardCols = gridColumns
      .filter((gc) => gc.id && gc.id !== FILLER_COL_ID)
      .map((gc) => gc.id as string);
    const specificCols = formatRules
      .filter((r) => r.value === '__DUPLICATES__' && r.column !== '*')
      .map((r) => r.column);
    const colsToCheck = new Set<string>([...wildcardCols, ...specificCols]);
    for (const colId of colsToCheck) {
      sets.set(colId, buildDuplicateSet(rows, colId));
    }
    return sets;
  }, [formatRules, rows, gridColumns]);

  // Index format rules by column for fast lookup: '*' rules + per-column rules
  const rulesByColumn = useMemo(() => {
    if (!formatRules || formatRules.length === 0) return null;
    const map = new Map<string, FormatRule[]>();
    for (const rule of formatRules) {
      const key = rule.column;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(rule);
    }
    return map;
  }, [formatRules]);

  // 自动滚动到指定行
  useEffect(() => {
    if (scrollToRowIndex != null && scrollToRowIndex >= 0 && gridRef.current) {
      // rowMarkerOffset=1：列 0 是行号，数据列从 1 开始
      requestAnimationFrame(() => {
        gridRef.current?.scrollTo(1, scrollToRowIndex, 'both', 0, 0);
      });
    }
  }, [scrollToRowIndex]);

  // ===== getCellContent =====
  const getCellContent = useCallback(
    ([col, row]: Item): GridCell => {
      const gridCol = gridColumns[col];
      const colId = gridCol?.id;
      if (!colId || colId === FILLER_COL_ID) {
        return {
          kind: GridCellKind.Text as any,
          data: '',
          displayData: '',
          allowOverlay: false,
          readonly: true,
        };
      }
      const rowItem = rows[row];
      const value = rowItem?.[colId];
      return valueToGridCell(value, editable);
    },
    [rows, gridColumns, editable]
  );

  // ===== drawHeader =====
  // title 格式: name|type|isPK|comment
  const drawHeader: DrawHeaderCallback = useCallback(
    (args, _drawContent) => {
      const { ctx, rect, column, isSelected, theme: t } = args;
      if (column.id === FILLER_COL_ID) return;
      const parts = (column.title || '').split('|');
      const name = parts[0] || '';
      const type = parts[1] || '';
      const isPk = parts[2] === '1';
      if (isSelected) {
        ctx.fillStyle = t.bgHeaderHasFocus;
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }
      // 第一行：字段名（加大字号 + 顶部留白）
      ctx.fillStyle = tc.textPrimary;
      ctx.font = '600 13px sans-serif';
      ctx.fillText(name, rect.x + 10, rect.y + 19);
      // 第二行：PK 标记 + 类型（与第一行间距加大到 19px）
      const secondY = rect.y + 38;
      let secondX = rect.x + 10;
      if (isPk) {
        ctx.fillStyle = tc.warning;
        ctx.font = 'bold 10px sans-serif';
        ctx.fillText('PK', secondX, secondY);
        secondX += 22;
      }
      if (type) {
        ctx.fillStyle = tc.textTertiary;
        ctx.font = '11px sans-serif';
        ctx.fillText(type, secondX, secondY);
      }
    },
    [tc, gridColumns]
  );

  // ===== drawCell =====
  const drawCell = useCallback(
    (args: any) => {
      const { cell, rect, ctx, theme: t, col, row: drawRow, hoverY } = args;
      const gridCol = gridColumns[col];
      if (!gridCol?.id || gridCol.id === FILLER_COL_ID) return;
      const rowItem = rows[drawRow];
      if (!rowItem) return;
      const raw = cell as { displayData?: string; data?: unknown };
      const display = raw.displayData ?? '';
      const dataVal = raw.data;
      const status = rowStatus?.(rowItem, drawRow);
      const modified = isCellModified?.(rowItem, gridCol.id);

      ctx.textBaseline = 'middle';
      const centerY = rect.y + rect.height / 2;

      // 行底色：自定义颜色 > 状态背景 > 斑马纹
      const rowBg = getRowColor?.(rowItem, drawRow);
      if (rowBg) {
        ctx.fillStyle = rowBg;
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      } else if (!status) {
        const stripeColor = isDark ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.024)';
        if (drawRow % 2 === 1) {
          ctx.fillStyle = stripeColor;
          ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
        }
      }
      // 状态背景（覆盖在斑马纹之上）
      if (status === 'new') {
        ctx.fillStyle = hexWithAlpha(tc.success, 0.08);
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      } else if (status === 'modified') {
        ctx.fillStyle = hexWithAlpha(tc.primary, 0.1);
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }
      if (modified) {
        ctx.fillStyle = hexWithAlpha(tc.primary, 0.06);
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }

      // 悬停行高亮：宽表横向读数时提供整行参照
      if (hoverY === drawRow) {
        ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.055)' : 'rgba(0, 0, 0, 0.04)';
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }
      // 被修改单元格：左侧 2px 主色标记，比底色更易定位
      if (modified) {
        ctx.fillStyle = tc.primary;
        ctx.fillRect(rect.x, rect.y + 4, 2, Math.max(2, rect.height - 8));
      }

      // Find/Replace match highlight
      const isCurrentMatch =
        findMatches.length > 0 &&
        currentMatchIndex >= 0 &&
        findMatches[currentMatchIndex]?.col === col &&
        findMatches[currentMatchIndex]?.row === drawRow;
      const isAnyMatch = matchSet.has(`${col},${drawRow}`);
      if (isCurrentMatch) {
        ctx.fillStyle = hexWithAlpha(tc.warning, 0.35);
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      } else if (isAnyMatch) {
        ctx.fillStyle = hexWithAlpha(tc.warning, 0.15);
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }

      // Conditional formatting: check rules and apply bg/text color overrides
      let formatBg: string | undefined;
      let formatFg: string | undefined;
      if (rulesByColumn && gridCol.id) {
        const colId = gridCol.id;
        const cellValue = isNullCell(raw) ? null : (dataVal ?? display);
        // Check '*' (all columns) rules first, then column-specific rules
        const wildcardRules = rulesByColumn.get('*');
        const columnRules = rulesByColumn.get(colId);
        const allRules = wildcardRules
          ? columnRules
            ? [...wildcardRules, ...columnRules]
            : wildcardRules
          : columnRules;
        if (allRules) {
          for (const rule of allRules) {
            const dupSet = duplicateSets.get(colId);
            if (matchFormatRule(cellValue, rule, dupSet)) {
              formatBg = rule.backgroundColor;
              formatFg = rule.textColor;
              break; // first match wins
            }
          }
        }
        if (formatBg) {
          ctx.fillStyle = formatBg;
          ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
        }
      }

      // 删除
      if (status === 'deleted') {
        ctx.font = '13px sans-serif';
        ctx.fillStyle = formatFg ?? t.textLight;
        const deletedText = fitCellText(ctx, isNullCell(raw) ? 'NULL' : display, rect.width - 20);
        ctx.fillText(deletedText, rect.x + 10, centerY);
        ctx.strokeStyle = formatFg ?? t.textLight;
        ctx.beginPath();
        ctx.moveTo(rect.x + 10, centerY);
        ctx.lineTo(rect.x + 10 + ctx.measureText(deletedText).width, centerY);
        ctx.stroke();
        return;
      }
      // Bool：勾/叉用语义色区分，避免和普通文本混在一起
      if (cell.kind === GridCellKind.Boolean) {
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = formatFg ?? (dataVal ? tc.success : tc.textTertiary);
        ctx.fillText(dataVal ? '✓' : '✗', rect.x + rect.width / 2, centerY);
        ctx.textAlign = 'start';
        return;
      }
      // NULL：弱化的斜体，区别于真实字符串 "NULL"；空串显示为空白
      if (isNullCell(raw)) {
        ctx.fillStyle = formatFg ?? t.textLight;
        ctx.font = 'italic 12.5px sans-serif';
        ctx.fillText('NULL', rect.x + 10, centerY);
        return;
      }
      // 数值右对齐：数字按位对齐，便于扫视和比较
      if (cell.kind === GridCellKind.Number || typeof dataVal === 'number') {
        ctx.fillStyle = formatFg ?? t.textDark;
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(fitCellText(ctx, display, rect.width - 20), rect.x + rect.width - 10, centerY);
        ctx.textAlign = 'start';
        return;
      }
      // 文本：超宽时裁剪加省略号，不在单元格边界硬切
      ctx.fillStyle = formatFg ?? t.textDark;
      ctx.font = '13px sans-serif';
      ctx.fillText(fitCellText(ctx, display, rect.width - 20), rect.x + 10, centerY);
    },
    [
      gridColumns,
      rows,
      rowStatus,
      isCellModified,
      isDark,
      getRowColor,
      matchSet,
      findMatches,
      currentMatchIndex,
      rulesByColumn,
      duplicateSets,
      tc,
    ]
  );

  // ===== 选择变化 =====
  const handleSelectionChange = useCallback(
    (newSelection: GridSelection) => {
      if (emptyClickTimerRef.current !== null) {
        clearTimeout(emptyClickTimerRef.current);
        emptyClickTimerRef.current = null;
      }
      // ── 整列选择 → 全列矩形选区 ──
      // glide 对纯列选区（current === undefined）不响应键入：其 keydown 里
      // "gridSelection.current === undefined 则 return"，导致"选中整列后
      // 直接打字"完全没有效果。把列选区改写为覆盖全部行的矩形选区：
      // 列高亮视觉保留（columns 不动），打字/删除走既有范围编辑路径填充整列。
      // 注：ctrl 多选不连续列时取边界矩形（本表格 rangeSelect 为单矩形，不支持多区域）。
      const colIdxs = newSelection.columns.toArray();
      if (newSelection.current === undefined && colIdxs.length > 0 && rows.length > 0) {
        let x = colIdxs[0];
        let x2 = colIdxs[0];
        for (const c of colIdxs) {
          if (c < x) x = c;
          if (c > x2) x2 = c;
        }
        newSelection = {
          ...newSelection,
          current: {
            cell: [x, 0],
            range: { x, y: 0, width: x2 - x + 1, height: rows.length },
            rangeStack: [],
          },
        };
      }
      setGridSelection(newSelection);
      // Glide 给外部的选区已经扣掉了行号列，cell[0] 是数据列下标；点在行号列上时是 -1
      const active = newSelection.current?.cell;
      reportActiveCell(
        active && active[0] >= 0 && active[1] >= 0 ? { col: active[0], row: active[1] } : null
      );
      const range = newSelection.current?.range;
      if (range && range.width * range.height > 1) {
        lastRangeRef.current = { x: range.x, y: range.y, width: range.width, height: range.height };
      } else {
        lastRangeRef.current = null;
      }
      if (onSelectionChange) {
        const indices = newSelection.rows.toArray();
        onSelectionChange(indices.map((i) => rows[i]).filter(Boolean), newSelection);
      }
    },
    [rows, onSelectionChange, reportActiveCell]
  );

  // ===== 列拖拽 =====
  // DataEditor 的索引基于当前可见列（已去隐藏、已重排），这里先换算成列 id 再上报，
  // 避免父组件按原始列序 splice 时因隐藏列导致落点错位。
  const handleColumnMoved = useCallback(
    (startIndex: number, endIndex: number) => {
      const visibleIds = gridColumns
        .filter((c) => c.id !== FILLER_COL_ID)
        .map((c) => c.id as string);
      const colId = visibleIds[startIndex];
      if (!colId || startIndex === endIndex) return;
      const next = [...visibleIds];
      next.splice(startIndex, 1);
      next.splice(Math.max(0, Math.min(endIndex, next.length)), 0, colId);
      if (onColumnOrderChange) {
        onColumnOrderChange(next);
        return;
      }
      setInternalColOrder(next);
    },
    [onColumnOrderChange, gridColumns]
  );

  // ===== 表头双击自适应列宽 =====
  // 单击仍走 onHeaderClicked（排序等由父组件决定）；320ms 内同一列第二次点击
  // 视为双击，测量表头 + 当前页所有单元格文本宽度后复用列宽回调。
  const lastHeaderClickRef = useRef<{ col: number; time: number } | null>(null);
  const autoFitColumn = useCallback(
    (colIndex: number) => {
      const col = gridColumnsRef.current[colIndex];
      if (!col || col.id === FILLER_COL_ID) return;
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx) return;
      const colId = String(col.id);
      // title 编码为 name|type|isPK|comment，表头两行分别是名称与类型
      const [name, type] = String(col.title ?? '').split('|');
      ctx.font = '600 13px sans-serif';
      let maxWidth = ctx.measureText(name ?? '').width;
      if (type) {
        ctx.font = '11px sans-serif';
        maxWidth = Math.max(maxWidth, ctx.measureText(type).width);
      }
      ctx.font = '13px sans-serif';
      for (const row of rows) {
        const value = row[colId];
        const text = value == null || value === '' ? 'NULL' : String(value);
        const w = ctx.measureText(text).width;
        if (w > maxWidth) maxWidth = w;
      }
      // 单元格左右各 10px 内边距 + 少量余量，夹在可读区间内
      const width = Math.max(80, Math.min(600, Math.ceil(maxWidth) + 26));
      if (onColumnResized) {
        onColumnResized(col, width, colIndex);
      } else {
        setInternalColWidths((prev) => ({ ...prev, [colId]: width }));
      }
    },
    [rows, onColumnResized]
  );

  const handleHeaderClicked = useCallback(
    (colIndex: number) => {
      const now = Date.now();
      const last = lastHeaderClickRef.current;
      if (last !== null && last.col === colIndex && now - last.time < 320) {
        lastHeaderClickRef.current = null;
        autoFitColumn(colIndex);
        return;
      }
      lastHeaderClickRef.current = { col: colIndex, time: now };
      onHeaderClicked?.(colIndex);
    },
    [autoFitColumn, onHeaderClicked]
  );

  // ===== 列宽调整 =====
  const handleColumnResized = useCallback(
    (col: GridColumn, newWidth: number, _colIndex: number) => {
      if (onColumnResized) {
        onColumnResized(col, newWidth, _colIndex);
        return;
      }
      setInternalColWidths((prev) => ({ ...prev, [col.id as string]: newWidth }));
    },
    [onColumnResized]
  );

  // ===== 空区域点击取消选择 =====
  const handleWrapperPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // 只有点击 wrapper 本身（空白区域）时才清空，点击单元格时不处理
      if (e.target !== e.currentTarget) return;
      if (emptyClickTimerRef.current !== null) {
        clearTimeout(emptyClickTimerRef.current);
      }
      emptyClickTimerRef.current = setTimeout(() => {
        emptyClickTimerRef.current = null;
        const cur = currentSelectionRef.current;
        const hasSelection = cur.columns.toArray().length > 0 || cur.rows.toArray().length > 0;
        if (!hasSelection) return;
        const empty: GridSelection = {
          columns: CompactSelection.empty(),
          rows: CompactSelection.empty(),
        };
        setGridSelection(empty);
        reportActiveCell(null);
        if (onSelectionChange) {
          onSelectionChange([], empty);
        }
      }, 120);
    },
    [onSelectionChange, reportActiveCell]
  );

  // ===== 编辑 =====
  // 注意：正常编辑流程由 handleCellsEdited 处理（Glide Data Grid 协议要求）。
  // 此回调仅在 Glide Data Grid 绕过 handleCellsEdited 直接调用时生效。
  const handleCellEdited = useCallback(
    ([col, row]: Item, newValue: EditableGridCell) => {
      if (!onCellEdited || !editable) return;
      const gridCol = gridColumns[col];
      if (gridCol?.id === FILLER_COL_ID) return;
      const rawVal =
        typeof newValue === 'object' && newValue !== null ? (newValue as any).data : undefined;
      const hasVal = rawVal !== undefined && rawVal !== null;
      const val = hasVal
        ? String(rawVal)
        : typeof newValue === 'object' && newValue !== null
          ? ''
          : String(newValue ?? '');
      onCellEdited(col, row, String(val));
    },
    [onCellEdited, editable, gridColumns]
  );

  // ===== 范围编辑 =====
  // Glide Data Grid 编辑器提交时只传 1 个 cell，不传范围中所有 cell。
  // 因此用 lastRangeRef（选区变化时保存）来检测范围，将值填充到选区内所有可编辑单元格。
  const handleCellsEdited = useCallback(
    (newValues: readonly { location: Item; value: EditableGridCell }[]) => {
      const rs = rangeEditRef.current;
      rs.liveRangeEditFn = null;
      rs.editingRange = null;

      if (rs.wasLiveRangeEdit) {
        rs.wasLiveRangeEdit = false;
        lastRangeRef.current = null;
        return true;
      }

      if (!onCellsEdited || !editable) return false;

      const savedRange = lastRangeRef.current;
      const isRange = savedRange !== null && newValues.length === 1;

      const extractVal = (value: EditableGridCell) =>
        typeof value === 'object' && value !== null
          ? ((value as any).data ?? '')
          : String(value ?? '');

      if (isRange) {
        lastRangeRef.current = null;
        const rawVal = extractVal(newValues[0].value);
        const edits: Array<{ col: number; row: number; value: string }> = [];
        for (let x = 0; x < savedRange.width; x++) {
          for (let y = 0; y < savedRange.height; y++) {
            const c = savedRange.x + x;
            const r = savedRange.y + y;
            if (gridColumns[c]?.id === FILLER_COL_ID) continue;
            edits.push({ col: c, row: r, value: String(rawVal) });
          }
        }
        if (edits.length === 0) return false;
        onCellsEdited(edits);
        return true;
      }

      if (onCellEdited && newValues.length <= 1) {
        const [
          {
            location: [col, row],
            value,
          },
        ] = newValues;
        if (gridColumns[col]?.id === FILLER_COL_ID) return false;
        onCellEdited(col, row, String(extractVal(value)));
        return true;
      }
      const edits = newValues
        .map(({ location: [col, row], value }) => {
          if (gridColumns[col]?.id === FILLER_COL_ID) return null;
          return { col, row, value: String(extractVal(value)) };
        })
        .filter(Boolean) as Array<{ col: number; row: number; value: string }>;
      if (edits.length === 0) return false;
      onCellsEdited(edits);
      return true;
    },
    [onCellsEdited, onCellEdited, editable, gridColumns]
  );

  // ===== 自定义内联编辑器 =====
  // 超大范围（如整列，pageSize 默认 1000）不做逐键实时填充：
  // 每次键入都对全范围 applyBatchEdit + 编辑历史入栈，代价高且撤销粒度
  // 变成"每键一次"。超过阈值只保留提交时一次性填充（走 handleCellsEdited
  // 的范围提交路径），撤销即整列一步。
  const LIVE_FILL_CELL_LIMIT = 500;
  const provideEditor: ProvideEditorCallback<GridCell> = useCallback((cell) => {
    if (cell.kind !== GridCellKind.Text && cell.kind !== GridCellKind.Number) return;
    const rs = rangeEditRef.current;
    if (rs.editingRange === null) {
      const savedRange = lastRangeRef.current;
      if (savedRange && onCellsEditedRef.current) {
        rs.editingRange = {
          x: savedRange.x,
          y: savedRange.y,
          width: savedRange.width,
          height: savedRange.height,
        };
        if (savedRange.width * savedRange.height <= LIVE_FILL_CELL_LIMIT) {
          rs.wasLiveRangeEdit = true;
          rs.liveRangeEditFn = (value: string) => {
            const range = rs.editingRange;
            if (!range) return;
            const cols = gridColumnsRef.current;
            const edits: Array<{ col: number; row: number; value: string }> = [];
            for (let x = 0; x < range.width; x++) {
              for (let y = 0; y < range.height; y++) {
                const c = range.x + x;
                const r = range.y + y;
                if (cols[c]?.id === FILLER_COL_ID) continue;
                edits.push({ col: c, row: r, value });
              }
            }
            if (edits.length > 0) onCellsEditedRef.current?.(edits);
          };
        }
      }
    }
    return {
      editor: InlineCellEditor,
      disablePadding: true,
      disableStyling: true,
    };
  }, []);

  // ===== 右键菜单 =====
  const handleContextMenu = useCallback(
    (cell: Item, event: any) => {
      if (!onCellContextMenu) return;
      const gridCol = gridColumns[cell[0]];
      if (gridCol?.id === FILLER_COL_ID) return;
      event.preventDefault?.();
      // 优先用鼠标坐标，回退到 cell bounds 左上角
      const x = typeof event?.clientX === 'number' ? event.clientX : (event?.bounds?.x ?? 0);
      const y = typeof event?.clientY === 'number' ? event.clientY : (event?.bounds?.y ?? 0);
      onCellContextMenu(cell[0], cell[1], { x, y });
    },
    [onCellContextMenu, gridColumns]
  );

  return (
    <RangeEditContext.Provider value={rangeEditRef}>
      <div
        ref={wrapperRef}
        style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }}
        onPointerDown={handleWrapperPointerDown}
      >
        <div
          style={{
            flex: 1,
            minHeight: 0,
            position: 'relative',
            /* canvas 修复：1px 微调触发网格 canvas 重建（见 forceRepaint） */
            paddingBottom: canvasNudge ? 1 : 0,
          }}
          onMouseMove={onMouseMove}
          onWheelCapture={handleWheelCapture}
        >
          <DataEditor
            ref={gridRef}
            width="100%"
            height="100%"
            columns={gridColumns}
            rows={rows.length}
            getCellContent={getCellContent}
            drawCell={drawCell}
            drawHeader={drawHeader}
            gridSelection={gridSelection}
            onGridSelectionChange={handleSelectionChange}
            onColumnMoved={handleColumnMoved}
            onColumnResize={handleColumnResized}
            onCellEdited={handleCellEdited}
            onCellsEdited={handleCellsEdited}
            onCellContextMenu={handleContextMenu}
            onHeaderClicked={handleHeaderClicked}
            onItemHovered={onItemHovered}
            onVisibleRegionChanged={(
              region: { x?: number; y?: number; width?: number; height?: number },
              tx?: number,
              ty?: number
            ) => {
              // 隐藏（尺寸归零）期间 glide 会发出 (0,0) 区域事件，只在有效区域时记录
              if ((region.width ?? 0) > 0 && (region.height ?? 0) > 0) {
                lastRegionRef.current = {
                  x: region.x ?? 0,
                  y: region.y ?? 0,
                  tx: tx ?? 0,
                  ty: ty ?? 0,
                };
              }
            }}
            onHeaderContextMenu={(colIndex, event) => {
              if (!onHeaderContextMenu) return;
              // 优先用鼠标坐标，回退到 header cell bounds 左上角
              const ev = event as any;
              const x = typeof ev?.clientX === 'number' ? ev.clientX : (ev?.bounds?.x ?? 0);
              const y = typeof ev?.clientY === 'number' ? ev.clientY : (ev?.bounds?.y ?? 0);
              onHeaderContextMenu(colIndex, { x, y });
            }}
            theme={theme}
            headerHeight={headerHeight}
            rowHeight={rowHeight}
            rowMarkers="clickable-number"
            smoothScrollX
            smoothScrollY
            rangeSelect="rect"
            keybindings={{ search: !enableFindReplace, copy: true, paste: true, selectAll: true }}
            getCellsForSelection={true}
            onPaste={onPaste}
            provideEditor={provideEditor}
          />
          {/* 表头 hover tooltip：显示字段注释
            trigger 用 fixed + 原生 mousemove 的 clientX/clientY，
            彻底避开 glide canvas 坐标系转换问题 */}
          {hoveredHeaderCol !== null &&
            (() => {
              const col = gridColumns[hoveredHeaderCol];
              if (!col) return null;
              const parts = (col.title || '').split('|');
              const name = parts[0] || '';
              const type = parts[1] || '';
              const comment = parts[3] || '';
              if (!comment) return null;
              return (
                <Tooltip
                  open
                  title={
                    <div style={{ maxWidth: 320 }}>
                      <div style={{ fontWeight: 600, marginBottom: 2 }}>{name}</div>
                      {type && (
                        <div style={{ fontSize: 11, opacity: 0.7, marginBottom: 4 }}>{type}</div>
                      )}
                      <div style={{ whiteSpace: 'pre-wrap' }}>{comment}</div>
                    </div>
                  }
                  overlayStyle={{ pointerEvents: 'none' }}
                >
                  {/* 虚拟 trigger：跟随鼠标，1x1 不可见 */}
                  <div
                    style={{
                      position: 'fixed',
                      left: mouseClient.x,
                      top: mouseClient.y,
                      width: 1,
                      height: 1,
                      pointerEvents: 'none',
                    }}
                  />
                </Tooltip>
              );
            })()}
        </div>
        {/* 查找/替换：Cmd+F 触发后以浮层出现在网格右上角，不挤压表格高度 */}
        {enableFindReplace && findVisible && (
          <div
            style={{
              position: 'absolute',
              top: 8,
              right: 12,
              zIndex: 30,
              width: 'min(560px, calc(100% - 24px))',
            }}
          >
            <FindReplaceBar
              visible={findVisible}
              onClose={handleFindClose}
              matches={findMatches}
              currentMatchIndex={currentMatchIndex}
              onNavigate={handleFindNavigate}
              onSearchChange={handleSearchChange}
            />
          </div>
        )}
      </div>
    </RangeEditContext.Provider>
  );
}

export default GlideDataTable;
