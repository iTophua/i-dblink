import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Form } from 'antd';
import { appModal } from '../../../utils/appModal';
import { useConnections, useDatabase, useGroups } from '../../../hooks/useApi';
import { DatabaseProperties } from '../../DatabaseProperties';
import type { TabPanelRef } from '../../TabPanel';
import type { TableInfo, ColumnInfo, IndexInfo } from '../../../types/api';
import type { ConnectionFormData } from '../../ConnectionDialog';
import type { Connection } from '../../../stores/appStore';
import { useAppStore } from '../../../stores/appStore';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { api } from '../../../api';
import { EventsOn } from '../../../api';
import { isLeafDatabaseNoSQLType, isMongoDBType } from '../../../utils/dbTypes';

interface UseConnectionManagerParams {
  tabPanelRef: React.RefObject<TabPanelRef | null>;
}

/**
 * 按连接配置过滤数据库列表。
 * - 连接配置指定了 database：只保留该库；若服务器实际不存在该库，仍保留配置值显示（避免树空白）
 * - 未配置 database：返回完整列表
 *
 * 注：仅在展开连接节点时过滤，后端 GetDatabases 仍返回完整列表，
 * DataMigrationDialog 等需要完整列表的场景不受影响。
 */
function filterDatabasesByConfig(
  databases: string[],
  connections: Connection[],
  connectionId: string
): string[] {
  const conn = connections.find((c) => c.id === connectionId);
  const configuredDb = conn?.database;
  if (!configuredDb) return databases;
  const filtered = databases.filter((db) => db === configuredDb);
  // 配置了但服务器上没查到（可能权限不足/库被改名/拼写差异），仍显示配置值，避免树空白
  return filtered.length > 0 ? filtered : [configuredDb];
}

