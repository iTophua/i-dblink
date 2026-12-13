import React, {
  useState,
  useCallback,
  useEffect,
  useRef,
  forwardRef,
  useImperativeHandle,
  useMemo,
  memo,
  lazy,
  Suspense,
} from 'react';
import { Tabs, Breadcrumb, Menu, App, Tooltip, Spin } from 'antd';
import { useTranslation } from 'react-i18next';
import type { TabsProps } from 'antd';
import { appModal } from '../../utils/appModal';
import {
  DatabaseOutlined,
  TableOutlined,
  AppstoreOutlined,
  HomeOutlined,
  CloseOutlined,
  CopyOutlined,
  EyeOutlined,
  PushpinOutlined,
  PushpinFilled,
  ColumnWidthOutlined,
  ColumnHeightOutlined,
  StopOutlined,
  DashboardOutlined,
  SafetyOutlined,
  ApartmentOutlined,
  KeyOutlined,
  SearchOutlined,
  LineChartOutlined,
  FileTextOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { SQLEditor } from '../SQLEditor';
import { DataTable } from '../DataTable';
import { TableList } from '../TableList';
import { TableStructure } from '../TableStructure';
import { TableDesigner } from '../TableDesigner';
import { ViewDefinition } from '../ViewDefinition';
import { TableImportWizard } from '../TableImportWizard';
import { parseSqlStatements } from '../../utils/parseSql';
import { TableExportWizard } from '../TableExportWizard';
import { DumpDialog } from '../DumpDialog';
import { CopyTableDialog } from '../CopyTableDialog';
import { QuickStartGuide, type RecentDatabaseItem } from '../LoadingStates';
import { ConnectionMonitorPanel } from '../ConnectionMonitor/ConnectionMonitorPanel';
import { UserManagementPanel } from '../UserManagementPanel';
// ER 图（React Flow + dagre）只在打开 ER 标签页时才加载，不占首屏包体
const ERDiagram = lazy(() =>
  import('../ERDiagram').then((module) => ({ default: module.ERDiagram }))
);
import type { TableInfo, DatabaseType, ColumnInfo, ObjectTypeFilter } from '../../types/api';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useAppStore } from '../../stores/appStore';
import { EnvBadge, ReadOnlyLock } from '../ConnectionBadges';
import { draftForPersist, remapTabKeys, viewDefTabKey } from '../../utils/workspaceRestore';
import { api } from '../../api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { SplitView } from './SplitView';
import { KeyboardShortcutsModal } from '../../utils/uxEnhancements';
import { RoutineList } from '../RoutineList';
import { isRoutineKind } from '../routineMeta';
import { RedisBrowser } from '../RedisBrowser';
import { RedisConsole } from '../RedisBrowser/RedisConsole';
import { MongoBrowser } from '../MongoBrowser';
import { MongoConsole } from '../MongoBrowser/MongoConsole';
import { ElasticsearchBrowser } from '../ElasticsearchBrowser';
import { ElasticsearchConsole } from '../ElasticsearchBrowser/ElasticsearchConsole';
import { InfluxBrowser } from '../InfluxBrowser';
import { MemcachedBrowser } from '../MemcachedBrowser';
import { MemcachedConsole } from '../MemcachedBrowser/MemcachedConsole';
import { CouchDBBrowser } from '../CouchDBBrowser';
import { CouchDBConsole } from '../CouchDBBrowser/CouchDBConsole';
import { MeilisearchBrowser } from '../MeilisearchBrowser';
import { MeilisearchConsole } from '../MeilisearchBrowser/MeilisearchConsole';
import {
  isCouchDBType,
  isElasticsearchType,
  isInfluxDBType,
  isMeilisearchType,
  isMemcachedType,
  isMongoDBType,
  isRedisType,
} from '../../utils/dbTypes';

interface TabPanelProps {
  selectedConnectionId: string | null;
  selectedConnectionName?: string;
  selectedTable: string | null;
  selectedDatabase?: string;
  selectedSchema?: string;
  /** 对象页列的是哪一类：表 / 视图，或过程 / 函数 / 触发器 / 序列 */
  selectedObjectType?: ObjectTypeFilter;
  /** 双击表或 NoSQL 库节点时设置此值，TabPanel 会打开新的数据浏览 Tab */
  tableToOpen?: { name: string; database?: string; isView?: boolean; connectionId?: string } | null;
  /** 当有 SQL 查询 Tab 打开时回调，用于控制日志面板显示 */
  onSqlTabCountChange?: (count: number) => void;
  /** 活跃 Tab 变化时回调 */
  onActiveTabChange?: (info: ActiveTabInfo) => void;
  /** 查询状态变化回调 */
  onQueryStatusChange?: (isQuerying: boolean) => void;
  /** 查询 Tab 内切换连接时，确保目标连接已连接并加载数据库列表 */
  onEnsureConnectionReady?: (connectionId: string) => void;
  /** 首页「最近使用」点击：建连并展开目标库 */
  onOpenRecentDatabase?: (connectionId: string, database: string) => void;
  /** 首页「打开 SQL 文件」：弹出文件选择并打开 */
  onOpenSqlFile?: () => void;
  /** 打开监控/权限 Tab 时同步连接树选中态与状态栏 */
  onActivateConnection?: (connectionId: string, database?: string) => void;
  /** 分页大小 */
  pageSize?: number;
  /** 合并行模式：视图控制（左）与文档动作（右）分别挂在标签栏两侧 */
  tabBarExtra?: { left?: React.ReactNode; right?: React.ReactNode };
  /** 标签栏左侧留白（侧栏折叠时需避让 macOS 红绿灯） */
  tabBarInsetLeft?: number;
  /** 当前连接的数据库列表 */
  connectionDatabases?: Record<
    string,
    {
      database: string;
      tables: TableInfo[];
      loaded: boolean;
      loadFailed?: boolean;
      db_type?: string;
      triggers?: import('../../types/api').TriggerInfo[];
    }[]
  >;
}

interface OpenedTable {
  name: string;
  connectionId: string;
  connectionName: string;
  database?: string;
  isDirty?: boolean;
  isView?: boolean;
  pinned?: boolean;
  createdAt: number;
}

/**
 * 数据浏览 Tab 的稳定包装层。
 *
 * DataTable 是 memo 组件，但此前 onDirtyChange 在 TabPanel 每次渲染时都会新建，
 * 导致关闭/切换任意 Tab 时所有已打开的数据表格全部重渲染（大结果集下明显卡顿）。
 * 这里把回调按 Tab 固定下来，DataTable 的 props 在无关状态变化时保持不变。
 */
const DataTabView = memo(function DataTabView({
  tabKey,
  tableName,
  connectionId,
  database,
  pageSize,
  onDirtyChange,
}: {
  tabKey: string;
  tableName: string;
  connectionId: string;
  database?: string;
  pageSize?: number;
  onDirtyChange: (tabKey: string, isDirty: boolean) => void;
}) {
  const handleDirtyChange = useCallback(
    (isDirty: boolean) => onDirtyChange(tabKey, isDirty),
    [onDirtyChange, tabKey]
  );

  return (
    <div style={{ height: '100%' }} data-testid={`data-tab-${tableName}`}>
      <DataTable
        tableName={tableName}
        connectionId={connectionId}
        database={database}
        pageSize={pageSize}
        onDirtyChange={handleDirtyChange}
      />
    </div>
  );
});

interface OpenedSqlTab {
  key: string;
  title: string;
  connectionId?: string;
  connectionName?: string;
  database?: string;
  defaultQuery?: string;
  isFloating?: boolean;
  floatingWindowId?: string;
  pinned?: boolean;
  /** SQL 文本或结果集编辑未保存 */
  isDirty?: boolean;
  createdAt: number;
}

interface OpenedDesignerTab {
  key: string;
  title: string;
  connectionId: string;
  database?: string;
  tableName?: string;
  isNewTable?: boolean;
  pinned?: boolean;
  createdAt: number;
}

interface OpenedViewDefTab {
  key: string;
  title: string;
  connectionId: string;
  database?: string;
  viewName: string;
  pinned?: boolean;
  createdAt: number;
}

interface OpenedMonitorTab {
  key: string;
  connectionId: string;
  connectionName?: string;
  database?: string;
  initialView: 'process' | 'server';
  createdAt: number;
}

interface OpenedUsersTab {
  key: string;
  connectionId: string;
  connectionName?: string;
  database?: string;
  createdAt: number;
}

/** ER 图 Tab：一个连接 + 库一个；不随工作区恢复（重新打开即重新取数） */
interface OpenedErTab {
  key: string;
  connectionId: string;
  connectionName?: string;
  database?: string;
  createdAt: number;
}

export interface ActiveTabInfo {
  type: 'objects' | 'data' | 'sql' | 'designer' | 'monitor' | 'users' | 'er';
  title: string;
  connectionId?: string;
  database?: string;
  tableName?: string;
  /** 事务会话 key（SQL 查询 Tab 的 tab key），用于状态栏按 Tab 查询事务状态 */
  key?: string;
}

export interface TabPanelRef {
  /** database 传了就按它打开（右键的表可能不在当前选中的库里），不传用当前选中的库 */
  openDesignerTab: (tableName?: string, database?: string) => void;
  openViewDefTab: (viewName: string, database?: string) => void;
  openSqlTab: (options: {
    connectionId?: string;
    database?: string;
    title?: string;
    defaultQuery?: string;
    content?: string;
  }) => void;
  hasConnectionTabs: (connectionId: string) => boolean;
  hasDatabaseTabs: (connectionId: string, database: string) => boolean;
  closeConnectionTabs: (connectionId: string) => void;
  /** 断开连接时静默关闭该连接的监控/权限 Tab */
  closeMonitorTabs: (connectionId: string) => void;
  closeDatabaseTabs: (connectionId: string, database: string) => void;
  /** 关掉指定表 / 集合的数据页（改名 / 删除后调用；有未保存改动的保留给用户自己处理） */
  closeTableTab: (connectionId: string, database: string | undefined, tableName: string) => void;
  getConnectionTabInfo: (connectionId: string) => { dataTabCount: number; sqlTabCount: number };
  getDatabaseTabInfo: (
    connectionId: string,
    database: string
  ) => { dataTabCount: number; sqlTabCount: number };
  getActiveTabInfo: () => ActiveTabInfo;
  /** 切到某个已打开的标签页（AI 助手往别的查询页写命令前先把那一页切过来） */
  activateTab: (key: string) => void;
  openImportWizard: (filePath?: string) => void;
  getQueryStatus: () => { resultRows?: number; executionTime?: number };
}

