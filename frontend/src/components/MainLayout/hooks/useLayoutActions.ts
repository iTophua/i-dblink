import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { theme, App } from 'antd';
import { useMenuShortcuts } from '../../../hooks/useMenuShortcuts';
import type { TableInfo } from '../../../types/api';
import type { Connection } from '../../../stores/appStore';
import { useAppStore } from '../../../stores/appStore';
import { useSettingsStore } from '../../../stores/settingsStore';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { isShortcutRecording } from '../../../utils/shortcutRecorder';
import { api } from '../../../api';
import { isMySQLFamilyType, isNoSQLType, isPostgresFamilyType } from '../../../utils/dbTypes';
import { getMainLayoutStyles } from '../styles';

interface UseLayoutActionsParams {
  selectedConnectionId: string | null;
  selectedDatabase: string | undefined;
  expandedKeys: string[];
  setExpandedKeys: React.Dispatch<React.SetStateAction<string[]>>;
  connectionDatabases: Record<
    string,
    {
      database: string;
      tables: TableInfo[];
      loaded: boolean;
      loadFailed?: boolean;
      procedures?: string[];
      functions?: string[];
      triggers?: import('../../../types/api').TriggerInfo[];
      sequences?: import('../../../types/api').SequenceInfo[];
      routinesLoaded?: boolean;
    }[]
  >;
  connections: Connection[];
  loadDatabaseTables: (
    connectionId: string,
    database: string,
    forceRefresh?: boolean
  ) => Promise<void>;
  handleConnect: (connectionId: string) => Promise<void>;
  handleDisconnect: (connectionId: string) => void;
  handleDisconnectAll: () => Promise<void>;
  handleNewQuery: (connectionId: string) => Promise<void>;
  onOpenSqlFile: () => Promise<void> | void;
  onToggleCommandPalette: () => void;
  setConnectionDialogOpen: (open: boolean) => void;
  setConnectionExportOpen: (open: boolean) => void;
}

const GITHUB_DOCS_URL = 'https://github.com/iTophua/i-dblink';
const GITHUB_ISSUES_URL = 'https://github.com/iTophua/i-dblink/issues';

