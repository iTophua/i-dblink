import React, { useRef, useEffect, useState, useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Events, Dialogs, Window as WailsWindow } from '@wailsio/runtime';
import { Layout, Form, Input, Modal, Tooltip, App } from 'antd';
import {
  ReloadOutlined,
  AppstoreOutlined,
  ThunderboltOutlined,
  PlusOutlined,
  SettingOutlined,
  SearchOutlined,
  DatabaseOutlined,
  TableOutlined,
  EyeOutlined,
  BookOutlined,
  HistoryOutlined,
  DashboardOutlined,
  SwapOutlined,
  SyncOutlined,
  DiffOutlined,
  DownloadOutlined,
  ApartmentOutlined,
  FolderOpenOutlined,
} from '@ant-design/icons';
import { GlobalInput } from './GlobalInput';
import { GlobalSearch } from './GlobalSearch';
import { Favorites } from './Favorites';
import { CommandPalette, type Command } from './CommandPalette';
import { useInitApp } from '../hooks/useApi';
import { useAppUpdater } from '../hooks/useAppUpdater';
import { Toolbar, ToolbarBrand, SidebarAppControls } from './Toolbar';
import { isMacOS } from '../constants/menuShortcuts';
import { PanelLeft } from 'lucide-react';

import { EnhancedConnectionTree } from './ConnectionTree/EnhancedConnectionTree';
import { TabPanel, type TabPanelRef } from './TabPanel';
import { StatusBar } from './StatusBar';
import { AIChatPanel } from './AIChatPanel';
import { ConnectionDialog } from './ConnectionDialog';
import { ConnectionExportDialog } from './ConnectionExportDialog';
import { BatchManageDialog } from './ConnectionTree/BatchManageDialog';
import { SettingsDialog } from './SettingsDialog';
import { BackupRestoreDialog } from './BackupRestoreDialog';
import { OperationLog } from './OperationLog';
import { UpdateDialog } from './UpdateDialog';
import { DocGeneratorDialog } from './DocGeneratorDialog';
import { DataMigrationDialog } from './DataMigrationDialog';
import { DataCompareDialog } from './DataCompareDialog';
import { SchemaCompareDialog } from './SchemaCompareDialog';
import { RunSqlFileDialog } from './RunSqlFileDialog';
import { DumpDialog } from './DumpDialog';
import { useAppStore } from '../stores/appStore';
import { useSettingsStore } from '../stores/settingsStore';
import { api, EventsOn } from '../api';
import { getErrorMessage } from '../utils/getErrorMessage';
import { qualifiedTableName } from '../utils/qualifiedName';
import { isLeafDatabaseNoSQLType } from '../utils/dbTypes';
import { injectSqlToEditor, readSqlFromEditor } from '../utils/activeSqlRegistry';
import {
  getNosqlProfile,
  injectCommandToConsole,
  planNosqlApply,
  readNosqlCommand,
} from '../utils/nosqlConsole';
import { isNoSQLType } from '../utils/dbTypes';
import { useAIChatStore } from '../stores/aiChatStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import type { SqlInjectMode } from '../utils/activeSqlRegistry';
import { useConnectionManager } from './MainLayout/hooks/useConnectionManager';
import { useTabManager } from './MainLayout/hooks/useTabManager';
import { useLayoutActions } from './MainLayout/hooks/useLayoutActions';

const { Sider, Content } = Layout;