export const TabPanel = forwardRef<TabPanelRef, TabPanelProps>(function TabPanelInner(
  {
    selectedConnectionId,
    selectedConnectionName,
    selectedTable,
    selectedDatabase,
    selectedSchema,
    selectedObjectType = 'all',
    tableToOpen,
    onSqlTabCountChange,
    onActiveTabChange,
    onQueryStatusChange,
    onEnsureConnectionReady,
    onOpenRecentDatabase,
    onOpenSqlFile,
    onActivateConnection,
    pageSize,
    tabBarExtra,
    tabBarInsetLeft = 10,
    connectionDatabases,
  },
  ref
) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const connections = useAppStore((state) => state.connections);
  // 对象区展示前提：已选连接且已连上——否则一律显示「开始使用」工作台首页
  const objectsReady =
    !!selectedConnectionId &&
    connections.find((c) => c.id === selectedConnectionId)?.status === 'connected';
  // 首页「最近使用」：取最近库记录，只保留仍存在的连接，并补齐类型/名称/在线状态
  const recentDatabases = useWorkspaceStore((state) => state.recentDatabases);
  const recentForHome = useMemo<RecentDatabaseItem[]>(() => {
    const byId = new Map(connections.map((c) => [c.id, c]));
    const items: RecentDatabaseItem[] = [];
    for (const entry of recentDatabases || []) {
      const conn = byId.get(entry.connectionId);
      if (!conn) continue;
      items.push({
        connectionId: entry.connectionId,
        database: entry.database,
        connectionName: conn.name,
        dbType: conn.db_type,
        connected: conn.status === 'connected',
        lastUsed: entry.lastUsed,
      });
    }
    return items.sort((a, b) => b.lastUsed - a.lastUsed).slice(0, 5);
  }, [recentDatabases, connections]);
  const getDbType = useCallback(
    (connectionId: string | undefined | null): DatabaseType | undefined => {
      if (!connectionId) return undefined;
      return connections.find((c) => c.id === connectionId)?.db_type as DatabaseType | undefined;
    },
    [connections]
  );
  const getDefaultQueryTitle = useCallback(
    (connectionId: string | undefined | null): string => {
      const dbType = getDbType(connectionId);
      if (isRedisType(dbType)) return t('common.redis.consoleTabTitle');
      if (isMemcachedType(dbType)) return t('common.memcached.consoleTabTitle');
      if (isCouchDBType(dbType)) return t('common.couchdb.consoleTabTitle');
      if (isMongoDBType(dbType)) return t('common.mongodb.consoleTabTitle');
      if (isElasticsearchType(dbType)) return t('common.elasticsearch.consoleTabTitle');
      if (isMeilisearchType(dbType)) return t('common.meilisearch.consoleTabTitle');
      if (isInfluxDBType(dbType)) return t('common.influxdb.consoleTabTitle');
      return t('common.sqlQuery');
    },
    [getDbType, t]
  );
  // 各连接的库名列表（查询 Tab 合并选择器用：跨连接切换连接+库）
  const availableDatabasesByConnection = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const [connId, dbs] of Object.entries(connectionDatabases || {})) {
      map[connId] = (dbs || []).map((d) => d.database);
    }
    return map;
  }, [connectionDatabases]);
  // 已打开的数据浏览 Tab 列表
  const [openedTables, setOpenedTables] = useState<OpenedTable[]>([]);
  // SQL 查询 Tab 列表（动态添加/删除）
  const [openedSqlTabs, setOpenedSqlTabs] = useState<OpenedSqlTab[]>([]);
  // 表设计器 Tab 列表
  const [openedDesignerTabs, setOpenedDesignerTabs] = useState<OpenedDesignerTab[]>([]);
  // 视图定义 Tab 列表
  const [openedViewDefTabs, setOpenedViewDefTabs] = useState<OpenedViewDefTab[]>([]);
  // 连接监控 Tab（进程 + 服务器状态）与用户权限 Tab
  const [openedMonitorTabs, setOpenedMonitorTabs] = useState<OpenedMonitorTab[]>([]);
  const [openedErTabs, setOpenedErTabs] = useState<OpenedErTab[]>([]);
  const [openedUsersTabs, setOpenedUsersTabs] = useState<OpenedUsersTab[]>([]);
  const [activeKey, setActiveKey] = useState('objects');
  const isRestoredRef = useRef(false);
  // 各 SQL 标签页编辑中的正文，重启后用它恢复草稿。不走 state：每次按键都 setState 会让整个
  // 标签区重渲染；保存工作区时从这里取
  const sqlDraftsRef = useRef<Record<string, string>>({});
  // 恢复出来的标签页 key。恢复后的第一帧各个标签列表还是空的，清理分屏 key 的 effect
  // 要把它们算作「仍然存在」，否则刚恢复的分屏会被当成过期清掉
  const restoredKeysRef = useRef<Set<string> | null>(null);

  // Split view state
  const [splitMode, setSplitMode] = useState<'none' | 'horizontal' | 'vertical'>(
    () => useWorkspaceStore.getState().splitMode || 'none'
  );
  const [splitRatio, setSplitRatio] = useState(
    () => useWorkspaceStore.getState().splitRatio || 0.5
  );
  const [secondaryActiveKey, setSecondaryActiveKey] = useState(
    () => useWorkspaceStore.getState().secondaryActiveKey || ''
  );
  const [activePane, setActivePane] = useState<'primary' | 'secondary'>('primary');
  const [secondaryTabKeys, setSecondaryTabKeys] = useState<string[]>(() =>
    (useWorkspaceStore.getState().secondaryTabKeys || []).filter(Boolean)
  );

  const [importWizardOpen, setImportWizardOpen] = useState(false);
  const [exportWizardOpen, setExportWizardOpen] = useState(false);
  const [dumpDialogOpen, setDumpDialogOpen] = useState(false);
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [wizardTableName, setWizardTableName] = useState('');
  const [wizardColumns, setWizardColumns] = useState<ColumnInfo[]>([]);
  const [wizardInitialFile, setWizardInitialFile] = useState<string | undefined>(undefined);

  // 生成数据浏览 Tab 的 key（包含 connectionId 避免不同连接冲突）
  const getDataTabKey = useCallback(
    (table: { name: string; database?: string; connectionId: string }): string => {
      const base = table.database
        ? `${table.name}@${table.database}@${table.connectionId}`
        : `${table.name}@${table.connectionId}`;
      return `${base}-data`;
    },
    []
  );

  // 从 workspaceStore 恢复工作区
  useEffect(() => {
    if (isRestoredRef.current) return;
    const ws = useWorkspaceStore.getState();
    if (
      ws.openedTables.length > 0 ||
      ws.openedSqlTabs.length > 0 ||
      ws.openedDesignerTabs.length > 0 ||
      ws.openedViewDefTabs.length > 0
    ) {
      // 重新生成 SQL Tab 的 key 避免时间戳冲突；旧 key → 新 key 的对应关系用来恢复
      // 激活的标签页和分屏（它们存的还是旧 key）
      const keyMap: Record<string, string> = {};
      const restoredSqlTabs = ws.openedSqlTabs.map((t) => {
        const newKey = `sql-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        keyMap[t.key] = newKey;
        const connName = t.connectionId
          ? connections.find((c) => c.id === t.connectionId)?.name || t.connectionId
          : undefined;
        // 上次编辑到一半的正文
        const draft = t.content || undefined;
        sqlDraftsRef.current[newKey] = draft || '';
        return {
          ...t,
          key: newKey,
          connectionName: connName,
          defaultQuery: draft,
          createdAt: Date.now(),
        };
      });
      // 视图定义 Tab 保存时不存 key，按连接、库、视图名重新拼
      const viewDefKeys = ws.openedViewDefTabs.map((t) =>
        viewDefTabKey(t.viewName, t.database, t.connectionId)
      );
      const restoredViewDefTabs = ws.openedViewDefTabs.map((t, i) => ({
        ...t,
        key: viewDefKeys[i],
        createdAt: Date.now(),
      }));
      setOpenedTables(
        ws.openedTables.map((t) => ({ ...t, isDirty: false, createdAt: Date.now() }))
      );
      setOpenedSqlTabs(restoredSqlTabs);
      setOpenedDesignerTabs(ws.openedDesignerTabs.map((t) => ({ ...t, createdAt: Date.now() })));
      setOpenedViewDefTabs(restoredViewDefTabs);
      // 只有当 activeKey 对应的 tab 存在时才激活，否则默认 objects
      const validKeys = new Set<string>([
        'objects',
        ...ws.openedTables.map((t) =>
          getDataTabKey({ name: t.name, database: t.database, connectionId: t.connectionId })
        ),
        ...restoredSqlTabs.map((t) => t.key),
        ...ws.openedDesignerTabs.map((t) => t.key),
        ...viewDefKeys,
      ]);
      restoredKeysRef.current = new Set([...restoredSqlTabs.map((t) => t.key), ...viewDefKeys]);
      const restoredActiveKey = keyMap[ws.activeKey] ?? ws.activeKey;
      setActiveKey(validKeys.has(restoredActiveKey) ? restoredActiveKey : 'objects');
      const secondary = remapTabKeys(
        (ws.secondaryTabKeys || []).filter(Boolean),
        keyMap,
        validKeys
      );
      const restoredSecondaryActive = keyMap[ws.secondaryActiveKey] ?? ws.secondaryActiveKey;
      setSecondaryTabKeys(secondary);
      setSecondaryActiveKey(
        secondary.includes(restoredSecondaryActive) ? restoredSecondaryActive : ''
      );
    }
    isRestoredRef.current = true;
  }, [getDataTabKey, connections]);

  // 把当前工作区写进 store：标签列表变化和 SQL 正文变化都会触发（防抖）。
  // 写失败（localStorage 满了）只记一笔，不能让定时器抛出未处理的错误
  const writeWorkspace = useCallback(() => {
    if (!isRestoredRef.current) return;
    try {
      useWorkspaceStore.getState().updateWorkspace({
        openedTables: openedTables.map(({ isDirty, ...rest }) => rest),
        openedSqlTabs: openedSqlTabs.map(({ defaultQuery, ...rest }) => ({
          ...rest,
          content: draftForPersist(sqlDraftsRef.current[rest.key] ?? defaultQuery),
        })),
        openedDesignerTabs,
        openedViewDefTabs: openedViewDefTabs.map(({ key: _k, ...rest }) => rest),
        activeKey,
        splitMode,
        splitRatio,
        secondaryActiveKey,
        secondaryTabKeys,
      });
    } catch (err) {
      console.warn('Failed to persist workspace:', err);
    }
  }, [
    openedTables,
    openedSqlTabs,
    openedDesignerTabs,
    openedViewDefTabs,
    activeKey,
    splitMode,
    splitRatio,
    secondaryActiveKey,
    secondaryTabKeys,
  ]);

  const writeWorkspaceRef = useRef(writeWorkspace);
  useEffect(() => {
    writeWorkspaceRef.current = writeWorkspace;
  }, [writeWorkspace]);

  // 防抖 500ms。用全局 setTimeout：测试里靠假计时器推进
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const schedulePersist = useCallback(() => {
    clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => writeWorkspaceRef.current(), 500);
  }, []);

  useEffect(() => {
    schedulePersist();
    return () => clearTimeout(persistTimerRef.current);
  }, [schedulePersist, writeWorkspace]);

  // SQL 正文变化：只记到 ref 里再触发一次防抖保存，不经过 state
  const handleSqlDraftChange = useCallback(
    (tabKey: string, sql: string) => {
      sqlDraftsRef.current[tabKey] = sql;
      schedulePersist();
    },
    [schedulePersist]
  );

  // 页面即将卸载（退出应用、更新后重启）：还没到时间的保存立刻做掉
  useEffect(() => {
    const flush = () => {
      clearTimeout(persistTimerRef.current);
      writeWorkspaceRef.current();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);

  // 清理 secondaryTabKeys 中已关闭的标签
  useEffect(() => {
    if (secondaryTabKeys.length === 0) return;
    const allKeys = new Set([
      ...openedTables.map((t) => getDataTabKey(t)),
      ...openedSqlTabs.map((t) => t.key),
      ...openedDesignerTabs.map((t) => t.key),
      ...openedViewDefTabs.map((t) => t.key),
    ]);
    // 恢复工作区的那一帧标签列表还没落地：等恢复出的标签全部出现在 allKeys 里再解除保护，
    // 否则挂载首帧就会把刚恢复的分屏当成过期的清掉
    if (restoredKeysRef.current) {
      const allLanded = [...restoredKeysRef.current].every((k) => allKeys.has(k));
      if (!allLanded) return;
      restoredKeysRef.current = null;
    }
    const stale = secondaryTabKeys.filter((k) => !allKeys.has(k));
    if (stale.length > 0) {
      setSecondaryTabKeys((prev) => prev.filter((k) => allKeys.has(k)));
      if (stale.includes(secondaryActiveKey)) {
        setSecondaryActiveKey('');
        setActivePane('primary');
      }
    }
  }, [
    openedTables,
    openedSqlTabs,
    openedDesignerTabs,
    openedViewDefTabs,
    secondaryTabKeys,
    secondaryActiveKey,
    getDataTabKey,
  ]);

  // 键盘快捷键：Cmd+\ 切换分屏，Cmd+Shift+\ 切换方向
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        if (e.shiftKey) {
          // 切换分屏方向
          setSplitMode((prev) => {
            if (prev === 'none') return 'vertical';
            if (prev === 'horizontal') return 'vertical';
            return 'horizontal';
          });
        } else {
          // 切换分屏
          setSplitMode((prev) => (prev === 'none' ? 'vertical' : 'none'));
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // 监听 pane-focus 事件
  useEffect(() => {
    const handler = (e: CustomEvent<{ pane: 'primary' | 'secondary' }>) => {
      setActivePane(e.detail.pane);
    };
    window.addEventListener('pane-focus', handler as EventListener);
    return () => window.removeEventListener('pane-focus', handler as EventListener);
  }, []);

  useImperativeHandle(ref, () => ({
    openDesignerTab: (tableName?: string, database?: string) => {
      openDesignerTab(tableName, database);
    },
    openViewDefTab: (viewName: string, database?: string) => {
      openViewDefTab(viewName, database);
    },
    openSqlTab: (options: {
      connectionId?: string;
      database?: string;
      title?: string;
      defaultQuery?: string;
      content?: string;
    }) => {
      const rand = Math.random().toString(36).slice(2, 8);
      const newSqlKey = `sql-${Date.now()}-${rand}`;
      const connName = options.connectionId
        ? connections.find((c) => c.id === options.connectionId)?.name || options.connectionId
        : undefined;
      setOpenedSqlTabs((prev) => [
        ...prev,
        {
          key: newSqlKey,
          title: options.title || getDefaultQueryTitle(options.connectionId),
          connectionId: options.connectionId,
          connectionName: connName,
          database: options.database,
          defaultQuery: options.content || options.defaultQuery,
          createdAt: Date.now(),
        },
      ]);
      setActiveKey(newSqlKey);
    },
    hasConnectionTabs: (connectionId: string) => {
      const hasDataTabs = openedTables.some((t) => t.connectionId === connectionId);
      const hasSqlTabs = openedSqlTabs.some((t) => t.connectionId === connectionId);
      return hasDataTabs || hasSqlTabs;
    },
    hasDatabaseTabs: (connectionId: string, database: string) => {
      return (
        openedTables.some((t) => t.connectionId === connectionId && t.database === database) ||
        openedSqlTabs.some((t) => t.connectionId === connectionId && t.database === database)
      );
    },
    closeConnectionTabs: (connectionId: string) => {
      const tablesToClose = openedTables.filter((t) => t.connectionId === connectionId);
      const sqlTabsToClose = openedSqlTabs.filter((t) => t.connectionId === connectionId);
      const closedKeys = new Set<string>([
        ...tablesToClose.map((t) => getDataTabKey(t)),
        ...sqlTabsToClose.map((t) => t.key),
        ...openedMonitorTabs.filter((t) => t.connectionId === connectionId).map((t) => t.key),
        ...openedUsersTabs.filter((t) => t.connectionId === connectionId).map((t) => t.key),
        ...openedErTabs.filter((t) => t.connectionId === connectionId).map((t) => t.key),
      ]);
      setOpenedTables((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setOpenedSqlTabs((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setOpenedMonitorTabs((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setOpenedUsersTabs((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setOpenedErTabs((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setActiveKey((current) => (closedKeys.has(current) ? 'objects' : current));
    },
    closeMonitorTabs: (connectionId: string) => {
      // 断开连接时静默关闭监控/权限/ER 图 Tab（无未保存内容，且都依赖这个连接）
      const closedKeys = new Set<string>([
        ...openedMonitorTabs.filter((t) => t.connectionId === connectionId).map((t) => t.key),
        ...openedUsersTabs.filter((t) => t.connectionId === connectionId).map((t) => t.key),
        ...openedErTabs.filter((t) => t.connectionId === connectionId).map((t) => t.key),
      ]);
      setOpenedMonitorTabs((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setOpenedUsersTabs((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setOpenedErTabs((prev) => prev.filter((t) => t.connectionId !== connectionId));
      setActiveKey((current) => (closedKeys.has(current) ? 'objects' : current));
    },
    closeDatabaseTabs: (connectionId: string, database: string) => {
      const tablesToClose = openedTables.filter(
        (t) => t.connectionId === connectionId && t.database === database
      );
      const sqlTabsToClose = openedSqlTabs.filter(
        (t) => t.connectionId === connectionId && t.database === database
      );
      const closedKeys = new Set<string>([
        ...tablesToClose.map((t) => getDataTabKey(t)),
        ...sqlTabsToClose.map((t) => t.key),
        ...openedUsersTabs
          .filter((t) => t.connectionId === connectionId && t.database === database)
          .map((t) => t.key),
        // 这个库的 ER 图跟着库走（和权限页一样没有未保存内容，不进确认文案）
        ...openedErTabs
          .filter((t) => t.connectionId === connectionId && t.database === database)
          .map((t) => t.key),
      ]);
      setOpenedTables((prev) =>
        prev.filter((t) => !(t.connectionId === connectionId && t.database === database))
      );
      setOpenedSqlTabs((prev) =>
        prev.filter((t) => !(t.connectionId === connectionId && t.database === database))
      );
      setOpenedUsersTabs((prev) =>
        prev.filter((t) => !(t.connectionId === connectionId && t.database === database))
      );
      setOpenedErTabs((prev) =>
        prev.filter((t) => !(t.connectionId === connectionId && t.database === database))
      );
      setActiveKey((current) => (closedKeys.has(current) ? 'objects' : current));
    },
    closeTableTab: (connectionId: string, database: string | undefined, tableName: string) => {
      const targetKey = getDataTabKey({ name: tableName, database, connectionId });
      setOpenedTables((prev) =>
        prev.filter((t) => {
          if (getDataTabKey(t) !== targetKey) return true;
          return !!t.isDirty;
        })
      );
      setActiveKey((current) => (current === targetKey ? 'objects' : current));
    },
    getConnectionTabInfo: (connectionId: string) => ({
      dataTabCount: openedTables.filter((t) => t.connectionId === connectionId).length,
      sqlTabCount: openedSqlTabs.filter((t) => t.connectionId === connectionId).length,
    }),
    getDatabaseTabInfo: (connectionId: string, database: string) => ({
      dataTabCount: openedTables.filter(
        (t) => t.connectionId === connectionId && t.database === database
      ).length,
      sqlTabCount: openedSqlTabs.filter(
        (t) => t.connectionId === connectionId && t.database === database
      ).length,
    }),
    openImportWizard: (filePath?: string) => {
      // 仅当前活跃 tab 是数据表时可用（导入目标表）
      const table = openedTables.find((t) => getDataTabKey(t) === activeKey);
      if (!table) return;
      setWizardTableName(table.name);
      setWizardColumns([]);
      setWizardInitialFile(filePath);
      setImportWizardOpen(true);
    },
    activateTab: (key: string) => {
      setActiveKey(key);
    },
    getActiveTabInfo: () => {
      if (activeKey === 'objects') {
        return { type: 'objects' as const, title: t('common.objectList') };
      }
      if (activeKey.endsWith('-data')) {
        const table = openedTables.find((t) => getDataTabKey(t) === activeKey);
        if (table) {
          return {
            type: 'data' as const,
            title: table.name,
            connectionId: table.connectionId,
            database: table.database,
            tableName: table.name,
          };
        }
      }
      if (activeKey.startsWith('designer-') && !activeKey.startsWith('designer-new-')) {
        const designer = openedDesignerTabs.find((t) => t.key === activeKey);
        if (designer) {
          return {
            type: 'designer' as const,
            title: designer.tableName
              ? `${t('common.design')}: ${designer.tableName}`
              : t('common.newTable'),
            connectionId: designer.connectionId,
            database: designer.database,
            tableName: designer.tableName,
          };
        }
      }
      if (activeKey.startsWith('viewdef-')) {
        const viewDef = openedViewDefTabs.find((t) => t.key === activeKey);
        if (viewDef) {
          return {
            type: 'sql' as const,
            title: `${t('common.viewDefinitionTitle')}: ${viewDef.viewName}`,
            connectionId: viewDef.connectionId,
            database: viewDef.database,
            key: viewDef.key,
          };
        }
      }
      const erTab = openedErTabs.find((t) => t.key === activeKey);
      if (erTab) {
        return {
          type: 'er' as const,
          title: `${t('common.erDiagram.title')}: ${
            erTab.database || erTab.connectionName || erTab.connectionId
          }`,
          connectionId: erTab.connectionId,
          database: erTab.database,
        };
      }
      const monitorTab = openedMonitorTabs.find((t) => t.key === activeKey);
      if (monitorTab) {
        return {
          type: 'monitor' as const,
          title: t('common.connectionMonitor'),
          connectionId: monitorTab.connectionId,
          database: monitorTab.database,
        };
      }
      const usersTab = openedUsersTabs.find((t) => t.key === activeKey);
      if (usersTab) {
        return {
          type: 'users' as const,
          title: t('common.userPrivilegeManagement'),
          connectionId: usersTab.connectionId,
          database: usersTab.database,
        };
      }
      const sqlTab = openedSqlTabs.find((t) => t.key === activeKey);
      if (sqlTab) {
        return {
          type: 'sql' as const,
          title: sqlTab.title,
          connectionId: sqlTab.connectionId,
          database: sqlTab.database,
          key: sqlTab.key,
        };
      }
      return { type: 'objects' as const, title: t('common.objectList') };
    },
    getQueryStatus: () => ({ resultRows: 0, executionTime: 0 }),
  }));

  // 通知父组件 SQL Tab 数量变化
  useEffect(() => {
    onSqlTabCountChange?.(openedSqlTabs.length);
  }, [openedSqlTabs.length, onSqlTabCountChange]);

  // 活跃 Tab 变化时通知父组件
  useEffect(() => {
    if (!onActiveTabChange) return;
    const info = (() => {
      if (activeKey === 'objects') {
        return { type: 'objects' as const, title: t('common.objectList') };
      }
      if (activeKey.endsWith('-data')) {
        const table = openedTables.find((t) => getDataTabKey(t) === activeKey);
        if (table) {
          return {
            type: 'data' as const,
            title: table.name,
            connectionId: table.connectionId,
            database: table.database,
            tableName: table.name,
          };
        }
      }
      if (activeKey.startsWith('designer-') && !activeKey.startsWith('designer-new-')) {
        const designer = openedDesignerTabs.find((t) => t.key === activeKey);
        if (designer) {
          return {
            type: 'designer' as const,
            title: designer.tableName
              ? `${t('common.design')}: ${designer.tableName}`
              : t('common.newTable'),
            connectionId: designer.connectionId,
            database: designer.database,
            tableName: designer.tableName,
          };
        }
      }
      if (activeKey.startsWith('viewdef-')) {
        const viewDef = openedViewDefTabs.find((t) => t.key === activeKey);
        if (viewDef) {
          return {
            type: 'sql' as const,
            title: `${t('common.viewDefinitionTitle')}: ${viewDef.viewName}`,
            connectionId: viewDef.connectionId,
            database: viewDef.database,
            key: viewDef.key,
          };
        }
      }
      const erTab = openedErTabs.find((t) => t.key === activeKey);
      if (erTab) {
        return {
          type: 'er' as const,
          title: `${t('common.erDiagram.title')}: ${
            erTab.database || erTab.connectionName || erTab.connectionId
          }`,
          connectionId: erTab.connectionId,
          database: erTab.database,
        };
      }
      const monitorTab = openedMonitorTabs.find((t) => t.key === activeKey);
      if (monitorTab) {
        return {
          type: 'monitor' as const,
          title: t('common.connectionMonitor'),
          connectionId: monitorTab.connectionId,
          database: monitorTab.database,
        };
      }
      const usersTab = openedUsersTabs.find((t) => t.key === activeKey);
      if (usersTab) {
        return {
          type: 'users' as const,
          title: t('common.userPrivilegeManagement'),
          connectionId: usersTab.connectionId,
          database: usersTab.database,
        };
      }
      const sqlTab = openedSqlTabs.find((t) => t.key === activeKey);
      if (sqlTab) {
        return {
          type: 'sql' as const,
          title: sqlTab.title,
          connectionId: sqlTab.connectionId,
          database: sqlTab.database,
          key: sqlTab.key,
        };
      }
      return { type: 'objects' as const, title: t('common.objectList') };
    })();
    onActiveTabChange(info);
  }, [
    activeKey,
    openedTables,
    openedSqlTabs,
    openedDesignerTabs,
    openedViewDefTabs,
    openedMonitorTabs,
    openedUsersTabs,
    openedErTabs,
    onActiveTabChange,
    t,
  ]);

  // 右键菜单状态
  const [contextMenu, setContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    tabKey: string;
  }>({ visible: false, x: 0, y: 0, tabKey: '' });

  const contextMenuRef = useRef<HTMLDivElement>(null);

  // 标签页拖拽排序
  const dragKeyRef = useRef<string | null>(null);

  const getTabCategory = (key: string): 'data' | 'sql' | 'designer' | 'fixed' => {
    if (key === 'objects') return 'fixed';
    if (key.endsWith('-data')) return 'data';
    if (key.startsWith('sql-')) return 'sql';
    if (key.startsWith('designer-')) return 'designer';
    return 'fixed';
  };

  const handleDragStart = (key: string) => {
    dragKeyRef.current = key;
  };

  const handleDragOver = (e: React.DragEvent, key: string) => {
    e.preventDefault();
    const targetCat = getTabCategory(key);
    if (dragKeyRef.current && targetCat !== 'fixed') {
      e.dataTransfer.dropEffect = 'move';
    } else {
      e.dataTransfer.dropEffect = 'none';
    }
  };

  const handleDrop = (targetKey: string) => {
    const sourceKey = dragKeyRef.current;
    dragKeyRef.current = null;
    if (!sourceKey || sourceKey === targetKey) return;
    const targetCat = getTabCategory(targetKey);
    if (targetCat === 'fixed') return;

    const allItems: { key: string; createdAt: number }[] = [
      ...openedTables.map((t) => ({ key: getDataTabKey(t), createdAt: t.createdAt })),
      ...openedSqlTabs.map((t) => ({ key: t.key, createdAt: t.createdAt })),
      ...openedDesignerTabs.map((t) => ({ key: t.key, createdAt: t.createdAt })),
      ...openedViewDefTabs.map((t) => ({ key: t.key, createdAt: t.createdAt })),
    ].sort((a, b) => a.createdAt - b.createdAt);

    if (!allItems.some((i) => i.key === sourceKey)) return;

    const withoutSource = allItems.filter((i) => i.key !== sourceKey);
    const insertPos = withoutSource.findIndex((i) => i.key === targetKey);
    if (insertPos === -1) return;

    const newCreatedAt =
      insertPos === 0
        ? withoutSource[0].createdAt - 1
        : (withoutSource[insertPos - 1].createdAt + withoutSource[insertPos].createdAt) / 2;

    setOpenedTables((prev) =>
      prev.map((t) => (getDataTabKey(t) === sourceKey ? { ...t, createdAt: newCreatedAt } : t))
    );
    setOpenedSqlTabs((prev) =>
      prev.map((t) => (t.key === sourceKey ? { ...t, createdAt: newCreatedAt } : t))
    );
    setOpenedDesignerTabs((prev) =>
      prev.map((t) => (t.key === sourceKey ? { ...t, createdAt: newCreatedAt } : t))
    );
    setOpenedViewDefTabs((prev) =>
      prev.map((t) => (t.key === sourceKey ? { ...t, createdAt: newCreatedAt } : t))
    );
  };

  const renderDraggableTabBar: TabsProps['renderTabBar'] = (tabBarProps, DefaultTabBar) => (
    <DefaultTabBar {...tabBarProps}>
      {(node) => {
        const key = (node as any).key as string;
        const cat = getTabCategory(key);
        const draggable = cat !== 'fixed';
        return (
          <div
            draggable={draggable}
            onDragStart={() => handleDragStart(key)}
            onDragOver={(e) => handleDragOver(e, key)}
            onDrop={() => handleDrop(key)}
            style={{
              display: 'inline-block',
              cursor: draggable ? 'grab' : 'default',
              opacity: dragKeyRef.current && dragKeyRef.current !== key ? 0.6 : 1,
            }}
          >
            {node}
          </div>
        );
      }}
    </DefaultTabBar>
  );

  // 关闭保护：数据 tab 脏状态经事件上移，由 MainLayout 与 SQL dirty 聚合后统一上报
  const hasDirtyDataTabs = openedTables.some((t) => t.isDirty);
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('data-dirty-change', { detail: { dirty: hasDirtyDataTabs } })
    );
  }, [hasDirtyDataTabs]);

  // SQL 编辑器的未保存状态按 tabKey 回填到 tab 标签：关闭 tab 时确认、标签上显示 *
  useEffect(() => {
    const onSqlDirty = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { tabKey?: string; dirty?: boolean }
        | undefined;
      if (!detail?.tabKey) return;
      setOpenedSqlTabs((prev) =>
        prev.map((tab) => (tab.key === detail.tabKey ? { ...tab, isDirty: !!detail.dirty } : tab))
      );
    };
    window.addEventListener('sql-dirty-change', onSqlDirty);
    return () => window.removeEventListener('sql-dirty-change', onSqlDirty);
  }, []);

  // 打开 ER 图 Tab：一个连接 + 库一个，再次打开时聚焦
  const openErTab = useCallback(
    (connectionId: string | null | undefined, database?: string) => {
      if (!connectionId) return;
      const key = `er-${connectionId}-${database || 'default'}`;
      setOpenedErTabs((prev) =>
        prev.some((tab) => tab.key === key)
          ? prev
          : [
              ...prev,
              {
                key,
                connectionId,
                connectionName: connections.find((c) => c.id === connectionId)?.name,
                database,
                createdAt: Date.now(),
              },
            ]
      );
      setActiveKey(key);
    },
    [connections]
  );

  // 标签页导航/关闭回调 ref：保持 tab-action 监听稳定且总能读取最新的渲染顺序与 dirty 保护
  const tabNavRef = useRef<{
    closeCurrent: () => void;
    stepTab: (delta: 1 | -1) => void;
  }>({
    closeCurrent: () => {},
    stepTab: () => {},
  });

  // 监听 tab-action 事件（来自菜单或工具栏）
  useEffect(() => {
    const handleTabAction = (
      event: CustomEvent<{
        action: string;
        connectionId?: string;
        database?: string;
        view?: 'process' | 'server';
      }>
    ) => {
      const { action, connectionId: eventConnId, database: eventDb } = event.detail;
      if (action === 'new-sql-tab' || action === 'new-tab') {
        const rand = Math.random().toString(36).slice(2, 8);
        const newSqlKey = `sql-${Date.now()}-${rand}`;
        const connId = eventConnId || selectedConnectionId;
        const dbName = eventDb || selectedDatabase;
        const connName = connId
          ? connections.find((c) => c.id === connId)?.name || connId
          : undefined;
        setOpenedSqlTabs((prev) => [
          ...prev,
          {
            key: newSqlKey,
            title: getDefaultQueryTitle(connId),
            connectionId: connId || undefined,
            connectionName: connName,
            database: dbName,
            createdAt: Date.now(),
          },
        ]);
        setActiveKey(newSqlKey);
      } else if (action === 'open-monitor-tab') {
        // 连接监控：一个连接一个 Tab；再次打开时更新库过滤/默认子页并聚焦
        const connId = eventConnId || selectedConnectionId;
        if (!connId) return;
        const connName = connections.find((c) => c.id === connId)?.name;
        const key = `monitor-${connId}`;
        const view = event.detail.view || 'process';
        setOpenedMonitorTabs((prev) => {
          const existing = prev.find((tab) => tab.key === key);
          if (existing) {
            return prev.map((tab) =>
              tab.key === key
                ? {
                    ...tab,
                    connectionName: connName || tab.connectionName,
                    database: eventDb ?? tab.database,
                    initialView: view,
                  }
                : tab
            );
          }
          return [
            ...prev,
            {
              key,
              connectionId: connId,
              connectionName: connName,
              database: eventDb,
              initialView: view,
              createdAt: Date.now(),
            },
          ];
        });
        setActiveKey(key);
        onActivateConnection?.(connId, eventDb);
      } else if (action === 'open-users-tab') {
        // 用户权限按「连接 + 库」开 Tab
        const connId = eventConnId || selectedConnectionId;
        const dbName = eventDb || selectedDatabase;
        if (!connId || !dbName) return;
        const connName = connections.find((c) => c.id === connId)?.name;
        const key = `users-${connId}-${dbName}`;
        setOpenedUsersTabs((prev) =>
          prev.some((tab) => tab.key === key)
            ? prev
            : [
                ...prev,
                {
                  key,
                  connectionId: connId,
                  connectionName: connName,
                  database: dbName,
                  createdAt: Date.now(),
                },
              ]
        );
        setActiveKey(key);
        onActivateConnection?.(connId, dbName);
      } else if (action === 'open-er-tab') {
        openErTab(eventConnId || selectedConnectionId, eventDb || selectedDatabase);
      } else if (action === 'close-tab') {
        tabNavRef.current.closeCurrent();
      } else if (action === 'next-tab') {
        tabNavRef.current.stepTab(1);
      } else if (action === 'prev-tab' || action === 'previous-tab') {
        tabNavRef.current.stepTab(-1);
      }
    };

    window.addEventListener('tab-action', handleTabAction as EventListener);
    return () => {
      window.removeEventListener('tab-action', handleTabAction as EventListener);
    };
  }, [
    activeKey,
    selectedConnectionId,
    selectedDatabase,
    connections,
    onActivateConnection,
    t,
    openErTab,
    getDefaultQueryTitle,
  ]);

  // 双击表时调用（来自树或表列表），打开新的数据浏览 Tab。
  // target 用于从一个不属于当前树选中项的入口打开（如 ER 图标签页里双击表）
  const openTableTab = useCallback(
    (
      tableName: string,
      database?: string,
      isView?: boolean,
      target?: { connectionId: string; connectionName?: string }
    ) => {
      const connId = target?.connectionId ?? selectedConnectionId;
      if (!connId) return;

      const dataTabKey = getDataTabKey({
        name: tableName,
        database,
        connectionId: connId,
      });

      const exists = openedTables.find(
        (t) => t.name === tableName && t.connectionId === connId && t.database === database
      );
      if (!exists) {
        setOpenedTables((prev) => [
          ...prev,
          {
            name: tableName,
            connectionId: connId,
            connectionName: target?.connectionName || selectedConnectionName || connId,
            database,
            isDirty: false,
            isView,
            createdAt: Date.now(),
          },
        ]);
      }
      setActiveKey(dataTabKey);
    },
    [selectedConnectionId, selectedConnectionName, openedTables, getDataTabKey]
  );

  // 打开表设计器 Tab
  const openDesignerTab = useCallback(
    (tableName?: string, database?: string) => {
      if (!selectedConnectionId) return;
      // 右键的表可能不在当前选中的库里：显式传了库就按传的来
      const targetDatabase = database ?? selectedDatabase;

      const isNewTable = !tableName || tableName === '';
      const tabKey = isNewTable
        ? `designer-new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        : targetDatabase
          ? `designer-${tableName}@${targetDatabase}@${selectedConnectionId}`
          : `designer-${tableName}@${selectedConnectionId}`;

      const exists = openedDesignerTabs.find((t) => {
        if (isNewTable) return t.key === tabKey;
        return (
          t.tableName === tableName &&
          t.connectionId === selectedConnectionId &&
          t.database === targetDatabase
        );
      });
      if (!exists) {
        setOpenedDesignerTabs((prev) => [
          ...prev,
          {
            key: tabKey,
            title: isNewTable ? t('common.newTable') : `${t('common.design')}: ${tableName}`,
            connectionId: selectedConnectionId,
            database: targetDatabase,
            tableName: isNewTable ? undefined : tableName,
            isNewTable,
            createdAt: Date.now(),
          },
        ]);
      }
      setActiveKey(tabKey);
    },
    [selectedConnectionId, selectedDatabase, openedDesignerTabs]
  );

  // 打开视图定义 Tab
  const openViewDefTab = useCallback(
    (viewName: string, database?: string) => {
      if (!selectedConnectionId) return;
      const targetDatabase = database ?? selectedDatabase;

      const tabKey = targetDatabase
        ? `viewdef-${viewName}@${targetDatabase}@${selectedConnectionId}`
        : `viewdef-${viewName}@${selectedConnectionId}`;

      const exists = openedViewDefTabs.find(
        (t) =>
          t.viewName === viewName &&
          t.connectionId === selectedConnectionId &&
          t.database === targetDatabase
      );
      if (!exists) {
        setOpenedViewDefTabs((prev) => [
          ...prev,
          {
            key: tabKey,
            title: `${t('common.viewDefinitionTitle')}: ${viewName}`,
            connectionId: selectedConnectionId,
            database: targetDatabase,
            viewName,
            createdAt: Date.now(),
          },
        ]);
      }
      setActiveKey(tabKey);
    },
    [selectedConnectionId, selectedDatabase, openedViewDefTabs]
  );

  // 监听 tableToOpen 变化，当双击树中的表或 NoSQL 库节点时打开新 Tab
  useEffect(() => {
    const targetConnId = tableToOpen?.connectionId || selectedConnectionId;
    if (tableToOpen && targetConnId) {
      const targetConnName = connections.find((c) => c.id === targetConnId)?.name;
      openTableTab(
        tableToOpen.name,
        tableToOpen.database,
        tableToOpen.isView,
        tableToOpen.connectionId
          ? { connectionId: tableToOpen.connectionId, connectionName: targetConnName }
          : undefined
      );
    }
  }, [tableToOpen, selectedConnectionId, connections, openTableTab]);

  // 更新 Tab 的 dirty 状态
  const handleTableDirtyChange = useCallback(
    (tabKey: string, isDirty: boolean) => {
      setOpenedTables((prev) =>
        prev.map((t) => (getDataTabKey(t) === tabKey ? { ...t, isDirty } : t))
      );
    },
    [getDataTabKey]
  );

  // 切换 Tab 固定状态
  const toggleTabPin = useCallback(
    (key: string) => {
      if (key.endsWith('-data')) {
        setOpenedTables((prev) =>
          prev.map((t) => (getDataTabKey(t) === key ? { ...t, pinned: !t.pinned } : t))
        );
      } else if (key.startsWith('sql-')) {
        setOpenedSqlTabs((prev) =>
          prev.map((t) => (t.key === key ? { ...t, pinned: !t.pinned } : t))
        );
      } else if (key.startsWith('designer-')) {
        setOpenedDesignerTabs((prev) =>
          prev.map((t) => (t.key === key ? { ...t, pinned: !t.pinned } : t))
        );
      } else if (key.startsWith('viewdef-')) {
        setOpenedViewDefTabs((prev) =>
          prev.map((t) => (t.key === key ? { ...t, pinned: !t.pinned } : t))
        );
      }
    },
    [getDataTabKey]
  );

  // 检查 Tab 是否已固定
  const isTabPinned = useCallback(
    (key: string): boolean => {
      if (key === 'objects') return false;
      if (key.endsWith('-data')) {
        const table = openedTables.find((t) => getDataTabKey(t) === key);
        return !!table?.pinned;
      }
      if (key.startsWith('sql-')) {
        return !!openedSqlTabs.find((t) => t.key === key)?.pinned;
      }
      if (key.startsWith('designer-')) {
        return !!openedDesignerTabs.find((t) => t.key === key)?.pinned;
      }
      if (key.startsWith('viewdef-')) {
        return !!openedViewDefTabs.find((t) => t.key === key)?.pinned;
      }
      return false;
    },
    [openedTables, openedSqlTabs, openedDesignerTabs, openedViewDefTabs, getDataTabKey]
  );

  // 关闭单个 Tab
  const handleCloseTab = useCallback(
    (key: string) => {
      // 固定的标签页不允许关闭
      if (isTabPinned(key)) return;

      if (key.endsWith('-data')) {
        // 检查 dirty 状态
        const table = openedTables.find((t) => getDataTabKey(t) === key);

        if (table?.isDirty) {
          // 有未保存的更改，显示确认对话框
          appModal.confirm({
            title: t('common.unsavedChangesTitle'),
            content: t('common.unsavedChangesContent'),
            okText: t('common.close'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: () => {
              setOpenedTables((prev) => prev.filter((t) => getDataTabKey(t) !== key));
              if (activeKey === key) {
                setActiveKey('objects');
              }
            },
          });
          return;
        }

        // 没有未保存的更改，直接关闭
        setOpenedTables((prev) => prev.filter((t) => getDataTabKey(t) !== key));
        if (activeKey === key) {
          setActiveKey('objects');
        }
      } else if (key.startsWith('sql-')) {
        // 关闭 SQL 查询 Tab：有未保存的 SQL 文本或结果集编辑时先确认
        const sqlTab = openedSqlTabs.find((tab) => tab.key === key);
        if (sqlTab?.isDirty) {
          appModal.confirm({
            title: t('common.unsavedChangesTitle'),
            content: t('common.unsavedChangesContent'),
            okText: t('common.close'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: () => {
              setOpenedSqlTabs((prev) => prev.filter((tab) => tab.key !== key));
              if (activeKey === key) {
                setActiveKey('objects');
              }
            },
          });
          return;
        }
        setOpenedSqlTabs((prev) => prev.filter((tab) => tab.key !== key));
        if (activeKey === key) {
          setActiveKey('objects');
        }
      } else if (key.startsWith('designer-')) {
        // 关闭表设计器 Tab
        setOpenedDesignerTabs((prev) => prev.filter((tab) => tab.key !== key));
        if (activeKey === key) {
          setActiveKey('objects');
        }
      } else if (key.startsWith('viewdef-')) {
        // 关闭视图定义 Tab
        setOpenedViewDefTabs((prev) => prev.filter((tab) => tab.key !== key));
        if (activeKey === key) {
          setActiveKey('objects');
        }
      } else if (key.startsWith('monitor-')) {
        setOpenedMonitorTabs((prev) => prev.filter((tab) => tab.key !== key));
        if (activeKey === key) {
          setActiveKey('objects');
        }
      } else if (key.startsWith('er-')) {
        // 关闭 ER 图 Tab
        setOpenedErTabs((prev) => prev.filter((tab) => tab.key !== key));
        if (activeKey === key) {
          setActiveKey('objects');
        }
      } else if (key.startsWith('users-')) {
        setOpenedUsersTabs((prev) => prev.filter((tab) => tab.key !== key));
        if (activeKey === key) {
          setActiveKey('objects');
        }
      }
    },
    [activeKey, openedTables, openedSqlTabs, isTabPinned, t]
  );

  // 右键菜单处理
  const handleTabContextMenu = useCallback((e: React.MouseEvent, tabKey: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      visible: true,
      x: e.clientX,
      y: e.clientY,
      tabKey,
    });
  }, []);

  // 关闭右键菜单
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        contextMenu.visible &&
        contextMenuRef.current &&
        !contextMenuRef.current.contains(e.target as Node)
      ) {
        setContextMenu((prev) => ({ ...prev, visible: false }));
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [contextMenu.visible]);

  // 批量关闭（其他/右侧/全部）也要走未保存确认，不能绕过单个关闭的 dirty 保护
  const confirmCloseTabs = useCallback(
    (dirty: boolean, doClose: () => void) => {
      if (!dirty) {
        doClose();
        return;
      }
      appModal.confirm({
        title: t('common.unsavedChangesTitle'),
        content: t('common.unsavedChangesContent'),
        okText: t('common.close'),
        okType: 'danger',
        cancelText: t('common.cancel'),
        transitionName: '',
        maskTransitionName: '',
        onOk: doClose,
      });
    },
    [t]
  );

  // 右键菜单操作
  const handleContextMenuAction = useCallback(
    (action: string, tabKey: string) => {
      setContextMenu((prev) => ({ ...prev, visible: false }));

      switch (action) {
        case 'pin':
          toggleTabPin(tabKey);
          break;

        case 'close':
          handleCloseTab(tabKey);
          break;

        case 'closeOthers': {
          // 关闭其他所有 Tab（保留固定标签）
          const closingData = openedTables.filter((t) => getDataTabKey(t) !== tabKey && !t.pinned);
          const closingSql = openedSqlTabs.filter((t) => t.key !== tabKey && !t.pinned);
          const doClose = () => {
            setOpenedTables((prev) => prev.filter((t) => getDataTabKey(t) === tabKey || t.pinned));
            setOpenedSqlTabs((prev) => prev.filter((t) => t.key === tabKey || t.pinned));
            setOpenedDesignerTabs((prev) => prev.filter((t) => t.key === tabKey || t.pinned));
            setOpenedViewDefTabs((prev) => prev.filter((t) => t.key === tabKey || t.pinned));
            setOpenedMonitorTabs((prev) => prev.filter((t) => t.key === tabKey));
            setOpenedUsersTabs((prev) => prev.filter((t) => t.key === tabKey));
            setOpenedErTabs((prev) => prev.filter((t) => t.key === tabKey));
            setActiveKey(tabKey);
            message.success(t('common.closeOtherTabs'));
          };
          confirmCloseTabs(
            closingData.some((t) => t.isDirty) || closingSql.some((t) => t.isDirty),
            doClose
          );
          break;
        }

        case 'closeRight': {
          // 关闭右侧所有 Tab（保留固定标签）
          const allItems: { key: string; createdAt: number; pinned: boolean }[] = [
            ...openedTables.map((t) => ({
              key: getDataTabKey(t),
              createdAt: t.createdAt,
              pinned: !!t.pinned,
            })),
            ...openedSqlTabs.map((t) => ({
              key: t.key,
              createdAt: t.createdAt,
              pinned: !!t.pinned,
            })),
            ...openedDesignerTabs.map((t) => ({
              key: t.key,
              createdAt: t.createdAt,
              pinned: !!t.pinned,
            })),
            ...openedViewDefTabs.map((t) => ({
              key: t.key,
              createdAt: t.createdAt,
              pinned: !!t.pinned,
            })),
            ...openedMonitorTabs.map((t) => ({
              key: t.key,
              createdAt: t.createdAt,
              pinned: false,
            })),
            ...openedUsersTabs.map((t) => ({ key: t.key, createdAt: t.createdAt, pinned: false })),
            ...openedErTabs.map((t) => ({ key: t.key, createdAt: t.createdAt, pinned: false })),
          ].sort((a, b) => a.createdAt - b.createdAt);

          const currentIdx = allItems.findIndex((i) => i.key === tabKey);
          if (currentIdx >= 0) {
            const keysToClose = new Set(
              allItems
                .slice(currentIdx + 1)
                .filter((i) => !i.pinned)
                .map((i) => i.key)
            );
            const doClose = () => {
              setOpenedTables((prev) => prev.filter((t) => !keysToClose.has(getDataTabKey(t))));
              setOpenedSqlTabs((prev) => prev.filter((t) => !keysToClose.has(t.key)));
              setOpenedDesignerTabs((prev) => prev.filter((t) => !keysToClose.has(t.key)));
              setOpenedViewDefTabs((prev) => prev.filter((t) => !keysToClose.has(t.key)));
              setOpenedMonitorTabs((prev) => prev.filter((t) => !keysToClose.has(t.key)));
              setOpenedUsersTabs((prev) => prev.filter((t) => !keysToClose.has(t.key)));
              setOpenedErTabs((prev) => prev.filter((t) => !keysToClose.has(t.key)));
              setActiveKey(tabKey);
              message.success(t('common.closeRightTabs'));
            };
            confirmCloseTabs(
              openedTables.some((t) => keysToClose.has(getDataTabKey(t)) && t.isDirty) ||
                openedSqlTabs.some((t) => keysToClose.has(t.key) && t.isDirty),
              doClose
            );
          } else {
            setActiveKey(tabKey);
          }
          break;
        }

        case 'closeAll': {
          // 关闭所有 Tab（保留固定标签）
          const doClose = () => {
            setOpenedTables((prev) => prev.filter((t) => t.pinned));
            setOpenedSqlTabs((prev) => prev.filter((t) => t.pinned));
            setOpenedDesignerTabs((prev) => prev.filter((t) => t.pinned));
            setOpenedViewDefTabs((prev) => prev.filter((t) => t.pinned));
            setOpenedMonitorTabs([]);
            setOpenedUsersTabs([]);
            setOpenedErTabs([]);
            setActiveKey('objects');
            message.success(t('common.closeAllTabs'));
          };
          confirmCloseTabs(
            openedTables.some((t) => !t.pinned && t.isDirty) ||
              openedSqlTabs.some((t) => !t.pinned && t.isDirty),
            doClose
          );
          break;
        }

        case 'copySql': {
          // 复制 SQL Tab 的初始内容到剪贴板（编辑器内当前内容需用 Ctrl+A/Ctrl+C）
          const sqlTab = openedSqlTabs.find((x) => x.key === tabKey);
          const content = sqlTab?.defaultQuery || '';
          if (content) {
            navigator.clipboard.writeText(content).then(
              () => message.success(t('common.copiedToClipboard')),
              () => message.error(t('common.copyFailed'))
            );
          } else {
            message.info(t('common.noContentToCopy'));
          }
          break;
        }

        case 'copyTableName': {
          // 复制 data Tab 的表名
          const dataTab = openedTables.find((x) => getDataTabKey(x) === tabKey);
          const name = dataTab?.name || '';
          if (name) {
            navigator.clipboard.writeText(name).then(
              () => message.success(t('common.copiedToClipboard')),
              () => message.error(t('common.copyFailed'))
            );
          }
          break;
        }

        case 'duplicateSql': {
          // 复制 SQL Tab 为新 Tab
          const src = openedSqlTabs.find((x) => x.key === tabKey);
          if (src) {
            const newKey = `sql-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            setOpenedSqlTabs((prev) => [
              ...prev,
              {
                ...src,
                key: newKey,
                title: `${src.title} ${t('common.copySuffix')}`,
                createdAt: Date.now(),
              },
            ]);
            setActiveKey(newKey);
          }
          break;
        }

        case 'moveToOtherPane': {
          const isSecondary = secondaryTabKeys.includes(tabKey);
          if (isSecondary) {
            setSecondaryTabKeys((prev) => prev.filter((k) => k !== tabKey));
            if (secondaryActiveKey === tabKey) {
              const remaining = secondaryTabKeys.filter((k) => k !== tabKey);
              setSecondaryActiveKey(remaining.length > 0 ? remaining[0] : '');
            }
          } else {
            setSecondaryTabKeys((prev) => [...prev, tabKey]);
            setSecondaryActiveKey(tabKey);
          }
          break;
        }

        case 'splitHorizontal':
          setSecondaryTabKeys([tabKey]);
          setSecondaryActiveKey(tabKey);
          setSplitMode('horizontal');
          break;

        case 'splitVertical':
          setSecondaryTabKeys([tabKey]);
          setSecondaryActiveKey(tabKey);
          setSplitMode('vertical');
          break;

        case 'unsplit':
          setSecondaryTabKeys([]);
          setSecondaryActiveKey('');
          setSplitMode('none');
          setActivePane('primary');
          break;
      }
    },
    [
      handleCloseTab,
      confirmCloseTabs,
      openedTables,
      openedSqlTabs,
      openedDesignerTabs,
      openedViewDefTabs,
      openedMonitorTabs,
      openedUsersTabs,
      openedErTabs,
      toggleTabPin,
      secondaryTabKeys,
      secondaryActiveKey,
    ]
  );

  // 关闭 Tab
  const handleTabEdit = useCallback(
    (targetKey: React.MouseEvent | React.KeyboardEvent | string, action: 'add' | 'remove') => {
      if (action === 'add') {
        // 点击 + 号新增 SQL 查询 Tab
        const rand = Math.random().toString(36).slice(2, 8);
        const newSqlKey = `sql-${Date.now()}-${rand}`;
        const connName = selectedConnectionId
          ? connections.find((c) => c.id === selectedConnectionId)?.name || selectedConnectionId
          : undefined;
        setOpenedSqlTabs((prev) => [
          ...prev,
          {
            key: newSqlKey,
            title: getDefaultQueryTitle(selectedConnectionId),
            connectionId: selectedConnectionId ?? undefined,
            connectionName: connName,
            database: selectedDatabase ?? undefined,
            createdAt: Date.now(),
          },
        ]);
        // 根据活跃面板分配新标签
        if (splitMode !== 'none' && activePane === 'secondary') {
          setSecondaryTabKeys((prev) => [...prev, newSqlKey]);
          setSecondaryActiveKey(newSqlKey);
        } else {
          setActiveKey(newSqlKey);
        }
      } else if (action === 'remove') {
        const key = typeof targetKey === 'string' ? targetKey : '';
        handleCloseTab(key);
      }
    },
    [activeKey, openedTables, openedSqlTabs, handleCloseTab, splitMode, activePane, getDefaultQueryTitle]
  );

  // Secondary pane 的 onEdit 处理
  const handleSecondaryPaneEdit = useCallback(
    (targetKey: React.MouseEvent | React.KeyboardEvent | string, action: 'add' | 'remove') => {
      if (action === 'add') {
        const rand = Math.random().toString(36).slice(2, 8);
        const newSqlKey = `sql-${Date.now()}-${rand}`;
        const connName = selectedConnectionId
          ? connections.find((c) => c.id === selectedConnectionId)?.name || selectedConnectionId
          : undefined;
        setOpenedSqlTabs((prev) => [
          ...prev,
          {
            key: newSqlKey,
            title: getDefaultQueryTitle(selectedConnectionId),
            connectionId: selectedConnectionId ?? undefined,
            connectionName: connName,
            database: selectedDatabase ?? undefined,
            createdAt: Date.now(),
          },
        ]);
        setSecondaryTabKeys((prev) => [...prev, newSqlKey]);
        setSecondaryActiveKey(newSqlKey);
        setActivePane('secondary');
      } else if (action === 'remove') {
        const key = typeof targetKey === 'string' ? targetKey : '';
        handleCloseTab(key);
        if (key === secondaryActiveKey) {
          const remaining = secondaryTabKeys.filter((k) => k !== key);
          const nextActive = remaining.length > 0 ? remaining[remaining.length - 1] : '';
          setSecondaryActiveKey(nextActive);
          if (!nextActive) setActivePane('primary');
        }
      }
    },
    [handleCloseTab, secondaryActiveKey, secondaryTabKeys, selectedConnectionId, selectedDatabase, getDefaultQueryTitle]
  );

  // 动态 Tab：合并并按 createdAt 排序（固定标签排前面）
  const dynamicTabItems: TabsProps['items'] = [
    ...openedTables.flatMap((table) => {
      const dataTabKey = getDataTabKey(table);
      const tabDbType = getDbType(table.connectionId);
      const tooltipTitle = table.database
        ? `${table.database} @ ${table.connectionName}`
        : table.connectionName;

      const tabIcon = isRedisType(tabDbType) ? (
        <KeyOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-primary)' }} />
      ) : isMemcachedType(tabDbType) ? (
        <ThunderboltOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-success)' }} />
      ) : isCouchDBType(tabDbType) ? (
        <FileTextOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-error)' }} />
      ) : isElasticsearchType(tabDbType) || isMeilisearchType(tabDbType) ? (
        <SearchOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-info)' }} />
      ) : isInfluxDBType(tabDbType) ? (
        <LineChartOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-primary)' }} />
      ) : isMongoDBType(tabDbType) ? (
        <FileTextOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-success)' }} />
      ) : table.isView ? (
        <EyeOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-warning)' }} />
      ) : (
        <TableOutlined style={{ marginRight: 4, flexShrink: 0, color: 'var(--color-info)' }} />
      );

      return [
        {
          key: dataTabKey,
          label: (
            <Tooltip title={tooltipTitle} placement="bottom">
              <span
                onContextMenu={(e) => handleTabContextMenu(e, dataTabKey)}
                style={{
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  maxWidth: 160,
                }}
              >
                {table.pinned && (
                  <PushpinFilled
                    style={{
                      marginRight: 2,
                      flexShrink: 0,
                      fontSize: 10,
                      color: 'var(--color-primary)',
                    }}
                  />
                )}
                {tabIcon}
                <span
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {table.name}
                </span>
                {table.isDirty && (
                  <span style={{ color: 'var(--color-error)', marginLeft: 4 }}>*</span>
                )}
              </span>
            </Tooltip>
          ),
          children: isRedisType(tabDbType) ? (
            <RedisBrowser
              connectionId={table.connectionId}
              database={table.database || table.name}
            />
          ) : isMemcachedType(tabDbType) ? (
            <MemcachedBrowser connectionId={table.connectionId} />
          ) : isCouchDBType(tabDbType) ? (
            <CouchDBBrowser connectionId={table.connectionId} initialDatabase={table.name} />
          ) : isElasticsearchType(tabDbType) ? (
            <ElasticsearchBrowser
              connectionId={table.connectionId}
              initialIndex={table.name}
            />
          ) : isMeilisearchType(tabDbType) ? (
            <MeilisearchBrowser
              connectionId={table.connectionId}
              initialIndex={table.name}
            />
          ) : isInfluxDBType(tabDbType) ? (
            <InfluxBrowser
              connectionId={table.connectionId}
              initialBucket={table.name}
            />
          ) : isMongoDBType(tabDbType) ? (
            <MongoBrowser
              connectionId={table.connectionId}
              database={table.database || 'admin'}
              collection={table.name}
            />
          ) : (
            <DataTabView
              tabKey={dataTabKey}
              tableName={table.name}
              connectionId={table.connectionId}
              database={table.database}
              pageSize={pageSize}
              onDirtyChange={handleTableDirtyChange}
            />
          ),
          closable: !table.pinned,
          _createdAt: table.createdAt ?? 0,
          _pinned: !!table.pinned,
        },
      ];
    }),
    ...openedSqlTabs.map((sqlTab) => {
      const sqlTooltip = sqlTab.database
        ? `${sqlTab.database} @ ${sqlTab.connectionName || ''}`
        : sqlTab.connectionName || '';
      // 标签页标题后的环境徽标与只读锁：当前标签连的是哪个环境的库一眼可见
      const tabConnection = connections.find(
        (c) => c.id === (sqlTab.connectionId || selectedConnectionId)
      );
      return {
        key: sqlTab.key,
        label: (
          <Tooltip title={sqlTooltip} placement="bottom">
            <span
              onContextMenu={(e) => handleTabContextMenu(e, sqlTab.key)}
              style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
              onDoubleClick={() => {
                appModal.confirm({
                  title: t('common.renameTabTitle'),
                  content: (
                    <input
                      autoFocus
                      defaultValue={sqlTab.title}
                      style={{
                        width: '100%',
                        padding: '8px',
                        border: '1px solid var(--border)',
                        borderRadius: 4,
                        background: 'var(--background)',
                        color: 'var(--text-primary)',
                      }}
                      onChange={(e) => {
                        const newTitle = e.target.value;
                        setOpenedSqlTabs((prev) =>
                          prev.map((t) => (t.key === sqlTab.key ? { ...t, title: newTitle } : t))
                        );
                      }}
                    />
                  ),
                  okText: t('common.confirm'),
                  cancelText: t('common.cancel'),
                  transitionName: '',
                  maskTransitionName: '',
                  onOk: () => {},
                });
              }}
            >
              {sqlTab.pinned && (
                <PushpinFilled
                  style={{ marginRight: 2, fontSize: 10, color: 'var(--color-primary)' }}
                />
              )}
              <DatabaseOutlined style={{ marginRight: 4 }} />
              {sqlTab.title}
              {sqlTab.isDirty && (
                <span style={{ color: 'var(--color-error)', marginLeft: 4 }}>*</span>
              )}
              <EnvBadge environment={tabConnection?.environment} style={{ marginLeft: 2 }} />
              {tabConnection?.read_only && <ReadOnlyLock />}
            </span>
          </Tooltip>
        ),
        children: (
          <div style={{ height: '100%' }} data-testid={`sql-tab-${sqlTab.key}`}>
            {/* NoSQL 连接的查询页是各自的命令控制台：都带上 tabKey，接上 AI 助手（引用当前命令、写回命令） */}
            {isRedisType(getDbType(sqlTab.connectionId || selectedConnectionId)) ? (
              <RedisConsole
                connectionId={(sqlTab.connectionId || selectedConnectionId) as string}
                tabKey={sqlTab.key}
                initialCommand={sqlTab.defaultQuery}
                database={sqlTab.database}
              />
            ) : isCouchDBType(getDbType(sqlTab.connectionId || selectedConnectionId)) ? (
              <CouchDBConsole
                connectionId={(sqlTab.connectionId || selectedConnectionId) as string}
                tabKey={sqlTab.key}
                initialCommand={sqlTab.defaultQuery}
                defaultDatabase={sqlTab.database}
              />
            ) : isMemcachedType(getDbType(sqlTab.connectionId || selectedConnectionId)) ? (
              <MemcachedConsole
                connectionId={(sqlTab.connectionId || selectedConnectionId) as string}
                tabKey={sqlTab.key}
                initialCommand={sqlTab.defaultQuery}
              />
            ) : isMongoDBType(getDbType(sqlTab.connectionId || selectedConnectionId)) ? (
              <MongoConsole
                connectionId={(sqlTab.connectionId || selectedConnectionId) as string}
                tabKey={sqlTab.key}
                initialCommand={sqlTab.defaultQuery}
                database={sqlTab.database}
                availableDatabases={
                  availableDatabasesByConnection[
                    (sqlTab.connectionId || selectedConnectionId) as string
                  ]
                }
              />
            ) : isElasticsearchType(getDbType(sqlTab.connectionId || selectedConnectionId)) ? (
              <ElasticsearchConsole
                connectionId={(sqlTab.connectionId || selectedConnectionId) as string}
                tabKey={sqlTab.key}
                initialCommand={sqlTab.defaultQuery}
                defaultIndex={sqlTab.database}
              />
            ) : isMeilisearchType(getDbType(sqlTab.connectionId || selectedConnectionId)) ? (
              <MeilisearchConsole
                connectionId={(sqlTab.connectionId || selectedConnectionId) as string}
                tabKey={sqlTab.key}
                initialCommand={sqlTab.defaultQuery}
                defaultIndex={sqlTab.database}
              />
            ) : isInfluxDBType(getDbType(sqlTab.connectionId || selectedConnectionId)) ? (
              <InfluxBrowser
                connectionId={(sqlTab.connectionId || selectedConnectionId) as string}
                tabKey={sqlTab.key}
                initialCommand={sqlTab.defaultQuery}
                initialBucket={sqlTab.database}
              />
            ) : (
              <SQLEditor
                tabKey={sqlTab.key}
                // 菜单 / 快捷键的执行、保存只由当前显示的标签页响应（分屏时看当前操作的窗格）
                isActive={
                  (activePane === 'secondary' ? secondaryActiveKey : activeKey) === sqlTab.key
                }
                connectionId={sqlTab.connectionId || selectedConnectionId}
                database={sqlTab.database}
                defaultQuery={sqlTab.defaultQuery}
                onDraftChange={(sql) => handleSqlDraftChange(sqlTab.key, sql)}
                dbType={getDbType(sqlTab.connectionId || selectedConnectionId)}
                availableDatabasesByConnection={availableDatabasesByConnection}
                onConnectionDatabaseChange={(newConnId, newDb) => {
                  const prevConnId = sqlTab.connectionId || selectedConnectionId;
                  if (newConnId === prevConnId && newDb === sqlTab.database) return;
                  const conn = connections.find((c) => c.id === newConnId);
                  // 切换连接或库：SQL 文本保留；换连接时未选库则 database 置空
                  setOpenedSqlTabs((prev) =>
                    prev.map((t) =>
                      t.key === sqlTab.key
                        ? {
                            ...t,
                            connectionId: newConnId,
                            connectionName: conn?.name,
                            database: newDb,
                          }
                        : t
                    )
                  );
                  if (newConnId !== prevConnId) {
                    // 目标连接未连接时自动连接并加载数据库列表
                    onEnsureConnectionReady?.(newConnId);
                  }
                  if (newDb && conn) {
                    useWorkspaceStore.getState().addRecentDatabase({
                      connectionId: newConnId,
                      connectionName: conn.name,
                      database: newDb,
                    });
                  }
                }}
                onQueryStatusChange={onQueryStatusChange}
              />
            )}
          </div>
        ),
        closable: !sqlTab.pinned,
        _createdAt: sqlTab.createdAt ?? 0,
        _pinned: !!sqlTab.pinned,
      };
    }),
    ...openedDesignerTabs.map((designerTab) => ({
      key: designerTab.key,
      label: (
        <span
          onContextMenu={(e) => handleTabContextMenu(e, designerTab.key)}
          style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          {designerTab.pinned && (
            <PushpinFilled
              style={{ marginRight: 2, fontSize: 10, color: 'var(--color-primary)' }}
            />
          )}
          <TableOutlined style={{ marginRight: 4 }} />
          {designerTab.title}
        </span>
      ),
      children: (
        <div style={{ height: '100%' }}>
          <TableDesigner
            connectionId={designerTab.connectionId}
            tableName={designerTab.tableName}
            database={designerTab.database}
            dbType={getDbType(designerTab.connectionId)}
            onSave={async (sql: string) => {
              try {
                // 用 parseSqlStatements 正确切分（处理字符串/注释内的分号），
                // 避免简单 split(';') 破坏 DEFAULT 'a;b' 或触发器体
                const { statements } = parseSqlStatements(sql);
                for (const stmt of statements) {
                  await api.executeDDL(designerTab.connectionId, stmt, designerTab.database);
                }
                message.success(
                  designerTab.isNewTable
                    ? t('common.tableCreated')
                    : t('common.tableStructureUpdated')
                );
                setOpenedDesignerTabs((prev) => prev.filter((t) => t.key !== designerTab.key));
                setActiveKey('objects');
                window.dispatchEvent(
                  new CustomEvent('refresh-connection-tree', {
                    detail: { connectionId: designerTab.connectionId },
                  })
                );
              } catch (err: unknown) {
                message.error(t('common.sqlEditor.executeFailed') + ': ' + getErrorMessage(err));
              }
            }}
            onCancel={() => {
              setOpenedDesignerTabs((prev) => prev.filter((t) => t.key !== designerTab.key));
              setActiveKey('objects');
            }}
          />
        </div>
      ),
      closable: !designerTab.pinned,
      _createdAt: designerTab.createdAt ?? 0,
      _pinned: !!designerTab.pinned,
    })),
    ...openedViewDefTabs.map((viewDefTab) => ({
      key: viewDefTab.key,
      label: (
        <span
          onContextMenu={(e) => handleTabContextMenu(e, viewDefTab.key)}
          style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          {viewDefTab.pinned && (
            <PushpinFilled
              style={{ marginRight: 2, fontSize: 10, color: 'var(--color-primary)' }}
            />
          )}
          <EyeOutlined style={{ marginRight: 4 }} />
          {viewDefTab.title}
        </span>
      ),
      children: (
        <div style={{ height: '100%' }}>
          <ViewDefinition
            connectionId={viewDefTab.connectionId}
            viewName={viewDefTab.viewName}
            database={viewDefTab.database}
          />
        </div>
      ),
      closable: !viewDefTab.pinned,
      _createdAt: viewDefTab.createdAt ?? 0,
      _pinned: !!viewDefTab.pinned,
    })),
    ...openedMonitorTabs.map((tab) => ({
      key: tab.key,
      label: (
        <Tooltip
          title={`${t('common.connectionMonitor')} · ${tab.connectionName || tab.connectionId}${
            tab.database ? ` · ${tab.database}` : ''
          }`}
          placement="bottom"
        >
          <span
            onContextMenu={(e) => handleTabContextMenu(e, tab.key)}
            style={{
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              maxWidth: 200,
            }}
          >
            <DashboardOutlined style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {t('common.connectionMonitor')} · {tab.connectionName || tab.connectionId}
            </span>
          </span>
        </Tooltip>
      ),
      children: (
        <div style={{ height: '100%' }}>
          <ConnectionMonitorPanel
            key={`${tab.key}:${tab.database ?? ''}:${tab.initialView}`}
            connectionId={tab.connectionId}
            connectionName={tab.connectionName}
            database={tab.database}
            databases={(connectionDatabases?.[tab.connectionId] || []).map((d) => d.database)}
            initialView={tab.initialView}
            isActive={
              activeKey === tab.key || (splitMode !== 'none' && secondaryActiveKey === tab.key)
            }
          />
        </div>
      ),
      closable: true,
      _createdAt: tab.createdAt,
      _pinned: false,
    })),
    ...openedErTabs.map((tab) => ({
      key: tab.key,
      label: (
        <Tooltip
          title={`${t('common.erDiagram.title')} · ${tab.connectionName || tab.connectionId}${
            tab.database ? ` · ${tab.database}` : ''
          }`}
          placement="bottom"
        >
          <span
            onContextMenu={(e) => handleTabContextMenu(e, tab.key)}
            style={{
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              maxWidth: 200,
            }}
          >
            <ApartmentOutlined style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {t('common.erDiagram.title')} ·{' '}
              {tab.database || tab.connectionName || tab.connectionId}
            </span>
          </span>
        </Tooltip>
      ),
      children: (
        <div style={{ height: '100%' }}>
          <Suspense
            fallback={
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: '100%',
                }}
              >
                <Spin size="small" />
              </div>
            }
          >
            <ERDiagram
              key={tab.key}
              connectionId={tab.connectionId}
              connectionName={tab.connectionName}
              database={tab.database}
              onOpenTable={(tableName) =>
                openTableTab(tableName, tab.database, false, {
                  connectionId: tab.connectionId,
                  connectionName: tab.connectionName,
                })
              }
            />
          </Suspense>
        </div>
      ),
      closable: true,
      _createdAt: tab.createdAt,
      _pinned: false,
    })),
    ...openedUsersTabs.map((tab) => ({
      key: tab.key,
      label: (
        <Tooltip
          title={`${t('common.userPrivilegeManagement')} · ${tab.database || ''} @ ${
            tab.connectionName || tab.connectionId
          }`}
          placement="bottom"
        >
          <span
            onContextMenu={(e) => handleTabContextMenu(e, tab.key)}
            style={{
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              maxWidth: 190,
            }}
          >
            <SafetyOutlined style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {t('common.userPrivilegeManagement')}
              {tab.database ? ` · ${tab.database}` : ''}
            </span>
          </span>
        </Tooltip>
      ),
      children: (
        <div style={{ height: '100%' }}>
          <UserManagementPanel
            connectionId={tab.connectionId}
            connectionName={tab.connectionName}
            database={tab.database}
          />
        </div>
      ),
      closable: true,
      _createdAt: tab.createdAt,
      _pinned: false,
    })),
  ].sort((a: any, b: any) => {
    // 固定标签排前面
    if (a._pinned && !b._pinned) return -1;
    if (!a._pinned && b._pinned) return 1;
    return a._createdAt - b._createdAt;
  });

  const tabItems: TabsProps['items'] = [
    {
      key: 'objects',
      label: (
        <span>
          <AppstoreOutlined style={{ marginRight: 4 }} />
          {t('common.object')}
        </span>
      ),
      children: (
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            overflow: 'hidden',
            height: '100%',
          }}
          data-testid="objects-tab"
        >
          {/* 面包屑导航 */}
          {selectedTable && (
            <div
              style={{
                padding: '8px 12px',
                borderBottom: `1px solid var(--border)`,
                background: 'var(--background-toolbar)',
                flexShrink: 0,
              }}
            >
              <Breadcrumb
                items={
                  [
                    {
                      title: (
                        <span>
                          <HomeOutlined /> {t('common.home')}
                        </span>
                      ),
                    },
                    selectedConnectionId
                      ? { title: selectedConnectionName || t('common.objectList') }
                      : null,
                    selectedDatabase ? { title: selectedDatabase } : null,
                    { title: selectedTable },
                  ].filter(Boolean) as { title: React.ReactNode }[]
                }
              />
            </div>
          )}

          {/* 内容区域：未选连接或已选未连接 → 开始使用（对齐 TablePlus：
              连接前不渲染空表列表，给工作台引导）；连上后才进表结构/表列表 */}
          {objectsReady ? (
            isRedisType(getDbType(selectedConnectionId)) ? (
              <RedisBrowser
                key={`${selectedConnectionId}::${selectedDatabase ?? ''}`}
                connectionId={selectedConnectionId as string}
                database={selectedDatabase}
              />
            ) : isMemcachedType(getDbType(selectedConnectionId)) ? (
              <MemcachedBrowser
                key={selectedConnectionId as string}
                connectionId={selectedConnectionId as string}
              />
            ) : isCouchDBType(getDbType(selectedConnectionId)) ? (
              <CouchDBBrowser
                key={`${selectedConnectionId}::${selectedDatabase ?? ''}`}
                connectionId={selectedConnectionId as string}
                initialDatabase={selectedDatabase}
              />
            ) : isElasticsearchType(getDbType(selectedConnectionId)) ? (
              <ElasticsearchBrowser
                key={`${selectedConnectionId}::${selectedDatabase ?? ''}`}
                connectionId={selectedConnectionId as string}
                initialIndex={selectedDatabase}
              />
            ) : isMeilisearchType(getDbType(selectedConnectionId)) ? (
              <MeilisearchBrowser
                key={`${selectedConnectionId}::${selectedDatabase ?? ''}`}
                connectionId={selectedConnectionId as string}
                initialIndex={selectedDatabase}
              />
            ) : isInfluxDBType(getDbType(selectedConnectionId)) ? (
              <InfluxBrowser
                key={`${selectedConnectionId}::${selectedDatabase ?? ''}`}
                connectionId={selectedConnectionId as string}
                initialBucket={selectedDatabase}
              />
            ) : selectedTable && isMongoDBType(getDbType(selectedConnectionId)) ? (
              <MongoBrowser
                key={`${selectedConnectionId}::${selectedDatabase ?? ''}::${selectedTable}`}
                connectionId={selectedConnectionId as string}
                database={selectedDatabase || 'admin'}
                collection={selectedTable}
              />
            ) : selectedTable ? (
              // 单击表 → 展示表结构
              <TableStructure
                connectionId={selectedConnectionId}
                tableName={selectedTable}
                database={selectedDatabase}
              />
            ) : isRoutineKind(selectedObjectType) ? (
              // 树上选中「存储过程 / 函数 / 触发器 / 序列」目录 → 对应的列表；双击一项在右侧看定义
              <RoutineList
                connectionId={selectedConnectionId}
                database={selectedDatabase}
                kind={selectedObjectType}
              />
            ) : (
              // 未选表 → 显示表列表
              <TableList
                connectionId={selectedConnectionId}
                database={selectedDatabase}
                schema={selectedSchema}
                objectType={selectedObjectType}
                onTableSelect={() => {
                  // Single click in TableList → show structure in objects tab
                }}
                onTableOpen={openTableTab}
                onTableDesign={(tableName) => openDesignerTab(tableName)}
                onTableNew={() => openDesignerTab()}
                onOpenER={() => openErTab(selectedConnectionId, selectedDatabase)}
                onTableDelete={async (tableName, db) => {
                  try {
                    await api.dropTable(selectedConnectionId, tableName, db);
                    message.success(t('common.tableDeleted'));
                    window.dispatchEvent(
                      new CustomEvent('refresh-connection-tree', {
                        detail: { connectionId: selectedConnectionId },
                      })
                    );
                  } catch (e: unknown) {
                    message.error(t('common.deleteTableFailed') + ': ' + getErrorMessage(e));
                  }
                }}
                onTableTruncate={async (tableName, db) => {
                  try {
                    await api.truncateTable(selectedConnectionId, tableName, db);
                    message.success(t('common.tableTruncated'));
                    window.dispatchEvent(
                      new CustomEvent('refresh-connection-tree', {
                        detail: { connectionId: selectedConnectionId },
                      })
                    );
                  } catch (e: unknown) {
                    message.error(t('common.truncateTableFailed') + ': ' + getErrorMessage(e));
                  }
                }}
                onTableCopy={(tableName) => {
                  setWizardTableName(tableName);
                  setCopyDialogOpen(true);
                }}
                onTableDump={(tableName) => {
                  setWizardTableName(tableName);
                  setDumpDialogOpen(true);
                }}
                onImport={(tableName) => {
                  setWizardTableName(tableName);
                  setWizardColumns([]);
                  setImportWizardOpen(true);
                }}
                onExport={(tableName) => {
                  setWizardTableName(tableName);
                  setWizardColumns([]);
                  setExportWizardOpen(true);
                }}
              />
            )
          ) : (
            // 工作台首页（左对齐两栏）：未选连接 / 已选未连接共用；
            // CTA 只在这里出现一次，侧栏空状态收敛为一行静默占位
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflow: 'auto',
                display: 'flex',
                flexDirection: 'column',
                padding: '8px 0',
              }}
            >
              <QuickStartGuide
                connectionCount={connections.length}
                recentDatabases={recentForHome}
                onOpenRecentDatabase={onOpenRecentDatabase}
                onOpenSqlFile={onOpenSqlFile}
                onCreateConnection={() =>
                  window.dispatchEvent(
                    new CustomEvent('menu-action', { detail: { action: 'new-connection' } })
                  )
                }
                onImportConnection={() =>
                  window.dispatchEvent(
                    new CustomEvent('menu-action', { detail: { action: 'import-connections' } })
                  )
                }
                onShowShortcuts={() => setShortcutsOpen(true)}
              />
            </div>
          )}
        </div>
      ),
      closable: false,
    },
    ...dynamicTabItems,
  ];

  // Split view: compute pane-specific tab items
  const isSecondaryTabKey = new Set(secondaryTabKeys);
  const primaryTabItems =
    splitMode !== 'none'
      ? tabItems.filter((item) => !isSecondaryTabKey.has(item.key as string))
      : tabItems;
  const secondaryTabItems =
    splitMode !== 'none'
      ? tabItems.filter((item) => isSecondaryTabKey.has(item.key as string))
      : [];

  useEffect(() => {
    tabNavRef.current = {
      closeCurrent: () => {
        if (activePane === 'secondary' && secondaryActiveKey) {
          handleCloseTab(secondaryActiveKey);
          return;
        }
        if (activeKey && activeKey !== 'objects') {
          handleCloseTab(activeKey);
        }
      },
      stepTab: (delta: 1 | -1) => {
        const useSecondary = activePane === 'secondary' && secondaryTabItems.length > 0;
        const list = useSecondary ? secondaryTabItems : primaryTabItems;
        if (list.length <= 1) return;
        const currentKey = useSecondary ? secondaryActiveKey : activeKey;
        const keys = list.map((item) => String(item.key));
        const idx = keys.indexOf(currentKey);
        const nextIdx = idx === -1 ? 0 : (idx + delta + keys.length) % keys.length;
        const nextKey = keys[nextIdx];
        if (useSecondary) {
          setSecondaryActiveKey(nextKey);
        } else {
          setActiveKey(nextKey);
        }
      },
    };
  }, [activePane, activeKey, secondaryActiveKey, primaryTabItems, secondaryTabItems, handleCloseTab]);

  const renderPrimaryPane = (
    <div
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        overflow: 'hidden',
      }}
      onClick={() => setActivePane('primary')}
    >
      <Tabs
        type="editable-card"
        size="small"
        className="workspace-tabs"
        activeKey={activeKey}
        onChange={(key) => {
          setActivePane('primary');
          setActiveKey(key);
        }}
        hideAdd
        style={{
          flex: 1,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
        }}
        tabBarStyle={{
          margin: 0,
          padding: `0 10px 0 ${tabBarInsetLeft}px`,
          background: 'var(--background-toolbar)',
          borderBottom: '1px solid var(--border)',
          flexShrink: 0,
        }}
        tabBarGutter={4}
        items={primaryTabItems}
        onEdit={handleTabEdit}
        renderTabBar={renderDraggableTabBar}
        tabBarExtraContent={tabBarExtra}
        data-testid="tab-panel-primary"
      />
    </div>
  );

  const renderSecondaryPane =
    secondaryTabItems.length > 0 ? (
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          overflow: 'hidden',
        }}
        onClick={() => setActivePane('secondary')}
      >
        <Tabs
          type="editable-card"
          size="small"
          className="workspace-tabs"
          activeKey={secondaryActiveKey}
          onChange={(key) => {
            setActivePane('secondary');
            setSecondaryActiveKey(key);
          }}
          hideAdd
          style={{
            flex: 1,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
          }}
          tabBarStyle={{
            margin: 0,
            padding: '0 10px',
            background: 'var(--background-toolbar)',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
          tabBarGutter={4}
          items={secondaryTabItems}
          onEdit={handleSecondaryPaneEdit}
          renderTabBar={renderDraggableTabBar}
          data-testid="tab-panel-secondary"
        />
      </div>
    ) : (
      <div
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-tertiary)',
          fontSize: 13,
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <StopOutlined style={{ fontSize: 24, opacity: 0.4 }} />
        <span>{t('common.dropTabsHere')}</span>
      </div>
    );

  return (
    <div
      style={{
        flex: 1,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      {splitMode !== 'none' ? (
        <SplitView
          direction={splitMode}
          ratio={splitRatio}
          onRatioChange={setSplitRatio}
          primary={renderPrimaryPane}
          secondary={renderSecondaryPane}
        />
      ) : (
        renderPrimaryPane
      )}

      {/* 右键菜单 */}
      {contextMenu.visible && (
        <div
          ref={contextMenuRef}
          className="app-context-menu"
          style={{
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            zIndex: 1000,
            minWidth: 150,
          }}
        >
          <Menu
            items={[
              // 监控/权限 Tab 不可固定，隐藏 pin 项
              ...(contextMenu.tabKey.startsWith('monitor-') ||
              contextMenu.tabKey.startsWith('users-') ||
              contextMenu.tabKey.startsWith('er-')
                ? []
                : [
                    {
                      key: 'pin',
                      label: isTabPinned(contextMenu.tabKey)
                        ? t('common.unpinTab')
                        : t('common.pinTab'),
                      icon: isTabPinned(contextMenu.tabKey) ? (
                        <PushpinOutlined />
                      ) : (
                        <PushpinFilled />
                      ),
                    },
                    { type: 'divider' as const },
                  ]),
              {
                key: 'close',
                label: t('common.closeTabMenu'),
                icon: <CloseOutlined />,
                disabled: isTabPinned(contextMenu.tabKey),
              },
              { key: 'closeOthers', label: t('common.closeOthersTabMenu') },
              { key: 'closeRight', label: t('common.closeRightTabMenu') },
              { type: 'divider' },
              // SQL Tab 专属：复制 SQL、复制 Tab
              ...(contextMenu.tabKey.startsWith('sql-')
                ? [
                    { key: 'copySql', label: t('common.copySqlContent'), icon: <CopyOutlined /> },
                    {
                      key: 'duplicateSql',
                      label: t('common.duplicateTab'),
                      icon: <CopyOutlined />,
                    },
                    { type: 'divider' as const },
                  ]
                : []),
              // data Tab 专属：复制表名
              ...(contextMenu.tabKey.endsWith('-data')
                ? [
                    {
                      key: 'copyTableName',
                      label: t('common.copyTableName'),
                      icon: <CopyOutlined />,
                    },
                    { type: 'divider' as const },
                  ]
                : []),
              // Split view 选项
              ...(contextMenu.tabKey !== 'objects'
                ? [
                    { type: 'divider' as const },
                    ...(splitMode === 'none'
                      ? [
                          {
                            key: 'splitHorizontal',
                            label: t('common.splitHorizontal'),
                            icon: <ColumnWidthOutlined />,
                          },
                          {
                            key: 'splitVertical',
                            label: t('common.splitVertical'),
                            icon: <ColumnHeightOutlined />,
                          },
                        ]
                      : [
                          {
                            key: 'moveToOtherPane',
                            label: t('common.moveToOtherPane'),
                            icon: <ColumnWidthOutlined />,
                          },
                          { key: 'unsplit', label: t('common.unsplit'), icon: <StopOutlined /> },
                        ]),
                  ]
                : []),
              { key: 'closeAll', label: t('common.closeAllTabMenu'), danger: true },
            ]}
            onClick={({ key }) => handleContextMenuAction(key, contextMenu.tabKey)}
          />
        </div>
      )}

      <TableImportWizard
        open={importWizardOpen}
        initialFilePath={wizardInitialFile}
        onClose={() => {
          setImportWizardOpen(false);
          setWizardInitialFile(undefined);
        }}
        connectionId={selectedConnectionId || ''}
        tableName={wizardTableName}
        database={selectedDatabase}
        dbType={getDbType(selectedConnectionId)}
        columns={wizardColumns}
        onSuccess={() => {
          window.dispatchEvent(
            new CustomEvent('refresh-connection-tree', {
              detail: { connectionId: selectedConnectionId },
            })
          );
        }}
      />
      <TableExportWizard
        open={exportWizardOpen}
        onClose={() => setExportWizardOpen(false)}
        connectionId={selectedConnectionId || ''}
        tableName={wizardTableName}
        database={selectedDatabase}
        dbType={getDbType(selectedConnectionId)}
      />
      <DumpDialog
        open={dumpDialogOpen}
        tableName={wizardTableName}
        database={selectedDatabase}
        connectionId={selectedConnectionId || ''}
        dbType={getDbType(selectedConnectionId)}
        onCancel={() => setDumpDialogOpen(false)}
        onSuccess={() => setDumpDialogOpen(false)}
      />
      <CopyTableDialog
        open={copyDialogOpen}
        sourceTable={wizardTableName}
        sourceDatabase={selectedDatabase}
        connectionId={selectedConnectionId || ''}
        dbType={getDbType(selectedConnectionId)}
        databases={connectionDatabases?.[selectedConnectionId || '']?.map((d) => d.database) || []}
        onCancel={() => setCopyDialogOpen(false)}
        onSuccess={() => {
          setCopyDialogOpen(false);
          window.dispatchEvent(
            new CustomEvent('refresh-connection-tree', {
              detail: { connectionId: selectedConnectionId },
            })
          );
        }}
      />
      <KeyboardShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
});

export default TabPanel;