export function useLayoutActions({
  selectedConnectionId,
  selectedDatabase,
  expandedKeys,
  setExpandedKeys,
  connectionDatabases,
  connections,
  loadDatabaseTables,
  handleConnect,
  handleDisconnect,
  handleDisconnectAll,
  handleNewQuery,
  onOpenSqlFile,
  onToggleCommandPalette,
  setConnectionDialogOpen,
  setConnectionExportOpen,
}: UseLayoutActionsParams) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [collapsed, setCollapsed] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [backupRestore, setBackupRestore] = useState<{
    open: boolean;
    mode: 'backup' | 'restore';
  }>({ open: false, mode: 'backup' });
  const [favoritesOpen, setFavoritesOpen] = useState(false);
  const [operationLogOpen, setOperationLogOpen] = useState(false);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [docGeneratorOpen, setDocGeneratorOpen] = useState(false);
  const [docGeneratorConnId, setDocGeneratorConnId] = useState('');
  const [docGeneratorDatabase, setDocGeneratorDatabase] = useState('');
  const [migrationDialogOpen, setMigrationDialogOpen] = useState(false);
  const [schemaCompareOpen, setSchemaCompareOpen] = useState(false);
  const [schemaComparePreset, setSchemaComparePreset] = useState<{
    connectionId: string;
    database?: string;
  } | null>(null);
  const [dumpSqlOpen, setDumpSqlOpen] = useState(false);
  const [dumpSqlPreset, setDumpSqlPreset] = useState<{
    connectionId?: string;
    database?: string;
    mode?: 'structure_only' | 'structure_and_data';
  } | null>(null);
  const [runSqlFileOpen, setRunSqlFileOpen] = useState(false);
  const [dataSyncOpen, setDataSyncOpen] = useState(false);
  /** 数据对比打开时预填的源库（从连接树的库节点右键进入） */
  const [dataSyncPreset, setDataSyncPreset] = useState<{
    connectionId: string;
    database?: string;
  } | null>(null);

  const workspaceRestoredRef = useRef(false);

  // 恢复侧边栏工作区状态
  useEffect(() => {
    if (workspaceRestoredRef.current) return;
    const ws = useWorkspaceStore.getState();
    setCollapsed(ws.sidebarCollapsed);
    // 应用重启后不恢复连接展开状态，保持所有连接收起
    setExpandedKeys([]);
    workspaceRestoredRef.current = true;
  }, []);

  // 保存侧边栏状态
  useEffect(() => {
    if (!workspaceRestoredRef.current) return;
    useWorkspaceStore.getState().updateWorkspace({
      sidebarCollapsed: collapsed,
      expandedKeys,
    });
  }, [collapsed, expandedKeys]);

  const { token } = theme.useToken();
  const isDarkMode = token.colorBgLayout === '#1f1f1f';
  const styles = useMemo(() => getMainLayoutStyles(), []);

  // Debounced search (500ms)
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const searchTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // 性能优化：缓存搜索结果
  const filteredConnections = useMemo(() => {
    if (!debouncedSearch.trim()) return connections;
    const lower = debouncedSearch.toLowerCase();
    return connections.filter(
      (conn) => conn.name.toLowerCase().includes(lower) || conn.host?.toLowerCase().includes(lower)
    );
  }, [connections, debouncedSearch]);

  // 性能优化：缓存连接统计
  const connectionStats = useMemo(() => {
    return {
      total: connections.length,
      connected: connections.filter((c) => c.status === 'connected').length,
      filtered: filteredConnections.length,
    };
  }, [connections, filteredConnections]);

  // 性能优化：缓存数据库列表
  const allDatabases = useMemo(() => {
    return Object.values(connectionDatabases).flatMap((dbs) => dbs.map((db) => db.database));
  }, [connectionDatabases]);

  const handleSearchChange = useCallback((value: string | undefined) => {
    const newValue = value ?? '';
    setSearchText(newValue);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      setDebouncedSearch(newValue);
    }, 300);
  }, []);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  const menuActions = useMemo(
    () => ({
      onNewConnection: () => setConnectionDialogOpen(true),
      onOpenSqlFile: () => {
        void onOpenSqlFile();
      },
      onSave: () => {},
      onSaveAs: () => {},
      onImport: () => setConnectionExportOpen(true),
      onExport: () => setConnectionExportOpen(true),
      onQuit: () => {},
      onUndo: () => {},
      onRedo: () => {},
      onCut: () => {},
      onCopy: () => {},
      onPaste: () => {},
      onDelete: () => {},
      onSelectAll: () => {},
      onFind: () => {},
      onRefresh: () => {
        if (selectedConnectionId && selectedDatabase) {
          loadDatabaseTables(selectedConnectionId, selectedDatabase, true);
        }
      },
      onToggleSidebar: () => setCollapsed((prev) => !prev),
      onFullscreen: () => {
        const elem = document.fullscreenElement
          ? document.exitFullscreen()
          : document.documentElement.requestFullscreen();
        elem.catch(() => {});
      },
      onConnectSelected: () => {
        if (selectedConnectionId) {
          handleConnect(selectedConnectionId);
        }
      },
      onDisconnect: () => {
        if (selectedConnectionId) {
          handleDisconnect(selectedConnectionId);
        }
      },
      onCloseAll: () => {
        void handleDisconnectAll();
      },
      onNewQuery: () => {
        if (selectedConnectionId) {
          handleNewQuery(selectedConnectionId);
        } else {
          window.dispatchEvent(
            new CustomEvent('tab-action', { detail: { action: 'new-sql-tab' } })
          );
        }
      },
      onExecuteQuery: () => {
        window.dispatchEvent(
          new CustomEvent('tab-action', { detail: { action: 'execute-query' } })
        );
      },
      onCommandPalette: () => onToggleCommandPalette(),
      onOptions: () => setSettingsDialogOpen(true),
      onSearch: () => setGlobalSearchOpen(true),
      onNewTab: () => {
        window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'new-sql-tab' } }));
      },
      onCloseTab: () => {
        window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'close-tab' } }));
      },
      onNextTab: () => {
        window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'next-tab' } }));
      },
      onPrevTab: () => {
        window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'prev-tab' } }));
      },
      onDocumentation: () => {
        api.openExternalURL(GITHUB_DOCS_URL).catch(() => {});
      },
    }),
    [
      selectedConnectionId,
      selectedDatabase,
      loadDatabaseTables,
      handleConnect,
      handleDisconnect,
      handleDisconnectAll,
      handleNewQuery,
      onOpenSqlFile,
      onToggleCommandPalette,
      setConnectionDialogOpen,
      setConnectionExportOpen,
    ]
  );

  useMenuShortcuts(menuActions);

  useEffect(() => {
    const handleMenuAction = async (
      event: CustomEvent<{ action: string; connectionId?: string; database?: string }>
    ) => {
      // 快捷键录制期间屏蔽原生菜单加速器触发的功能动作，避免录键时误执行
      if (isShortcutRecording()) return;
      const { action } = event.detail;
      switch (action) {
        case 'new-connection':
          setConnectionDialogOpen(true);
          break;
        case 'open-sql-file':
          await onOpenSqlFile();
          break;
        case 'open-connection':
          // 兼容旧事件：打开连接 → 全局搜索面板
          setGlobalSearchOpen(true);
          break;
        case 'import-connections':
        case 'export-connections':
          setConnectionExportOpen(true);
          break;
        case 'options':
          setSettingsDialogOpen(true);
          break;
        case 'open-shortcuts-settings':
          useSettingsStore.getState().updateSettings({ settingsActiveTab: 'shortcuts' });
          setSettingsDialogOpen(true);
          break;
        case 'toggle-sidebar':
          setCollapsed((prev) => !prev);
          break;
        case 'command-palette':
          onToggleCommandPalette();
          break;
        case 'toggle-theme':
          window.dispatchEvent(new CustomEvent('app-action', { detail: { action } }));
          break;
        case 'refresh': {
          if (selectedConnectionId && selectedDatabase) {
            loadDatabaseTables(selectedConnectionId, selectedDatabase, true);
          } else {
            // 未选中库时重拉连接列表（保留已连接状态）
            const currentConns = useAppStore.getState().connections;
            const statusMap = new Map(currentConns.map((c) => [c.id, c.status]));
            api.getConnections().then((conns) => {
              useAppStore.getState().setConnections(
                conns.map((c) => ({
                  ...c,
                  status: statusMap.get(c.id) || ('disconnected' as const),
                }))
              );
            });
          }
          break;
        }
        case 'new-query':
          window.dispatchEvent(
            new CustomEvent('tab-action', { detail: { action: 'new-sql-tab' } })
          );
          break;
        case 'execute-query':
          window.dispatchEvent(
            new CustomEvent('tab-action', { detail: { action: 'execute-query' } })
          );
          break;
        case 'connect-selected':
          if (selectedConnectionId) {
            handleConnect(selectedConnectionId);
          }
          break;
        case 'connection-monitor':
          // 进程 + 服务器状态合并为「连接监控」Tab；库级入口带上当前库过滤
          if (selectedConnectionId) {
            window.dispatchEvent(
              new CustomEvent('tab-action', {
                detail: {
                  action: 'open-monitor-tab',
                  connectionId: selectedConnectionId,
                  database: selectedDatabase,
                },
              })
            );
          } else {
            message.warning(t('common.pleaseSelectADatabaseConnection'));
          }
          break;
        case 'disconnect':
          if (selectedConnectionId) {
            handleDisconnect(selectedConnectionId);
          }
          break;
        case 'disconnect-all':
        case 'close-all':
          await handleDisconnectAll();
          break;
        case 'save':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'save' } }));
          break;
        case 'save-as':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'save-as' } }));
          break;
        case 'import':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'import' } }));
          break;
        case 'export':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'export' } }));
          break;
        case 'undo':
        case 'redo':
        case 'cut':
        case 'copy':
        case 'paste':
        case 'delete':
        case 'select-all':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action } }));
          break;
        case 'find':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'find' } }));
          break;
        case 'fullscreen':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'fullscreen' } }));
          break;
        case 'exit':
          try {
            await api.quitApp();
          } catch (e) {
            console.error('Failed to quit:', e);
          }
          break;
        case 'new-tab':
          window.dispatchEvent(
            new CustomEvent('tab-action', { detail: { action: 'new-sql-tab' } })
          );
          break;
        case 'close-tab':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'close-tab' } }));
          break;
        case 'next-tab':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'next-tab' } }));
          break;
        case 'prev-tab':
        case 'previous-tab':
          window.dispatchEvent(new CustomEvent('tab-action', { detail: { action: 'prev-tab' } }));
          break;
        case 'search':
          setGlobalSearchOpen(true);
          break;
        case 'documentation':
          api.openExternalURL(GITHUB_DOCS_URL).catch(() => {});
          break;
        case 'report-issue':
          api.openExternalURL(GITHUB_ISSUES_URL).catch(() => {});
          break;
        case 'check-update':
          setUpdateDialogOpen(true);
          break;
        case 'about':
          useSettingsStore.getState().updateSettings({ settingsActiveTab: 'about' });
          setSettingsDialogOpen(true);
          break;
        case 'data-sync': {
          // 从库节点右键进来时带着那个库；从工具菜单/工具箱进来时自动预填当前已连接的 SQL 选中库
          if (event.detail.connectionId) {
            setDataSyncPreset({
              connectionId: event.detail.connectionId,
              database: event.detail.database,
            });
          } else {
            const activeConn = connections.find(
              (c) =>
                c.id === selectedConnectionId &&
                c.status === 'connected' &&
                !isNoSQLType(c.db_type)
            );
            setDataSyncPreset(
              activeConn
                ? { connectionId: activeConn.id, database: selectedDatabase || activeConn.database }
                : null
            );
          }
          setDataSyncOpen(true);
          break;
        }
        case 'data-migration':
          setMigrationDialogOpen(true);
          break;
        case 'schema-compare': {
          if (event.detail.connectionId) {
            setSchemaComparePreset({
              connectionId: event.detail.connectionId,
              database: event.detail.database,
            });
          } else {
            const activeConn = connections.find(
              (c) =>
                c.id === selectedConnectionId &&
                c.status === 'connected' &&
                (isMySQLFamilyType(c.db_type) || isPostgresFamilyType(c.db_type))
            );
            setSchemaComparePreset(
              activeConn
                ? { connectionId: activeConn.id, database: selectedDatabase || activeConn.database }
                : null
            );
          }
          setSchemaCompareOpen(true);
          break;
        }
        case 'dump-sql': {
          const activeConn = connections.find(
            (c) =>
              c.id === (event.detail.connectionId || selectedConnectionId) &&
              c.status === 'connected' &&
              !isNoSQLType(c.db_type)
          );
          setDumpSqlPreset(
            activeConn
              ? {
                  connectionId: activeConn.id,
                  database: event.detail.database || selectedDatabase || activeConn.database,
                }
              : null
          );
          setDumpSqlOpen(true);
          break;
        }
        case 'run-sql-file': {
          const curConn = connections.find((c) => c.id === selectedConnectionId);
          if (!selectedConnectionId) {
            message.warning(t('common.mainLayout.selectConnectionFirst'));
            break;
          }
          if (isNoSQLType(curConn?.db_type)) {
            message.warning(t('common.sqlToolOnlyForSql'));
            break;
          }
          setRunSqlFileOpen(true);
          break;
        }
        case 'generate-doc': {
          const targetConnId = event.detail.connectionId || selectedConnectionId;
          if (!targetConnId) {
            message.warning(t('common.mainLayout.selectConnectionFirst'));
            break;
          }
          const targetConn = connections.find((c) => c.id === targetConnId);
          if (isNoSQLType(targetConn?.db_type)) {
            message.warning(t('common.sqlToolOnlyForSql'));
            break;
          }
          const targetDb =
            event.detail.database ||
            selectedDatabase ||
            connectionDatabases[targetConnId]?.[0]?.database;
          if (!targetDb) {
            message.warning(t('common.toolbox.selectDatabaseFirst'));
            break;
          }
          setDocGeneratorConnId(targetConnId);
          setDocGeneratorDatabase(targetDb);
          setDocGeneratorOpen(true);
          break;
        }
        case 'favorites':
          setFavoritesOpen(true);
          break;
        case 'backup':
        case 'restore':
          if (!selectedConnectionId) {
            message.warning(t('common.mainLayout.selectConnectionFirst'));
            break;
          }
          setBackupRestore({
            open: true,
            mode: action === 'backup' ? 'backup' : 'restore',
          });
          break;
        case 'model-designer': {
          // 打开当前连接 / 库的 ER 图（菜单项沿用旧名）。没选连接或选中 NoSQL 连接就没法画
          if (!selectedConnectionId) {
            message.warning(t('common.mainLayout.selectConnectionFirst'));
            break;
          }
          const erConn = connections.find((c) => c.id === selectedConnectionId);
          if (isNoSQLType(erConn?.db_type)) {
            message.warning(t('common.sqlToolOnlyForSql'));
            break;
          }
          window.dispatchEvent(
            new CustomEvent('tab-action', {
              detail: {
                action: 'open-er-tab',
                connectionId: selectedConnectionId,
                database: selectedDatabase,
              },
            })
          );
          break;
        }
        case 'operation-log':
          setOperationLogOpen(true);
          break;
        default:
          console.log(`Unknown menu action: ${action}`);
      }
    };

    window.addEventListener('menu-action', handleMenuAction);

    // 监听来自 ConnectionTree 右键菜单的 app-action 事件
    const handleAppAction = (event: Event) => {
      const customEvent = event as CustomEvent<{
        action: string;
        connId?: string;
        database?: string;
      }>;
      const { action, connId, database } = customEvent.detail;
      if (action === 'generate-doc' && connId && database) {
        setDocGeneratorConnId(connId);
        setDocGeneratorDatabase(database);
        setDocGeneratorOpen(true);
      }
    };
    window.addEventListener('app-action', handleAppAction);

    const handleRefreshConnectionTree = async (event: Event) => {
      const customEvent = event as CustomEvent<{ connectionId: string; database?: string }>;
      const { connectionId, database } = customEvent.detail;
      if (database) {
        await loadDatabaseTables(connectionId, database, true);
      } else {
        // 如果没有指定数据库，刷新该连接下的所有数据库
        const dbList = connectionDatabases[connectionId] || [];
        for (const db of dbList) {
          await loadDatabaseTables(connectionId, db.database, true);
        }
      }
    };

    window.addEventListener('refresh-connection-tree', handleRefreshConnectionTree);

    return () => {
      window.removeEventListener('menu-action', handleMenuAction);
      window.removeEventListener('app-action', handleAppAction);
      window.removeEventListener('refresh-connection-tree', handleRefreshConnectionTree);
    };
  }, [
    selectedConnectionId,
    selectedDatabase,
    connections,
    loadDatabaseTables,
    handleConnect,
    handleDisconnect,
    handleDisconnectAll,
    onOpenSqlFile,
    onToggleCommandPalette,
    setConnectionDialogOpen,
    setConnectionExportOpen,
    connectionDatabases,
    message,
    t,
  ]);

  return {
    collapsed,
    setCollapsed,
    searchText,
    setSearchText,
    debouncedSearch,
    handleSearchChange,
    settingsDialogOpen,
    setSettingsDialogOpen,
    globalSearchOpen,
    setGlobalSearchOpen,
    backupRestore,
    setBackupRestore,
    favoritesOpen,
    setFavoritesOpen,
    operationLogOpen,
    setOperationLogOpen,
    updateDialogOpen,
    setUpdateDialogOpen,
    docGeneratorOpen,
    setDocGeneratorOpen,
    docGeneratorConnId,
    setDocGeneratorConnId,
    docGeneratorDatabase,
    setDocGeneratorDatabase,
    migrationDialogOpen,
    setMigrationDialogOpen,
    schemaCompareOpen,
    setSchemaCompareOpen,
    schemaComparePreset,
    dumpSqlOpen,
    setDumpSqlOpen,
    dumpSqlPreset,
    runSqlFileOpen,
    setRunSqlFileOpen,
    dataSyncOpen,
    setDataSyncOpen,
    dataSyncPreset,
    styles,
    isDarkMode,
    token,
    filteredConnections,
    connectionStats,
    allDatabases,
    menuActions,
  };
}
