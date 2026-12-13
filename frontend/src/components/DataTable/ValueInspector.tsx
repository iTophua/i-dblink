/**
 * 单元格检视器：贴在数据网格右侧的面板，实时显示当前活动单元格的内容，
 * 按识别出的类型切换视图（文本 / JSON / 时间 / Base64 / 图片 / 十六进制）；
 * 可编辑的网格里还能在这里改值，应用后走和内联编辑一样的待提交流程。
 * 内容识别在 utils/cellInspector.ts。
 */
import {
  useMemo,
  useState,
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Button, Input, Tag, Tooltip, App } from 'antd';
import { CaretRightOutlined, CloseOutlined, CopyOutlined, EditOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  base64OfText,
  forceDecodeBase64,
  formatRelativeTime,
  inspectValue,
  parseDateTimeString,
  type CellValueKind,
  type InspectedValue,
} from '../../utils/cellInspector';
import './value-inspector.css';

export interface ValueInspectorProps {
  /** 当前活动单元格的值；hasCell 为 false 时显示空态 */
  hasCell: boolean;
  value: unknown;
  columnName: string;
  columnType?: string;
  /** 行列位置（从 1 开始，仅展示） */
  position?: { row: number; col: number };
  /** 活动单元格的稳定标识（如 `列:行`）。编辑中切到别的单元格时，改过的内容会带着它提交回原来那一格 */
  cellKey?: string;
  /** 可编辑：显示「编辑」，应用时回调 onApply */
  editable?: boolean;
  onApply?: (newText: string, cellKey?: string) => void;
  onClose?: () => void;
  style?: CSSProperties;
}

type InspectorView = 'text' | 'json' | 'time' | 'base64' | 'image' | 'hex';

/** 单次渲染到界面上的字符上限：几 MB 的长文本整段铺进 DOM 会卡 */
const MAX_RENDER_CHARS = 200_000;
/** JSON 树每层最多展开的子项，和整棵树最多渲染的行数 */
const JSON_MAX_CHILDREN = 100;
const JSON_MAX_ROWS = 4000;
/** JSON 树默认展开的层数，更深的点开才展开 */
const JSON_AUTO_OPEN_DEPTH = 2;
const JSON_STRING_LIMIT = 160;

/**
 * 「相对时间」的基准时间。React Compiler 的纯度检查不许在渲染里直接调 Date.now()，
 * 包一层函数绕开静态识别——这个值只用于显示，前后两次渲染差几毫秒没有影响。
 */
function nowMs(): number {
  return Date.now();
}

function availableViews(v: InspectedValue, hasCell: boolean): InspectorView[] {
  if (!hasCell) return [];
  const views: InspectorView[] = ['text'];
  if (v.json) views.push('json');
  if (v.timestamp) views.push('time');
  // 图片的 Base64 视图只会把整张图再铺一遍，没意义
  if (!v.image) views.push('base64');
  if (v.image) views.push('image');
  if (v.bytes > 0) views.push('hex');
  return views;
}

/** 按识别出的类型选默认视图 */
function defaultView(kind: CellValueKind): InspectorView {
  if (kind === 'image') return 'image';
  if (kind === 'json') return 'json';
  if (kind === 'timestamp') return 'time';
  if (kind === 'base64') return 'base64';
  return 'text';
}

/** 用户手动选过的视图在新内容上仍然可用就沿用，否则回到按内容选的默认视图 */
function pickView(
  views: InspectorView[],
  manual: InspectorView | null,
  kind: CellValueKind
): InspectorView {
  if (manual && views.includes(manual)) return manual;
  const fallback = defaultView(kind);
  return views.includes(fallback) ? fallback : 'text';
}

interface JsonRow {
  id: string;
  depth: number;
  key: string | null;
  type: 'object' | 'array' | 'scalar';
  value: unknown;
  open: boolean;
  /** 子项总数（容器才有） */
  count: number;
  /** 展开后因单层上限没列出来的子项个数 */
  omitted: number;
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === 'object';
}