export function useConnectionManager({ tabPanelRef }: UseConnectionManagerParams) {
  const { t } = useTranslation();

  // 重启后恢复上次选中的连接：只是恢复连接树的高亮和状态栏，连接本身仍是断开状态。
  // 真实对外暴露的值会对照已加载的连接列表核对（见下方 effectiveSelectedConnectionId），
  // 已删掉的连接不会被选中
  const [rawSelectedConnectionId, setSelectedConnectionId] = useState<string | null>(
    () => useWorkspaceStore.getState().selectedConnectionId || null
  );
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [selectedDatabase, setSelectedDatabase] = useState<string | undefined>();
  const [selectedSchema, setSelectedSchema] = useState<string | undefined>();
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
  const [connectionDatabases, setConnectionDatabases] = useState<
    Record<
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
    >
  >({});
  const [tableStructures, setTableStructures] = useState<
    Record<string, { columns: ColumnInfo[]; indexes: IndexInfo[]; loaded: boolean }>
  >({});
  const [connectionDialogOpen, setConnectionDialogOpen] = useState(false);
  const [editingConnection, setEditingConnection] = useState<ConnectionFormData | undefined>();
  const [connectionExportOpen, setConnectionExportOpen] = useState(false);
  const [batchManageOpen, setBatchManageOpen] = useState(false);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [passwordDialogConn, setPasswordDialogConn] = useState<{ id: string; name: string } | null>(
    null
  );
  const [passwordForm] = Form.useForm();
  const closingDbModalRef = useRef(false);

  // 监听连接状态变化事件（后端发送）
  useEffect(() => {
    const cleanup = EventsOn('connection-status-changed', (data: { connectionId: string; status: string }) => {
      const { updateConnection } = useAppStore.getState();
      updateConnection(data.connectionId, { status: data.status as any });
    });
    return cleanup;
  }, []);

  const {
    connections,
    isLoading,
    setActiveConnection,
    saveConnection,
    deleteConnection,
    connect,
    cancelConnect,
    disconnect,
  } = useConnections();

  const { groups, saveGroup, deleteGroup } = useGroups();

  const { getTables, refreshTables, getDatabases, getColumns, getIndexes } = useDatabase();

  // 连接列表不为空且不含上次记下的连接（比如换了数据目录或连接被删掉），就按未选中算，
  // 免得新开的查询标签页挂在一个不存在的连接上。列表还没加载完时先留着，等连接回来
  const selectedConnectionId =
    rawSelectedConnectionId &&
    connections.length > 0 &&
    !connections.some((c) => c.id === rawSelectedConnectionId)
      ? null
      : rawSelectedConnectionId;

  // 选中的连接跟着工作区存下来，重启后恢复高亮
  useEffect(() => {
    useWorkspaceStore.getState().updateWorkspace({ selectedConnectionId });
  }, [selectedConnectionId]);

  // Handler wrappers for ConnectionTree
  const handleSaveConnection = useCallback(
    async (data: any) => {
      // 直接透传完整载荷：调用方（移动分组/批量管理）携带连接全量字段，
      // 此前只挑基础字段会顺带清空 SSH/SSL 配置
      await saveConnection(data);
    },
    [saveConnection]
  );

  const handleSaveGroup = useCallback(
    (data: { id?: string; name: string; icon: string; color: string; parent_id?: string }) => {
      saveGroup({
        id: data.id,
        name: data.name,
        icon: data.icon,
        color: data.color,
        parent_id: data.parent_id,
      });
    },
    [saveGroup]
  );

  const handleDeleteGroup = useCallback(
    (id: string) => {
      deleteGroup(id);
    },
    [deleteGroup]
  );

  const handleDialogSave = useCallback(
    async (data: ConnectionFormData) => {
      try {
        // 透传完整配置（含 SSH/SSL）——只传基础字段会把隧道/证书配置清空
        await saveConnection({
          id: data.id,
          name: data.name,
          db_type: data.dbType,
          host: data.host,
          port: data.port,
          username: data.username,
          password: data.password,
          database: data.database,
          group_id: data.group_id,
          color: data.color,
          ssh_enabled: data.sshEnabled,
          ssh_host: data.sshHost,
          ssh_port: data.sshPort,
          ssh_username: data.sshUsername,
          ssh_auth_method: data.sshAuthMethod,
          ssh_password: data.sshPassword,
          ssh_private_key_path: data.sshPrivateKeyPath,
          ssh_passphrase: data.sshPassphrase,
          ssl_enabled: data.sslEnabled,
          ssl_ca_path: data.sslCaPath,
          ssl_cert_path: data.sslCertPath,
          ssl_key_path: data.sslKeyPath,
          ssl_skip_verify: data.sslSkipVerify,
          environment: data.environment,
          read_only: data.readOnly,
        });
        setConnectionDialogOpen(false);
      } catch (error) {
        console.error('Failed to save connection:', error);
        throw error;
      }
    },
    [saveConnection]
  );

// ConnectionTree handles connection expansion internally

  const loadDatabaseTables = useCallback(
    async (connectionId: string, database: string, forceRefresh = false) => {
      const cacheKey = `${connectionId}::${database || ''}`;
      const { setTableDataLoading } = useAppStore.getState();

      setTableDataLoading(cacheKey, true);

      try {
        const tables = await getTables(connectionId, database, forceRefresh);

        setConnectionDatabases((prev) => {
          const dbList = prev[connectionId] || [];
          const dbIndex = dbList.findIndex((db) => db.database === database);

          if (dbIndex >= 0) {
            const newDbList = [...dbList];
            newDbList[dbIndex] = { ...newDbList[dbIndex], tables, loaded: true, loadFailed: false };
            return {
              ...prev,
              [connectionId]: newDbList,
            };
          } else {
            return {
              ...prev,
              [connectionId]: [...dbList, { database, tables, loaded: true, loadFailed: false }],
            };
          }
        });
      } catch {
        setConnectionDatabases((prev) => {
          const dbList = prev[connectionId] || [];
          const dbIndex = dbList.findIndex((db) => db.database === database);

          if (dbIndex >= 0) {
            const newDbList = [...dbList];
            newDbList[dbIndex] = { ...newDbList[dbIndex], loaded: true, loadFailed: true };
            return {
              ...prev,
              [connectionId]: newDbList,
            };
          } else {
            return {
              ...prev,
              [connectionId]: [...dbList, { database, tables: [], loaded: true, loadFailed: true }],
            };
          }
        });
      } finally {
        setTableDataLoading(cacheKey, false);
      }
    },
    [getTables]
  );

  const loadDatabaseRoutines = useCallback(async (connectionId: string, database: string) => {
    try {
      const [procedures, functions, triggers, sequences] = await Promise.all([
        api.getProcedures(connectionId, database),
        api.getFunctions(connectionId, database),
        api.getTriggers(connectionId, database),
        api.getSequences(connectionId, database).catch(() => []),
      ]);

      setConnectionDatabases((prev) => {
        const dbList = prev[connectionId] || [];
        const dbIndex = dbList.findIndex((db) => db.database === database);

        if (dbIndex >= 0) {
          const newDbList = [...dbList];
          newDbList[dbIndex] = {
            ...newDbList[dbIndex],
            procedures,
            functions,
            triggers,
            sequences,
            routinesLoaded: true,
          };
          return {
            ...prev,
            [connectionId]: newDbList,
          };
        }
        return prev;
      });
    } catch (err) {
      console.error('Failed to load routines:', err);
      // 即使加载失败也标记为已加载，避免一直显示 loading
      setConnectionDatabases((prev) => {
        const dbList = prev[connectionId] || [];
        const dbIndex = dbList.findIndex((db) => db.database === database);
        if (dbIndex >= 0) {
          const newDbList = [...dbList];
          newDbList[dbIndex] = {
            ...newDbList[dbIndex],
            routinesLoaded: true,
          };
          return { ...prev, [connectionId]: newDbList };
        }
        return prev;
      });
    }
  }, []);

  // ConnectionTree handles table selection internally

  // ConnectionTree handles connection selection internally

  const handleConnect = useCallback(
    async (connectionId: string) => {
      const { setLoading, clearTableData, setConnections, setError } = useAppStore.getState();
      try {
        await connect(connectionId);
        const databases = (await getDatabases(connectionId)) || [];
        // 同 handleLoadDatabases：配置了 database 就只显示该库
        const filtered = filterDatabasesByConfig(databases, connections, connectionId);
        const dbList = filtered.map((db) => ({ database: db, tables: [], loaded: false }));
        setConnectionDatabases((prev) => ({
          ...prev,
          [connectionId]: dbList,
        }));
        setExpandedKeys((prev) => [...prev, connectionId]);
      } catch (err: unknown) {
        // 检查是否是密码错误，需要弹框输入密码
        if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'PASSWORD_REQUIRED') {
          const conn = connections.find((c) => c.id === connectionId);
          setPasswordDialogConn({
            id: connectionId,
            name: conn?.name || t('common.unknownConnection'),
          });
          setPasswordDialogOpen(true);
          return;
        }
        // 连接失败时，彻底清理所有相关状态
        setConnectionDatabases((prev) => {
          const next = { ...prev };
          delete next[connectionId];
          return next;
        });
        // 清理表数据缓存（包括 loading 状态）
        clearTableData(connectionId);
        // 重置连接状态为断开
        setConnections((prev) =>
          prev.map((c) => (c.id === connectionId ? { ...c, status: 'disconnected' as const } : c))
        );
        // 确保全局 loading 状态被重置
        setLoading(false);
        setError(null);
        throw err;
      }
    },
    [connect, getDatabases, connections]
  );

  // 托盘「快速连接」：走 handleConnect 完整流程（含加载数据库列表，否则
  // 树展开后是"暂无数据库"），成功后展开分组链、滚动定位、新建查询 tab
  useEffect(() => {
    const cleanup = EventsOn('tray-connect', (connectionId: string) => {
      handleConnect(connectionId)
        .then(() => {
          const store = useAppStore.getState();
          const conn = store.connections.find((c) => c.id === connectionId);
          // 密码弹框/连接失败路径不算成功，不做后续动作
          if (!conn || conn.status !== 'connected') return;
          const addKeys = new Set<string>([connectionId]);
          let gid = conn.group_id;
          const guard = new Set<string>();
          while (gid && !guard.has(gid)) {
            guard.add(gid);
            addKeys.add(`group-${gid}`);
            gid = store.groups.find((g) => g.id === gid)?.parent_id;
          }
          setExpandedKeys((prev) => Array.from(new Set([...prev, ...addKeys])));
          // 滚动定位（EnhancedConnectionTree 监听，树异步重建后补滚）
          window.dispatchEvent(
            new CustomEvent('locate-connection', { detail: { connectionId } })
          );
          window.dispatchEvent(
            new CustomEvent('tab-action', { detail: { action: 'new-sql-tab', connectionId } })
          );
        })
        .catch(() => {});
    });
    return cleanup;
  }, [handleConnect]);

  const handlePasswordSubmit = async () => {
    try {
      const values = await passwordForm.validateFields();
      setPasswordDialogOpen(false);
      passwordForm.resetFields();

      if (!passwordDialogConn) return;

      // 保存密码到存储
      await api.updateConnectionPassword(passwordDialogConn.id, values.password);

      // 重试连接
      const { setLoading, clearTableData, setConnections, setError } = useAppStore.getState();
      try {
        await connect(passwordDialogConn.id);
        const databases = (await getDatabases(passwordDialogConn.id)) || [];
        const dbList = databases.map((db) => ({ database: db, tables: [], loaded: false }));
        setConnectionDatabases((prev) => {
          const next = { ...prev };
          // 清除之前连接失败的状态
          if (next[passwordDialogConn.id]) {
            next[passwordDialogConn.id] = next[passwordDialogConn.id].map((db) => ({
              ...db,
              loadFailed: false,
            }));
          }
          return {
            ...next,
            [passwordDialogConn.id]: dbList,
          };
        });
        setExpandedKeys((prev) => [...prev, passwordDialogConn.id]);
      } catch (err) {
        setConnectionDatabases((prev) => {
          const next = { ...prev };
          delete next[passwordDialogConn.id];
          return next;
        });
        clearTableData(passwordDialogConn.id);
        setConnections((prev) =>
          prev.map((c) =>
            c.id === passwordDialogConn.id ? { ...c, status: 'disconnected' as const } : c
          )
        );
        setLoading(false);
        setError(null);
        throw err;
      }
    } catch (err) {
      // 表单验证失败或其他错误
      console.error('Password prompt error:', err);
    }
  };

  const handleDatabaseExpand = useCallback(
    async (connectionId: string, database: string) => {
      setSelectedConnectionId(connectionId);
      setSelectedDatabase(database);

      // 从 store 取最新状态：首页「最近使用」会在 connect() 返回后立刻调用本方法，
      // 闭包里的 connections 还是连接前的快照，会把刚连上的连接误判为 disconnected
      const conn = useAppStore.getState().connections.find((c) => c.id === connectionId);

      // Track recent database
      if (conn) {
        useWorkspaceStore.getState().addRecentDatabase({
          connectionId,
          connectionName: conn.name,
          database,
        });
      }

      if (!conn || conn.status !== 'connected') {
        return;
      }

      // 叶子节点型 NoSQL（Redis DB / ES 索引 / InfluxDB Bucket 等）没有子表与 SQL 例程
      if (isLeafDatabaseNoSQLType(conn.db_type)) {
        return;
      }

      // 检查是否已加载失败，避免不断重试导致错误提示
      const dbList = connectionDatabases[connectionId] || [];
      const db = dbList.find((d) => d.database === database);
      if (db?.loadFailed) return;

      // 始终强制刷新，因为展开数据库时需要最新数据
      await loadDatabaseTables(connectionId, database, true);
      if (!isMongoDBType(conn.db_type)) {
        await loadDatabaseRoutines(connectionId, database);
      }
    },
    [loadDatabaseTables, loadDatabaseRoutines, connectionDatabases]
  );

  const handleDatabaseRefresh = useCallback(
    async (connectionId: string, database: string) => {
      const conn = useAppStore.getState().connections.find((c) => c.id === connectionId);
      if (isLeafDatabaseNoSQLType(conn?.db_type)) {
        // 刷新库/索引/Bucket 列表并通知右侧 NoSQL 工作台重拉数据
        const databases = (await getDatabases(connectionId)) || [];
        const filtered = filterDatabasesByConfig(databases, useAppStore.getState().connections, connectionId);
        setConnectionDatabases((prev) => ({
          ...prev,
          [connectionId]: filtered.map((db) => ({ database: db, tables: [], loaded: false })),
        }));
        window.dispatchEvent(
          new CustomEvent('nosql-refresh', { detail: { connectionId, database } })
        );
        return;
      }
      await loadDatabaseTables(connectionId, database, true); // Force refresh
      if (!isMongoDBType(conn?.db_type)) {
        await loadDatabaseRoutines(connectionId, database);
      }
    },
    [getDatabases, loadDatabaseTables, loadDatabaseRoutines]
  );

  const handleDatabaseProperties = useCallback((connectionId: string, databaseName: string) => {
    appModal.info({
      title: `${t('common.databasePropertiesTitle')}: ${databaseName}`,
      width: 800,
      transitionName: '',
      maskTransitionName: '',
      content: <DatabaseProperties connectionId={connectionId} databaseName={databaseName} />,
      okText: t('common.close'),
    });
  }, []);

  const handleDatabaseClose = useCallback(
    (connectionId: string, database: string) => {
      if (closingDbModalRef.current) return;

      const hasTabs = tabPanelRef.current?.hasDatabaseTabs(connectionId, database);
      const tabInfo = tabPanelRef.current?.getDatabaseTabInfo(connectionId, database);

      const doClose = () => {
        setConnectionDatabases((prev) => {
          const newData = { ...prev };
          if (newData[connectionId]) {
            newData[connectionId] = newData[connectionId].map((db) =>
              db.database === database ? { ...db, loaded: false, tables: [] } : db
            );
          }
          return newData;
        });
        setExpandedKeys((prev) =>
          prev.filter(
            (key) =>
              !key.startsWith(`db::${connectionId}::${database}`) &&
              !key.startsWith(`tables::${connectionId}::${database}`) &&
              !key.startsWith(`views::${connectionId}::${database}`) &&
              !key.startsWith(`table::${connectionId}::${database}`) &&
              !key.startsWith(`view::${connectionId}::${database}`)
          )
        );
        setTableStructures((prev) => {
          const newData = { ...prev };
          const keysToDelete = Object.keys(newData).filter((key) =>
            key.startsWith(`${connectionId}::${database}::`)
          );
          keysToDelete.forEach((key) => delete newData[key]);
          return newData;
        });
        if (selectedConnectionId === connectionId && selectedDatabase === database) {
          setSelectedTable(null);
          setSelectedDatabase(undefined);
          setSelectedSchema(undefined);
        }
      };

      if (hasTabs && tabInfo && (tabInfo.dataTabCount > 0 || tabInfo.sqlTabCount > 0)) {
        closingDbModalRef.current = true;
        const tabDesc = [
          tabInfo.dataTabCount > 0
            ? t('common.dataTableCount', { count: tabInfo.dataTabCount })
            : '',
          tabInfo.sqlTabCount > 0 ? t('common.sqlQueryCount', { count: tabInfo.sqlTabCount }) : '',
        ]
          .filter(Boolean)
          .join(t('common.enumerationSeparator'));
        appModal.confirm({
          title: t('common.closeRelatedTabsTitle'),
          content: t('common.closeDatabaseTabsContent', { tabs: tabDesc }),
          okText: t('common.closeAndCloseDatabase'),
          cancelText: t('common.closeDatabaseOnly'),
          transitionName: '',
          maskTransitionName: '',
          onOk: () => {
            closingDbModalRef.current = false;
            tabPanelRef.current?.closeDatabaseTabs(connectionId, database);
            doClose();
          },
          onCancel: () => {
            closingDbModalRef.current = false;
            doClose();
          },
        });
      } else {
        doClose();
      }
    },
    [selectedConnectionId, selectedDatabase]
  );

  // 删库成功后的本地清理：这个库已经没了，不再弹「关闭相关标签页」确认，直接摘掉它的标签页和树节点
  const handleDatabaseDropped = useCallback(
    (connectionId: string, database: string) => {
      tabPanelRef.current?.closeDatabaseTabs(connectionId, database);
      setConnectionDatabases((prev) => {
        const list = prev[connectionId];
        if (!list) return prev;
        return { ...prev, [connectionId]: list.filter((d) => d.database !== database) };
      });
      setExpandedKeys((prev) =>
        prev.filter((key) => !key.includes(`::${connectionId}::${database}`))
      );
      setTableStructures((prev) => {
        const prefix = `${connectionId}::${database}::`;
        let changed = false;
        const next: typeof prev = {};
        for (const [k, v] of Object.entries(prev)) {
          if (k.startsWith(prefix)) changed = true;
          else next[k] = v;
        }
        return changed ? next : prev;
      });
      if (selectedConnectionId === connectionId && selectedDatabase === database) {
        setSelectedTable(null);
        setSelectedDatabase(undefined);
        setSelectedSchema(undefined);
      }
    },
    [selectedConnectionId, selectedDatabase, tabPanelRef]
  );

  const handleLoadDatabases = useCallback(
    async (connectionId: string) => {
      try {
        const databases = (await getDatabases(connectionId)) || [];
        // 若连接配置指定了 database，则只显示该库（避免展开后看到服务器上所有库）；
        // 未配置则显示全部。后端 GetDatabases 仍返回完整列表，此处仅在前端过滤，
        // DataMigrationDialog 等需要完整列表的场景不受影响。
        const filtered = filterDatabasesByConfig(databases, connections, connectionId);
        const dbList = filtered.map((db) => ({ database: db, tables: [], loaded: false }));
        setConnectionDatabases((prev) => ({
          ...prev,
          [connectionId]: dbList,
        }));
      } catch (error) {
        console.error('Failed to load database list:', error);
      }
    },
    [getDatabases, connections]
  );

  const handleTableExpand = useCallback(
    async (connectionId: string, database: string, tableName: string) => {
      const tableKey = `${connectionId}::${database}::${tableName}`;

      // 如果已经加载过，跳过
      if (tableStructures[tableKey]?.loaded) return;

      try {
        const [columns, indexes] = await Promise.all([
          getColumns(connectionId, tableName, database),
          getIndexes(connectionId, tableName, database),
        ]);

        setTableStructures((prev) => ({
          ...prev,
          [tableKey]: { columns, indexes, loaded: true },
        }));
      } catch (error) {
        console.error('Failed to load table structure:', error);
        // 即使失败也标记为 loaded，避免重复请求
        setTableStructures((prev) => ({
          ...prev,
          [tableKey]: { columns: [], indexes: [], loaded: true },
        }));
      }
    },
    [tableStructures, getColumns, getIndexes]
  );

  const handleDisconnect = useCallback(
    (connectionId: string) => {
      const tabInfo = tabPanelRef.current?.getConnectionTabInfo(connectionId);
      const hasTabs = tabPanelRef.current?.hasConnectionTabs(connectionId);

      const doDisconnect = () => {
        setConnectionDatabases((prev) => {
          const next = { ...prev };
          delete next[connectionId];
          return next;
        });
        setExpandedKeys((prev) =>
          prev.filter((k) => {
            if (k === connectionId) return false;
            if (k.startsWith(`db::${connectionId}::`)) return false;
            if (k.startsWith(`tables::${connectionId}::`)) return false;
            if (k.startsWith(`views::${connectionId}::`)) return false;
            if (k.startsWith(`table::${connectionId}::`)) return false;
            if (k.startsWith(`view::${connectionId}::`)) return false;
            if (k.startsWith(`procedures::${connectionId}::`)) return false;
            if (k.startsWith(`functions::${connectionId}::`)) return false;
            return true;
          })
        );
        setTableStructures((prev) => {
          const next = { ...prev };
          const keysToDelete = Object.keys(next).filter((key) =>
            key.startsWith(`${connectionId}::`)
          );
          keysToDelete.forEach((key) => delete next[key]);
          return next;
        });
        if (selectedConnectionId === connectionId) {
          setSelectedConnectionId(null);
          setSelectedTable(null);
          setSelectedDatabase(undefined);
          setSelectedSchema(undefined);
          setActiveConnection(null);
        }
        // 监控/权限 Tab 无未保存内容，断开时静默关闭（数据/查询 Tab 仍走上面的确认）
        tabPanelRef.current?.closeMonitorTabs(connectionId);
        disconnect(connectionId);
      };

      if (hasTabs && tabInfo && (tabInfo.dataTabCount > 0 || tabInfo.sqlTabCount > 0)) {
        const tabDesc = [
          tabInfo.dataTabCount > 0
            ? t('common.dataTableCount', { count: tabInfo.dataTabCount })
            : '',
          tabInfo.sqlTabCount > 0 ? t('common.sqlQueryCount', { count: tabInfo.sqlTabCount }) : '',
        ]
          .filter(Boolean)
          .join(t('common.enumerationSeparator'));
        appModal.confirm({
          title: t('common.closeRelatedTabsTitle'),
          content: t('common.disconnectTabsContent', { tabs: tabDesc }),
          okText: t('common.closeAndDisconnect'),
          cancelText: t('common.disconnectOnly'),
          transitionName: '',
          maskTransitionName: '',
          onOk: () => {
            tabPanelRef.current?.closeConnectionTabs(connectionId);
            doDisconnect();
          },
          onCancel: () => {
            doDisconnect();
          },
        });
      } else {
        doDisconnect();
      }
    },
    [disconnect, selectedConnectionId, setActiveConnection]
  );

  const handleDisconnectAll = useCallback(async () => {
    const activeIds = useAppStore
      .getState()
      .connections.filter((c) => c.status === 'connected')
      .map((c) => c.id);
    try {
      await api.disconnectAllConnections();
    } catch {
      // 托盘或后端已断开时忽略异常，继续同步前端状态
    }
    if (activeIds.length === 0) return;
    setConnectionDatabases({});
    setExpandedKeys([]);
    setTableStructures({});
    setSelectedConnectionId(null);
    setSelectedTable(null);
    setSelectedDatabase(undefined);
    setSelectedSchema(undefined);
    setActiveConnection(null);
    for (const id of activeIds) {
      tabPanelRef.current?.closeMonitorTabs(id);
    }
    const store = useAppStore.getState();
    store.setConnections(
      store.connections.map((c) =>
        c.status === 'connected' ? { ...c, status: 'disconnected' as const } : c
      )
    );
  }, [setActiveConnection, tabPanelRef]);

  const handleEditConnection = useCallback(async (connection: Connection) => {
    // 先用基础数据打开弹窗（password 暂为空），再异步拉取已存密码回显。
    // SSH/SSL 非机密配置一并回显，否则编辑再保存会把这些配置清空
    setEditingConnection({
      id: connection.id,
      name: connection.name,
      dbType: connection.db_type,
      host: connection.host,
      port: connection.port,
      username: connection.username,
      password: '',
      database: connection.database,
      group_id: connection.group_id,
      color: connection.color,
      environment: connection.environment,
      readOnly: connection.read_only,
      sshEnabled: connection.ssh_enabled,
      sshHost: connection.ssh_host,
      sshPort: connection.ssh_port,
      sshUsername: connection.ssh_username,
      sshAuthMethod: (connection.ssh_auth_method as 'password' | 'key') || undefined,
      sshPrivateKeyPath: connection.ssh_private_key_path,
      sslEnabled: connection.ssl_enabled,
      sslCaPath: connection.ssl_ca_path,
      sslCertPath: connection.ssl_cert_path,
      sslKeyPath: connection.ssl_key_path,
    });
    setConnectionDialogOpen(true);

    // 异步拉取已存密码（DB 密码 + SSH 凭据），回显到 editingConnection。
    // 加 id 守卫：用户已切去编辑别的连接时不覆盖
    try {
      const [pwd, sshCreds] = await Promise.all([
        api.getConnectionPassword(connection.id),
        api.getConnectionSSHCredentials(connection.id),
      ]);
      setEditingConnection((prev) => {
        if (!prev || prev.id !== connection.id) return prev;
        return {
          ...prev,
          password: pwd || prev.password,
          sshPassword: sshCreds?.password || prev.sshPassword,
          sshPassphrase: sshCreds?.passphrase || prev.sshPassphrase,
        };
      });
    } catch (err) {
      console.error('Failed to load connection credentials:', err);
    }
  }, []);

  // 复制连接：不直接落库，打开预填源连接数据的"新增连接"对话框，确认后才真正添加
  const handleCopyConnection = useCallback(
    async (connection: Connection) => {
      setEditingConnection({
        id: undefined,
        name: `${connection.name} (${t('common.copySuffix')})`,
        dbType: connection.db_type,
        host: connection.host,
        port: connection.port,
        username: connection.username,
        password: '',
        database: connection.database,
        group_id: connection.group_id,
        color: connection.color,
        environment: connection.environment,
        readOnly: connection.read_only,
        sshEnabled: connection.ssh_enabled,
        sshHost: connection.ssh_host,
        sshPort: connection.ssh_port,
        sshUsername: connection.ssh_username,
        sshAuthMethod: (connection.ssh_auth_method as 'password' | 'key') || undefined,
        sshPrivateKeyPath: connection.ssh_private_key_path,
        sslEnabled: connection.ssl_enabled,
        sslCaPath: connection.ssl_ca_path,
        sslCertPath: connection.ssl_cert_path,
        sslKeyPath: connection.ssl_key_path,
      });
      setConnectionDialogOpen(true);

      // 异步回填源连接已存凭据（DB 密码 + SSH，副本默认带上）；仅在用户尚未输入时覆盖
      try {
        const [pwd, sshCreds] = await Promise.all([
          api.getConnectionPassword(connection.id),
          api.getConnectionSSHCredentials(connection.id),
        ]);
        setEditingConnection((prev) => {
          if (!prev || prev.id) return prev;
          return {
            ...prev,
            password: prev.password === '' ? pwd || prev.password : prev.password,
            sshPassword: prev.sshPassword ? prev.sshPassword : sshCreds?.password,
            sshPassphrase: prev.sshPassphrase ? prev.sshPassphrase : sshCreds?.passphrase,
          };
        });
      } catch (err) {
        console.error('Failed to load connection credentials for copy:', err);
      }
    },
    [t]
  );

  const handleDeleteConnection = useCallback(
    (connectionId: string) => {
      deleteConnection(connectionId);
    },
    [deleteConnection]
  );

  const handleNewQuery = useCallback(
    async (connectionId: string, database?: string) => {
      const conn = connections.find((c) => c.id === connectionId);
      if (!conn) return;

      // 如果未连接，先尝试连接
      if (conn.status !== 'connected') {
        try {
          await handleConnect(connectionId);
        } catch (err: unknown) {
          // 连接失败时，handleConnect 会处理密码弹框，不需要再处理
          return;
        }
      }

      const targetDatabase = database ?? (selectedConnectionId === connectionId ? selectedDatabase : conn.database);
      setSelectedConnectionId(connectionId);
      if (targetDatabase !== undefined) {
        setSelectedDatabase(targetDatabase);
      }
      setActiveConnection(connectionId);
      window.dispatchEvent(
        new CustomEvent('tab-action', {
          detail: { action: 'new-sql-tab', connectionId, database: targetDatabase },
        })
      );
    },
    [connections, handleConnect, selectedConnectionId, selectedDatabase, setActiveConnection]
  );

  const handleEditTab = useCallback((targetKey: string, action: string) => {
    if (action === 'remove' && targetKey !== 'sql') {
      setSelectedTable(null);
    }
  }, []);

  return {
    // State
    selectedConnectionId,
    setSelectedConnectionId,
    selectedTable,
    setSelectedTable,
    selectedDatabase,
    setSelectedDatabase,
    selectedSchema,
    setSelectedSchema,
    expandedKeys,
    setExpandedKeys,
    connectionDatabases,
    setConnectionDatabases,
    tableStructures,
    setTableStructures,
    connectionDialogOpen,
    setConnectionDialogOpen,
    editingConnection,
    setEditingConnection,
    connectionExportOpen,
    setConnectionExportOpen,
    batchManageOpen,
    setBatchManageOpen,
    passwordDialogOpen,
    setPasswordDialogOpen,
    passwordDialogConn,
    setPasswordDialogConn,
    passwordForm,
    closingDbModalRef,
    // From hooks
    connections,
    isLoading,
    setActiveConnection,
    saveConnection,
    deleteConnection,
    connect,
    cancelConnect,
    disconnect,
    groups,
    saveGroup,
    deleteGroup,
    getTables,
    refreshTables,
    getDatabases,
    getColumns,
    getIndexes,
    // Handlers
    handleSaveConnection,
    handleSaveGroup,
    handleDeleteGroup,
    handleDialogSave,
    loadDatabaseTables,
    loadDatabaseRoutines,
    handleConnect,
    handlePasswordSubmit,
    handleDatabaseExpand,
    handleDatabaseRefresh,
    handleDatabaseProperties,
    handleDatabaseClose,
    handleDatabaseDropped,
    handleLoadDatabases,
    handleTableExpand,
    handleDisconnect,
    handleDisconnectAll,
    handleEditConnection,
    handleCopyConnection,
    handleDeleteConnection,
    handleNewQuery,
    handleEditTab,
  };
}
