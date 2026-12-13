import React, { useState, useMemo, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { Tag, Spin, Button, Space, Tooltip, App, Dropdown } from 'antd';
import { appModal } from '../utils/appModal';
import { qualifiedTableName } from '../utils/qualifiedName';
import { GlobalInput } from './GlobalInput';
import { TableDetailSidebar } from './TableDetailSidebar';
import { EnhancedEmptyState } from './LoadingStates';
import { useTranslation } from 'react-i18next';
import {
  TableOutlined,
  EyeOutlined,
  SearchOutlined,
  ApartmentOutlined,
  ReloadOutlined,
  AppstoreOutlined,
  UnorderedListOutlined,
  FolderOpenOutlined,
  EditOutlined,
  PlusOutlined,
  DeleteOutlined,
  DatabaseOutlined,
  ImportOutlined,
  ExportOutlined,
  ClearOutlined,
  CopyOutlined,
  CodeOutlined,
  InfoCircleOutlined,
  FileTextOutlined,
} from '@ant-design/icons';
import { useAppStore } from '../stores/appStore';
import { useDatabase } from '../hooks/useApi';
import { isMongoDBType, isMySQLFamilyType, isPostgresFamilyType } from '../utils/dbTypes';
import { isBaseTable, isView } from './ConnectionTree/utils/tableTypeHelpers';
import { promptCreateMongoCollection } from './ConnectionTree/utils/nosqlPrompts';

const VIEW_MODE_STORAGE_KEY = 'tablelist-viewmode';
const COLUMN_WIDTHS_STORAGE_KEY = 'tablelist-col-widths';
const SHOW_DETAIL_STORAGE_KEY = 'tablelist-show-detail';
const DETAIL_WIDTH_STORAGE_KEY = 'tablelist-detail-width';

function getInitialViewMode(): 'list' | 'grid' {
  try {
    const saved = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (saved === 'list' || saved === 'grid') {
      return saved;
    }
  } catch {
    // Ignore localStorage errors
  }
  return 'list';
}

function getInitialShowDetail(): boolean {
  try {
    const saved = localStorage.getItem(SHOW_DETAIL_STORAGE_KEY);
    return saved === 'true';
  } catch {
    return false;
  }
}

function getInitialDetailWidth(): number {
  try {
    const saved = localStorage.getItem(DETAIL_WIDTH_STORAGE_KEY);
    const w = saved ? parseInt(saved, 10) : NaN;
    if (w >= 200 && w <= 600) return w;
  } catch {
    // ignore
  }
  return 320;
}

export interface TableData {
  table_name: string;
  table_type: string;
  row_count?: number;
  comment?: string;
  engine?: string;
  data_size?: string;
  index_size?: string;
  create_time?: string;
  update_time?: string;
  collation?: string;
}

const nextCopyIdRef = { current: 0 };

interface ColumnDef {
  key: string;
  width: string;
  align?: 'left' | 'right' | 'center';
}

/** 计算表头与行共用的最小宽度（所有列最小宽之和 + 左右 12px 内边距），超出容器宽时走横向滚动 */
function calcGridMinWidth(columns: ColumnDef[]): number {
  let total = 24;
  for (const col of columns) {
    const match = col.width.match(/(\d+(?:\.\d+)?)px/);
    if (match) {
      total += Number(match[1]);
    }
  }
  return Math.ceil(total);
}

export interface TableListProps {
  connectionId: string;
  database?: string;
  schema?: string;
  objectType?: 'table' | 'view' | 'all';
  onTableSelect?: (tableName: string, database?: string) => void;
  onTableOpen?: (tableName: string, database?: string) => void;
  onTableDesign?: (tableName: string, database?: string) => void;
  onTableNew?: () => void;
  /** 查看当前库的 ER 图 */
  onOpenER?: () => void;
  onTableDelete?: (tableName: string, database?: string) => void;
  onTableTruncate?: (tableName: string, database?: string) => void;
  onTableCopy?: (tableName: string, database?: string) => void;
  onTableDump?: (tableName: string, database?: string) => void;
  onImport?: (tableName: string, database?: string) => void;
  onExport?: (tableName: string, database?: string) => void;
}

// Navicat-style grid card component
const TableGridCard = React.memo(
  function TableGridCard({
    table,
    name,
    selected,
    onClick,
  }: {
    table: TableData;
    /** 这张表对外用的名字：认 schema 的库带 schema（schema.表），其余库就是表名 */
    name: string;
    selected: boolean;
    onClick: () => void;
  }) {
    const { t } = useTranslation();
    const meta =
      table.comment ||
      [
        table.row_count !== undefined && table.row_count !== null
          ? `${table.row_count.toLocaleString()} ${t('common.tableList.rowCount')}`
          : '',
        table.engine || '',
      ]
        .filter(Boolean)
        .join(' · ');

    return (
      <div
        data-table-name={name}
        onClick={onClick}
        className={`hoverable${selected ? ' is-selected' : ''}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 10px',
          borderRadius: 8,
          userSelect: 'none',
          border: selected ? '1px solid var(--color-primary)' : '1px solid var(--border-color)',
          background: selected ? 'var(--row-selected-bg)' : 'var(--background-card)',
        }}
      >
        {table.table_type === 'VIEW' ? (
          <EyeOutlined style={{ fontSize: 16, color: 'var(--color-info)', flexShrink: 0 }} />
        ) : (
          <TableOutlined style={{ fontSize: 16, color: 'var(--color-primary)', flexShrink: 0 }} />
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            title={table.table_name}
            style={{
              fontSize: 13,
              fontWeight: 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}
          >
            {table.table_name}
          </div>
          <div
            title={meta}
            style={{
              fontSize: 11,
              color: 'var(--text-tertiary)',
              marginTop: 1,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {meta || (table.table_type === 'VIEW' ? t('common.viewsLabel') : t('common.tablesLabel'))}
          </div>
        </div>
      </div>
    );
  },
  (prevProps, nextProps) => {
    return prevProps.table === nextProps.table && prevProps.selected === nextProps.selected;
  }
);

// List view row component
const TableRow = React.memo(
  function TableRow({
    table,
    name,
    selected,
    onClick,
    columns,
  }: {
    table: TableData;
    /** 这张表对外用的名字：认 schema 的库带 schema（schema.表），其余库就是表名 */
    name: string;
    selected: boolean;
    onClick: () => void;
    columns: ColumnDef[];
  }) {
    const cellRenderers: Record<string, (t: TableData) => React.ReactNode> = {
      table_name: (t) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {t.table_type === 'VIEW' ? (
            <EyeOutlined style={{ fontSize: 16, color: 'var(--color-info)', flexShrink: 0 }} />
          ) : (
            <TableOutlined style={{ color: 'var(--color-primary)', flexShrink: 0, fontSize: 16 }} />
          )}
          <span
            title={t.table_name}
            style={{
              fontSize: 14,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}
          >
            {t.table_name}
          </span>
        </div>
      ),
      comment: (t) => (
        <div style={{ minWidth: 0, paddingRight: 8, overflow: 'hidden' }}>
          <span
            title={t.comment}
            style={{
              fontSize: 12,
              // 没有注释时的占位符也是要读的文字：用三级色，不用禁用色（浅色模式下只有 2.4:1）
              color: 'var(--text-tertiary)',
              userSelect: 'none',
              WebkitUserSelect: 'none',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              display: 'block',
            }}
          >
            {t.comment || '-'}
          </span>
        </div>
      ),
      row_count: (t) => {
        const count = t.row_count != null ? t.row_count.toLocaleString() : '-';
        return (
          <div style={{ textAlign: 'right' }}>
            <span
              style={{
                fontSize: 12,
                color: 'var(--text-tertiary)',
                userSelect: 'none',
                WebkitUserSelect: 'none',
              }}
            >
              {count}
            </span>
          </div>
        );
      },
      data_size: (t) => (
        <div style={{ textAlign: 'right' }}>
          <span
            style={{
              fontSize: 12,
              color: 'var(--text-tertiary)',
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}
          >
            {t.data_size || '-'}
          </span>
        </div>
      ),
      engine: (t) => (
        <div style={{ textAlign: 'center' }}>
          <span
            style={{
              fontSize: 11,
              color: 'var(--text-secondary)',
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}
          >
            {t.engine || '-'}
          </span>
        </div>
      ),
      create_time: (t) => {
        const d = t.create_time ? new Date(t.create_time) : null;
        const s = d && !isNaN(d.getTime()) ? d.toLocaleDateString() : '-';
        return (
          <div>
            <span
              title={t.create_time || ''}
              style={{
                fontSize: 11,
                color: 'var(--text-tertiary)',
                userSelect: 'none',
                WebkitUserSelect: 'none',
              }}
            >
              {s}
            </span>
          </div>
        );
      },
      update_time: (t) => {
        const d = t.update_time ? new Date(t.update_time) : null;
        const s = d && !isNaN(d.getTime()) ? d.toLocaleDateString() : '-';
        return (
          <div>
            <span
              title={t.update_time || ''}
              style={{
                fontSize: 11,
                color: 'var(--text-tertiary)',
                userSelect: 'none',
                WebkitUserSelect: 'none',
              }}
            >
              {s}
            </span>
          </div>
        );
      },
    };

    return (
      <div
        data-table-name={name}
        onClick={onClick}
        className={`hoverable${selected ? ' is-selected' : ''}`}
        style={{
          display: 'grid',
          gridTemplateColumns: columns.map((c) => c.width).join(' '),
          padding: '6px 12px',
          alignItems: 'center',
          userSelect: 'none',
          borderBottom: '1px solid var(--border)',
          background: selected ? 'var(--row-selected-bg)' : 'transparent',
        }}
      >
        {columns.map((col) => {
          const renderer = cellRenderers[col.key];
          return renderer ? <React.Fragment key={col.key}>{renderer(table)}</React.Fragment> : null;
        })}
      </div>
    );
  },
  (prevProps, nextProps) => {
    return (
      prevProps.table === nextProps.table &&
      prevProps.selected === nextProps.selected &&
      prevProps.columns === nextProps.columns
    );
  }
);

type SortKey = keyof TableData;
interface SortState {
  key: SortKey | null;
  order: 'asc' | 'desc';
}

function formatSortValue(table: TableData, key: SortKey): string | number {
  const val = table[key];
  if (val === undefined || val === null) return '';
  if (key === 'row_count') return typeof val === 'number' ? val : 0;
  if (key === 'data_size' || key === 'index_size') {
    const str = String(val);
    const match = str.match(/^([\d.]+)\s*(KB|MB|GB|TB|B)?/i);
    if (!match) return str;
    const num = parseFloat(match[1]);
    const unit = (match[2] || 'B').toUpperCase();
    const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
    return num * (mult[unit as keyof typeof mult] || 1);
  }
  return String(val);
}

// List header component
function ListHeader({
  sort,
  onSort,
  columns,
  minWidth,
  onResize,
  onResetWidth,
}: {
  sort: SortState;
  onSort: (key: SortKey) => void;
  columns: ColumnDef[];
  minWidth: number;
  onResize: (key: string, widthPx: number) => void;
  onResetWidth: (key: string) => void;
}) {
  const { t } = useTranslation();
  // 拖动状态：pointer capture 期间 move/up 事件持续派发到手柄元素
  const dragRef = useRef<{ key: string; startX: number; startWidth: number } | null>(null);
  const labelMap: Record<string, string> = {
    table_name: t('common.tableName'),
    comment: t('common.comment'),
    row_count: t('common.tableList.rowCount'),
    data_size: t('common.dataSize'),
    engine: t('common.engine'),
    create_time: t('common.createTime'),
    update_time: t('common.updateTime'),
  };

  // 列宽拖动：以拖动起始时单元格实际宽度为基准（fr 列的 px 化）
  const onResizeStart = (e: React.PointerEvent, col: ColumnDef) => {
    e.preventDefault();
    e.stopPropagation();
    const cell = (e.currentTarget as HTMLElement).parentElement;
    if (!cell) return;
    dragRef.current = {
      key: col.key,
      startX: e.clientX,
      startWidth: cell.getBoundingClientRect().width,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onResizeMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    e.preventDefault();
    onResize(d.key, Math.max(48, Math.round(d.startWidth + e.clientX - d.startX)));
  };
  const onResizeEnd = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
  };

  return (
    <div
      data-testid="tablelist-header"
      style={{
        display: 'grid',
        gridTemplateColumns: columns.map((c) => c.width).join(' '),
        minWidth: `calc(${minWidth}px + var(--rows-scrollbar-w, 0px))`,
        padding: '6px 12px',
        paddingRight: 'calc(12px + var(--rows-scrollbar-w, 0px))',
        background: 'var(--header-bg)',
        borderBottom: '1px solid var(--border)',
        fontWeight: 500,
        fontSize: 13,
        color: 'var(--text-tertiary)',
        flexShrink: 0,
      }}
    >
      {columns.map((col) => {
        const isActive = sort.key === col.key;
        return (
          <span
            key={col.key}
            style={{
              textAlign: col.align || 'left',
              cursor: 'pointer',
              userSelect: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent:
                col.align === 'right'
                  ? 'flex-end'
                  : col.align === 'center'
                    ? 'center'
                    : 'flex-start',
              gap: 2,
              minWidth: 0,
              whiteSpace: 'nowrap',
              position: 'relative',
            }}
            onClick={() => onSort(col.key as SortKey)}
          >
            {labelMap[col.key]}
            {isActive && (
              <span style={{ fontSize: 11, color: 'var(--color-primary)' }}>
                {sort.order === 'asc' ? '▲' : '▼'}
              </span>
            )}
            {/* 列宽拖动手柄：拖动调宽，双击恢复默认 */}
            <span
              className="tablelist-col-resize-handle"
              title={t('common.columnResizeHint')}
              onPointerDown={(e) => onResizeStart(e, col)}
              onPointerMove={onResizeMove}
              onPointerUp={onResizeEnd}
              onPointerCancel={onResizeEnd}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onResetWidth(col.key);
              }}
              onClick={(e) => e.stopPropagation()}
            />
          </span>
        );
      })}
    </div>
  );
}

function TableListComponent({
  connectionId,
  database,
  schema,
  objectType = 'all',
  onTableSelect,
  onTableOpen,
  onTableDesign,
  onTableNew,
  onOpenER,
  onTableDelete,
  onTableTruncate,
  onTableCopy,
  onTableDump,
  onImport,
  onExport,
}: TableListProps) {
  const { t } = useTranslation();
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedRow, setSelectedRow] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(getInitialViewMode);
  const [localLoading, setLocalLoading] = useState(false);
  const [sort, setSort] = useState<SortState>({ key: null, order: 'asc' });
  const [showDetail, setShowDetail] = useState(getInitialShowDetail);
  const [detailWidth, setDetailWidth] = useState(getInitialDetailWidth);
  const dbType = useAppStore(
    (state) => state.connections.find((c) => c.id === connectionId)?.db_type
  );
  const isMongo = isMongoDBType(dbType);

  const columns = useMemo<ColumnDef[]>(() => {
    const isMySQL = isMySQLFamilyType(dbType);
    const hasComment =
      !dbType ||
      isMySQL ||
      isPostgresFamilyType(dbType) ||
      ['sqlserver', 'oracle', 'dameng'].includes(dbType || '');
    const showDetail = !dbType || isMySQL;

    // 表名下限 320px、注释 140px：打开右侧表详情面板缩窄列表时，不再把表名硬压到 160px 截断，
    // 列总宽超出视口后走横向滚动（表头与行同步）
    const cols: ColumnDef[] = [{ key: 'table_name', width: 'minmax(320px, 1.5fr)' }];
    if (isMongo) {
      cols.push(
        { key: 'row_count', width: '96px', align: 'right' },
        { key: 'data_size', width: '96px', align: 'right' }
      );
      return cols;
    }
    if (hasComment) {
      cols.push({ key: 'comment', width: 'minmax(140px, 1fr)' });
    }
    if (showDetail) {
      cols.push(
        { key: 'row_count', width: '80px', align: 'right' },
        { key: 'data_size', width: '80px', align: 'right' },
        { key: 'engine', width: '72px', align: 'center' },
        { key: 'create_time', width: '120px' },
        { key: 'update_time', width: '120px' }
      );
    }
    return cols;
  }, [dbType, isMongo]);

  // 用户拖动过的列宽覆盖（px），持久化到 localStorage；未覆盖的列用上面的弹性默认值
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem(COLUMN_WIDTHS_STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  });

  const effectiveColumns = useMemo<ColumnDef[]>(
    () => columns.map((c) => (colWidths[c.key] ? { ...c, width: `${colWidths[c.key]}px` } : c)),
    [columns, colWidths]
  );

  const tableMinWidth = useMemo(() => calcGridMinWidth(effectiveColumns), [effectiveColumns]);

  const handleColumnResize = useCallback((key: string, widthPx: number) => {
    setColWidths((prev) => ({ ...prev, [key]: widthPx }));
  }, []);

  const handleColumnResetWidth = useCallback((key: string) => {
    setColWidths((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(colWidths));
    } catch {
      // Ignore localStorage errors
    }
  }, [colWidths]);

  const { message } = App.useApp();

  const tableDataCache = useAppStore((state) => state.tableDataCache);
  const { getTables } = useDatabase();

  // 连接状态：本组件仅在已连接时由 TabPanel 渲染（未连接走「开始使用」首页），
  // 这里再读一次是为防御直用时与 contextReady 语义一致
  const connStatus = useAppStore(
    (state) => state.connections.find((c) => c.id === connectionId)?.status
  );
  // 上下文就绪 = 已连接且已选库：工具栏与「新建表」入口都锚定在这个前提上
  // （对齐主流客户端：无上下文不露建表入口，而非点了报错）
  const contextReady = connStatus === 'connected' && !!database;

  const cacheKey = `${connectionId}::${database || ''}`;
  const cacheData = tableDataCache[cacheKey];

  const tables = cacheData?.tables || [];
  const loading = localLoading || cacheData?.loading || false;

  const prevCacheKeyRef = useRef<string | null>(null);
  const prevDatabaseRef = useRef<string | undefined>(undefined);
  const isMountedRef = useRef(true);
  const autoLoadTriggeredRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
        searchTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
    } catch {
      // Ignore localStorage errors
    }
  }, [viewMode]);

  useEffect(() => {
    try {
      localStorage.setItem(SHOW_DETAIL_STORAGE_KEY, String(showDetail));
    } catch {
      // ignore
    }
  }, [showDetail]);

  useEffect(() => {
    try {
      localStorage.setItem(DETAIL_WIDTH_STORAGE_KEY, String(detailWidth));
    } catch {
      // ignore
    }
  }, [detailWidth]);

  useEffect(() => {
    // 未选择数据库时不自动加载
    if (!database) return;
    if (autoLoadTriggeredRef.current) return;
    autoLoadTriggeredRef.current = true;

    const currentCacheKey = `${connectionId}::${database || ''}`;
    // 只在 connectionId/database 真正变化时（或组件重新挂载时）自动加载，
    // 避免 clearTableData 清除缓存后触发重复请求和重复 toast
    if (currentCacheKey !== prevCacheKeyRef.current) {
      prevCacheKeyRef.current = currentCacheKey;
      prevDatabaseRef.current = database;
      if (!cacheData?.loaded && !cacheData?.loading && !cacheData?.loadFailed) {
        setLocalLoading(true);
        getTables(connectionId, database).finally(() => {
          if (isMountedRef.current) {
            setLocalLoading(false);
          }
        });
      }
    }
  }, [connectionId, database]);

  const handleTableClick = useCallback(
    (tableName: string) => {
      if (!isMountedRef.current) return;
      setSelectedRow(tableName);
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
        onTableOpen?.(tableName, database);
      } else {
        clickTimerRef.current = setTimeout(() => {
          clickTimerRef.current = null;
          if (isMountedRef.current) {
            onTableSelect?.(tableName, database);
          }
        }, 250);
      }
    },
    [database, onTableSelect, onTableOpen]
  );

  const handleTableClickRef = useRef(handleTableClick);
  handleTableClickRef.current = handleTableClick; // eslint-disable-line react-hooks/refs

  const refreshTablesRef = useCallback(async () => {
    if (!database) return;
    try {
      setLocalLoading(true);
      await getTables(connectionId, database, true, undefined);
    } catch (error: unknown) {
      if (isMountedRef.current) {
        console.error('Failed to refresh tables:', error);
        message.error(`${t('common.failedToRefreshTableList')}: ${error}`);
      }
    } finally {
      if (isMountedRef.current) {
        setLocalLoading(false);
      }
    }
  }, [connectionId, database, message, t]);

  const [contextTarget, setContextTarget] = useState<string | null>(null);
  const [contextOpen, setContextOpen] = useState(false);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-table-name]');
      const tableName = el?.getAttribute('data-table-name') ?? selectedRow ?? null;
      if (el) {
        setSelectedRow(tableName);
      }
      setContextTarget(tableName);
      setContextOpen(true);
    },
    [selectedRow]
  );

  const openCreateCollection = useCallback(() => {
    if (!database) return;
    promptCreateMongoCollection({
      connectionId,
      database,
      message,
      t,
      onDone: () => {
        void refreshTablesRef();
        window.dispatchEvent(
          new CustomEvent('refresh-connection-tree', { detail: { connectionId, database } })
        );
      },
    });
  }, [connectionId, database, message, refreshTablesRef, t]);

  const contextMenu = useMemo(() => {
    const table = contextTarget;
    if (isMongo) {
      return {
        items: [
          {
            key: 'open',
            icon: <FolderOpenOutlined />,
            label: t('common.mongodb.browseDocuments'),
            disabled: !table,
            onClick: () => table && onTableOpen?.(table, database),
          },
          { type: 'divider' as const, key: 'd1' },
          {
            key: 'newCollection',
            icon: <PlusOutlined />,
            label: t('common.mongodb.createCollection'),
            disabled: !contextReady,
            onClick: openCreateCollection,
          },
          {
            key: 'copyName',
            icon: <CopyOutlined />,
            label: t('common.tree.copyName'),
            disabled: !table,
            onClick: () => {
              if (table) navigator.clipboard.writeText(table).catch(() => {});
            },
          },
          { type: 'divider' as const, key: 'd2' },
          {
            key: 'truncate',
            icon: <ClearOutlined />,
            danger: true,
            label: t('common.mongodb.clearCollection'),
            disabled: !table,
            onClick: () => {
              if (!table) return;
              appModal.confirm({
                title: t('common.mongodb.confirmClearCollectionTitle'),
                content: t('common.mongodb.confirmClearCollectionContent', { name: table }),
                okText: t('common.clearLabel'),
                okType: 'danger',
                onOk: () => onTableTruncate?.(table, database),
              });
            },
          },
          {
            key: 'drop',
            icon: <DeleteOutlined />,
            danger: true,
            label: t('common.mongodb.dropCollection'),
            disabled: !table,
            onClick: () => {
              if (!table) return;
              appModal.confirm({
                title: t('common.mongodb.confirmDropCollectionTitle'),
                content: t('common.mongodb.confirmDropCollectionContent', { name: table }),
                okText: t('common.delete'),
                okType: 'danger',
                onOk: () => onTableDelete?.(table, database),
              });
            },
          },
          { type: 'divider' as const, key: 'd3' },
          {
            key: 'refresh',
            icon: <ReloadOutlined />,
            label: t('common.tableList.contextMenu.refresh'),
            onClick: () => refreshTablesRef(),
          },
        ],
      };
    }
    return {
      items: [
        {
          key: 'open',
          icon: <FolderOpenOutlined />,
          label: t('common.tableList.contextMenu.openTable'),
          disabled: !table,
          onClick: () => table && onTableOpen?.(table, database),
        },
        {
          key: 'design',
          icon: <EditOutlined />,
          label: t('common.tableList.contextMenu.designTable'),
          disabled: !table,
          onClick: () => table && onTableDesign?.(table, database),
        },
        { type: 'divider' as const, key: 'd1' },
        {
          key: 'newTable',
          icon: <PlusOutlined />,
          label: t('common.tableList.contextMenu.newTable'),
          disabled: !contextReady,
          onClick: () => onTableNew?.(),
        },
        { type: 'divider' as const, key: 'd2' },
        {
          key: 'copyName',
          icon: <CopyOutlined />,
          label: t('common.tableList.contextMenu.copyTableName'),
          disabled: !table,
          onClick: () => {
            if (table) navigator.clipboard.writeText(table).catch(() => {});
          },
        },
        {
          key: 'copyStructure',
          icon: <CopyOutlined />,
          label: t('common.tableList.contextMenu.copyStructure'),
          disabled: !table,
          onClick: () => table && onTableCopy?.(table, database),
        },
        {
          key: 'copyStructureAndData',
          icon: <CopyOutlined />,
          label: t('common.tableList.contextMenu.copyStructureAndData'),
          disabled: !table,
          onClick: () => table && onTableCopy?.(table, database),
        },
        { type: 'divider' as const, key: 'd3' },
        {
          key: 'truncate',
          icon: <ClearOutlined />,
          danger: true,
          label: t('common.tableList.contextMenu.truncateTable'),
          disabled: !table,
          onClick: () => {
            if (!table) return;
            appModal.confirm({
              title: t('common.confirmTruncateTable'),
              content: t('common.confirmTruncateTableContent', { tableName: table }),
              okText: t('common.truncate'),
              okType: 'danger',
              onOk: () => onTableTruncate?.(table, database),
            });
          },
        },
        {
          key: 'drop',
          icon: <DeleteOutlined />,
          danger: true,
          label: t('common.tableList.contextMenu.dropTable'),
          disabled: !table,
          onClick: () => {
            if (!table) return;
            appModal.confirm({
              title: t('common.confirmDelete'),
              content: t('common.confirmDropTable', { tableName: table }),
              okText: t('common.delete'),
              okType: 'danger',
              onOk: () => onTableDelete?.(table, database),
            });
          },
        },
        { type: 'divider' as const, key: 'd4' },
        {
          key: 'dump',
          icon: <CodeOutlined />,
          label: t('common.tableList.contextMenu.dumpSql'),
          disabled: !table,
          onClick: () => table && onTableDump?.(table, database),
        },
        { type: 'divider' as const, key: 'd5' },
        {
          key: 'refresh',
          icon: <ReloadOutlined />,
          label: t('common.tableList.contextMenu.refresh'),
          onClick: () => refreshTablesRef(),
        },
      ],
    };
  }, [
    contextTarget,
    contextReady,
    isMongo,
    openCreateCollection,
    t,
    database,
    onTableOpen,
    onTableDesign,
    onTableNew,
    onTableCopy,
    onTableTruncate,
    onTableDelete,
    onTableDump,
    refreshTablesRef,
  ]);

  const handleSort = useCallback((key: SortKey) => {
    setSort((prev) => {
      if (prev.key === key) {
        return { key, order: prev.order === 'asc' ? 'desc' : 'asc' };
      }
      return { key, order: 'asc' };
    });
  }, []);

  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleSearch = (value: string) => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }
    searchTimeoutRef.current = setTimeout(async () => {
      if (!database) return;
      try {
        setLocalLoading(true);
        await getTables(connectionId, database, true, value || undefined);
      } catch (error: unknown) {
        if (isMountedRef.current) {
          console.error('Search failed:', error);
        }
      } finally {
        if (isMountedRef.current) {
          setLocalLoading(false);
        }
      }
    }, 300);
  };

  // 表对外用的名字：PG 系、SQL Server 带 schema。选中、右键菜单里的打开 / 设计 / 复制 /
  // 清空 / 删除 / 导出都拿它——不带 schema 的话后端按 search_path 找同名表，
  // 操作的可能是一张别的表
  const tableKey = useCallback(
    (table: { table_name: string; schema?: string }) =>
      qualifiedTableName(table.table_name, table.schema, dbType),
    [dbType]
  );

  const selectedTable = useMemo(
    () => tables.find((t) => tableKey(t) === selectedRow),
    [tables, selectedRow, tableKey]
  );

  const { filteredTables, tableCount, viewCount } = useMemo(() => {
    let tableCount = 0;
    let viewCount = 0;
    const filtered = tables.filter((t) => {
      if (schema && t.schema && t.schema !== schema) return false;
      if (isBaseTable(t.table_type)) {
        tableCount++;
        return objectType === 'table' || objectType === 'all';
      } else if (isView(t.table_type)) {
        viewCount++;
        return objectType === 'view' || objectType === 'all';
      }
      return objectType === 'all';
    });
    if (sort.key) {
      filtered.sort((a, b) => {
        const av = formatSortValue(a, sort.key as SortKey);
        const bv = formatSortValue(b, sort.key as SortKey);
        if (av === '' && bv !== '') return sort.order === 'asc' ? 1 : -1;
        if (bv === '' && av !== '') return sort.order === 'asc' ? -1 : 1;
        if (typeof av === 'number' && typeof bv === 'number') {
          return sort.order === 'asc' ? av - bv : bv - av;
        }
        return sort.order === 'asc'
          ? String(av).localeCompare(String(bv))
          : String(bv).localeCompare(String(av));
      });
    }
    return { filteredTables: filtered, tableCount, viewCount };
  }, [tables, objectType, schema, sort]);

  const tableRowItems = useMemo(
    () =>
      filteredTables.map((table) => {
        const name = tableKey(table);
        return (
          <TableRow
            key={table.schema ? `${table.schema}.${table.table_name}` : table.table_name}
            table={table}
            name={name}
            selected={selectedRow === name}
            onClick={() => handleTableClickRef.current(name)}
            columns={effectiveColumns}
          />
        );
      }),
    [filteredTables, selectedRow, effectiveColumns, tableKey]
  );

  const tableGridItems = useMemo(
    () =>
      filteredTables.map((table) => {
        const name = tableKey(table);
        return (
          <TableGridCard
            key={table.schema ? `${table.schema}.${table.table_name}` : table.table_name}
            table={table}
            name={name}
            selected={selectedRow === name}
            onClick={() => handleTableClickRef.current(name)}
          />
        );
      }),
    [filteredTables, selectedRow, tableKey]
  );

  // 表头在滚动容器外，须让出与行滚动条等宽的右侧空间保持列对齐（antd Table 同款实测方案），
  // 同时同步横向滚动偏移（避免在带 contain 的滚动容器内用 sticky 触发 WKWebView 错位）
  const headerViewportRef = useRef<HTMLDivElement>(null);
  const rowsScrollerRef = useRef<HTMLDivElement>(null);
  const handleRowsScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    if (headerViewportRef.current) {
      headerViewportRef.current.scrollLeft = e.currentTarget.scrollLeft;
    }
  }, []);
  useLayoutEffect(() => {
    const el = rowsScrollerRef.current;
    if (!el) return;
    const apply = () => {
      el.parentElement?.style.setProperty(
        '--rows-scrollbar-w',
        `${el.offsetWidth - el.clientWidth}px`
      );
      if (headerViewportRef.current) {
        headerViewportRef.current.scrollLeft = el.scrollLeft;
      }
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading, viewMode, filteredTables.length, tableMinWidth, showDetail]);

  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--background-card)',
        overflow: 'hidden',
        minHeight: 0,
        height: '100%',
      }}
    >
      {/* Toolbar：未选库时不显示（未连接时整个组件都不渲染），引导交给空态 */}
      <div
        className="tablelist-toolbar"
        style={{
          flexShrink: 0,
          borderBottom: '1px solid var(--border)',
          padding: '8px 12px',
          background: 'var(--background-card)',
          display: contextReady ? 'flex' : 'none',
          alignItems: 'center',
          // 窄窗口（1024 的最小窗）里放不下就换行。此前不换行，搜索框被挤成「搜…」
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <Space size="small">
          <Tooltip
            title={isMongo ? t('common.mongodb.browseDocuments') : t('common.globalSearch.openTable')}
            open={!selectedRow ? false : undefined}
          >
            <span>
              <Button
                icon={<FolderOpenOutlined />}
                size="small"
                disabled={!selectedRow}
                title={selectedRow ? '' : t('common.pleaseSelectATable')}
                onClick={() => selectedRow && onTableOpen?.(selectedRow, database)}
                aria-label={isMongo ? t('common.mongodb.browseDocuments') : t('common.globalSearch.openTable')}
              />
            </span>
          </Tooltip>
          {!isMongo && (
            <Tooltip title={t('common.designTable')} open={!selectedRow ? false : undefined}>
              <span>
                <Button
                  icon={<EditOutlined />}
                  size="small"
                  disabled={!selectedRow}
                  title={selectedRow ? '' : t('common.pleaseSelectATable')}
                  onClick={() => selectedRow && onTableDesign?.(selectedRow, database)}
                  aria-label={t('common.designTable')}
                />
              </span>
            </Tooltip>
          )}
          <Tooltip title={isMongo ? t('common.mongodb.createCollection') : t('common.createNewTable')}>
            <span>
              <Button
                icon={<PlusOutlined />}
                size="small"
                onClick={isMongo ? openCreateCollection : onTableNew}
                aria-label={isMongo ? t('common.mongodb.createCollection') : t('common.createNewTable')}
              />
            </span>
          </Tooltip>
          {!isMongo && onOpenER && (
            <Tooltip title={t('common.mainLayout.viewERDiagram')}>
              <span>
                <Button
                  icon={<ApartmentOutlined />}
                  size="small"
                  onClick={onOpenER}
                  data-testid="table-list-open-er"
                  aria-label={t('common.mainLayout.viewERDiagram')}
                />
              </span>
            </Tooltip>
          )}
          <Tooltip
            title={isMongo ? t('common.mongodb.clearCollection') : t('common.truncateTable')}
            open={!selectedRow ? false : undefined}
          >
            <span>
              <Button
                icon={<ClearOutlined />}
                size="small"
                disabled={!selectedRow}
                title={selectedRow ? '' : t('common.pleaseSelectATable')}
                danger
                onClick={() => {
                  if (selectedRow) {
                    appModal.confirm({
                      title: isMongo
                        ? t('common.mongodb.confirmClearCollectionTitle')
                        : t('common.confirmTruncateTable'),
                      content: isMongo
                        ? t('common.mongodb.confirmClearCollectionContent', { name: selectedRow })
                        : t('common.confirmTruncateTableContent', { tableName: selectedRow }),
                      okText: isMongo ? t('common.clearLabel') : t('common.truncate'),
                      okType: 'danger',
                      onOk: () => onTableTruncate?.(selectedRow, database),
                    });
                  }
                }}
                aria-label={isMongo ? t('common.mongodb.clearCollection') : t('common.truncateTable')}
              />
            </span>
          </Tooltip>
          {!isMongo && (
            <Tooltip title={t('common.copyTable.title')} open={!selectedRow ? false : undefined}>
              <span>
                <Button
                  icon={<CopyOutlined />}
                  size="small"
                  disabled={!selectedRow}
                  title={selectedRow ? '' : t('common.pleaseSelectATable')}
                  onClick={() => {
                    if (selectedRow) {
                      const newName = `${selectedRow}_copy`;
                      const inputId = `copy-table-name-${++nextCopyIdRef.current}`;
                      appModal.confirm({
                        title: t('common.copyTable.title'),
                        okText: t('common.copy'),
                        content: (
                          <div>
                            <p>{t('common.willCopyTable', { tableName: selectedRow })}</p>
                            <input
                              id={inputId}
                              autoFocus
                              defaultValue={newName}
                              style={{
                                width: '100%',
                                padding: 4,
                                border: '1px solid var(--border)',
                                borderRadius: 4,
                                background: 'var(--background)',
                                color: 'var(--text-primary)',
                              }}
                            />
                          </div>
                        ),
                        getContainer: false,
                        onOk: () => {
                          onTableCopy?.(selectedRow, database);
                        },
                      });
                    }
                  }}
                  aria-label={t('common.copyTable.title')}
                />
              </span>
            </Tooltip>
          )}
          {!isMongo && (
            <Tooltip title={t('common.dumpSql')} open={!selectedRow ? false : undefined}>
              <span>
                <Button
                  icon={<CodeOutlined />}
                  size="small"
                  disabled={!selectedRow}
                  title={selectedRow ? '' : t('common.pleaseSelectATable')}
                  onClick={() => selectedRow && onTableDump?.(selectedRow, database)}
                  aria-label={t('common.dumpSql')}
                />
              </span>
            </Tooltip>
          )}
          <Tooltip
            title={isMongo ? t('common.mongodb.dropCollection') : t('common.dropTable')}
            open={!selectedRow ? false : undefined}
          >
            <span>
              <Button
                icon={<DeleteOutlined />}
                size="small"
                disabled={!selectedRow}
                title={selectedRow ? '' : t('common.pleaseSelectATable')}
                danger
                onClick={() => {
                  if (selectedRow) {
                    appModal.confirm({
                      title: isMongo
                        ? t('common.mongodb.confirmDropCollectionTitle')
                        : t('common.confirmDelete'),
                      content: isMongo
                        ? t('common.mongodb.confirmDropCollectionContent', { name: selectedRow })
                        : t('common.confirmDropTable', { tableName: selectedRow }),
                      okText: t('common.delete'),
                      okType: 'danger',
                      onOk: () => onTableDelete?.(selectedRow, database),
                    });
                  }
                }}
                aria-label={isMongo ? t('common.mongodb.dropCollection') : t('common.dropTable')}
              />
            </span>
          </Tooltip>
          {!isMongo && (
            <>
              <div style={{ width: 1, height: 20, background: 'var(--border)' }} />
              <Tooltip title={t('common.importWizard')}>
                <span>
                  <Button
                    icon={<ImportOutlined />}
                    size="small"
                    onClick={() => onImport?.(selectedRow || '', database)}
                    aria-label={t('common.importWizard')}
                  />
                </span>
              </Tooltip>
              <Tooltip title={t('common.exportWizard')}>
                <span>
                  <Button
                    icon={<ExportOutlined />}
                    size="small"
                    onClick={() => onExport?.(selectedRow || '', database)}
                    aria-label={t('common.exportWizard')}
                  />
                </span>
              </Tooltip>
            </>
          )}
          <Tooltip title={t('common.refresh')}>
            <span>
              <Button
                icon={<ReloadOutlined />}
                size="small"
                onClick={refreshTablesRef}
                loading={loading}
                aria-label={t('common.refresh')}
              />
            </span>
          </Tooltip>
        </Space>

        <GlobalInput
          placeholder={t('common.searchTableOrComment')}
          prefix={<SearchOutlined style={{ color: 'var(--text-tertiary)' }} />}
          value={searchText}
          onChange={(e) => {
            const val = e.target.value;
            setSearchText(val);
            handleSearch(val);
          }}
          allowClear
          size="small"
          style={{ width: 200, minWidth: 160, marginLeft: 'auto', flexShrink: 0 }}
        />

        <Space size="small">
          {objectType === 'all' ? (
            <>
              <Tag
                style={{
                  margin: 0,
                  padding: '0 7px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  background: 'var(--color-primary-alpha-15)',
                  color: 'var(--color-primary)',
                  border: '1px solid var(--color-primary-alpha-30)',
                }}
              >
                {isMongo ? t('common.statusBar.collection') : t('common.dumpDialog.tables')} {tableCount}
              </Tag>
              {(!isMongo || viewCount > 0) && (
                <Tag
                  style={{
                    margin: 0,
                    padding: '0 7px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    background: 'var(--color-info-alpha-15)',
                    color: 'var(--color-info)',
                    border: '1px solid var(--color-info-alpha-30)',
                  }}
                >
                  {t('common.databaseProperties.views')} {viewCount}
                </Tag>
              )}
            </>
          ) : objectType === 'table' ? (
            <Tag
              style={{
                margin: 0,
                padding: '0 7px',
                display: 'inline-flex',
                alignItems: 'center',
                background: 'var(--color-primary-alpha-15)',
                color: 'var(--color-primary)',
                border: '1px solid var(--color-primary-alpha-30)',
              }}
            >
              {isMongo ? t('common.statusBar.collection') : t('common.dumpDialog.tables')} {tableCount}
            </Tag>
          ) : (
            <Tag
              style={{
                margin: 0,
                padding: '0 7px',
                display: 'inline-flex',
                alignItems: 'center',
                background: 'var(--color-info-alpha-15)',
                color: 'var(--color-info)',
                border: '1px solid var(--color-info-alpha-30)',
              }}
            >
              {t('common.databaseProperties.views')} {viewCount}
            </Tag>
          )}
          <Tooltip
            title={
              viewMode === 'list' ? t('common.switchToGridView') : t('common.switchToListView')
            }
          >
            <span>
              <Button
                icon={viewMode === 'list' ? <AppstoreOutlined /> : <UnorderedListOutlined />}
                size="small"
                type="text"
                onClick={() => setViewMode((prev) => (prev === 'list' ? 'grid' : 'list'))}
              aria-label={viewMode === 'list' ? t('common.switchToGridView') : t('common.switchToListView')}
              />
            </span>
          </Tooltip>
          {!isMongo && (
            <Tooltip title={showDetail ? t('common.hideDetail') : t('common.showDetail')}>
              <span>
                <Button
                  icon={<InfoCircleOutlined />}
                  size="small"
                  type={showDetail ? 'primary' : 'text'}
                  onClick={() => setShowDetail((prev) => !prev)}
                  aria-label={showDetail ? t('common.hideDetail') : t('common.showDetail')}
                />
              </span>
            </Tooltip>
          )}
        </Space>
      </div>

      {/* Content area */}
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <Dropdown
          menu={contextMenu}
          trigger={['contextMenu']}
          open={contextOpen}
          onOpenChange={setContextOpen}
        >
          <div
            onContextMenu={handleContextMenu}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              // 列头是 grid 且不在横向滚动容器内：窗口较窄时其总宽会超过本列宽，
              // 不加裁剪会绘制到右侧表详情面板底下（表现为两处文字重叠）
              overflow: 'hidden',
            }}
          >
            {/* 表头须在滚动容器外：sticky 表头 + contain/contentVisibility 滚动容器
              在 WKWebView 中渲染错位，滚动行会从表头上方漏出；横向滚动由外层视口同步 scrollLeft */}
            {viewMode === 'list' && !loading && filteredTables.length > 0 && (
              <div
                ref={headerViewportRef}
                data-testid="tablelist-header-viewport"
                style={{ overflow: 'hidden', flexShrink: 0 }}
              >
                <ListHeader
                  sort={sort}
                  onSort={handleSort}
                  columns={effectiveColumns}
                  minWidth={tableMinWidth}
                  onResize={handleColumnResize}
                  onResetWidth={handleColumnResetWidth}
                />
              </div>
            )}
            <div
              ref={rowsScrollerRef}
              data-testid="tablelist-rows-scroller"
              onScroll={handleRowsScroll}
              style={{
                flex: 1,
                minHeight: 0,
                overflow: 'auto',
                contentVisibility: 'auto',
                contain: 'layout style paint',
              }}
            >
              {loading ? (
                <div
                  style={{
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Spin size="large" />
                  <div style={{ marginTop: 12, fontSize: 13, color: 'var(--text-tertiary)' }}>
                    {t('common.loading')}
                  </div>
                </div>
              ) : filteredTables.length === 0 ? (
                <div
                  style={{
                    height: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {searchText ? (
                    <EnhancedEmptyState
                      icon={<SearchOutlined />}
                      title={t('common.noMatchingTables')}
                    />
                  ) : !database ? (
                    <EnhancedEmptyState
                      icon={<DatabaseOutlined />}
                      title={t('common.tableList.noDatabaseSelected')}
                      description={t('common.tableList.selectDatabaseHint')}
                    />
                  ) : (
                    <EnhancedEmptyState
                      icon={isMongo ? <FileTextOutlined /> : <TableOutlined />}
                      title={isMongo ? t('common.mongodb.noCollections') : t('common.noTables')}
                      description={isMongo ? undefined : t('common.tableList.emptyHint')}
                      action={
                        isMongo
                          ? {
                              label: t('common.mongodb.createCollection'),
                              onClick: openCreateCollection,
                              icon: <PlusOutlined />,
                              type: 'primary',
                            }
                          : onTableNew
                            ? {
                                label: t('common.tableList.contextMenu.newTable'),
                                onClick: onTableNew,
                                icon: <PlusOutlined />,
                                type: 'primary',
                              }
                            : undefined
                      }
                      secondaryAction={{
                        label: t('common.refresh'),
                        onClick: refreshTablesRef,
                        icon: <ReloadOutlined />,
                      }}
                    />
                  )}
                </div>
              ) : viewMode === 'list' ? (
                <div
                  data-testid="tablelist-rows-inner"
                  style={{ background: 'var(--background-card)', minWidth: tableMinWidth }}
                >
                  {tableRowItems}
                </div>
              ) : (
                <div style={{ padding: 8 }}>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                      gap: 8,
                    }}
                  >
                    {tableGridItems}
                  </div>
                </div>
              )}
            </div>
          </div>
        </Dropdown>
        {!isMongo && showDetail && (
          <TableDetailSidebar
            connectionId={connectionId}
            database={database}
            tableName={selectedRow}
            tableType={selectedTable?.table_type}
            tableComment={selectedTable?.comment}
            width={detailWidth}
            onWidthChange={setDetailWidth}
          />
        )}
      </div>
    </div>
  );
}

export const TableList = React.memo(TableListComponent);
