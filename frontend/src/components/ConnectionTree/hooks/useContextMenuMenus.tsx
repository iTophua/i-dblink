import { useCallback, useRef } from 'react';
import { App } from 'antd';
import type { MenuProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { appModal } from '../../../utils/appModal';
import {
  DatabaseOutlined,
  LinkOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  PlayCircleOutlined,
  DisconnectOutlined,
  CopyOutlined,
  LockOutlined,
  UnlockOutlined,
  FolderOutlined,
  PlusOutlined,
  MinusOutlined,
  InfoCircleOutlined,
  DashboardOutlined,
  ExperimentOutlined,
  DownloadOutlined,
  FolderOpenOutlined,
  CloudServerOutlined,
} from '@ant-design/icons';
import React from 'react';
import type { Connection, ConnectionGroup } from '../../../stores/appStore';
import { api } from '../../../api';
import { getErrorMessage } from '../../../utils/getErrorMessage';
import {
  canDropDatabase,
  isCouchDBType,
  isElasticsearchType,
  isInfluxDBType,
  isMeilisearchType,
  isMemcachedType,
  isMongoDBType,
  isNoSQLType,
  isRedisType,
  isSystemDatabaseName,
  parseRedisDbIndex,
} from '../../../utils/dbTypes';
import { GroupIcon } from '../components/GroupIcon';
import {
  confirmDropCouchDBDatabase,
  confirmDropESIndex,
  confirmDropMeiliIndex,
  promptCreateCouchDBDatabase,
  promptCreateESIndex,
  promptCreateMeiliIndex,
  promptCreateMongoCollection,
  promptRename,
} from '../utils/nosqlPrompts';

interface DialogSetters {
  setGroupDialogOpen: (open: boolean) => void;
  setEditingGroup: (group: ConnectionGroup | null) => void;
  setParentGroupId: (id: string | null) => void;
  setRenamingKey: (key: string | null) => void;
  setRenameValue: (value: string) => void;
  setCopyTarget: (target: { tableName: string; database?: string; connId: string } | null) => void;
  setCopyDialogOpen: (open: boolean) => void;
  setDumpTarget: (
    target: {
      tableName: string;
      database?: string;
      connId: string;
      mode?: 'structure_only' | 'structure_and_data';
    } | null
  ) => void;
  setDumpDialogOpen: (open: boolean) => void;
  setRunSqlTarget: (target: { connId: string; database?: string } | null) => void;
  setRunSqlDialogOpen: (open: boolean) => void;
  setBackupRestoreTarget: (target: { connId: string; database: string } | null) => void;
  setBackupRestoreMode: (mode: 'backup' | 'restore') => void;
  setBackupRestoreOpen: (open: boolean) => void;
  setSchemaCompareOpen: (open: boolean) => void;
  setCreateDatabaseTarget: (target: { connId: string; dbType?: string } | null) => void;
  setCreateDatabaseOpen: (open: boolean) => void;
  setDataGeneratorTarget: (target: { connId: string; database?: string; tableName?: string } | null) => void;
  setDataGeneratorOpen: (open: boolean) => void;
  setPropertiesType: (type: 'connection' | 'table' | 'view' | 'procedure' | 'function' | 'trigger' | 'group') => void;
  setPropertiesTarget: (target: { connId: string; name: string; database?: string; data?: any } | null) => void;
  setPropertiesOpen: (open: boolean) => void;
  setPropertiesLoading: (loading: boolean) => void;
  setPropertiesContent: (content: string) => void;
}

interface ActionCallbacks {
  onConnect: (connectionId: string) => Promise<void> | void;
  onDisconnect: (connectionId: string) => void;
  onExpand: (connectionId: string, expanded: boolean) => void;
  onEditConnection: (connection: Connection) => void;
  onDeleteConnection: (connectionId: string) => void;
  onNewQuery: (connectionId: string, database?: string) => void;
  onBrowseDatabase?: (connectionId: string, database: string) => void;
  /** 库被删掉之后：关掉它的标签页、从树上移除（不再弹「关闭相关标签页」确认） */
  onDatabaseDropped?: (connectionId: string, database: string) => void;
  /** 表 / 集合改名之后：关掉旧名字的数据页（没改过的才关） */
  onTableRenamed?: (connectionId: string, database: string, oldName: string) => void;
  /** 「表」目录上新建表：和对象页工具栏的入口同一个 */
  onTableNew?: (database?: string) => void;
  /** 「视图」目录上新建视图：开一个带模板的查询页 */
  onViewCreate?: (database?: string) => void;
  onLoadDatabases?: (connectionId: string) => void;
  onExpandKeys: (keys: string[]) => void;
  onDatabaseRefresh?: (connectionId: string, database: string) => void;
  onDatabaseClose?: (connectionId: string, database: string) => void;
  onDatabaseProperties?: (connectionId: string, databaseName: string) => void;
  onTableOpen: (tableName: string, database?: string) => void;
  onOpenDesigner?: (tableName: string, database?: string) => void;
  onOpenViewDefinition?: (viewName: string, database?: string) => void;
  onViewOpen?: (viewName: string, database?: string) => void;
  onDeleteGroup: (id: string) => void;
  handleCopyConnection: (conn: Connection) => Promise<void>;
  handleMoveConnection: (connectionId: string, targetGroupId: string) => Promise<void>;
  handleToggleReadOnly: (connectionId: string) => Promise<void>;
  // 刷新整个连接列表（重拉后端，MCP/外部变更可见）
  onRefreshConnections?: () => void;
}

export function useContextMenuMenus(
  groups: ConnectionGroup[],
  connections: Connection[],
  expandedKeys: string[],
  groupedConnections: Record<string, Connection[]>,
  dialogSetters: DialogSetters,
  callbacks: ActionCallbacks
) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const closingDbModalRef = useRef(false);

  const copyText = useCallback(
    (text: string) => {
      navigator.clipboard
        .writeText(text)
        .then(() => message.success(t('common.copiedToClipboard')))
        .catch(() => message.error(t('common.copyFailed')));
    },
    [message, t]
  );

  // 新建 / 删除 NoSQL 对象后：重拉连接下的库列表，并通知右侧工作台
  const afterNosqlStructureChange = useCallback(
    (connId: string, database?: string) => {
      callbacks.onLoadDatabases?.(connId);
      window.dispatchEvent(new CustomEvent('nosql-refresh', { detail: { connectionId: connId, database } }));
    },
    [callbacks]
  );

  const getConnectionMenu = useCallback(
    (conn: Connection): MenuProps => {
      const dbType = conn.db_type;
      const isNoSQL = isNoSQLType(dbType);
      const queryLabel = isRedisType(dbType)
        ? t('common.redis.openConsole')
        : isMemcachedType(dbType)
          ? t('common.memcached.openConsole')
          : isCouchDBType(dbType)
            ? t('common.couchdb.openConsole')
            : isMongoDBType(dbType)
              ? t('common.mongodb.openConsole')
              : isElasticsearchType(dbType)
                ? t('common.elasticsearch.openConsole')
                : isMeilisearchType(dbType)
                  ? t('common.meilisearch.openConsole')
                  : isInfluxDBType(dbType)
                    ? t('common.influxdb.openFlux')
                    : t('common.sqlEditor.newQuery');

      const createItem: MenuProps['items'] = isElasticsearchType(dbType)
        ? [
            {
              key: 'es-create-index',
              label: t('common.elasticsearch.createIndex'),
              icon: <PlusOutlined />,
            },
          ]
        : isMeilisearchType(dbType)
          ? [
              {
                key: 'meili-create-index',
                label: t('common.meilisearch.createIndex'),
                icon: <PlusOutlined />,
              },
            ]
          : isCouchDBType(dbType)
          ? [
              {
                key: 'couchdb-create-database',
                label: t('common.couchdb.createDatabase'),
                icon: <PlusOutlined />,
              },
            ]
          : isNoSQL
            ? []
            : [
                {
                  key: 'create-database',
                  label: t('common.createDatabase'),
                  icon: <DatabaseOutlined />,
                },
              ];

      return {
      items:
        conn.status === 'connected'
          ? [
              {
                key: 'disconnect',
                label: t('common.mainLayout.disconnectConnection'),
                icon: <DisconnectOutlined />,
              },
              { key: 'refresh', label: t('common.refresh'), icon: <ReloadOutlined /> },
              { type: 'divider' },
              { key: 'edit', label: t('common.editConnection'), icon: <EditOutlined /> },
              { key: 'copy', label: t('common.copyConnectionConfig'), icon: <CopyOutlined /> },
              {
                key: 'toggle-read-only',
                label: conn.read_only
                  ? t('common.connectionEnv.disableReadOnly')
                  : t('common.connectionEnv.enableReadOnly'),
                icon: conn.read_only ? <UnlockOutlined /> : <LockOutlined />,
              },
              { type: 'divider' },
              {
                key: 'connection-properties',
                label: t('common.connectionProperties'),
                icon: <InfoCircleOutlined />,
              },
              { type: 'divider' },
              {
                key: 'new-query',
                label: queryLabel,
                icon: <PlayCircleOutlined />,
              },
              ...createItem,
              {
                key: 'connection-monitor',
                label: isNoSQL ? t('common.serverStatus.title') : t('common.connectionMonitor'),
                icon: isNoSQL ? <CloudServerOutlined /> : <DashboardOutlined />,
              },
              { type: 'divider' },
              {
                key: 'move',
                label: t('common.mainLayout.moveToGroup'),
                icon: <FolderOutlined />,
                children: [
                  ...groups
                    .filter((g) => g.id !== 'default' || conn.group_id !== 'default')
                    .map((g) => ({
                      key: `move-to-${g.id}`,
                      label:
                        g.id === 'default' ? (
                          <>
                            <MinusOutlined /> {g.name}
                          </>
                        ) : (
                          <>
                            <GroupIcon icon={g.icon} style={{ marginRight: 4 }} />
                            {g.name}
                          </>
                        ),
                      disabled: conn.group_id === g.id,
                    })),
                  { type: 'divider' },
                  { key: 'new-group', label: t('common.newGroup'), icon: <PlusOutlined /> },
                ],
              },
              { type: 'divider' },
              {
                key: 'delete',
                label: t('common.mainLayout.deleteConnection'),
                icon: <DeleteOutlined />,
                danger: true,
              },
            ]
          : [
              { key: 'connect', label: t('common.mainLayout.connect'), icon: <LinkOutlined /> },
              { type: 'divider' },
              { key: 'edit', label: t('common.editConnection'), icon: <EditOutlined /> },
              { key: 'copy', label: t('common.copyConnectionConfig'), icon: <CopyOutlined /> },
              {
                key: 'toggle-read-only',
                label: conn.read_only
                  ? t('common.connectionEnv.disableReadOnly')
                  : t('common.connectionEnv.enableReadOnly'),
                icon: conn.read_only ? <UnlockOutlined /> : <LockOutlined />,
              },
              { type: 'divider' },
              {
                key: 'connection-properties',
                label: t('common.connectionProperties'),
                icon: <InfoCircleOutlined />,
              },
              { type: 'divider' },
              {
                key: 'move',
                label: t('common.mainLayout.moveToGroup'),
                icon: <FolderOutlined />,
                children: [
                  ...groups
                    .filter((g) => g.id !== 'default' || conn.group_id !== 'default')
                    .map((g) => ({
                      key: `move-to-${g.id}`,
                      label:
                        g.id === 'default' ? (
                          <>
                            <MinusOutlined /> {g.name}
                          </>
                        ) : (
                          <>
                            <GroupIcon icon={g.icon} style={{ marginRight: 4 }} />
                            {g.name}
                          </>
                        ),
                      disabled: conn.group_id === g.id,
                    })),
                  { type: 'divider' },
                  { key: 'new-group', label: t('common.newGroup'), icon: <PlusOutlined /> },
                ],
              },
              { type: 'divider' },
              {
                key: 'delete',
                label: t('common.mainLayout.deleteConnection'),
                icon: <DeleteOutlined />,
                danger: true,
              },
            ],
      onClick: async ({ key }) => {
        if (key === 'connect') {
          await callbacks.onConnect(conn.id);
        } else if (key === 'disconnect') {
          // 直接调用 handleDisconnect：它内部会根据是否有打开的标签页
          // 决定是否弹出"关闭相关标签页"确认框（有标签页才弹，无则直接断开）。
          // 此处不再重复弹纯确认框，避免出现两个确认弹窗。
          callbacks.onDisconnect(conn.id);
        } else if (key === 'refresh') {
          callbacks.onExpandKeys(expandedKeys.filter((k) => !k.startsWith(`db::${conn.id}::`)));
          callbacks.onLoadDatabases?.(conn.id);
          callbacks.onExpand(conn.id, true);
          if (isNoSQL) {
            window.dispatchEvent(
              new CustomEvent('nosql-refresh', { detail: { connectionId: conn.id } })
            );
          }
        } else if (key === 'refresh-connections') {          callbacks.onRefreshConnections?.();
        } else if (key === 'edit') {
          callbacks.onEditConnection(conn);
        } else if (key === 'delete') {
          appModal.confirm({
            title: t('common.confirmDeleteConnectionTitle'),
            content: t('common.confirmDeleteConnectionContent', { name: conn.name }),
            okText: t('common.delete'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: () => callbacks.onDeleteConnection(conn.id),
          });
        } else if (key === 'new-query') {
          callbacks.onNewQuery(conn.id);
        } else if (key === 'create-database') {
          const connInfo = connections.find((c) => c.id === conn.id);
          dialogSetters.setCreateDatabaseTarget({
            connId: conn.id,
            dbType: connInfo?.db_type,
          });
          dialogSetters.setCreateDatabaseOpen(true);
        } else if (key === 'es-create-index') {
          promptCreateESIndex({
            connectionId: conn.id,
            message,
            t,
            onDone: () => afterNosqlStructureChange(conn.id),
          });
        } else if (key === 'meili-create-index') {
          promptCreateMeiliIndex({
            connectionId: conn.id,
            message,
            t,
            onDone: () => afterNosqlStructureChange(conn.id),
          });
        } else if (key === 'couchdb-create-database') {
          promptCreateCouchDBDatabase({
            connectionId: conn.id,
            message,
            t,
            onDone: () => afterNosqlStructureChange(conn.id),
          });
        } else if (key === 'connection-monitor') {
          // 连接级入口：SQL 默认进进程管理，NoSQL 直接进服务器状态页
          window.dispatchEvent(
            new CustomEvent('tab-action', {
              detail: {
                action: 'open-monitor-tab',
                connectionId: conn.id,
                view: isNoSQL ? 'server' : 'process',
              },
            })
          );
        } else if (key === 'connection-properties') {
          dialogSetters.setPropertiesType('connection');
          dialogSetters.setPropertiesTarget({ connId: conn.id, name: conn.name, data: conn });
          dialogSetters.setPropertiesOpen(true);
        } else if (key === 'copy') {
          callbacks.handleCopyConnection(conn);
        } else if (key === 'new-group') {
          dialogSetters.setEditingGroup(null);
          dialogSetters.setParentGroupId(null);
          dialogSetters.setGroupDialogOpen(true);
        } else if (key.startsWith('move-to-')) {
          const targetGroupId = key.replace('move-to-', '');
          callbacks.handleMoveConnection(conn.id, targetGroupId);
        } else if (key === 'toggle-read-only') {
          await callbacks.handleToggleReadOnly(conn.id);
        }
      },
      };
    },
    [
      groups,
      expandedKeys,
      connections,
      callbacks,
      dialogSetters,
      afterNosqlStructureChange,
      message,
      t,
    ]
  );

  const getGroupMenu = useCallback(
    (group: ConnectionGroup): MenuProps => ({
      items: [
        { key: 'new-connection', label: t('common.newConnection'), icon: <PlusOutlined /> },
        { key: 'new-group', label: t('common.newGroup'), icon: <FolderOutlined /> },
        { type: 'divider' },
        { key: 'rename', label: t('common.renameGroup'), icon: <EditOutlined /> },
        { type: 'divider' },
        { key: 'export', label: t('common.exportGroup') },
        { type: 'divider' },
        { key: 'group-properties', label: t('common.groupProperties') },
        { type: 'divider' },
        {
          key: 'delete',
          label: t('common.mainLayout.deleteGroup'),
          icon: <DeleteOutlined />,
          danger: true,
          disabled: group.id === 'default',
        },
      ],
      onClick: ({ key }) => {
        if (key === 'group-properties') {
          const connCount = groupedConnections[group.id]?.length || 0;
          dialogSetters.setPropertiesType('group');
          dialogSetters.setPropertiesTarget({
            connId: '',
            name: group.name,
            data: { ...group, connCount },
          });
          dialogSetters.setPropertiesOpen(true);
        } else if (key === 'new-connection') {
          callbacks.onEditConnection({
            id: '',
            name: '',
            db_type: 'mysql',
            host: 'localhost',
            port: 3306,
            username: '',
            status: 'disconnected',
            group_id: group.id,
          } as Connection);
        } else if (key === 'new-group') {
          dialogSetters.setEditingGroup(null);
          dialogSetters.setParentGroupId(group.id);
          dialogSetters.setGroupDialogOpen(true);
        } else if (key === 'rename') {
          dialogSetters.setRenamingKey(`group-${group.id}`);
          dialogSetters.setRenameValue(group.name);
        } else if (key === 'delete') {
          const connCount = groupedConnections[group.id]?.length || 0;
          appModal.confirm({
            title: t('common.confirmDeleteGroupTitle'),
            content:
              connCount > 0
                ? t('common.confirmDeleteGroupWithConnectionsContent', {
                    name: group.name,
                    count: connCount,
                  })
                : t('common.confirmDeleteGroupContent', { name: group.name }),
            okText: t('common.delete'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: () => callbacks.onDeleteGroup(group.id),
          });
        }
      },
    }),
    [groupedConnections, callbacks, dialogSetters]
  );

  // 删库：确认后执行，再由外层收尾（关标签页、从树上移除）
  const promptDropDatabase = useCallback(
    (connId: string, dbName: string) => {
      appModal.confirm({
        title: t('common.tree.confirmDropDatabaseTitle'),
        content: t('common.tree.confirmDropDatabaseContent', { name: dbName }),
        okText: t('common.delete'),
        okType: 'danger',
        cancelText: t('common.cancel'),
        onOk: async () => {
          try {
            await api.dropDatabase(connId, dbName);
            message.success(t('common.tree.databaseDropped', { name: dbName }));
            callbacks.onDatabaseDropped?.(connId, dbName);
          } catch (err: unknown) {
            message.error(getErrorMessage(err));
          }
        },
      });
    },
    [callbacks, message, t]
  );

  const getDatabaseMenu = useCallback(
    (connId: string, dbName: string): MenuProps => {
      const conn = connections.find((c) => c.id === connId);
      if (isRedisType(conn?.db_type)) {
        return {
          items: [
            { key: 'browse-db', label: t('common.tree.browseKeys'), icon: <FolderOpenOutlined /> },
            { key: 'new-query', label: t('common.redis.openConsole'), icon: <PlayCircleOutlined /> },
            { type: 'divider' },
            { key: 'refresh-db', label: t('common.refresh'), icon: <ReloadOutlined /> },
            { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
            { key: 'server-status', label: t('common.serverStatus.title'), icon: <CloudServerOutlined /> },
            { type: 'divider' },
            { key: 'flush-redis-db', label: t('common.redis.flushDb'), icon: <DeleteOutlined />, danger: true },
          ],
          onClick: ({ key }) => {
            if (key === 'browse-db') {
              callbacks.onBrowseDatabase?.(connId, dbName);
            } else if (key === 'new-query') {
              callbacks.onNewQuery(connId, dbName);
            } else if (key === 'refresh-db') {
              callbacks.onDatabaseRefresh?.(connId, dbName);
            } else if (key === 'copy-name') {
              copyText(dbName);
            } else if (key === 'server-status') {
              window.dispatchEvent(
                new CustomEvent('tab-action', {
                  detail: { action: 'open-monitor-tab', connectionId: connId, view: 'server' },
                })
              );
            } else if (key === 'flush-redis-db') {
              appModal.confirm({
                title: t('common.redis.confirmFlushTitle'),
                content: t('common.redis.confirmFlushContent', { name: dbName }),
                okText: t('common.confirm'),
                okType: 'danger',
                cancelText: t('common.cancel'),
                transitionName: '',
                maskTransitionName: '',
                onOk: async () => {
                  try {
                    await api.redisFlushDB(connId, parseRedisDbIndex(dbName));
                    message.success(t('common.redis.flushed', { name: dbName }));
                    callbacks.onDatabaseRefresh?.(connId, dbName);
                  } catch (err: unknown) {
                    message.error(getErrorMessage(err));
                  }
                },
              });
            }
          },
        };
      }
      if (isElasticsearchType(conn?.db_type)) {
        return {
          items: [
            { key: 'browse-db', label: t('common.tree.browseIndex'), icon: <FolderOpenOutlined /> },
            { key: 'new-query', label: t('common.elasticsearch.openConsole'), icon: <PlayCircleOutlined /> },
            { type: 'divider' },
            { key: 'es-create-index', label: t('common.elasticsearch.createIndex'), icon: <PlusOutlined /> },
            { key: 'refresh-db', label: t('common.refresh'), icon: <ReloadOutlined /> },
            { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
            { type: 'divider' },
            { key: 'es-delete-index', label: t('common.elasticsearch.deleteIndex'), icon: <DeleteOutlined />, danger: true },
          ],
          onClick: ({ key }) => {
            if (key === 'browse-db') {
              callbacks.onBrowseDatabase?.(connId, dbName);
            } else if (key === 'new-query') {
              callbacks.onNewQuery(connId, dbName);
            } else if (key === 'es-create-index') {
              promptCreateESIndex({
                connectionId: connId,
                message,
                t,
                onDone: () => afterNosqlStructureChange(connId),
              });
            } else if (key === 'refresh-db') {
              callbacks.onDatabaseRefresh?.(connId, dbName);
            } else if (key === 'copy-name') {
              copyText(dbName);
            } else if (key === 'es-delete-index') {
              confirmDropESIndex({
                connectionId: connId,
                index: dbName,
                message,
                t,
                onDone: () => afterNosqlStructureChange(connId, dbName),
              });
            }
          },
        };
      }
      if (isMeilisearchType(conn?.db_type)) {
        return {
          items: [
            { key: 'browse-db', label: t('common.tree.browseIndex'), icon: <FolderOpenOutlined /> },
            { key: 'new-query', label: t('common.meilisearch.openConsole'), icon: <PlayCircleOutlined /> },
            { type: 'divider' },
            { key: 'meili-create-index', label: t('common.meilisearch.createIndex'), icon: <PlusOutlined /> },
            { key: 'refresh-db', label: t('common.refresh'), icon: <ReloadOutlined /> },
            { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
            { type: 'divider' },
            { key: 'meili-delete-index', label: t('common.meilisearch.deleteIndex'), icon: <DeleteOutlined />, danger: true },
          ],
          onClick: ({ key }) => {
            if (key === 'browse-db') {
              callbacks.onBrowseDatabase?.(connId, dbName);
            } else if (key === 'new-query') {
              callbacks.onNewQuery(connId, dbName);
            } else if (key === 'meili-create-index') {
              promptCreateMeiliIndex({
                connectionId: connId,
                message,
                t,
                onDone: () => afterNosqlStructureChange(connId),
              });
            } else if (key === 'refresh-db') {
              callbacks.onDatabaseRefresh?.(connId, dbName);
            } else if (key === 'copy-name') {
              copyText(dbName);
            } else if (key === 'meili-delete-index') {
              confirmDropMeiliIndex({
                connectionId: connId,
                index: dbName,
                message,
                t,
                onDone: () => {
                  callbacks.onDatabaseDropped?.(connId, dbName);
                  afterNosqlStructureChange(connId, dbName);
                },
              });
            }
          },
        };
      }
      if (isCouchDBType(conn?.db_type)) {
        const isSystemDb = isSystemDatabaseName(dbName, conn?.db_type);
        return {
          items: [
            { key: 'browse-db', label: t('common.couchdb.browseDocuments'), icon: <FolderOpenOutlined /> },
            { key: 'new-query', label: t('common.couchdb.openConsole'), icon: <PlayCircleOutlined /> },
            { type: 'divider' },
            { key: 'refresh-db', label: t('common.refresh'), icon: <ReloadOutlined /> },
            { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
            { type: 'divider' },
            // 系统库（_users / _replicator / _global_changes）删掉会让实例起不来
            { key: 'couchdb-delete-database', label: t('common.tree.dropDatabase'), icon: <DeleteOutlined />, danger: true, disabled: isSystemDb },
          ],
          onClick: ({ key }) => {
            if (key === 'browse-db') {
              callbacks.onBrowseDatabase?.(connId, dbName);
            } else if (key === 'new-query') {
              callbacks.onNewQuery(connId, dbName);
            } else if (key === 'refresh-db') {
              callbacks.onDatabaseRefresh?.(connId, dbName);
            } else if (key === 'copy-name') {
              copyText(dbName);
            } else if (key === 'couchdb-delete-database') {
              confirmDropCouchDBDatabase({
                connectionId: connId,
                database: dbName,
                message,
                t,
                onDone: () => {
                  callbacks.onDatabaseDropped?.(connId, dbName);
                  afterNosqlStructureChange(connId, dbName);
                },
              });
            }
          },
        };
      }
      if (isMemcachedType(conn?.db_type)) {
        return {
          items: [
            { key: 'browse-db', label: t('common.tree.browseKeys'), icon: <FolderOpenOutlined /> },
            { key: 'new-query', label: t('common.memcached.openConsole'), icon: <PlayCircleOutlined /> },
            { type: 'divider' },
            { key: 'refresh-db', label: t('common.refresh'), icon: <ReloadOutlined /> },
            { key: 'server-status', label: t('common.serverStatus.title'), icon: <CloudServerOutlined /> },
            { type: 'divider' },
            { key: 'flush-memcached', label: t('common.memcached.flushAll'), icon: <DeleteOutlined />, danger: true },
          ],
          onClick: ({ key }) => {
            if (key === 'browse-db') {
              callbacks.onBrowseDatabase?.(connId, dbName);
            } else if (key === 'new-query') {
              callbacks.onNewQuery(connId, dbName);
            } else if (key === 'refresh-db') {
              callbacks.onDatabaseRefresh?.(connId, dbName);
            } else if (key === 'server-status') {
              window.dispatchEvent(
                new CustomEvent('tab-action', {
                  detail: { action: 'open-monitor-tab', connectionId: connId, view: 'server' },
                })
              );
            } else if (key === 'flush-memcached') {
              appModal.confirm({
                title: t('common.memcached.confirmFlushTitle'),
                content: t('common.memcached.confirmFlushContent'),
                okText: t('common.confirm'),
                okType: 'danger',
                cancelText: t('common.cancel'),
                onOk: async () => {
                  try {
                    await api.memcachedFlushAll(connId);
                    message.success(t('common.memcached.flushed'));
                    callbacks.onDatabaseRefresh?.(connId, dbName);
                  } catch (err: unknown) {
                    message.error(getErrorMessage(err));
                  }
                },
              });
            }
          },
        };
      }
      if (isInfluxDBType(conn?.db_type)) {
        return {
          items: [
            { key: 'browse-db', label: t('common.tree.browseBucket'), icon: <FolderOpenOutlined /> },
            { key: 'new-query', label: t('common.influxdb.openFlux'), icon: <PlayCircleOutlined /> },
            { type: 'divider' },
            { key: 'refresh-db', label: t('common.refresh'), icon: <ReloadOutlined /> },
            { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
          ],
          onClick: ({ key }) => {
            if (key === 'browse-db') {
              callbacks.onBrowseDatabase?.(connId, dbName);
            } else if (key === 'new-query') {
              callbacks.onNewQuery(connId, dbName);
            } else if (key === 'refresh-db') {
              callbacks.onDatabaseRefresh?.(connId, dbName);
            } else if (key === 'copy-name') {
              copyText(dbName);
            }
          },
        };
      }
      if (isMongoDBType(conn?.db_type)) {
        return {
          items: [
            { key: 'new-query', label: t('common.mongodb.openConsole'), icon: <PlayCircleOutlined /> },
            { key: 'create-collection', label: t('common.mongodb.createCollection'), icon: <PlusOutlined /> },
            { type: 'divider' },
            { key: 'refresh-db', label: t('common.refresh'), icon: <ReloadOutlined /> },
            { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
            { type: 'divider' },
            { key: 'backup-db', label: t('common.backupDatabaseMenu'), icon: <DownloadOutlined /> },
            { key: 'restore-db', label: t('common.restoreDatabaseMenu') },
            { type: 'divider' },
            {
              key: 'drop-database',
              label: t('common.tree.dropDatabase'),
              icon: <DeleteOutlined />,
              danger: true,
              disabled: isSystemDatabaseName(dbName, conn?.db_type),
            },
          ],
          onClick: ({ key }) => {
            if (key === 'new-query') {
              callbacks.onNewQuery(connId, dbName);
            } else if (key === 'refresh-db') {
              callbacks.onDatabaseRefresh?.(connId, dbName);
            } else if (key === 'copy-name') {
              copyText(dbName);
            } else if (key === 'backup-db') {
              dialogSetters.setBackupRestoreTarget({ connId, database: dbName });
              dialogSetters.setBackupRestoreMode('backup');
              dialogSetters.setBackupRestoreOpen(true);
            } else if (key === 'restore-db') {
              dialogSetters.setBackupRestoreTarget({ connId, database: dbName });
              dialogSetters.setBackupRestoreMode('restore');
              dialogSetters.setBackupRestoreOpen(true);
            } else if (key === 'create-collection') {
              promptCreateMongoCollection({
                connectionId: connId,
                database: dbName,
                message,
                t,
                onDone: () => callbacks.onDatabaseRefresh?.(connId, dbName),
              });
            } else if (key === 'drop-database') {
              promptDropDatabase(connId, dbName);
            }
          },
        };
      }
      const dropDatabaseItem: MenuProps['items'] = canDropDatabase(conn?.db_type)
        ? [
            { type: 'divider' },
            {
              key: 'drop-database',
              label: t('common.tree.dropDatabase'),
              icon: <DeleteOutlined />,
              danger: true,
              // 连接配置里指定的库删掉后这个连接就打不开了
              disabled: isSystemDatabaseName(dbName, conn?.db_type),
            },
          ]
        : [];
      return {
      items: [
        { key: 'new-query', label: t('common.sqlEditor.newQuery'), icon: <PlayCircleOutlined /> },
        { type: 'divider' },
        { key: 'refresh-db', label: t('common.refreshDatabase'), icon: <ReloadOutlined /> },
        { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
        { key: 'close-db', label: t('common.closeDatabase'), icon: <DisconnectOutlined /> },
        { type: 'divider' },
        {
          key: 'dump-sql-group',
          label: t('common.dumpSqlFile'),
          icon: <DownloadOutlined />,
          children: [
            { key: 'dump-structure', label: t('common.structureOnly') },
            { key: 'dump-full', label: t('common.structureAndData') },
          ],
        },
        { key: 'backup-db', label: t('common.backupDatabaseMenu') },
        { key: 'restore-db', label: t('common.restoreDatabaseMenu') },
        { key: 'user-management', label: t('common.userPrivileges') },
        { key: 'schema-compare', label: t('common.schemaCompare') },
        { key: 'data-compare', label: t('common.dataCompare.title') },
        { key: 'view-er-diagram', label: t('common.mainLayout.viewERDiagram') },
        { key: 'connection-monitor', label: t('common.connectionMonitor'), icon: <DashboardOutlined /> },
        { type: 'divider' },
        { key: 'run-sql-file', label: t('common.runSqlFile') },
        { key: 'generate-doc', label: t('common.docGenerator.title') },
        { type: 'divider' },
        { key: 'db-properties', label: t('common.databasePropertiesMenu') },
        ...dropDatabaseItem,
      ],
      onClick: ({ key }) => {
        if (key === 'new-query') {
          callbacks.onNewQuery(connId, dbName);
        } else if (key === 'refresh-db') {
          callbacks.onDatabaseRefresh?.(connId, dbName);
        } else if (key === 'copy-name') {
          copyText(dbName);
        } else if (key === 'drop-database') {
          promptDropDatabase(connId, dbName);
        } else if (key === 'close-db') {
          if (closingDbModalRef.current) return;
          closingDbModalRef.current = true;
          appModal.confirm({
            title: t('common.confirmCloseDatabaseTitle'),
            content: t('common.confirmCloseDatabaseContent', { name: dbName }),
            okText: t('common.close'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: () => {
              closingDbModalRef.current = false;
              callbacks.onDatabaseClose?.(connId, dbName);
            },
            onCancel: () => {
              closingDbModalRef.current = false;
            },
          });
        } else if (key === 'dump-structure') {
          dialogSetters.setDumpTarget({
            connId,
            database: dbName,
            tableName: '',
            mode: 'structure_only',
          });
          dialogSetters.setDumpDialogOpen(true);
        } else if (key === 'dump-full') {
          dialogSetters.setDumpTarget({
            connId,
            database: dbName,
            tableName: '',
            mode: 'structure_and_data',
          });
          dialogSetters.setDumpDialogOpen(true);
        } else if (key === 'backup-db') {
          dialogSetters.setBackupRestoreTarget({ connId, database: dbName });
          dialogSetters.setBackupRestoreMode('backup');
          dialogSetters.setBackupRestoreOpen(true);
        } else if (key === 'restore-db') {
          dialogSetters.setBackupRestoreTarget({ connId, database: dbName });
          dialogSetters.setBackupRestoreMode('restore');
          dialogSetters.setBackupRestoreOpen(true);
        } else if (key === 'user-management') {
          // 用户权限改为工作区 Tab（按连接 + 库）
          window.dispatchEvent(
            new CustomEvent('tab-action', {
              detail: { action: 'open-users-tab', connectionId: connId, database: dbName },
            })
          );
        } else if (key === 'schema-compare') {
          window.dispatchEvent(
            new CustomEvent('menu-action', {
              detail: { action: 'schema-compare', connectionId: connId, database: dbName },
            })
          );
        } else if (key === 'data-compare') {
          // 数据对比：预填这个库作为源
          window.dispatchEvent(
            new CustomEvent('menu-action', {
              detail: { action: 'data-sync', connectionId: connId, database: dbName },
            })
          );
        } else if (key === 'view-er-diagram') {
          // ER 图：工作区里的一个 Tab（按连接 + 库）
          window.dispatchEvent(
            new CustomEvent('tab-action', {
              detail: { action: 'open-er-tab', connectionId: connId, database: dbName },
            })
          );
        } else if (key === 'connection-monitor') {
          // 进程 + 服务器状态合并为一个「连接监控」Tab，库级入口带库过滤
          window.dispatchEvent(
            new CustomEvent('tab-action', {
              detail: { action: 'open-monitor-tab', connectionId: connId, database: dbName },
            })
          );
        } else if (key === 'run-sql-file') {
          dialogSetters.setRunSqlTarget({ connId, database: dbName });
          dialogSetters.setRunSqlDialogOpen(true);
        } else if (key === 'generate-doc') {
          window.dispatchEvent(
            new CustomEvent('app-action', {
              detail: { action: 'generate-doc', connId, database: dbName },
            })
          );
        } else if (key === 'db-properties') {
          callbacks.onDatabaseProperties?.(connId, dbName);
        }
      },
      };
    },
    [callbacks, connections, copyText, dialogSetters, message, promptDropDatabase, afterNosqlStructureChange, t]
  );

  const getSchemaMenu = useCallback(
    (connId: string, database: string, schemaName: string): MenuProps => ({
      items: [
        { key: 'new-query', label: t('common.sqlEditor.newQuery'), icon: <PlayCircleOutlined /> },
        { type: 'divider' },
        { key: 'refresh-schema', label: t('common.refresh'), icon: <ReloadOutlined /> },
        { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
        { type: 'divider' },
        { key: 'create-schema', label: t('common.createSchema'), icon: <PlusOutlined /> },
        { key: 'drop-schema', label: t('common.dropSchema'), icon: <DeleteOutlined />, danger: true },
      ],
      onClick: ({ key: action }) => {
        if (action === 'new-query') {
          callbacks.onNewQuery(connId, database);
        } else if (action === 'refresh-schema') {
          callbacks.onDatabaseRefresh?.(connId, database);
        } else if (action === 'copy-name') {
          copyText(schemaName);
        } else if (action === 'create-schema') {
          let inputVal = '';
          appModal.confirm({
            title: t('common.createSchemaTitle'),
            content: (
              <div style={{ marginTop: 8 }}>
                <label style={{ display: 'block', marginBottom: 4, fontSize: 12 }}>{t('common.schemaName')}</label>
                <input
                  autoFocus
                  placeholder={t('common.pleaseEnterSchemaName')}
                  style={{
                    width: '100%',
                    padding: '6px 8px',
                    border: '1px solid var(--border)',
                    borderRadius: 4,
                    background: 'var(--background)',
                    color: 'var(--text-primary)',
                  }}
                  onChange={(e) => { inputVal = e.target.value; }}
                />
              </div>
            ),
            okText: t('common.confirm'),
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: async () => {
              if (!inputVal.trim()) return;
              try {
                await api.createSchema(connId, database, inputVal.trim());
                message.success(t('common.schemaCreated', { name: inputVal.trim() }));
                callbacks.onDatabaseRefresh?.(connId, database);
              } catch (err: unknown) {
                message.error(t('common.createSchemaFailed') + ': ' + getErrorMessage(err));
              }
            },
          });
        } else if (action === 'drop-schema') {
          appModal.confirm({
            title: t('common.confirmDropSchemaTitle'),
            content: t('common.confirmDropSchemaContent', { name: schemaName }),
            okText: t('common.delete'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: async () => {
              try {
                await api.dropSchema(connId, database, schemaName);
                message.success(t('common.schemaDropped', { name: schemaName }));
                callbacks.onDatabaseRefresh?.(connId, database);
              } catch (err: unknown) {
                message.error(t('common.dropSchemaFailed') + ': ' + getErrorMessage(err));
              }
            },
          });
        }
      },
    }),
    [callbacks, t, message]
  );

  const getTableMenu = useCallback(
    (connId: string, tableName: string, database?: string): MenuProps => {
      const conn = connections.find((c) => c.id === connId);
      // PG / SQL Server 的 tableName 是 "schema.table"；改名弹窗预填裸表名，后端留在原 schema
      const bareTableName = tableName.includes('.') ? tableName.split('.').slice(1).join('.') : tableName;
      const runRename = (titleKey: string, labelKey: string, successKey: string) => {
        promptRename({
          title: t(titleKey),
          label: t(labelKey),
          value: bareTableName,
          t,
          onSubmit: async (next) => {
            try {
              await api.renameTable(connId, tableName, next, database);
              message.success(t(successKey, { name: next }));
              if (database) callbacks.onTableRenamed?.(connId, database, tableName);
              callbacks.onDatabaseRefresh?.(connId, database || '');
            } catch (err: unknown) {
              message.error(getErrorMessage(err));
            }
          },
        });
      };

      if (isMongoDBType(conn?.db_type)) {
        return {
          items: [
            { key: 'open-table', label: t('common.mongodb.browseDocuments'), icon: <FolderOpenOutlined /> },
            { key: 'new-query', label: t('common.mongodb.openConsole'), icon: <PlayCircleOutlined /> },
            { type: 'divider' },
            { key: 'rename-table', label: t('common.tree.renameCollection'), icon: <EditOutlined /> },
            { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
            { key: 'table-properties', label: t('common.mongodb.collectionProperties'), icon: <InfoCircleOutlined /> },
            { type: 'divider' },
            { key: 'truncate-table', label: t('common.mongodb.clearCollection'), icon: <DeleteOutlined />, danger: true },
            { key: 'drop-table', label: t('common.mongodb.dropCollection'), icon: <DeleteOutlined />, danger: true },
          ],
          onClick: async ({ key }) => {
            if (key === 'open-table') {
              callbacks.onTableOpen(tableName, database);
            } else if (key === 'new-query') {
              callbacks.onNewQuery(connId, database);
            } else if (key === 'rename-table') {
              runRename('common.tree.renameCollection', 'common.mongodb.collectionName', 'common.tree.renamed');
            } else if (key === 'copy-name') {
              copyText(tableName);
            } else if (key === 'table-properties') {
              dialogSetters.setPropertiesType('table');
              dialogSetters.setPropertiesTarget({ connId, name: tableName, database });
              dialogSetters.setPropertiesOpen(true);
            } else if (key === 'truncate-table') {
              appModal.confirm({
                title: t('common.mongodb.confirmClearCollectionTitle'),
                content: t('common.mongodb.confirmClearCollectionContent', { name: tableName }),
                okText: t('common.clearLabel'),
                okType: 'danger',
                cancelText: t('common.cancel'),
                transitionName: '',
                maskTransitionName: '',
                onOk: async () => {
                  try {
                    await api.truncateTable(connId, tableName, database);
                    message.success(t('common.mongodb.collectionCleared', { name: tableName }));
                    callbacks.onDatabaseRefresh?.(connId, database || '');
                    window.dispatchEvent(
                      new CustomEvent('nosql-refresh', { detail: { connectionId: connId, database } })
                    );
                  } catch (err: unknown) {
                    message.error(getErrorMessage(err));
                  }
                },
              });
            } else if (key === 'drop-table') {
              appModal.confirm({
                title: t('common.mongodb.confirmDropCollectionTitle'),
                content: t('common.mongodb.confirmDropCollectionContent', { name: tableName }),
                okText: t('common.delete'),
                okType: 'danger',
                cancelText: t('common.cancel'),
                transitionName: '',
                maskTransitionName: '',
                onOk: async () => {
                  try {
                    await api.dropTable(connId, tableName, database);
                    message.success(t('common.mongodb.collectionDropped', { name: tableName }));
                    if (database) callbacks.onTableRenamed?.(connId, database, tableName);
                    callbacks.onDatabaseRefresh?.(connId, database || '');
                  } catch (err: unknown) {
                    message.error(getErrorMessage(err));
                  }
                },
              });
            }
          },
        };
      }
      return {
      items: [
        { key: 'open-table', label: t('common.openTableBrowse') },
        { key: 'design-table', label: t('common.designTable') },
        { type: 'divider' },
        { key: 'rename-table', label: t('common.tree.renameTable') },
        { key: 'copy-name', label: t('common.tree.copyName') },
        { key: 'copy-table', label: t('common.copyTableStructure') },
        { key: 'copy-table-data', label: t('common.copyTableStructureAndData') },
        { type: 'divider' },
        { key: 'truncate-table', label: t('common.clearTable'), danger: true },
        { key: 'drop-table', label: t('common.dropTable'), danger: true },
        { type: 'divider' },
        { key: 'generate-data', label: t('common.dataGenerator.title'), icon: <ExperimentOutlined /> },
        { type: 'divider' },
        {
          key: 'table-maintenance',
          label: t('common.tableMaintenance'),
          children: [
            { key: 'optimize-table', label: t('common.optimizeTable') },
            { key: 'analyze-table', label: t('common.analyzeTable') },
            { key: 'repair-table', label: t('common.repairTable') },
          ],
        },
        { type: 'divider' },
        { key: 'dump-table', label: t('common.dumpSqlFile') },
        { key: 'import-csv', label: t('common.importDataMenu') },
        { type: 'divider' },
        { key: 'table-properties', label: t('common.mainLayout.tableProperties') },
      ],
      onClick: async ({ key }) => {
        if (key === 'table-properties') {
          dialogSetters.setPropertiesType('table');
          dialogSetters.setPropertiesTarget({ connId, name: tableName, database });
          dialogSetters.setPropertiesOpen(true);
        } else if (key === 'open-table') {
          callbacks.onTableOpen(tableName, database);
        } else if (key === 'rename-table') {
          runRename('common.tree.renameTable', 'common.tableName', 'common.tree.renamed');
        } else if (key === 'copy-name') {
          copyText(tableName);
        } else if (key === 'design-table') {
          callbacks.onOpenDesigner?.(tableName, database);
        } else if (key === 'copy-table' || key === 'copy-table-data') {
          dialogSetters.setCopyTarget({ tableName, database, connId });
          dialogSetters.setCopyDialogOpen(true);
        } else if (key === 'dump-table') {
          dialogSetters.setDumpTarget({ tableName, database, connId });
          dialogSetters.setDumpDialogOpen(true);
        } else if (key === 'generate-data') {
          dialogSetters.setDataGeneratorTarget({ connId, database, tableName });
          dialogSetters.setDataGeneratorOpen(true);
        } else if (key === 'import-csv') {
          callbacks.onTableOpen(tableName, database);
        } else if (key === 'truncate-table') {
          appModal.confirm({
            title: t('common.confirmClearTableTitle'),
            content: t('common.confirmClearTableContent', { name: tableName }),
            okText: t('common.clearLabel'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: async () => {
              try {
                await api.truncateTable(connId, tableName, database);
                message.success(t('common.tableTruncated', { name: tableName }));
                callbacks.onDatabaseRefresh?.(connId, database || '');
              } catch (err: unknown) {
                message.error(t('common.truncateTableFailed') + ': ' + getErrorMessage(err));
              }
            },
          });
        } else if (key === 'drop-table') {
          appModal.confirm({
            title: t('common.confirmDeleteTableTitle'),
            content: t('common.confirmDeleteTableContent', { name: tableName }),
            okText: t('common.delete'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: async () => {
              try {
                await api.dropTable(connId, tableName, database);
                message.success(t('common.tableDeleted', { name: tableName }));
                callbacks.onDatabaseRefresh?.(connId, database || '');
              } catch (err: unknown) {
                message.error(t('common.deleteTableFailed') + ': ' + getErrorMessage(err));
              }
            },
          });
        } else if (key === 'optimize-table') {
          try {
            await api.maintainTable(connId, tableName, 'optimize', database);
            message.success(t('common.tableOptimized', { name: tableName }));
          } catch (err: unknown) {
            message.error(t('common.optimizeTableFailed') + ': ' + getErrorMessage(err));
          }
        } else if (key === 'analyze-table') {
          try {
            await api.maintainTable(connId, tableName, 'analyze', database);
            message.success(t('common.tableAnalyzed', { name: tableName }));
          } catch (err: unknown) {
            message.error(t('common.analyzeTableFailed') + ': ' + getErrorMessage(err));
          }
        } else if (key === 'repair-table') {
          try {
            await api.maintainTable(connId, tableName, 'repair', database);
            message.success(t('common.tableRepaired', { name: tableName }));
          } catch (err: unknown) {
            message.error(t('common.repairTableFailed') + ': ' + getErrorMessage(err));
          }
        }
      },
      };
    },
    [callbacks, connections, copyText, dialogSetters, message, t]
  );

  const getViewMenu = useCallback(
    (connId: string, viewName: string, database?: string): MenuProps => ({
      items: [
        { key: 'open-view', label: t('common.openViewBrowse') },
        { key: 'design-view', label: t('common.designView') },
        { type: 'divider' },
        { key: 'copy-name', label: t('common.tree.copyName') },
        { key: 'drop-view', label: t('common.dropView'), danger: true },
        { type: 'divider' },
        { key: 'view-properties', label: t('common.viewProperties') },
      ],
      onClick: async ({ key }) => {
        if (key === 'view-properties') {
          dialogSetters.setPropertiesType('view');
          dialogSetters.setPropertiesTarget({ connId, name: viewName, database });
          dialogSetters.setPropertiesLoading(true);
          dialogSetters.setPropertiesOpen(true);
          try {
            const ddl = await api.getTableDDL(connId, viewName, database);
            dialogSetters.setPropertiesContent(Array.isArray(ddl) ? ddl.join('\n') : ddl);
          } catch (err: unknown) {
            dialogSetters.setPropertiesContent(t('common.loadFailed') + ': ' + getErrorMessage(err));
          } finally {
            dialogSetters.setPropertiesLoading(false);
          }
        } else if (key === 'open-view') {
          callbacks.onViewOpen?.(viewName, database);
        } else if (key === 'design-view') {
          callbacks.onOpenViewDefinition?.(viewName, database);
        } else if (key === 'copy-name') {
          copyText(viewName);
        } else if (key === 'drop-view') {
          appModal.confirm({
            title: t('common.confirmDeleteViewTitle'),
            content: t('common.confirmDeleteViewContent', { name: viewName }),
            okText: t('common.delete'),
            okType: 'danger',
            cancelText: t('common.cancel'),
            transitionName: '',
            maskTransitionName: '',
            onOk: async () => {
              try {
                await api.dropView(connId, viewName, database);
                message.success(t('common.viewDeleted', { name: viewName }));
                callbacks.onDatabaseRefresh?.(connId, database || '');
              } catch (err: unknown) {
                message.error(t('common.deleteViewFailed') + ': ' + getErrorMessage(err));
              }
            },
          });
        }
      },
    }),
    [callbacks, copyText, dialogSetters, message, t]
  );

  // 「表 / 集合 / 视图 / 存储过程 / 函数 / 触发器 / 序列」目录节点的右键菜单
  const getFolderMenu = useCallback(
    (
      connId: string,
      database: string,
      folderType: 'tables' | 'views' | 'procedures' | 'functions' | 'triggers' | 'sequences'
    ): MenuProps => {
      const conn = connections.find((c) => c.id === connId);
      const isMongo = isMongoDBType(conn?.db_type);
      const items: MenuProps['items'] = [];

      if (folderType === 'tables') {
        items.push(
          isMongo
            ? { key: 'create-collection', label: t('common.mongodb.createCollection'), icon: <PlusOutlined /> }
            : { key: 'new-table', label: t('common.createNewTable'), icon: <PlusOutlined /> }
        );
        items.push({ type: 'divider' });
      } else if (folderType === 'views' && !isMongo) {
        items.push({ key: 'new-view', label: t('common.tree.newView'), icon: <PlusOutlined /> });
        items.push({ type: 'divider' });
      }
      items.push({ key: 'refresh', label: t('common.refresh'), icon: <ReloadOutlined /> });
      items.push({
        key: 'new-query',
        label: isMongo ? t('common.mongodb.openConsole') : t('common.sqlEditor.newQuery'),
        icon: <PlayCircleOutlined />,
      });

      return {
        items,
        onClick: ({ key }) => {
          if (key === 'refresh') {
            callbacks.onDatabaseRefresh?.(connId, database);
          } else if (key === 'new-query') {
            callbacks.onNewQuery(connId, database);
          } else if (key === 'new-table') {
            callbacks.onTableNew?.(database);
          } else if (key === 'new-view') {
            callbacks.onViewCreate?.(database);
          } else if (key === 'create-collection') {
            promptCreateMongoCollection({
              connectionId: connId,
              database,
              message,
              t,
              onDone: () => callbacks.onDatabaseRefresh?.(connId, database),
            });
          }
        },
      };
    },
    [callbacks, connections, message, t]
  );

  const getSequenceMenu = useCallback(
    (sequenceName: string): MenuProps => ({
      items: [{ key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> }],
      onClick: ({ key }) => {
        if (key === 'copy-name') copyText(sequenceName);
      },
    }),
    [copyText, t]
  );

  const getProcedureMenu = useCallback(
    (connId: string, procedureName: string, database?: string): MenuProps => ({
      items: [
        { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
        {
          key: 'procedure-properties',
          label: t('common.procedureProperties'),
        },
      ],
      onClick: async ({ key }) => {
        if (key === 'copy-name') {
          copyText(procedureName);
          return;
        }
        if (key === 'procedure-properties') {
          dialogSetters.setPropertiesType('procedure');
          dialogSetters.setPropertiesTarget({ connId, name: procedureName, database });
          dialogSetters.setPropertiesLoading(true);
          dialogSetters.setPropertiesOpen(true);
          try {
            const body = await api.getProcedureBody(connId, procedureName, database);
            dialogSetters.setPropertiesContent(body);
          } catch (err: unknown) {
            dialogSetters.setPropertiesContent(t('common.loadFailed') + ': ' + getErrorMessage(err));
          } finally {
            dialogSetters.setPropertiesLoading(false);
          }
        }
      },
    }),
    [copyText, t, dialogSetters]
  );

  const getFunctionMenu = useCallback(
    (connId: string, functionName: string, database?: string): MenuProps => ({
      items: [
        { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
        {
          key: 'function-properties',
          label: t('common.functionProperties'),
        },
      ],
      onClick: async ({ key }) => {
        if (key === 'copy-name') {
          copyText(functionName);
          return;
        }
        if (key === 'function-properties') {
          dialogSetters.setPropertiesType('function');
          dialogSetters.setPropertiesTarget({ connId, name: functionName, database });
          dialogSetters.setPropertiesLoading(true);
          dialogSetters.setPropertiesOpen(true);
          try {
            const body = await api.getFunctionBody(connId, functionName, database);
            dialogSetters.setPropertiesContent(body);
          } catch (err: unknown) {
            dialogSetters.setPropertiesContent(t('common.loadFailed') + ': ' + getErrorMessage(err));
          } finally {
            dialogSetters.setPropertiesLoading(false);
          }
        }
      },
    }),
    [copyText, t, dialogSetters]
  );

  const getTriggerMenu = useCallback(
    (connId: string, trigger: import('../../../types/api').TriggerInfo, database?: string): MenuProps => ({
      items: [
        { key: 'copy-name', label: t('common.tree.copyName'), icon: <CopyOutlined /> },
        {
          key: 'trigger-properties',
          label: t('common.triggerProperties'),
        },
      ],
      onClick: ({ key }) => {
        if (key === 'copy-name') {
          copyText(trigger.name);
        } else if (key === 'trigger-properties') {
          dialogSetters.setPropertiesType('trigger');
          dialogSetters.setPropertiesTarget({ connId, name: trigger.name, database, data: trigger });
          dialogSetters.setPropertiesOpen(true);
        }
      },
    }),
    [copyText, t, dialogSetters]
  );

  // 空白区域右键菜单（没点中任何节点的空白处）
  // 提供：刷新连接列表、新建连接、新建分组
  const getEmptyAreaMenu = useCallback((): MenuProps => ({
    items: [
      { key: 'refresh-connections', label: t('common.mainLayout.refreshConnections'), icon: <ReloadOutlined /> },
      { type: 'divider' },
      { key: 'new-connection', label: t('common.newConnection'), icon: <PlusOutlined /> },
      { key: 'new-group', label: t('common.newGroup'), icon: <FolderOutlined /> },
    ],
    onClick: ({ key }) => {
      if (key === 'refresh-connections') {
        callbacks.onRefreshConnections?.();
      } else if (key === 'new-connection') {
        // 不带分组：空白处新建的连接归入未分组。此前预填 group_id: 'default'，
        // 而连接树不认这个值，保存后连接在树里不显示
        callbacks.onEditConnection({
          id: '',
          name: '',
          db_type: 'mysql',
          host: 'localhost',
          port: 3306,
          username: '',
          status: 'disconnected',
        } as Connection);
      } else if (key === 'new-group') {
        dialogSetters.setEditingGroup(null);
        dialogSetters.setParentGroupId('default');
        dialogSetters.setGroupDialogOpen(true);
      }
    },
  }), [t, callbacks, dialogSetters]);

  return {
    getConnectionMenu,
    getGroupMenu,
    getDatabaseMenu,
    getSchemaMenu,
    getFolderMenu,
    getTableMenu,
    getViewMenu,
    getProcedureMenu,
    getFunctionMenu,
    getTriggerMenu,
    getSequenceMenu,
    getEmptyAreaMenu,
  };
}