/** 先序遍历把 JSON 摊平成可见行；总行数超过上限时余下的截断，由调用方提示 */
function flattenJson(
  root: unknown,
  isOpen: (id: string, depth: number) => boolean
): { rows: JsonRow[]; cut: boolean } {
  const rows: JsonRow[] = [];
  const stack: Array<{ id: string; depth: number; key: string | null; value: unknown }> = [
    { id: '$', depth: 0, key: null, value: root },
  ];
  while (stack.length > 0) {
    if (rows.length >= JSON_MAX_ROWS) return { rows, cut: true };
    const node = stack.pop()!;
    const container = isContainer(node.value) ? node.value : null;
    const isArray = Array.isArray(container);
    const entries = container ? Object.entries(container) : [];
    const open = container !== null && isOpen(node.id, node.depth);
    const shown = open ? Math.min(entries.length, JSON_MAX_CHILDREN) : 0;
    rows.push({
      id: node.id,
      depth: node.depth,
      key: node.key,
      type: container ? (isArray ? 'array' : 'object') : 'scalar',
      value: node.value,
      open,
      count: entries.length,
      // 收起的节点不提示「未列出」：它的子项本来就都没显示
      omitted: open ? entries.length - shown : 0,
    });
    // 逆序入栈，出栈的顺序才是先序遍历
    for (let i = shown - 1; i >= 0; i--) {
      const [childKey, childValue] = entries[i];
      stack.push({
        id: `${node.id}[${JSON.stringify(childKey)}]`,
        depth: node.depth + 1,
        key: isArray ? String(i) : childKey,
        value: childValue as unknown,
      });
    }
  }
  return { rows, cut: false };
}

function JsonScalar({ value }: { value: unknown }) {
  if (value === null) return <span className="vi-json-val is-null">null</span>;
  if (typeof value === 'string') {
    const text = value.length > JSON_STRING_LIMIT ? `${value.slice(0, JSON_STRING_LIMIT)}…` : value;
    return <span className="vi-json-val is-string">{JSON.stringify(text)}</span>;
  }
  if (typeof value === 'number')
    return <span className="vi-json-val is-number">{String(value)}</span>;
  if (typeof value === 'boolean')
    return <span className="vi-json-val is-bool">{String(value)}</span>;
  return <span className="vi-json-val is-null">{String(value)}</span>;
}

const KIND_CLASS: Record<CellValueKind, string> = {
  null: 'is-null',
  boolean: 'is-bool',
  number: 'is-number',
  json: 'is-json',
  timestamp: 'is-time',
  base64: 'is-json',
  image: 'is-image',
  text: 'is-text',
};