function MainLayoutComponent() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const isMac = isMacOS();
  const isWailsEnv =
    typeof window !== 'undefined' && !!(window as unknown as Record<string, unknown>)._wails;
  // mac 通高侧栏布局：工具栏合并进标签栏右侧，省掉一整行高度
  const mergedRow = isMac;

  useInitApp();
  const updater = useAppUpdater();

  // Create shared ref in parent to break circular dependency between hooks
  const tabPanelRef = useRef<TabPanelRef>(null);

  // Connection management hook
  const connMgr = useConnectionManager({ tabPanelRef });

  // Tab management hook
  const tabMgr = useTabManager({
    selectedConnectionId: connMgr.selectedConnectionId,
    connections: connMgr.connections,
  });

  // ── ⌘K 全域命令面板开关与打开 SQL 文件回调（供菜单 / 工具箱 / 首页共用）──
  const [paletteOpen, setPaletteOpen] = useState(false);
  const handleTogglePalette = useCallback(() => {
    setPaletteOpen((v) => !v);
  }, []);

  const openSqlFileByPath = useCallback(
    (path: string) => {
      const name = path.split(/[\\/]/).pop() || 'query.sql';
      api
        .readSqlFile(path)
        .then((content) => tabPanelRef.current?.openSqlTab({ title: name, defaultQuery: content }))
        .catch((err) => {
          message.error(`${t('common.mainLayout.openSqlFileFailed')}: ${getErrorMessage(err)}`);
        });
    },
    [message, t]
  );

  const handlePickSqlFile = useCallback(async () => {
    try {
      const picked = await Dialogs.OpenFile({
        Title: t('common.openSqlFile'),
        CanChooseFiles: true,
        CanChooseDirectories: false,
        AllowsMultipleSelection: false,
        Filters: [{ DisplayName: 'SQL', Pattern: '*.sql' }],
      });
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (path) openSqlFileByPath(path);
    } catch {
      // 用户取消选择或平台不支持：静默
    }
  }, [t, openSqlFileByPath]);

  // Layout actions hook
  const layout = useLayoutActions({
    selectedConnectionId: connMgr.selectedConnectionId,
    selectedDatabase: connMgr.selectedDatabase,
    expandedKeys: connMgr.expandedKeys,
    setExpandedKeys: connMgr.setExpandedKeys,
    connectionDatabases: connMgr.connectionDatabases,
    connections: connMgr.connections,
    loadDatabaseTables: connMgr.loadDatabaseTables,
    handleConnect: connMgr.handleConnect,
    handleDisconnect: connMgr.handleDisconnect,
    handleDisconnectAll: connMgr.handleDisconnectAll,
    handleNewQuery: connMgr.handleNewQuery,
    onOpenSqlFile: handlePickSqlFile,
    onToggleCommandPalette: handleTogglePalette,
    setConnectionDialogOpen: connMgr.setConnectionDialogOpen,
    setConnectionExportOpen: connMgr.setConnectionExportOpen,
  });

  // 动态更新窗口标题
  useEffect(() => {
    const connectionName = connMgr.selectedConnectionId
      ? connMgr.connections.find((c) => c.id === connMgr.selectedConnectionId)?.name
      : undefined;
    const parts: string[] = [];
    if (connectionName) parts.push(connectionName);
    if (tabMgr.activeTabInfo.database) parts.push(tabMgr.activeTabInfo.database);
    if (tabMgr.activeTabInfo.title && tabMgr.activeTabInfo.type !== 'objects')
      parts.push(tabMgr.activeTabInfo.title);
    const title = parts.length > 0 ? `${parts.join(' > ')} - iDBLink` : 'iDBLink';
    document.title = title;

    // Wails 窗口标题（纯浏览器环境下调用会 reject，静默忽略）
    WailsWindow.SetTitle(title).catch(() => {
      // fallback silently
    });
  }, [connMgr.selectedConnectionId, connMgr.connections, tabMgr.activeTabInfo]);

  // AI 面板 / 命令面板把 SQL 写入编辑器：当前是 SQL tab 就只发给这个 tab
  // （多个 SQL 标签页同时挂着，不带 tabKey 会全部被改写），否则自动新建一个
  const handleInjectSQL = useCallback(
    (sql: string, mode: SqlInjectMode) => {
      const info = tabPanelRef.current?.getActiveTabInfo();
      if (info?.type === 'sql' && info.key) {
        injectSqlToEditor({ mode, sql, tabKey: info.key });
      } else {
        tabPanelRef.current?.openSqlTab({
          connectionId: info?.connectionId || connMgr.selectedConnectionId || undefined,
          database: info?.database || connMgr.selectedDatabase,
          defaultQuery: sql,
        });
      }
    },
    [connMgr.selectedConnectionId, connMgr.selectedDatabase]
  );

  // AI 面板写入内容：上下文是 NoSQL 连接（Redis / MongoDB / ES …）时写进该连接查询页的命令控制台，
  // 其余情况走 SQL 编辑器。命令只能由已经挂载的控制台接住：先切到那一页，再发
  const handleApplyFromAI = useCallback(
    (command: string, mode: SqlInjectMode) => {
      const aiConnId = useAIChatStore.getState().connectionId;
      const aiDbType = connMgr.connections.find((c) => c.id === aiConnId)?.db_type;
      if (!aiConnId || !getNosqlProfile(aiDbType)) {
        handleInjectSQL(command, mode);
        return;
      }
      const target = planNosqlApply({
        aiConnectionId: aiConnId,
        activeTab: tabPanelRef.current?.getActiveTabInfo(),
        openTabs: useWorkspaceStore.getState().openedSqlTabs,
      });
      if (target.kind === 'new') {
        // 还没有查询页：新建一个，命令作为初始内容带过去
        tabPanelRef.current?.openSqlTab({
          connectionId: aiConnId,
          database: useAIChatStore.getState().selectedDatabases[0],
          defaultQuery: command,
        });
        return;
      }
      const tabKey = target.tabKey!;
      if (target.kind === 'existing') tabPanelRef.current?.activateTab(tabKey);
      // 等标签页切过去、控制台挂载之后再发
      window.setTimeout(() => {
        const outcome = injectCommandToConsole({ tabKey, command, mode });
        if (!outcome.handled) {
          message.error(t('common.aiChat.nosql.noConsole'));
        } else if (!outcome.applied) {
          message.error(outcome.reason);
        } else {
          message.success(
            mode === 'replace'
              ? t('common.aiChat.replacedInConsole')
              : t('common.aiChat.appliedToConsole')
          );
        }
      }, 0);
    },
    [handleInjectSQL, connMgr.connections, message, t]
  );

  // AI 面板「引用当前内容」的数据源：活动 SQL tab 的全文与选区；
  // NoSQL 连接的查询页是命令控制台，读控制台里的命令
  const getActiveSql = useCallback(() => {
    const info = tabPanelRef.current?.getActiveTabInfo();
    if (info?.type !== 'sql' || !info.key) return null;
    const dbType = connMgr.connections.find((c) => c.id === info.connectionId)?.db_type;
    if (isNoSQLType(dbType)) return readNosqlCommand(info.key);
    return readSqlFromEditor(info.key);
  }, [connMgr.connections]);

  // ── ⌘K 全域命令面板数据（动作/连接/表/片段/历史 五类索引；快捷键由原生菜单与 useMenuShortcuts 统一管理）──
  const [paletteSnippets, setPaletteSnippets] = useState<
    Array<{ id: string; name: string; sql_text: string }>
  >([]);

  // 打开时拉一次片段（后端 localdb，量小）
  useEffect(() => {
    if (!paletteOpen) return;
    let alive = true;
    api
      .getSnippets()
      .then((list) => {
        if (alive) setPaletteSnippets(Array.isArray(list) ? list.slice(0, 30) : []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [paletteOpen]);

  // 汇总各连接的执行历史（localStorage，取最近 10 条）
  const paletteHistory = useMemo(() => {
    const items: Array<{ sql: string; timestamp: number }> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith('sql-history')) continue;
      try {
        const arr = JSON.parse(localStorage.getItem(key) || '[]');
        if (Array.isArray(arr)) items.push(...arr.slice(0, 20));
      } catch {
        // 忽略损坏的存储项
      }
    }
    items.sort((a, b) => b.timestamp - a.timestamp);
    return items.slice(0, 10);
    // paletteOpen 变化时重扫即可，避免每次渲染遍历 localStorage
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paletteOpen]);

  // palette 的片段/历史动作经事件转发执行（避免在渲染期构建的 commands 里
  // 捕获含 ref 的函数，react-compiler 会拒绝）
  useEffect(() => {
    const onInject = (e: Event) => {
      const sql = (e as CustomEvent<{ sql: string }>).detail?.sql || '';
      handleInjectSQL(sql, 'replace');
    };
    window.addEventListener('palette-inject-sql', onInject);
    return () => window.removeEventListener('palette-inject-sql', onInject);
  }, [handleInjectSQL]);

  // 首页「最近使用」：建连（含密码弹框兜底）→ 选中并展开目标库
  const { handleConnect: connMgrConnect, handleDatabaseExpand: connMgrExpandDatabase } = connMgr;
  const handleOpenRecentDatabase = useCallback(
    async (connectionId: string, database: string) => {
      try {
        await connMgrConnect(connectionId);
      } catch {
        return;
      }
      // 密码弹框/连接失败路径不抛错，但状态仍是 disconnected —— 不做后续动作
      const conn = useAppStore.getState().connections.find((c) => c.id === connectionId);
      if (!conn || conn.status !== 'connected') return;
      await connMgrExpandDatabase(connectionId, database);
    },
    [connMgrConnect, connMgrExpandDatabase]
  );

  useEffect(() => {
    let cancelled = false;
    // 冷启动：双击 .sql 拉起应用，启动后取待打开路径
    api
      .takePendingOpenFile()
      .then((p) => {
        if (p && !cancelled) openSqlFileByPath(p);
      })
      .catch(() => {});
    // 已运行实例：双击 .sql（单实例转发）与窗口拖放经事件推送
    const offOpen = EventsOn('open-sql-file', (path: string) => openSqlFileByPath(path));
    const offDrop = EventsOn('files-dropped', (files: string[]) => {
      const list = files || [];
      const sqlFiles = list.filter((f) => /\.sql$/i.test(f));
      sqlFiles.forEach((f) => openSqlFileByPath(f));
      // 导入文件 → 当前数据表的导入向导（无数据表时提示）
      const importFiles = list.filter((f) => /\.(csv|xlsx|xls|json|xml|txt)$/i.test(f));
      if (importFiles.length > 0) {
        const active = tabPanelRef.current?.getActiveTabInfo();
        if (active?.type === 'data') {
          tabPanelRef.current?.openImportWizard(importFiles[0]);
        } else {
          message.info(t('common.mainLayout.dropImportNeedsTable'));
        }
      }
      const rest = list.length - sqlFiles.length - importFiles.length;
      if (rest > 0) {
        message.info(t('common.mainLayout.dropUnsupported'));
      }
    });
    return () => {
      cancelled = true;
      offOpen();
      offDrop();
    };
  }, [openSqlFileByPath, t]);

  // ── 托盘「快速连接」面板的数据源：应答其请求，返回连接+分组快照 ──
  useEffect(() => {
    const off = EventsOn('conn-picker:request-data', () => {
      const store = useAppStore.getState();
      Events.Emit('conn-picker:data', {
        connections: store.connections.map((c) => ({
          id: c.id,
          name: c.name,
          db_type: c.db_type,
          host: c.host,
          port: c.port,
          status: c.status,
          group_id: c.group_id ?? null,
        })),
        groups: store.groups.map((g) => ({ id: g.id, name: g.name })),
      }).catch(() => {});
    });
    return off;
  }, []);

  // ── 关闭保护聚合：SQL 编辑器 dirty（多实例并集）∨ 数据 tab dirty → backend ──
  const guardSqlDirtyIdsRef = useRef<Set<string>>(new Set());
  const guardDataDirtyRef = useRef(false);
  useEffect(() => {
    const pushGuard = () => {
      api
        .setCloseGuardState(guardDataDirtyRef.current || guardSqlDirtyIdsRef.current.size > 0)
        .catch(() => {});
    };
    const onSql = (e: Event) => {
      const { id, dirty } = (e as CustomEvent<{ id: string; dirty: boolean }>).detail;
      if (dirty) guardSqlDirtyIdsRef.current.add(id);
      else guardSqlDirtyIdsRef.current.delete(id);
      pushGuard();
    };
    const onData = (e: Event) => {
      guardDataDirtyRef.current = !!(e as CustomEvent<{ dirty: boolean }>).detail?.dirty;
      pushGuard();
    };
    window.addEventListener('sql-dirty-change', onSql);
    window.addEventListener('data-dirty-change', onData);
    pushGuard();
    return () => {
      window.removeEventListener('sql-dirty-change', onSql);
      window.removeEventListener('data-dirty-change', onData);
    };
  }, []);

  const paletteCommands = useMemo((): Command[] => {
    // 显式 void：dispatchEvent 返回 boolean，泄漏到 action 的返回类型会
    // 与 Command['action'] 的 void | Promise<void> 联合类型冲突
    const dispatch = (action: string): void => {
      window.dispatchEvent(new CustomEvent('menu-action', { detail: { action } }));
    };
    const activeConnName =
      connMgr.connections.find((c) => c.id === connMgr.selectedConnectionId)?.name || '';
    const cmds: Command[] = [
      {
        id: 'act-new-sql',
        label: t('common.newQueryBtn'),
        category: t('common.commands'),
        icon: <ThunderboltOutlined />,
        action: () => dispatch('new-query'),
      },
      {
        id: 'act-new-conn',
        label: t('common.newConnectionBtn'),
        category: t('common.commands'),
        icon: <PlusOutlined />,
        action: () => dispatch('new-connection'),
      },
      {
        id: 'act-open-sql-file',
        label: t('common.openSqlFile'),
        category: t('common.commands'),
        icon: <FolderOpenOutlined />,
        action: () => dispatch('open-sql-file'),
      },
      {
        id: 'act-data-migration',
        label: t('common.toolbox.dataMigration'),
        description: t('common.toolbox.dataMigrationDesc'),
        category: t('common.commands'),
        icon: <SwapOutlined />,
        action: () => dispatch('data-migration'),
      },
      {
        id: 'act-data-sync',
        label: t('common.toolbox.dataSync'),
        description: t('common.toolbox.dataSyncDesc'),
        category: t('common.commands'),
        icon: <SyncOutlined />,
        action: () => dispatch('data-sync'),
      },
      {
        id: 'act-schema-compare',
        label: t('common.toolbox.schemaCompare'),
        description: t('common.toolbox.schemaCompareDesc'),
        category: t('common.commands'),
        icon: <DiffOutlined />,
        action: () => dispatch('schema-compare'),
      },
      {
        id: 'act-dump-sql',
        label: t('common.toolbox.dumpSql'),
        description: t('common.toolbox.dumpSqlDesc'),
        category: t('common.commands'),
        icon: <DownloadOutlined />,
        action: () => dispatch('dump-sql'),
      },
      {
        id: 'act-er-diagram',
        label: t('common.toolbox.erDiagram'),
        description: t('common.toolbox.erDiagramDesc'),
        category: t('common.commands'),
        icon: <ApartmentOutlined />,
        action: () => dispatch('model-designer'),
      },
      {
        id: 'act-connection-monitor',
        label: t('common.connectionMonitor'),
        description: connMgr.selectedConnectionId
          ? `${t('common.connectionMonitor')} · ${activeConnName}`
          : undefined,
        category: t('common.commands'),
        icon: <DashboardOutlined />,
        action: () => dispatch('connection-monitor'),
      },
      {
        id: 'act-operation-log',
        label: t('common.toolbox.operationLog'),
        description: t('common.toolbox.operationLogDesc'),
        category: t('common.commands'),
        icon: <HistoryOutlined />,
        action: () => dispatch('operation-log'),
      },
      {
        id: 'act-search',
        label: t('common.mainLayout.globalSearch'),
        category: t('common.commands'),
        icon: <SearchOutlined />,
        action: () => layout.setGlobalSearchOpen(true),
      },
      {
        id: 'act-settings',
        label: t('common.options'),
        category: t('common.commands'),
        icon: <SettingOutlined />,
        action: () => dispatch('options'),
      },
    ];

    for (const c of connMgr.connections) {
      cmds.push({
        id: `conn-${c.id}`,
        label: c.name,
        description: `${(c.db_type || '').toUpperCase()} · ${c.host}:${c.port}`,
        category: t('common.connections'),
        icon: <DatabaseOutlined />,
        action: () => {
          connMgr.handleConnect(c.id).catch(() => {});
        },
      });
    }

    for (const [connId, dbs] of Object.entries(connMgr.connectionDatabases || {})) {
      const conn = connMgr.connections.find((c) => c.id === connId);
      const connName = conn?.name;
      const isLeafNoSQL = isLeafDatabaseNoSQLType(conn?.db_type);
      for (const db of dbs) {
        // NoSQL 叶子库节点（Redis DB / ES 索引 / Meilisearch 索引 / CouchDB 库 / InfluxDB Bucket）
        if (isLeafNoSQL) {
          cmds.push({
            id: `nosql-db-${connId}-${db.database}`,
            label: db.database,
            description: `${(conn?.db_type || '').toUpperCase()}${connName ? ` · ${connName}` : ''}`,
            category: t('common.database'),
            icon: <DatabaseOutlined />,
            action: () => {
              connMgr.setSelectedConnectionId(connId);
              connMgr.setSelectedDatabase(db.database);
              connMgr.setSelectedTable(null);
              tabMgr.setTableToOpen(null);
              setTimeout(() => {
                tabMgr.setTableToOpen({
                  name: db.database,
                  database: db.database,
                  connectionId: connId,
                });
              }, 0);
            },
          });
          continue;
        }
        for (const tb of db.tables || []) {
          const isView = (tb.table_type || '').toUpperCase() === 'VIEW';
          cmds.push({
            id: `tb-${connId}-${db.database}-${tb.table_name}`,
            label: tb.table_name,
            description: `${db.database}${connName ? ` · ${connName}` : ''}`,
            category: isView ? t('common.viewsLabel') : t('common.tablesLabel'),
            icon: isView ? <EyeOutlined /> : <TableOutlined />,
            action: () => {
              connMgr.setSelectedConnectionId(connId);
              connMgr.setSelectedDatabase(db.database);
              // 打开表要带 schema（PG 系、SQL Server）：不带的话数据页按 search_path
              // 找同名表，可能落到别的 schema 的表上
              tabMgr.setTableToOpen({
                name: qualifiedTableName(tb.table_name, tb.schema, conn?.db_type),
                database: db.database,
              });
            },
          });
        }
      }
    }

    for (const s of paletteSnippets) {
      cmds.push({
        id: `snip-${s.id}`,
        label: s.name,
        description: (s.sql_text || '').replace(/\s+/g, ' ').slice(0, 60),
        category: t('common.snippets'),
        icon: <BookOutlined />,
        action: () => {
          window.dispatchEvent(
            new CustomEvent('palette-inject-sql', { detail: { sql: s.sql_text || '' } })
          );
        },
      });
    }

    for (const [i, h] of paletteHistory.entries()) {
      cmds.push({
        id: `hist-${i}`,
        label: (h.sql || '').replace(/\s+/g, ' ').slice(0, 70),
        description: new Date(h.timestamp).toLocaleString(),
        category: t('common.history'),
        icon: <HistoryOutlined />,
        action: () => {
          window.dispatchEvent(new CustomEvent('palette-inject-sql', { detail: { sql: h.sql } }));
        },
      });
    }

    return cmds;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connMgr.connections, connMgr.connectionDatabases, paletteSnippets, paletteHistory]);

  return (
    <Layout
      hasSider
      className="app-shell"
      style={{
        ...layout.styles.root,
        // 左侧底板 + 右侧卡片：侧栏不再是独立卡片，它和窗口底色连成同一块
        // 「底板」，右侧内容作为卡片内嵌在底板里（四周留 4px 缝，圆角 + 投影）
        background: 'var(--app-base)',
        padding: 4,
        // 侧栏贴左，底板色从窗口左缘连续铺开；收起侧栏后补回左边距
        paddingLeft: layout.collapsed ? 4 : 0,
        gap: layout.collapsed ? 0 : 4,
        boxSizing: 'border-box',
      }}
      data-file-drop-target="main"
    >
      {/* 通高侧栏：贯穿整个窗口高度，macOS 红绿灯落在侧栏顶部拖拽条上 */}
      <Sider
        theme="light"
        collapsible
        collapsed={layout.collapsed}
        onCollapse={(value) => layout.setCollapsed(value)}
        width={320}
        collapsedWidth={0}
        trigger={null}
        style={{
          ...layout.styles.sider,
          // 侧栏是底板的一部分：不要圆角/描边/投影，底板色与窗口底色无缝相接
          borderRadius: 0,
          border: 'none',
          boxShadow: 'none',
          overflow: 'hidden',
        }}
        className="sidebar-enhanced"
      >
        <div style={layout.styles.siderContent} className="sidebar-content">
          {!layout.collapsed && (
            <>
              {/* 拖拽条：可拖动窗口；mac 左侧避让红绿灯，品牌区紧随其后，
                  折叠按钮放在面板内部的右端（收起后由标签栏左槽接管） */}
              <div
                className="toolbar-drag-region"
                style={{
                  height: 44,
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  paddingLeft: isMac && isWailsEnv ? 82 : 14,
                  paddingRight: 8,
                }}
              >
                <ToolbarBrand />
                <button
                  type="button"
                  className="toolbar-no-drag hoverable"
                  onClick={() => layout.setCollapsed(true)}
                  title={t('common.collapse')}
                  aria-label={t('common.collapse')}
                  style={{
                    marginLeft: 'auto',
                    width: 26,
                    height: 26,
                    borderRadius: 'var(--radius-control)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--text-tertiary)',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <PanelLeft size="1em" strokeWidth={1.8} />
                </button>
              </div>
              <div
                style={{
                  ...layout.styles.searchContainer,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                }}
                className="search-container"
              >
                <GlobalInput
                  placeholder={t('common.connectionTreeSearchPlaceholder')}
                  value={layout.searchText}
                  onChange={(e: any) => layout.handleSearchChange(e.target.value)}
                  style={{ ...layout.styles.searchInput, flex: 1, minWidth: 0 }}
                  size="small"
                  allowClear
                />
                {connMgr.connections.length > 0 && (
                  <Tooltip title={t('common.mainLayout.refreshConnections')}>
                    <button
                      type="button"
                      className="hoverable hoverable-primary"
                      aria-label={t('common.mainLayout.refreshConnections')}
                      onClick={() => {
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
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 12,
                        color: 'var(--text-tertiary)',
                        width: 24,
                        height: 24,
                        borderRadius: 'var(--radius-control)',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <ReloadOutlined />
                    </button>
                  </Tooltip>
                )}
                {connMgr.connections.length > 1 && (
                  <Tooltip title={t('common.batchManage.title')}>
                    <button
                      type="button"
                      className="hoverable hoverable-primary"
                      aria-label={t('common.batchManage.title')}
                      onClick={() => connMgr.setBatchManageOpen(true)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 12,
                        color: 'var(--text-tertiary)',
                        width: 24,
                        height: 24,
                        borderRadius: 'var(--radius-control)',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      <AppstoreOutlined />
                    </button>
                  </Tooltip>
                )}
              </div>
            </>
          )}

          {/* 连接分区头：给密集连接列表一个结构起点（标题 + 数量 + 新建） */}
          {!layout.collapsed && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 16px 4px',
                flexShrink: 0,
                fontSize: 11,
                letterSpacing: '0.3px',
                color: 'var(--text-tertiary)',
                userSelect: 'none',
              }}
            >
              {t('common.connections')}
              {/* 连接数是要读的信息，不是禁用态：用三级色（各主题都 ≥4.5:1），字号进字号阶梯 */}
              <span
                style={{
                  fontFamily: 'var(--font-family-code)',
                  fontSize: 11,
                  color: 'var(--text-tertiary)',
                }}
              >
                {connMgr.connections.length}
              </span>
              <button
                type="button"
                className="toolbar-no-drag hoverable"
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent('menu-action', { detail: { action: 'new-connection' } })
                  )
                }
                style={{
                  marginLeft: 'auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  padding: '1px 7px',
                  borderRadius: 'var(--radius-control)',
                  border: '1px solid var(--border-color)',
                  cursor: 'pointer',
                  background: 'none',
                  color: 'var(--text-secondary)',
                  // 与分区标题同一档字号；10.5px 不在字号阶梯上
                  fontSize: 11,
                  lineHeight: '16px',
                }}
                title={t('common.newConnection')}
              >
                <PlusOutlined style={{ fontSize: 10 }} aria-hidden="true" />
                {t('common.newConnection')}
              </button>
            </div>
          )}

          <div style={layout.styles.connectionTreeContainer} className="connection-tree-container">
            <EnhancedConnectionTree
              connections={connMgr.connections}
              groups={connMgr.groups}
              selectedId={connMgr.selectedConnectionId}
              selectedTableId={connMgr.selectedTable}
              onSelect={(id) => {
                connMgr.setSelectedConnectionId(id);
                connMgr.setSelectedTable(null);
                connMgr.setSelectedSchema(undefined);
              }}
              onTableSelect={(table, database) => {
                connMgr.setSelectedTable(table);
                connMgr.setSelectedDatabase(database);
              }}
              onObjectTypeSelect={(objectType, _database, schema) => {
                tabMgr.setSelectedObjectType(objectType);
                connMgr.setSelectedSchema(schema);
              }}
              onTableOpen={(tableName, database) => {
                tabMgr.setTableToOpen(null);
                setTimeout(() => {
                  tabMgr.setTableToOpen({ name: tableName, database });
                }, 0);
              }}
              onOpenDesigner={(tableName, database) => {
                tabPanelRef.current?.openDesignerTab(tableName, database);
              }}
              // 右键视图「查看定义」：此前没传这个回调，菜单项点了没反应
              onOpenViewDefinition={(viewName, database) => {
                tabPanelRef.current?.openViewDefTab(viewName, database);
              }}
              onViewOpen={(viewName, database) => {
                tabMgr.setTableToOpen(null);
                setTimeout(() => {
                  tabMgr.setTableToOpen({ name: viewName, database, isView: true });
                }, 0);
              }}
              onExpand={(connectionId, expanded) => {
                if (expanded) {
                  connMgr.setExpandedKeys((prev) => [...prev, connectionId]);
                } else {
                  connMgr.setExpandedKeys((prev) => prev.filter((k) => k !== connectionId));
                }
              }}
              collapsed={layout.collapsed}
              searchText={layout.debouncedSearch}
              onClearSearch={() => layout.handleSearchChange('')}
              expandedKeys={connMgr.expandedKeys}
              onExpandKeys={connMgr.setExpandedKeys}
              connectionDatabases={connMgr.connectionDatabases}
              isLoading={connMgr.isLoading}
              onConnect={connMgr.handleConnect}
              onCancelConnect={connMgr.cancelConnect}
              onDisconnect={connMgr.handleDisconnect}
              onEditConnection={connMgr.handleEditConnection}
              onCopyConnection={connMgr.handleCopyConnection}
              onDeleteConnection={connMgr.handleDeleteConnection}
              onNewQuery={connMgr.handleNewQuery}
              onBrowseDatabase={(connectionId, database) => {
                connMgr.setSelectedConnectionId(connectionId);
                connMgr.setSelectedDatabase(database);
                connMgr.setSelectedTable(null);
                tabMgr.setTableToOpen(null);
                setTimeout(() => {
                  tabMgr.setTableToOpen({ name: database, database, connectionId });
                }, 0);
              }}
              onDatabaseDropped={connMgr.handleDatabaseDropped}
              onTableRenamed={(connectionId, database, oldName) => {
                tabPanelRef.current?.closeTableTab(connectionId, database, oldName);
                if (
                  connMgr.selectedConnectionId === connectionId &&
                  connMgr.selectedDatabase === database &&
                  connMgr.selectedTable === oldName
                ) {
                  connMgr.setSelectedTable(null);
                }
              }}
              onTableNew={(database) => {
                tabPanelRef.current?.openDesignerTab(undefined, database);
              }}
              onViewCreate={(database) => {
                tabPanelRef.current?.openSqlTab({
                  connectionId: connMgr.selectedConnectionId ?? undefined,
                  database: database ?? connMgr.selectedDatabase,
                  title: t('common.tree.newView'),
                  defaultQuery: 'CREATE VIEW new_view AS\nSELECT * FROM table_name;\n',
                });
              }}
              onDatabaseExpand={connMgr.handleDatabaseExpand}
              onDatabaseRefresh={connMgr.handleDatabaseRefresh}
              onDatabaseClose={connMgr.handleDatabaseClose}
              onDatabaseProperties={connMgr.handleDatabaseProperties}
              onLoadDatabases={connMgr.handleLoadDatabases}
              onTableExpand={connMgr.handleTableExpand}
              onSaveConnection={async (data: any) => {
                await connMgr.saveConnection(data);
              }}
              onSaveGroup={connMgr.saveGroup}
              onDeleteGroup={connMgr.deleteGroup}
              onCreateConnection={() => connMgr.setConnectionDialogOpen(true)}
              onImportConnections={() => connMgr.setConnectionExportOpen(true)}
              onBatchManage={() => connMgr.setBatchManageOpen(true)}
              onRefreshConnections={() => {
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
              }}
            />
          </div>
          {!layout.collapsed && (
            <div
              style={{
                flexShrink: 0,
                // 与顶部品牌条同高（44），侧栏上下两条栏形成对称节奏
                height: 44,
                borderTop: '1px solid var(--border-color)',
                // 不再铺工具栏底色：侧栏现在是底板的一部分，四按钮直接坐在底板上
                background: 'transparent',
                // 2px 容器内边距 + 按钮自身 8px = 10px，与搜索框左右边缘严格对齐
                padding: '0 2px',
                display: 'flex',
                alignItems: 'center',
                color: 'var(--text-tertiary)',
                fontSize: 12,
              }}
            >
              {/* 全局偏好工具条：带文字的四个入口（AI / 快捷键 / 主题 / 设置） */}
              <SidebarAppControls />
            </div>
          )}
        </div>
      </Sider>

      {/* 右列：工具栏（非 mac）+ 内容区 + 状态栏 —— 第二块圆角面板 */}
      <Layout
        className="app-panel"
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: 'var(--background-card)',
          borderRadius: 12,
          border: '1px solid var(--border-color)',
          boxShadow: 'var(--shadow-panel)',
        }}
      >
        {!mergedRow && (
          <Toolbar
            sidebarCollapsed={layout.collapsed}
            onToggleSidebar={() => layout.setCollapsed(!layout.collapsed)}
            selectedDbType={
              connMgr.selectedConnectionId
                ? connMgr.connections.find((c) => c.id === connMgr.selectedConnectionId)?.db_type
                : undefined
            }
          />
        )}
        <Content style={layout.styles.content}>
          <div style={layout.styles.tabPanelContainer}>
            <TabPanel
              ref={tabPanelRef}
              selectedConnectionId={connMgr.selectedConnectionId}
              selectedConnectionName={
                connMgr.selectedConnectionId
                  ? connMgr.connections.find((c) => c.id === connMgr.selectedConnectionId)?.name
                  : undefined
              }
              selectedTable={connMgr.selectedTable}
              selectedDatabase={connMgr.selectedDatabase}
              selectedSchema={connMgr.selectedSchema}
              selectedObjectType={tabMgr.selectedObjectType}
              tableToOpen={tabMgr.tableToOpen}
              onSqlTabCountChange={tabMgr.setSqlTabCount}
              onActiveTabChange={tabMgr.setActiveTabInfo}
              onQueryStatusChange={tabMgr.setIsQuerying}
              onEnsureConnectionReady={(connectionId) => {
                const conn = useAppStore.getState().connections.find((c) => c.id === connectionId);
                if (conn && conn.status !== 'connected') {
                  // 复用连接树的连接流程：建连 + 加载数据库列表 + 密码弹框兜底
                  connMgr.handleConnect(connectionId).catch(() => {
                    // 连接失败时连接树/全局提示已有反馈，查询 Tab 保持数据库"未加载"态
                  });
                }
              }}
              onOpenRecentDatabase={handleOpenRecentDatabase}
              onOpenSqlFile={handlePickSqlFile}
              onActivateConnection={(connectionId, database) => {
                connMgr.setSelectedConnectionId(connectionId);
                connMgr.setSelectedDatabase(database);
                connMgr.setActiveConnection(connectionId);
              }}
              pageSize={useSettingsStore.getState().settings.pageSize}
              connectionDatabases={connMgr.connectionDatabases}
              tabBarExtra={
                mergedRow
                  ? {
                      // 折叠后才在标签栏左侧接管开关（展开时开关在面板内部）
                      left: layout.collapsed ? (
                        <Toolbar
                          variant="inline"
                          slot="left"
                          sidebarCollapsed
                          onToggleSidebar={() => layout.setCollapsed(false)}
                        />
                      ) : undefined,
                      right: (
                        <Toolbar
                          variant="inline"
                          slot="right"
                          sidebarCollapsed={layout.collapsed}
                          onToggleSidebar={() => layout.setCollapsed(!layout.collapsed)}
                          selectedDbType={
                            connMgr.selectedConnectionId
                              ? connMgr.connections.find((c) => c.id === connMgr.selectedConnectionId)
                                  ?.db_type
                              : undefined
                          }
                        />
                      ),
                    }
                  : undefined
              }
              tabBarInsetLeft={mergedRow && layout.collapsed ? 84 : 10}
            />
          </div>
        </Content>
        <StatusBar
          selectedConnectionId={connMgr.selectedConnectionId}
          connections={connMgr.connections}
          selectedTable={connMgr.selectedTable}
          selectedDatabase={connMgr.selectedDatabase}
          transactionActive={tabMgr.transactionActive}
          transactionStartTime={useAppStore.getState().transactionStartTime}
          resultRows={tabMgr.currentResultRows}
          executionTime={tabMgr.currentExecutionTime}
          isQuerying={tabMgr.isQuerying}
          appVersion={updater.appVersion}
          availableUpdate={updater.availableUpdate}
          pendingUpdate={updater.pendingUpdate}
          quickUpdateStatus={updater.quickUpdateStatus}
          downloadProgress={updater.downloadProgress}
          onQuickUpdate={() => {
            void updater.triggerQuickUpdate().then((outcome) => {
              if (outcome.error) {
                message.error(outcome.error);
              }
              if (outcome.openDialog) {
                layout.setUpdateDialogOpen(true);
              }
            });
          }}
          onOpenUpdateDialog={() => layout.setUpdateDialogOpen(true)}
        />
      </Layout>

      {/* 全局 AI 聊天面板（独立于 tab，全局可用） */}
      <AIChatPanel
        connections={connMgr.connections}
        selectedConnectionId={connMgr.selectedConnectionId}
        connectionDatabases={connMgr.connectionDatabases}
        onApplySQL={handleApplyFromAI}
        getActiveSql={getActiveSql}
        onOpenSettings={() =>
          window.dispatchEvent(new CustomEvent('menu-action', { detail: { action: 'options' } }))
        }
      />

      <ConnectionDialog
        open={connMgr.connectionDialogOpen}
        editingData={connMgr.editingConnection}
        onCancel={() => {
          connMgr.setConnectionDialogOpen(false);
          connMgr.setEditingConnection(undefined);
        }}
        onSave={async (data) => {
          await connMgr.handleDialogSave(data);
          connMgr.setEditingConnection(undefined);
        }}
      />

      <SettingsDialog
        open={layout.settingsDialogOpen}
        onCancel={() => layout.setSettingsDialogOpen(false)}
        appVersion={updater.appVersion}
        availableUpdate={updater.availableUpdate}
        lastCheckedInfo={updater.lastCheckedInfo}
        pendingUpdate={updater.pendingUpdate}
        quickUpdateStatus={updater.quickUpdateStatus}
        downloadProgress={updater.downloadProgress}
        downloadResult={updater.downloadResult}
        installResult={updater.installResult}
        updateFailure={updater.updateFailure}
        onStartDownload={updater.startUpdateDownload}
        onCancelDownload={updater.cancelUpdateDownload}
        onRetryInstall={updater.retryInstallUpdate}
        onInstallPending={updater.installPendingUpdate}
        onDismissFinished={updater.resetFinishedUpdate}
        onUpdateChecked={updater.recordCheckedInfo}
      />

      {/* 工具菜单 备份/恢复数据库（与连接树右键同一对话框） */}
      <BackupRestoreDialog
        open={layout.backupRestore.open}
        mode={layout.backupRestore.mode}
        connectionId={connMgr.selectedConnectionId || ''}
        database={connMgr.selectedDatabase}
        dbType={
          connMgr.connections.find((c) => c.id === connMgr.selectedConnectionId)?.db_type || ''
        }
        onCancel={() => layout.setBackupRestore((v) => ({ ...v, open: false }))}
        onSuccess={() => layout.setBackupRestore((v) => ({ ...v, open: false }))}
      />

      <ConnectionExportDialog
        open={connMgr.connectionExportOpen}
        onClose={() => connMgr.setConnectionExportOpen(false)}
        onImported={() => {
          const store = useAppStore.getState();
          store.setConnections([]);
          api.getConnections().then((conns) => {
            store.setConnections(conns.map((c) => ({ ...c, status: 'disconnected' as const })));
          });
          api.getGroups().then((groups) => {
            store.setGroups(groups);
          });
        }}
      />

      <BatchManageDialog
        open={connMgr.batchManageOpen}
        connections={connMgr.connections}
        groups={connMgr.groups}
        onClose={() => connMgr.setBatchManageOpen(false)}
        onSaveConnection={async (data: any) => {
          await connMgr.saveConnection(data);
        }}
        onRefresh={() => {
          api.getConnections().then((conns) => {
            const store = useAppStore.getState();
            store.setConnections(conns.map((c) => ({ ...c, status: 'disconnected' as const })));
          });
        }}
      />

      <GlobalSearch
        open={layout.globalSearchOpen}
        onClose={() => layout.setGlobalSearchOpen(false)}
        onSelectTable={(connectionId, database, tableName) => {
          connMgr.setSelectedConnectionId(connectionId);
          connMgr.setSelectedDatabase(database);
          tabMgr.setTableToOpen({ name: tableName, database });
        }}
        connectionDatabases={connMgr.connectionDatabases}
      />

      {/* ⌘K 全域命令面板：动作/连接/表/片段/历史 */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={paletteCommands}
      />

      <Favorites
        open={layout.favoritesOpen}
        onClose={() => layout.setFavoritesOpen(false)}
        onSelectTable={(connectionId, database, tableName) => {
          connMgr.setSelectedConnectionId(connectionId);
          connMgr.setSelectedDatabase(database);
          tabMgr.setTableToOpen({ name: tableName, database });
        }}
        onSelectQuery={(sql) => {
          if (connMgr.selectedConnectionId) {
            window.dispatchEvent(
              new CustomEvent('tab-action', { detail: { action: 'new-sql-tab', sql } })
            );
          }
        }}
      />

      <Modal
        title={`${t('common.connectionPasswordRequired', { name: connMgr.passwordDialogConn?.name })}`}
        open={connMgr.passwordDialogOpen}
        onOk={connMgr.handlePasswordSubmit}
        onCancel={() => {
          connMgr.setPasswordDialogOpen(false);
          connMgr.passwordForm.resetFields();
        }}
        okText={t('common.mainLayout.connect')}
        cancelText={t('common.cancel')}
        destroyOnHidden
        transitionName=""
        maskTransitionName=""
      >
        <Form form={connMgr.passwordForm} layout="vertical">
          <Form.Item
            name="password"
            rules={[{ required: true, message: t('common.passwordRequired') }]}
          >
            <Input.Password autoFocus placeholder={t('common.enterDatabasePassword')} />
          </Form.Item>
        </Form>
      </Modal>

      <OperationLog
        open={layout.operationLogOpen}
        onClose={() => layout.setOperationLogOpen(false)}
      />

      <UpdateDialog
        open={layout.updateDialogOpen}
        onClose={() => {
          layout.setUpdateDialogOpen(false);
          updater.resetFinishedUpdate();
        }}
        initialInfo={updater.availableUpdate}
        lastCheckedInfo={updater.lastCheckedInfo}
        pendingUpdate={updater.pendingUpdate}
        externalStatus={updater.quickUpdateStatus}
        externalProgress={updater.downloadProgress}
        externalDownloadResult={updater.downloadResult}
        externalInstallResult={updater.installResult}
        externalFailure={updater.updateFailure}
        onStartDownload={updater.startUpdateDownload}
        onCancelDownload={updater.cancelUpdateDownload}
        onRetryInstall={updater.retryInstallUpdate}
        onInstallPending={updater.installPendingUpdate}
        onUpdateChecked={updater.recordCheckedInfo}
        onSkipVersion={updater.skipVersion}
      />

      {layout.docGeneratorOpen && layout.docGeneratorConnId && layout.docGeneratorDatabase && (
        <DocGeneratorDialog
          open={layout.docGeneratorOpen}
          onClose={() => layout.setDocGeneratorOpen(false)}
          connectionId={layout.docGeneratorConnId}
          database={layout.docGeneratorDatabase}
        />
      )}

      <DataMigrationDialog
        open={layout.migrationDialogOpen}
        onClose={() => layout.setMigrationDialogOpen(false)}
        preset={
          connMgr.selectedConnectionId
            ? {
                connectionId: connMgr.selectedConnectionId,
                database: connMgr.selectedDatabase,
              }
            : null
        }
        onConnectConnection={connMgr.handleConnect}
      />

      <SchemaCompareDialog
        open={layout.schemaCompareOpen}
        connections={connMgr.connections}
        preset={layout.schemaComparePreset}
        onClose={() => layout.setSchemaCompareOpen(false)}
        onOpenSql={(connectionId, database, sql) =>
          tabPanelRef.current?.openSqlTab({
            connectionId,
            database,
            content: sql,
            title: t('common.schemaStructureComparison'),
          })
        }
      />

      <DumpDialog
        open={layout.dumpSqlOpen}
        connectionId={layout.dumpSqlPreset?.connectionId || ''}
        database={layout.dumpSqlPreset?.database}
        initialMode={layout.dumpSqlPreset?.mode}
        onCancel={() => layout.setDumpSqlOpen(false)}
        onSuccess={() => {}}
      />

      <RunSqlFileDialog
        open={layout.runSqlFileOpen}
        connectionId={connMgr.selectedConnectionId || ''}
        database={connMgr.selectedDatabase}
        onCancel={() => layout.setRunSqlFileOpen(false)}
        onSuccess={() => layout.setRunSqlFileOpen(false)}
      />

      {/* 数据对比与同步：key 跟着预填的源库走，换了入口就重新初始化表单 */}
      <DataCompareDialog
        key={`${layout.dataSyncPreset?.connectionId ?? ''}:${layout.dataSyncPreset?.database ?? ''}`}
        open={layout.dataSyncOpen}
        onClose={() => layout.setDataSyncOpen(false)}
        preset={layout.dataSyncPreset}
        connections={connMgr.connections}
        onOpenSql={(connectionId, database, sql) =>
          tabPanelRef.current?.openSqlTab({
            connectionId,
            database,
            content: sql,
            title: t('common.dataCompare.sqlTabTitle'),
          })
        }
      />
    </Layout>
  );
}

export const MainLayout = React.memo(MainLayoutComponent);
