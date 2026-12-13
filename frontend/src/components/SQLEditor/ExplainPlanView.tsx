/**
 * 可视化执行计划：把 MySQL / PostgreSQL / SQLite 的 EXPLAIN 归一成一棵计划树（解析在 utils/explainPlan.ts），
 * 每个节点标出代价占比、行数和瓶颈标签，顶部列出整棵树的瓶颈，点一下定位到对应节点。
 * 认不出的格式（其它库、老版本）退回原来的表格 / 文本展示。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Segmented, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  findPlanNode,
  parsePlan,
  type PlanNode,
  type PlanSeverity,
  type ParsedPlan,
} from '../../utils/explainPlan';
import { costShareLevel, formatPlanMs, formatPlanNumber } from '../../utils/planFormat';
import type { ExplainPlanData } from './utils/explainFetch';
import { ExplainPlanGrid } from './ResultGrid';
import './explain-plan.css';

interface ExplainPlanViewProps {
  data: ExplainPlanData;
  dbType?: string;
  isDark?: boolean;
}

type ViewMode = 'graph' | 'table';

interface FlatNode {
  node: PlanNode;
  /** 每一层祖先是不是它所在层的最后一个（决定竖向引导线画多长）；最后一项是自己这一层 */
  guides: boolean[];
  /** 同一层的上一个节点（MySQL JSON 的表代价是沿嵌套循环链累计的，自身代价要减掉它） */
  prev?: PlanNode;
}

/** 一屏最多渲染这么多节点，再多先给「显示更多」：几百个节点的计划全部铺开要卡 */
const RENDER_LIMIT = 300;
/** 点瓶颈定位到节点后，高亮保留的时间 */
const FOCUS_FLASH_MS = 1600;

/** 树摊平成带缩进信息的行；collapsed 里的节点只留自己、不往下走 */
function flatten(roots: PlanNode[], collapsed: Set<string>): FlatNode[] {
  const out: FlatNode[] = [];
  const walk = (nodes: PlanNode[], guides: boolean[]) => {
    nodes.forEach((node, index) => {
      const last = index === nodes.length - 1;
      const own = [...guides, last];
      out.push({ node, guides: own, prev: index > 0 ? nodes[index - 1] : undefined });
      if (node.children.length > 0 && !collapsed.has(node.id)) walk(node.children, own);
    });
  };
  walk(roots, []);
  return out;
}

/** 节点自身最严重的标签（决定标题的颜色） */
function worstSeverity(node: PlanNode): PlanSeverity | null {
  return node.flags.some((f) => f.severity === 'bad')
    ? 'bad'
    : node.flags.length > 0
      ? 'warn'
      : null;
}

/**
 * 节点「自身」的代价，用来画占比条。数据库给的节点代价是累计的（包含子节点的），
 * 直接拿来画，连接 / 排序这类上层节点个个都是 90% 以上，看不出问题在哪：
 * - PostgreSQL：自身 = 节点代价 − 子节点代价之和，叶子就是自己的代价
 * - MySQL JSON：表节点的 prefix_cost 沿嵌套循环链累计，自身 = 本表 − 链上一张表；上层节点不画
 * - 没有 FORMAT=JSON 的 MySQL、SQLite：没有代价，不画
 */
function selfCostOf(
  node: PlanNode,
  prev: PlanNode | undefined,
  engine: ParsedPlan['engine']
): number | undefined {
  if (node.costTotal === undefined) return undefined;
  if (engine === 'mysql-json') {
    if (node.children.length > 0) return undefined;
    return prev?.costTotal !== undefined
      ? Math.max(node.costTotal - prev.costTotal, 0)
      : node.costTotal;
  }
  if (engine !== 'pg-json' && engine !== 'pg-text') return undefined;
  if (node.children.length === 0) return node.costTotal;
  const children = node.children.reduce((sum, child) => sum + (child.costTotal ?? 0), 0);
  return Math.max(node.costTotal - children, 0);
}

/** 节点上要显示的标签：同一张表的全表扫描和「未用索引」说的是一件事，只留更具体的那个 */
function visibleFlags(node: PlanNode): PlanNode['flags'] {
  return node.flags.some((f) => f.flag === 'full-scan')
    ? node.flags.filter((f) => f.flag !== 'no-index')
    : node.flags;
}

function costTextOf(node: PlanNode): string {
  if (node.costStart !== undefined && node.costTotal !== undefined) {
    return `${formatPlanNumber(node.costStart)}..${formatPlanNumber(node.costTotal)}`;
  }
  return node.costTotal !== undefined ? formatPlanNumber(node.costTotal) : '';
}