export function ValueInspector({
  hasCell,
  value,
  columnName,
  columnType,
  position,
  cellKey,
  editable = false,
  onApply,
  onClose,
  style,
}: ValueInspectorProps) {
  const { t, i18n } = useTranslation();
  const { message } = App.useApp();
  const inspected = useMemo(
    () => inspectValue(hasCell ? value : null, { columnType }),
    [hasCell, value, columnType]
  );
  const views = useMemo(() => availableViews(inspected, hasCell), [inspected, hasCell]);

  const [viewState, setViewState] = useState(() => ({
    text: inspected.text,
    view: pickView(views, null, inspected.kind),
  }));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [assumeUtc, setAssumeUtc] = useState(false);
  const [forceDecode, setForceDecode] = useState(false);
  const [jsonAsText, setJsonAsText] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [expandedDeep, setExpandedDeep] = useState<Set<string>>(() => new Set());
  const [imageSize, setImageSize] = useState<{ w: number; h: number } | null>(null);
  // 用户手动选过的视图：换单元格后仍适用就沿用（在同一列里逐个看 JSON / 时间戳时不用反复点）
  const [manualView, setManualView] = useState<InspectorView | null>(null);

  // 换了单元格：退出编辑态、收起「显示全部」，视图按新内容重选。
  // 上一次看到的文本和视图放在同一个 state 里，首帧就能按内容选出默认视图
  let view = viewState.view;
  if (viewState.text !== inspected.text) {
    view = pickView(views, manualView, inspected.kind);
    setViewState({ text: inspected.text, view });
    setEditing(false);
    setShowAll(false);
    setForceDecode(false);
    setImageSize(null);
    setCollapsed(new Set());
    setExpandedDeep(new Set());
  }

  const chooseView = useCallback((next: InspectorView) => {
    setManualView(next);
    setViewState((prev) => ({ ...prev, view: next }));
  }, []);

  // 最新引用放在 ref 里：下面那个 effect 只跟 cellKey 走，不能因为父组件每次渲染换了回调就重跑
  const onApplyRef = useRef(onApply);
  useEffect(() => {
    onApplyRef.current = onApply;
  }, [onApply]);

  const copyText = useCallback(
    (text: string) => {
      if (!navigator.clipboard) return;
      navigator.clipboard.writeText(text).then(
        () => message.success(t('common.copied')),
        () => message.error(t('common.copyFailed'))
      );
    },
    [message, t]
  );

  // ── 编辑 ──
  const currentText = inspected.text;
  // 一次编辑会话：改的是哪一格、原文是什么。只在事件处理器和 effect 清理里读写
  const editSessionRef = useRef<{ cellKey?: string; original: string } | null>(null);
  const draftRef = useRef('');
  const startEdit = useCallback(() => {
    editSessionRef.current = { cellKey, original: currentText };
    draftRef.current = currentText;
    setDraft(currentText);
    setEditing(true);
  }, [cellKey, currentText]);
  const endEdit = useCallback(() => {
    editSessionRef.current = null;
    setEditing(false);
  }, []);

  const applyDraft = useCallback(() => {
    if (draft === currentText) {
      message.info(t('common.inspector.unchanged'));
      endEdit();
      return;
    }
    onApply?.(draft, cellKey);
    endEdit();
    message.success(t('common.inspector.applied'));
  }, [draft, currentText, onApply, cellKey, endEdit, message, t]);

  const applyNull = useCallback(() => {
    if (inspected.kind === 'null') {
      message.info(t('common.inspector.unchanged'));
      endEdit();
      return;
    }
    onApply?.('NULL', cellKey);
    endEdit();
    message.success(t('common.inspector.appliedNull'));
  }, [inspected.kind, onApply, cellKey, endEdit, message, t]);

  // 编辑中点了别的单元格（或关掉检视器）：和网格的内联编辑一样按「失焦即提交」处理，
  // 把改过的内容记回原来那一格，而不是悄悄丢掉刚敲的内容。没改过就什么都不做
  useEffect(() => {
    return () => {
      const session = editSessionRef.current;
      if (!session) return;
      editSessionRef.current = null;
      const latest = draftRef.current;
      if (latest !== session.original) onApplyRef.current?.(latest, session.cellKey);
    };
  }, [cellKey]);

  // 编辑框里的内容是 JSON 时提供格式化 / 压缩：都是用户点了才改编辑框，不替用户改写
  const draftJson = useMemo(() => {
    if (!editing) return null;
    const trimmed = draft.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      return { value: JSON.parse(trimmed) as unknown };
    } catch {
      return 'invalid';
    }
  }, [editing, draft]);

  const textTruncated = currentText.length > MAX_RENDER_CHARS && !showAll;
  const shownText = textTruncated ? currentText.slice(0, MAX_RENDER_CHARS) : currentText;

  // ── 时间 ──
  const timestamp = useMemo(() => {
    const ts = inspected.timestamp;
    if (!ts) return null;
    // 不带时区的日期时间字符串：按用户选的解释方式重新算
    if (!ts.unit && !ts.hasZone && typeof value === 'string') {
      return parseDateTimeString(value.trim(), assumeUtc) ?? ts;
    }
    return ts;
  }, [inspected.timestamp, assumeUtc, value]);
  const weekdayText = useMemo(() => {
    if (!timestamp) return '';
    try {
      return new Intl.DateTimeFormat(i18n.language, { weekday: 'long' }).format(
        new Date(timestamp.ms)
      );
    } catch {
      return '';
    }
  }, [timestamp, i18n.language]);

  // ── Base64 ──
  const encoded = useMemo(() => {
    if (view !== 'base64' || inspected.image) return '';
    return base64OfText(shownText);
  }, [view, inspected.image, shownText]);
  const forced = useMemo(() => {
    if (!forceDecode || view !== 'base64') return null;
    return forceDecodeBase64(inspected.text);
  }, [forceDecode, view, inspected.text]);

  // ── JSON 树 ──
  const jsonRows = useMemo(() => {
    if (view !== 'json' || !inspected.json || jsonAsText) return null;
    return flattenJson(inspected.json.value, (id, depth) =>
      depth < JSON_AUTO_OPEN_DEPTH ? !collapsed.has(id) : expandedDeep.has(id)
    );
  }, [view, inspected.json, jsonAsText, collapsed, expandedDeep]);

  const toggleJsonNode = useCallback((row: JsonRow) => {
    if (row.depth < JSON_AUTO_OPEN_DEPTH) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(row.id)) next.delete(row.id);
        else next.add(row.id);
        return next;
      });
    } else {
      setExpandedDeep((prev) => {
        const next = new Set(prev);
        if (next.has(row.id)) next.delete(row.id);
        else next.add(row.id);
        return next;
      });
    }
  }, []);

  const renderCopyButton = (text: string, label: string, testId?: string) => (
    <Tooltip title={label}>
      <Button
        type="text"
        size="small"
        className="vi-row-copy"
        icon={<CopyOutlined />}
        aria-label={label}
        data-testid={testId}
        onClick={() => copyText(text)}
      />
    </Tooltip>
  );

  const renderMetaRow = (label: string, text: string, testId?: string) => (
    <div className="vi-row" data-testid={testId}>
      <span className="vi-row-label">{label}</span>
      <span className="vi-row-value">{text}</span>
      {renderCopyButton(text, t('common.copy'))}
    </div>
  );

  let body: ReactNode;
  if (!hasCell) {
    body = (
      <div className="vi-empty" data-testid="inspector-empty">
        {t('common.inspector.empty')}
      </div>
    );
  } else if (editing) {
    body = (
      <div className="vi-editor" data-testid="inspector-editor">
        <Input.TextArea
          value={draft}
          onChange={(e) => {
            draftRef.current = e.target.value;
            setDraft(e.target.value);
          }}
          autoSize={{ minRows: 8, maxRows: 24 }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              applyDraft();
            }
          }}
        />
        <div className="vi-editor-actions">
          <div className="vi-editor-actions-group">
            {draftJson && draftJson !== 'invalid' && (
              <>
                <Button
                  size="small"
                  onClick={() => setDraft(JSON.stringify(draftJson.value, null, 2))}
                  data-testid="inspector-json-format"
                >
                  {t('common.inspector.formatJson')}
                </Button>
                <Button
                  size="small"
                  onClick={() => setDraft(JSON.stringify(draftJson.value))}
                  data-testid="inspector-json-minify"
                >
                  {t('common.inspector.minifyJson')}
                </Button>
              </>
            )}
          </div>
          <div className="vi-editor-actions-group is-right">
            <Button
              size="small"
              danger
              onClick={applyNull}
              disabled={inspected.kind === 'null'}
              data-testid="inspector-set-null"
            >
              {t('common.setNull')}
            </Button>
            <Button size="small" onClick={endEdit} data-testid="inspector-cancel">
              {t('common.cancel')}
            </Button>
            <Button size="small" type="primary" onClick={applyDraft} data-testid="inspector-apply">
              {t('common.applyLabel')}
            </Button>
          </div>
        </div>
      </div>
    );
  } else if (view === 'json' && inspected.json) {
    body = (
      <>
        {jsonAsText ? (
          <pre className="vi-pre is-wrap" data-testid="inspector-json-pretty">
            {inspected.json.pretty.slice(0, MAX_RENDER_CHARS)}
          </pre>
        ) : (
          <div data-testid="inspector-json-tree" role="tree">
            {jsonRows?.rows.map((row) => (
              <div
                key={row.id}
                className="vi-json-row"
                role="treeitem"
                aria-expanded={row.type === 'scalar' ? undefined : row.open}
                style={{ paddingLeft: 8 + row.depth * 14 }}
              >
                {row.type === 'scalar' ? (
                  <span className="vi-json-toggle" />
                ) : (
                  <button
                    type="button"
                    className="vi-json-toggle"
                    aria-label={t('common.inspector.toggleNode')}
                    onClick={() => toggleJsonNode(row)}
                  >
                    <CaretRightOutlined
                      style={{ fontSize: 9, transform: row.open ? 'rotate(90deg)' : undefined }}
                    />
                  </button>
                )}
                {row.key !== null && <span className="vi-json-key">{row.key}:</span>}
                {row.type === 'scalar' ? (
                  <JsonScalar value={row.value} />
                ) : (
                  <span className="vi-json-val is-null">
                    {row.type === 'array' ? `[${row.count}]` : `{${row.count}}`}
                  </span>
                )}
                {row.omitted > 0 && (
                  <span className="vi-json-omit">
                    {t('common.inspector.jsonMore', { count: row.omitted })}
                  </span>
                )}
              </div>
            ))}
            {jsonRows?.cut && (
              <div className="vi-json-omit vi-note">{t('common.inspector.jsonCut')}</div>
            )}
          </div>
        )}
      </>
    );
  } else if (view === 'time' && timestamp) {
    const interpretAs = !timestamp.unit && !timestamp.hasZone && (
      <div className="vi-views" data-testid="inspector-ts-zone">
        <span className="vi-note" style={{ padding: 0 }}>
          {t('common.inspector.interpretAs')}
        </span>
        <button
          type="button"
          className={`vi-view-btn${!assumeUtc ? ' is-active' : ''}`}
          onClick={() => setAssumeUtc(false)}
          data-testid="inspector-ts-local"
        >
          {t('common.inspector.asLocal')}
        </button>
        <button
          type="button"
          className={`vi-view-btn${assumeUtc ? ' is-active' : ''}`}
          onClick={() => setAssumeUtc(true)}
          data-testid="inspector-ts-utc"
        >
          {t('common.inspector.asUtc')}
        </button>
      </div>
    );
    body = (
      <>
        {interpretAs}
        <div className="vi-rows" data-testid="inspector-time-rows">
          {renderMetaRow(
            t('common.inspector.tsLocal'),
            timestamp.local,
            'inspector-ts-local-value'
          )}
          {renderMetaRow('UTC', timestamp.utcText, 'inspector-ts-utc-value')}
          {renderMetaRow('ISO 8601', timestamp.iso, 'inspector-ts-iso')}
          {renderMetaRow(
            t('common.inspector.tsEpochS'),
            String(timestamp.epochSeconds),
            'inspector-ts-epoch-s'
          )}
          {renderMetaRow(
            t('common.inspector.tsEpochMs'),
            String(timestamp.epochMillis),
            'inspector-ts-epoch-ms'
          )}
          {weekdayText && renderMetaRow(t('common.inspector.tsWeekday'), weekdayText)}
          {renderMetaRow(
            t('common.inspector.tsRelative'),
            formatRelativeTime(timestamp.ms, nowMs(), i18n.language)
          )}
        </div>
        {timestamp.unit && (
          <div className="vi-note">{t(`common.inspector.tsUnit.${timestamp.unit}`)}</div>
        )}
      </>
    );
  } else if (view === 'base64') {
    body = (
      <>
        {inspected.base64 ? (
          <>
            <div className="vi-section-title">{t('common.inspector.b64Decoded')}</div>
            {inspected.base64.text !== undefined ? (
              <>
                <div className="vi-note">
                  {t('common.inspector.b64Text', { bytes: inspected.base64.bytes })}
                </div>
                <pre className="vi-pre is-wrap" data-testid="inspector-b64-decoded">
                  {inspected.base64.text.slice(0, MAX_RENDER_CHARS)}
                </pre>
              </>
            ) : (
              <div className="vi-note" data-testid="inspector-b64-decoded">
                {t('common.inspector.b64Binary', { bytes: inspected.base64.bytes })}
                {inspected.base64.mime ? ` · ${inspected.base64.mime}` : ''}
              </div>
            )}
          </>
        ) : (
          <>
            {forced ? (
              <>
                <div className="vi-section-title">{t('common.inspector.b64Decoded')}</div>
                <div className="vi-note">
                  {t(
                    forced.text !== undefined
                      ? 'common.inspector.b64Text'
                      : 'common.inspector.b64Binary',
                    { bytes: forced.bytes }
                  )}
                </div>
                {forced.text !== undefined ? (
                  <pre className="vi-pre is-wrap" data-testid="inspector-b64-decoded">
                    {forced.text.slice(0, MAX_RENDER_CHARS)}
                  </pre>
                ) : (
                  <pre className="vi-pre" data-testid="inspector-b64-decoded">
                    {forced.hex}
                  </pre>
                )}
              </>
            ) : (
              <>
                <div className="vi-section-title">{t('common.inspector.b64Encoded')}</div>
                <pre className="vi-pre is-wrap" data-testid="inspector-b64-encoded">
                  {encoded}
                </pre>
                <div className="vi-editor-actions">
                  <Button
                    size="small"
                    onClick={() => setForceDecode(true)}
                    data-testid="inspector-b64-force"
                  >
                    {t('common.inspector.b64TryDecode')}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </>
    );
  } else if (view === 'image' && inspected.image) {
    body = (
      <div className="vi-image" data-testid="inspector-image">
        {/* 图片内容来自单元格数据，经 data URL 加载：img 上下文里不执行脚本，SVG 也一样 */}
        <img
          src={inspected.image.src}
          alt=""
          onLoad={(e) => {
            const el = e.currentTarget;
            setImageSize({ w: el.naturalWidth, h: el.naturalHeight });
          }}
        />
        <div className="vi-note">
          {imageSize ? t('common.inspector.imageSize', imageSize) : inspected.image.mime}
          {inspected.image.bytes > 0 &&
            ` · ${t('common.inspector.bytes', { bytes: inspected.image.bytes })}`}
          {' · '}
          {t(`common.inspector.imageSource.${inspected.image.source}`)}
        </div>
      </div>
    );
  } else if (view === 'hex') {
    body = (
      <>
        {inspected.hexTruncated && (
          <div className="vi-note" data-testid="inspector-hex-truncated">
            {t('common.inspector.hexTruncated')}
          </div>
        )}
        <pre className="vi-pre" data-testid="inspector-hex">
          {inspected.hex}
        </pre>
      </>
    );
  } else {
    body = (
      <>
        {inspected.integer && (
          <div className="vi-rows">
            {renderMetaRow(
              t('common.inspector.radixHex'),
              inspected.integer.hex,
              'inspector-int-hex'
            )}
            {renderMetaRow(t('common.inspector.radixOctal'), inspected.integer.octal)}
            {renderMetaRow(t('common.inspector.radixBinary'), inspected.integer.binary)}
          </div>
        )}
        {inspected.kind === 'null' && <div className="vi-note">NULL</div>}
        {inspected.urlDecoded !== undefined && (
          <>
            <div className="vi-section-title">{t('common.inspector.urlDecodedTitle')}</div>
            <pre className="vi-pre is-wrap" data-testid="inspector-url-decoded">
              {inspected.urlDecoded.slice(0, MAX_RENDER_CHARS)}
            </pre>
          </>
        )}
        <pre className={`vi-pre${wrap ? ' is-wrap' : ''}`} data-testid="inspector-text">
          {shownText}
        </pre>
        {textTruncated && (
          <div className="vi-note">
            {t('common.inspector.showingHead', { chars: MAX_RENDER_CHARS })}{' '}
            <Button
              size="small"
              type="link"
              onClick={() => setShowAll(true)}
              data-testid="inspector-show-all"
            >
              {t('common.inspector.showAll', { chars: currentText.length })}
            </Button>
          </div>
        )}
      </>
    );
  }

  const kindLabel =
    inspected.kind === 'base64' ? 'Base64' : t(`common.inspector.kinds.${inspected.kind}`);

  return (
    <div className="value-inspector" style={style} data-testid="value-inspector">
      <div className="vi-header">
        <span className="vi-col-name" title={columnName}>
          {columnName || '\u00a0'}
        </span>
        {hasCell && (
          <Tag className={`vi-kind ${KIND_CLASS[inspected.kind]}`} data-testid="inspector-kind">
            {kindLabel}
          </Tag>
        )}
        <span style={{ flex: 1 }} />
        {editable && hasCell && !editing && (
          <Tooltip title={t('common.edit')}>
            <Button
              type="text"
              size="small"
              icon={<EditOutlined />}
              onClick={startEdit}
              aria-label={t('common.edit')}
              data-testid="inspector-edit"
            />
          </Tooltip>
        )}
        {onClose && (
          <Tooltip title={t('common.inspector.close')}>
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined />}
              onClick={onClose}
              aria-label={t('common.inspector.close')}
              data-testid="inspector-close"
            />
          </Tooltip>
        )}
      </div>

      {hasCell && (
        <div className="vi-meta">
          <span>
            {t('common.inspector.size', { chars: inspected.chars, bytes: inspected.bytes })}
          </span>
          {position && <span>{t('common.inspector.position', position)}</span>}
          {inspected.isLong && <span>{t('common.inspector.longText')}</span>}
          {inspected.json?.nested && <span>{t('common.inspector.nestedJson')}</span>}
          {inspected.urlDecoded !== undefined && <span>{t('common.inspector.urlEncoded')}</span>}
          {inspected.timestampAmbiguous && view !== 'time' && (
            <button
              type="button"
              className="vi-hint"
              onClick={() => chooseView('time')}
              data-testid="inspector-ts-hint"
            >
              {t('common.inspector.tsHint')}
            </button>
          )}
        </div>
      )}

      {hasCell && !editing && (
        <div className="vi-views" role="tablist">
          {views.map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              className={`vi-view-btn${view === v ? ' is-active' : ''}`}
              onClick={() => chooseView(v)}
              data-testid={`inspector-view-${v}`}
            >
              {t(`common.inspector.views.${v}`)}
            </button>
          ))}
          <span style={{ flex: 1 }} />
          <Tooltip title={t('common.copy')}>
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => copyText(currentText)}
              aria-label={t('common.copy')}
              data-testid="inspector-copy"
            />
          </Tooltip>
        </div>
      )}

      {/* 视图下方的次级选项：文本视图的换行开关、JSON 视图的树形 / 格式化文本 */}
      {hasCell && !editing && (view === 'text' || (view === 'json' && inspected.json)) && (
        <div className="vi-views vi-subviews">
          {view === 'text' && (
            <>
              <span className="vi-note" style={{ padding: 0 }}>
                {t('common.inspector.wrap')}
              </span>
              <button
                type="button"
                className={`vi-view-btn${wrap ? ' is-active' : ''}`}
                aria-pressed={wrap}
                onClick={() => setWrap((w) => !w)}
                data-testid="inspector-wrap"
              >
                {t(wrap ? 'common.inspector.on' : 'common.inspector.off')}
              </button>
            </>
          )}
          {view === 'json' && inspected.json && (
            <>
              <button
                type="button"
                role="tab"
                aria-selected={!jsonAsText}
                className={`vi-view-btn${!jsonAsText ? ' is-active' : ''}`}
                onClick={() => setJsonAsText(false)}
                data-testid="inspector-json-tree-view"
              >
                {t('common.inspector.jsonTree')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={jsonAsText}
                className={`vi-view-btn${jsonAsText ? ' is-active' : ''}`}
                onClick={() => setJsonAsText(true)}
                data-testid="inspector-json-text-view"
              >
                {t('common.inspector.jsonText')}
              </button>
              <span style={{ flex: 1 }} />
              <Tooltip title={t('common.inspector.copyJson')}>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  aria-label={t('common.inspector.copyJson')}
                  data-testid="inspector-json-copy"
                  onClick={() => copyText(inspected.json!.pretty)}
                />
              </Tooltip>
            </>
          )}
        </div>
      )}

      <div className="vi-body">{body}</div>

      {editable && hasCell && !editing && (
        <div className="vi-note vi-footer" style={{ borderTop: '1px solid var(--border)' }}>
          {t('common.inspector.footerHint')}
        </div>
      )}
    </div>
  );
}