export function ExplainPlanView({ data, dbType, isDark }: ExplainPlanViewProps) {
  const { t } = useTranslation();
  const plan = useMemo<ParsedPlan>(
    () => parsePlan(data.columns, data.rows, dbType),
    [data, dbType]
  );
  const graphable = plan.engine !== 'unknown';

  // 换了一份计划就回到默认视图：能画树的用图形，认不出的直接看表格
  //（收起状态、渲染上限、定位高亮也一并重来）
  const [seen, setSeen] = useState(data);
  const [mode, setMode] = useState<ViewMode>(() => (graphable ? 'graph' : 'table'));
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [limit, setLimit] = useState(RENDER_LIMIT);
  const [focusId, setFocusId] = useState<string | null>(null);
  if (seen !== data) {
    setSeen(data);
    setMode(graphable ? 'graph' : 'table');
    setCollapsed(new Set());
    setLimit(RENDER_LIMIT);
    setFocusId(null);
  }

  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (flashTimer.current !== null) clearTimeout(flashTimer.current);
    },
    []
  );

  const flat = useMemo(() => flatten(plan.roots, collapsed), [plan, collapsed]);
  const visible = flat.slice(0, limit);

  const toggleCollapse = useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** 点瓶颈：把对应节点滚进视野并高亮一会儿 */
  const focusNode = useCallback(
    (nodeId: string) => {
      if (!findPlanNode(plan.roots, nodeId)) return;
      // 目标在收起的子树里：把它祖先的收起状态全部打开
      setCollapsed((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        const openIfNeeded = (nodes: PlanNode[]): boolean =>
          nodes.some((n) => {
            if (n.id === nodeId) return true;
            if (openIfNeeded(n.children)) {
              next.delete(n.id);
              return true;
            }
            return false;
          });
        openIfNeeded(plan.roots);
        return next;
      });
      setLimit(Number.MAX_SAFE_INTEGER);
      setFocusId(nodeId);
      if (flashTimer.current !== null) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setFocusId(null), FOCUS_FLASH_MS);
    },
    [plan.roots]
  );

  // 节点进入视野之后再滚：收起状态展开、行渲染出来都需要一次渲染
  useEffect(() => {
    if (!focusId) return;
    rowRefs.current.get(focusId)?.scrollIntoView({ block: 'center' });
  }, [focusId, flat.length]);

  const tableRows = useMemo(
    () => data.rows.map((row) => Object.fromEntries(data.columns.map((col, i) => [col, row[i]]))),
    [data]
  );

  const { summary } = plan;
  const summaryChips: Array<{ key: string; label: string; value: string }> = [];
  if (summary.totalCost !== undefined) {
    summaryChips.push({
      key: 'cost',
      label: t('common.explain.totalCost'),
      value: formatPlanNumber(summary.totalCost),
    });
  }
  if (summary.estimatedRows !== undefined) {
    summaryChips.push({
      key: 'rows',
      label: t('common.explain.estimatedRows'),
      value: formatPlanNumber(summary.estimatedRows),
    });
  }
  if (summary.actualTimeMs !== undefined) {
    summaryChips.push({
      key: 'actual',
      label: t('common.explain.actualTime'),
      value: formatPlanMs(summary.actualTimeMs),
    });
  }
  if (summary.planningTimeMs !== undefined) {
    summaryChips.push({
      key: 'planning',
      label: t('common.explain.planningTime'),
      value: formatPlanMs(summary.planningTimeMs),
    });
  }

  const renderNode = ({ node, guides, prev }: FlatNode) => {
    const selfCost = selfCostOf(node, prev, plan.engine);
    const share =
      selfCost !== undefined && summary.totalCost ? selfCost / summary.totalCost : undefined;
    const level = costShareLevel(share);
    const flags = visibleFlags(node);
    const severity = worstSeverity(node);
    const titleClass = `explain-title${severity ? ` is-${severity}` : ''}`;
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsed.has(node.id);
    const details = [
      ...node.details,
      ...(node.index ? [`${t('common.explain.index')}: ${node.index}`] : []),
    ].filter((line) => line.trim() !== '');
    const costText = costTextOf(node);

    return (
      <div
        key={node.id}
        ref={(el) => {
          if (el) rowRefs.current.set(node.id, el);
          else rowRefs.current.delete(node.id);
        }}
        className={`explain-row${focusId === node.id ? ' is-focus' : ''}`}
        data-testid="explain-node"
        data-node-id={node.id}
        data-kind={node.kind}
      >
        <span className="explain-guides" aria-hidden="true">
          {guides.map((last, i) => (
            <span key={i} className={`explain-guide${last ? ' is-last' : ''}`} />
          ))}
        </span>
        <span className={`explain-dot kind-${node.kind}`} aria-hidden="true" />
        <span className="explain-main">
          <span className="explain-line">
            {hasChildren ? (
              <button
                type="button"
                className={`${titleClass} is-toggle`}
                onClick={() => toggleCollapse(node.id)}
                aria-expanded={!isCollapsed}
                data-testid="explain-node-toggle"
              >
                <span
                  className={`explain-caret${isCollapsed ? ' is-collapsed' : ''}`}
                  aria-hidden="true"
                />
                {node.title}
              </button>
            ) : (
              <span className={titleClass}>{node.title}</span>
            )}
            {node.subtitle && <span className="explain-subtitle">{node.subtitle}</span>}
          </span>
          <span className="explain-metrics">
            {share !== undefined && costText && (
              <span className={`explain-metric explain-cost ${level}`}>
                <span className={`explain-costbar ${level}`}>
                  <i style={{ width: `${Math.max(3, Math.min(100, share * 100))}%` }} />
                </span>
                {costText}
              </span>
            )}
            {node.rows !== undefined && (
              <span className="explain-metric">
                {t('common.explain.rows')} {formatPlanNumber(node.rows)}
              </span>
            )}
            {node.loops !== undefined && node.loops !== 1 && (
              <span className="explain-metric">×{formatPlanNumber(node.loops)}</span>
            )}
            {node.actualTimeTotal !== undefined && (
              <span className="explain-metric">
                {t('common.explain.actual')} {formatPlanMs(node.actualTimeTotal)}
                {node.actualRows !== undefined &&
                  ` · ${formatPlanNumber(node.actualRows)} ${t('common.explain.rows')}`}
              </span>
            )}
          </span>
          {flags.length > 0 && (
            <span className="explain-flags">
              {flags.map((flag, i) => (
                <Tag
                  key={`${flag.flag}-${i}`}
                  className={`explain-flag is-${flag.severity}`}
                  data-testid="explain-flag"
                  data-flag={flag.flag}
                >
                  {t(`common.explain.flag.${flag.flag}`)}
                  {flag.detail && <span className="explain-flag-detail">{flag.detail}</span>}
                </Tag>
              ))}
            </span>
          )}
          {details.length > 0 && <Details lines={details} />}
        </span>
      </div>
    );
  };

  return (
    <div className="explain-view" data-testid="explain-view" data-engine={plan.engine}>
      <div className="explain-head">
        {graphable ? (
          <Segmented
            size="small"
            value={mode}
            onChange={(v) => setMode(v as ViewMode)}
            data-testid="explain-mode"
            options={[
              { label: t('common.explain.viewGraph'), value: 'graph' },
              { label: t('common.explain.viewTable'), value: 'table' },
            ]}
          />
        ) : (
          <span className="explain-engine">{t('common.explain.unstructured')}</span>
        )}
        <span className="explain-engine">{t(`common.explain.engine.${plan.engine}`)}</span>
        {summary.hasActual && (
          <Tag className="explain-tag is-analyze">{t('common.explain.analyzeTag')}</Tag>
        )}
        {mode === 'graph' && summaryChips.length > 0 && (
          <span className="explain-summary" data-testid="explain-summary">
            {summaryChips.map((chip) => (
              <span key={chip.key} className="explain-chip">
                <span className="explain-chip-label">{chip.label}</span>
                <span className="explain-chip-value">{chip.value}</span>
              </span>
            ))}
          </span>
        )}
      </div>

      {mode === 'graph' && graphable ? (
        <>
          <div className="explain-hotspots" data-testid="explain-hotspots">
            {plan.hotspots.length === 0 ? (
              <span className="explain-hotspots-empty">{t('common.explain.noHotspot')}</span>
            ) : (
              plan.hotspots.map(({ nodeId, flag }) => {
                const node = findPlanNode(plan.roots, nodeId);
                // 和全表扫描重复的「未用索引」不再单列
                if (flag.flag === 'no-index' && node?.flags.some((f) => f.flag === 'full-scan')) {
                  return null;
                }
                return (
                  <button
                    key={`${nodeId}-${flag.flag}`}
                    type="button"
                    className={`explain-hotspot is-${flag.severity}`}
                    onClick={() => focusNode(nodeId)}
                    data-testid="explain-hotspot"
                    data-flag={flag.flag}
                    title={node?.title}
                  >
                    <i className="explain-hotspot-dot" aria-hidden="true" />
                    {t(`common.explain.flag.${flag.flag}`)}
                    {node && (
                      <span className="explain-hotspot-node">
                        {node.title}
                        {node.subtitle && ` ${node.subtitle}`}
                      </span>
                    )}
                    {flag.detail && <span className="explain-hotspot-detail">{flag.detail}</span>}
                  </button>
                );
              })
            )}
          </div>
          <div className="explain-tree" data-testid="explain-tree">
            {visible.map(renderNode)}
            {flat.length > visible.length && (
              <Button
                className="explain-more"
                size="small"
                onClick={() => setLimit((n) => n + RENDER_LIMIT)}
              >
                {t('common.explain.showMore', { count: flat.length - visible.length })}
              </Button>
            )}
          </div>
        </>
      ) : (
        <ExplainPlanGrid data={tableRows} isDark={isDark} />
      )}
    </div>
  );
}

/** 节点下方的属性行（键: 值），默认收起，点「详情」展开 */
function Details({ lines }: { lines: string[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="explain-details-wrap">
      <button
        type="button"
        className="explain-details-toggle"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-testid="explain-details-toggle"
      >
        {open
          ? t('common.explain.hideDetails')
          : `${t('common.explain.details')} (${lines.length})`}
      </button>
      {open && (
        <pre className="explain-details" data-testid="explain-details">
          {lines.join('\n')}
        </pre>
      )}
    </div>
  );
}
