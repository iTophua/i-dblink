import React, { useMemo } from 'react';
import { Spin, Dropdown, Badge, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  DatabaseOutlined,
  TableOutlined,
  EyeOutlined,
  FolderOutlined,
  CodeOutlined,
  FunctionOutlined,
  ThunderboltOutlined,
  SortAscendingOutlined,
  CloseOutlined,
  KeyOutlined,
  SearchOutlined,
  LineChartOutlined,
  FileTextOutlined,
} from '@ant-design/icons';
import type { Connection, ConnectionGroup } from '../../../stores/appStore';
import type { TableInfo } from '../../../types/api';
import { GlobalInput } from '../../GlobalInput';
import { DatabaseIcon } from '../../DatabaseIcon';
import { EnvBadge, ReadOnlyLock } from '../../ConnectionBadges';
import { useSettingsStore } from '../../../stores/settingsStore';
import { isBaseTable, isView } from '../utils/tableTypeHelpers';
import { matchesConnection } from '../utils/searchUtils';
import { TableNode } from '../components/TableNode';
import { ViewNode } from '../components/ViewNode';
import { HighlightText } from '../components/HighlightText';
import { CONTEXT_MENU_ALIGN } from '../types';
import { GroupIcon } from '../components/GroupIcon';
import { useThemeColors } from '../../../hooks/useThemeColors';
import { badgeColorsFor, iconColorFor } from '../../../utils/colorContrast';
import {
  isCouchDBType,
  isElasticsearchType,
  isInfluxDBType,
  isLeafDatabaseNoSQLType,
  isMeilisearchType,
  isMemcachedType,
  isMongoDBType,
  isRedisType,
  isSystemDatabaseName,
} from '../../../utils/dbTypes';
import type { ChangeEvent, MouseEvent } from 'react';

function getConnIcon(dbType: string, connected = true) {
  return <DatabaseIcon type={dbType} size={16} grayscale={!connected} />;
}

// Pro 预设：数据库类型渐变徽标（18px 小尺寸，不撑高 24px 树行）
const PRO_BADGE_TEXT: Record<string, string> = {
  mysql: 'My',
  mariadb: 'Ma',
  tidb: 'Ti',
  oceanbase: 'OB',
  doris: 'Do',
  starrocks: 'SR',
  postgresql: 'Pg',
  kingbase: 'KB',
  highgo: 'HG',
  vastbase: 'VB',
  cockroachdb: 'CR',
  opengauss: 'OG',
  gaussdb: 'GD',
  redshift: 'RS',
  greenplum: 'GP',
  timescaledb: 'TS',
  oracle: 'Or',
  sqlserver: 'Ms',
  sqlite: 'Lt',
  dameng: 'Dm',
  clickhouse: 'CH',
  tdengine: 'TD',
  redis: 'Rd',
  valkey: 'Vk',
  mongodb: 'Mg',
  elasticsearch: 'ES',
  influxdb: 'Ix',
  memcached: 'MC',
  couchdb: 'CD',
  meilisearch: 'MS',
};

function getProBadgeClass(dbType: string): string {
  const known = Object.keys(PRO_BADGE_TEXT);
  return `pro-db-badge sm pro-db-${known.includes(dbType) ? dbType : 'default'}`;
}

/**
 * 给过程 / 函数 / 触发器 / 序列的节点分配 key，同一个 key 只出现一次。
 * antd 按 key 认节点、React 按 key 复用列表项：key 重名时先出现的行在收起后没人回收，
 * 会一直留在树上。名字是可能重复的——PG 的同名触发器可以建在多张表上，例程的重载则靠后端去重。
 * 重名的后续项在 key 末尾再接一段序号，名字仍是第 4 段，parseTreeKey 照常取得到
 */
function createKeyAllocator() {
  const used = new Set<string>();
  return (key: string) => {
    let next = key;
    for (let n = 2; used.has(next); n += 1) next = `${key}::${n}`;
    used.add(next);
    return next;
  };
}

interface MenuGetters {
  getConnectionMenu: (conn: Connection) => MenuProps;
  getGroupMenu: (group: ConnectionGroup) => MenuProps;
  getDatabaseMenu: (connId: string, dbName: string) => MenuProps;
  getSchemaMenu: (connId: string, database: string, schemaName: string) => MenuProps;
  getFolderMenu: (
    connId: string,
    database: string,
    folderType: 'tables' | 'views' | 'procedures' | 'functions' | 'triggers' | 'sequences'
  ) => MenuProps;
  getTableMenu: (connId: string, tableName: string, database?: string) => MenuProps;
  getViewMenu: (connId: string, viewName: string, database?: string) => MenuProps;
  getProcedureMenu: (connId: string, procedureName: string, database?: string) => MenuProps;
  getFunctionMenu: (connId: string, functionName: string, database?: string) => MenuProps;
  getTriggerMenu: (connId: string, trigger: import('../../../types/api').TriggerInfo, database?: string) => MenuProps;
  getSequenceMenu: (sequenceName: string) => MenuProps;
}

interface HandlerCallbacks {
  handleTableClick: (tableName: string, database?: string, schema?: string) => void;
  handleDoubleClick: (key: string) => void;
  handleRenameCommit: (groupId: string) => void;
  onTableOpen: (tableName: string, database?: string) => void;
  onViewOpen?: (viewName: string, database?: string) => void;
  onNewQuery: (connectionId: string, database?: string) => void;
  onOpenRoutine?: (
    connectionId: string,
    database: string,
    name: string,
    type: 'procedure' | 'function'
  ) => void;
  onOpenTrigger?: (connectionId: string, database: string, name: string) => void;
  /** 取消进行中的连接（loading 指示灯旁的 ✕） */
  onCancelConnect?: (connectionId: string) => void;
}

interface TreeDataProps {
  groups: ConnectionGroup[];
  groupedConnections: Record<string, Connection[]>;
  connections: Connection[];
  connectionDatabases: Record<string, any[]>;
  expandedKeys: string[];
  searchText: string;
  selectedTableId: string | null;
  renamingKey: string | null;
  renameValue: string;
  setRenameValue: (value: string) => void;
  menus: MenuGetters;
  handlers: HandlerCallbacks;
}

export function useTreeData({
  groups,
  groupedConnections,
  connections,
  connectionDatabases,
  expandedKeys,
  searchText,
  selectedTableId,
  renamingKey,
  renameValue,
  setRenameValue,
  menus,
  handlers,
}: TreeDataProps) {
  const { t } = useTranslation();
  const preset = useSettingsStore((s) => s.settings.themePreset);
  // default 即 Pro 设计；'pro' 为兼容别名
  const isPro = preset === 'default' || preset === 'pro';
  const theme = useThemeColors();
  // 侧栏的底色：分组图标的着色要在这个底上看得清（非文本对比度 ≥3:1）
  const sidebarSurface = theme.background;

  const treeData = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const treeNodes: any[] = [];
    const nextKey = createKeyAllocator();
    /** 徽标底 = 分组色（对比度不够时往深 / 往浅推一点），字色按对比度在白 / 深之间选 */
    const badgeStyle = (color: string): React.CSSProperties => {
      const { bg, fg } = badgeColorsFor(color);
      return { backgroundColor: bg, color: fg };
    };

    const matchTables = (tables: TableInfo[]) =>
      !q || tables.some((t) => t.table_name.toLowerCase().includes(q));
    const matchViews = (tables: TableInfo[]) =>
      !q ||
      tables
        .filter((t) => isView(t.table_type))
        .some((v) => v.table_name.toLowerCase().includes(q));

    const buildFolderChildren = (
      cId: string,
      database: string,
      folderKey: string,
      isLoading: boolean,
      isLoaded: boolean,
      items: TableInfo[],
      allItems: TableInfo[],
      isFolderExpanded: boolean,
      type: 'table' | 'view'
    ): any[] => {
      const emptyKey = `no-${type}s::${folderKey}`;
      if (!isLoaded) {
        return [{
          key: `init-${type}s::${folderKey}`,
          title: (
            <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
              {type === 'table' ? t('common.clickToLoadTables') : t('common.clickToLoadViews')}
            </span>
          ),
          isLeaf: true,
          selectable: false,
        }];
      }
      if (allItems.length === 0) {
        return [{
          key: emptyKey,
          title: (
            <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
              {type === 'table' ? t('common.noTables') : t('common.noViews')}
            </span>
          ),
          isLeaf: true,
          selectable: false,
        }];
      }
      if (isFolderExpanded) {
        const folderParts = folderKey.split('::');
        const folderSchema = folderParts.length >= 3 ? folderParts[2] : undefined;
        return items.map((item) => ({
          key: `${type}::${folderKey}::${item.table_name}`,
          isLeaf: true,
          title:
            type === 'table' ? (
              <TableNode
                connId={cId}
                database={database}
                table={item}
                schema={item.schema || folderSchema}
                dbType={connections.find((c) => c.id === cId)?.db_type}
                selectedTableId={selectedTableId}
                searchQuery={searchText}
                onTableClick={handlers.handleTableClick}
                onTableOpen={handlers.onTableOpen}
                onContextMenu={menus.getTableMenu}
                onNewQuery={handlers.onNewQuery}
              />
            ) : (
              <ViewNode
                connId={cId}
                database={database}
                view={item}
                schema={item.schema || folderSchema}
                dbType={connections.find((c) => c.id === cId)?.db_type}
                selectedTableId={selectedTableId}
                searchQuery={searchText}
                onTableClick={handlers.handleTableClick}
                onTableOpen={handlers.onTableOpen}
                onViewOpen={handlers.onViewOpen}
                onContextMenu={menus.getViewMenu}
                onNewQuery={handlers.onNewQuery}
              />
            ),
        }));
      }
      return [];
    };

    const buildTableNodes = (
      connId: string,
      db: {
        database: string;
        tables: TableInfo[];
        loaded: boolean;
        loadFailed?: boolean;
        procedures?: string[];
        functions?: string[];
        triggers?: import('../../../types/api').TriggerInfo[];
        sequences?: import('../../../types/api').SequenceInfo[];
        routinesLoaded?: boolean;
      },
      allTableItems: TableInfo[] | undefined,
      allViewItems: TableInfo[] | undefined,
      isDbExpanded: boolean
    ) => {
      const tableItems = allTableItems || [];
      const viewItems = allViewItems || [];
      const isLoading = !db.loaded && allTableItems === undefined;

      const hasSchema =
        !isLoading &&
        (tableItems.length > 0 || viewItems.length > 0) &&
        [...tableItems, ...viewItems].some((t) => t.schema != null && t.schema !== '');

      const sq = searchText.trim().toLowerCase();

      // 过程 / 函数 / 触发器 / 序列的目录：标题占满整行，双击和点箭头一样展开 / 收起，右键出目录菜单
      const withFolderInteraction = <T extends { key: string; title: React.ReactNode }>(
        node: T,
        folderType: 'tables' | 'views' | 'procedures' | 'functions' | 'triggers' | 'sequences'
      ) => ({
        ...node,
        title: (
          <div
            style={{ width: '100%' }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              handlers.handleDoubleClick(node.key);
            }}
          >
            <Dropdown
              menu={menus.getFolderMenu(connId, db.database, folderType)}
              trigger={['contextMenu']}
              align={CONTEXT_MENU_ALIGN}
            >
              <div>{node.title}</div>
            </Dropdown>
          </div>
        ),
      });

      // ── Build procedures / functions / triggers nodes ──
      const proceduresNode = (() => {
        const folderKey = `procedures::${connId}::${db.database}`;
        const node = {
          key: folderKey,
          title: db.routinesLoaded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <CodeOutlined style={{ color: 'var(--color-success)', fontSize: 12 }} />
              <span>{t('common.procedures', { count: db.procedures?.length || 0 })}</span>
            </span>
          ) : isDbExpanded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-tertiary)' }}>
              <Spin size="small" />
              <span>{t('common.proceduresLoading')}</span>
            </span>
          ) : (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <CodeOutlined style={{ color: 'var(--color-success)', fontSize: 12 }} />
              <span>{t('common.databaseProperties.procedures')}</span>
            </span>
          ),
          isLeaf: false,
          children: !db.routinesLoaded
            ? [
                {
                  key: `init-procedures::${connId}::${db.database}`,
                  title: (
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                      {t('common.clickToLoadProcedures')}
                    </span>
                  ),
                  isLeaf: true,
                  selectable: false,
                },
              ]
            : db.procedures && db.procedures.length > 0
              ? expandedKeys.includes(folderKey)
                ? db.procedures.map((proc) => ({
                    key: nextKey(`proc::${connId}::${db.database}::${proc}`),
                    isLeaf: true,
                    title: (
                      <Dropdown menu={menus.getProcedureMenu(connId, proc, db.database)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
                        <span
                          style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
                          onClick={() => handlers.onOpenRoutine?.(connId, db.database, proc, 'procedure')}
                        >
                          <CodeOutlined style={{ color: 'var(--color-success)', fontSize: 12 }} />
                          <span style={{ fontSize: 13, fontFamily: 'var(--font-family-code)' }}>
                            <HighlightText text={proc} query={searchText} />
                          </span>
                        </span>
                      </Dropdown>
                    ),
                  }))
                : []
              : [
                  {
                    key: `no-procedures::${connId}::${db.database}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {t('common.noProcedures')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
        };
        return withFolderInteraction(node, 'procedures');
      })();

      const functionsNode = (() => {
        const folderKey = `functions::${connId}::${db.database}`;
        const node = {
          key: folderKey,
          title: db.routinesLoaded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <FunctionOutlined style={{ color: 'var(--color-info)', fontSize: 12 }} />
              <span>{t('common.functions', { count: db.functions?.length || 0 })}</span>
            </span>
          ) : isDbExpanded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-tertiary)' }}>
              <Spin size="small" />
              <span>{t('common.functionsLoading')}</span>
            </span>
          ) : (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <FunctionOutlined style={{ color: 'var(--color-info)', fontSize: 12 }} />
              <span>{t('common.databaseProperties.functions')}</span>
            </span>
          ),
          isLeaf: false,
          children: !db.routinesLoaded
            ? [
                {
                  key: `init-functions::${connId}::${db.database}`,
                  title: (
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                      {t('common.clickToLoadFunctions')}
                    </span>
                  ),
                  isLeaf: true,
                  selectable: false,
                },
              ]
            : db.functions && db.functions.length > 0
              ? expandedKeys.includes(folderKey)
                ? db.functions.map((func) => ({
                    key: nextKey(`func::${connId}::${db.database}::${func}`),
                    isLeaf: true,
                    title: (
                      <Dropdown menu={menus.getFunctionMenu(connId, func, db.database)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
                        <span
                          style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
                          onClick={() => handlers.onOpenRoutine?.(connId, db.database, func, 'function')}
                        >
                          <FunctionOutlined style={{ color: 'var(--color-info)', fontSize: 14 }} />
                          <span style={{ fontSize: 13, fontFamily: 'var(--font-family-code)' }}>
                            <HighlightText text={func} query={searchText} />
                          </span>
                        </span>
                      </Dropdown>
                    ),
                  }))
                : []
              : [
                  {
                    key: `no-functions::${connId}::${db.database}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {t('common.noFunctions')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
        };
        return withFolderInteraction(node, 'functions');
      })();

      const triggersNode = (() => {
        const folderKey = `triggers::${connId}::${db.database}`;
        const node = {
          key: folderKey,
          title: db.routinesLoaded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <ThunderboltOutlined style={{ color: 'var(--color-error)', fontSize: 12 }} />
              <span>{t('common.triggers', { count: db.triggers?.length || 0 })}</span>
            </span>
          ) : isDbExpanded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-tertiary)' }}>
              <Spin size="small" />
              <span>{t('common.triggersLoading')}</span>
            </span>
          ) : (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <ThunderboltOutlined style={{ color: 'var(--color-error)', fontSize: 12 }} />
              <span>{t('common.databaseProperties.triggers')}</span>
            </span>
          ),
          isLeaf: false,
          children: !db.routinesLoaded
            ? [
                {
                  key: `init-triggers::${connId}::${db.database}`,
                  title: (
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                      {t('common.clickToLoadTriggers')}
                    </span>
                  ),
                  isLeaf: true,
                  selectable: false,
                },
              ]
            : db.triggers && db.triggers.length > 0
              ? expandedKeys.includes(folderKey)
                ? db.triggers.map((trigger) => ({
                    key: nextKey(`trigger::${connId}::${db.database}::${trigger.name}`),
                    isLeaf: true,
                    title: (
                      <Dropdown menu={menus.getTriggerMenu(connId, trigger, db.database)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
                        <span
                          style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
                          onClick={() => handlers.onOpenTrigger?.(connId, db.database, trigger.name)}
                        >
                          <ThunderboltOutlined style={{ color: 'var(--color-error)', fontSize: 12 }} />
                          <span style={{ fontSize: 13, fontFamily: 'var(--font-family-code)' }}>
                            <HighlightText text={trigger.name} query={searchText} />
                          </span>
                        </span>
                      </Dropdown>
                    ),
                  }))
                : []
              : [
                  {
                    key: `no-triggers::${connId}::${db.database}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {t('common.noTriggers')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
        };
        return withFolderInteraction(node, 'triggers');
      })();

      const sequencesNode = (() => {
        const folderKey = `sequences::${connId}::${db.database}`;
        const node = {
          key: folderKey,
          title: db.routinesLoaded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <SortAscendingOutlined style={{ color: 'var(--color-warning)', fontSize: 12 }} />
              <span>{t('common.sequences', { count: db.sequences?.length || 0 })}</span>
            </span>
          ) : isDbExpanded ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-tertiary)' }}>
              <Spin size="small" />
              <span>{t('common.sequencesLoading')}</span>
            </span>
          ) : (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              <SortAscendingOutlined style={{ color: 'var(--color-warning)', fontSize: 12 }} />
              <span>{t('common.sequences', { count: 0 })}</span>
            </span>
          ),
          isLeaf: false,
          children: !db.routinesLoaded
            ? [
                {
                  key: `init-sequences::${connId}::${db.database}`,
                  title: (
                    <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                      {t('common.clickToLoadSequences')}
                    </span>
                  ),
                  isLeaf: true,
                  selectable: false,
                },
              ]
            : db.sequences && db.sequences.length > 0
              ? expandedKeys.includes(folderKey)
                ? db.sequences.map((seq) => ({
                    key: nextKey(`seq::${connId}::${db.database}::${seq.sequence_name}`),
                    isLeaf: true,
                    title: (
                      <Dropdown menu={menus.getSequenceMenu(seq.sequence_name)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <SortAscendingOutlined style={{ color: 'var(--color-warning)', fontSize: 12 }} />
                          <span style={{ fontSize: 13, fontFamily: 'var(--font-family-code)' }}>
                            <HighlightText text={seq.sequence_name} query={searchText} />
                          </span>
                        </span>
                      </Dropdown>
                    ),
                  }))
                : []
              : [
                  {
                    key: `no-sequences::${connId}::${db.database}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {t('common.noSequences')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
        };
        return withFolderInteraction(node, 'sequences');
      })();

      // ── Unified database title node ──
      const connDbType = connections.find((c) => c.id === connId)?.db_type;
      const isMongo = isMongoDBType(connDbType);
      const dbNodeTitle = (
        <div
          style={{ width: '100%' }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            handlers.handleDoubleClick(`db::${connId}::${db.database}`);
          }}
          data-testid={`database-node-${db.database}`}
        >
          <Dropdown menu={menus.getDatabaseMenu(connId, db.database)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              {(() => {
                const isSystemDb = isSystemDatabaseName(db.database, connDbType);
                const iconColor = isSystemDb ? 'var(--text-tertiary)' : 'var(--color-primary)';
                const dbIcon = isRedisType(connDbType) ? (
                  <KeyOutlined style={{ color: iconColor, fontSize: 12 }} />
                ) : isMemcachedType(connDbType) ? (
                  <ThunderboltOutlined style={{ color: iconColor, fontSize: 12 }} />
                ) : isCouchDBType(connDbType) ? (
                  <FileTextOutlined style={{ color: iconColor, fontSize: 12 }} />
                ) : isElasticsearchType(connDbType) || isMeilisearchType(connDbType) ? (
                  <SearchOutlined style={{ color: isSystemDb ? 'var(--text-tertiary)' : 'var(--color-info)', fontSize: 12 }} />
                ) : isInfluxDBType(connDbType) ? (
                  <LineChartOutlined style={{ color: iconColor, fontSize: 12 }} />
                ) : (
                  <DatabaseOutlined style={{ color: iconColor, fontSize: 12 }} />
                );
                return (
                  <>
                    {dbIcon}
                    {/* 「已加载」只靠字重区分，不染色：此前用 success 绿，浅色模式下在侧栏底上
                        只有 2.2–3.2:1，而且绿字看起来像一种状态告警 */}
                    <span
                      style={{
                        color: isSystemDb ? 'var(--text-tertiary)' : undefined,
                        fontWeight: db.loaded ? 500 : undefined,
                        fontSize: 13,
                        fontFamily: 'var(--font-family)',
                        userSelect: 'none',
                      }}
                    >
                      <HighlightText text={db.database} query={searchText} />
                    </span>
                  </>
                );
              })()}
            </div>
          </Dropdown>
        </div>
      );

      // ── Redis 逻辑库 / Elasticsearch 索引 / InfluxDB Bucket 等：直接作为叶子节点 ──
      if (isLeafDatabaseNoSQLType(connDbType)) {
        return {
          key: `db::${connId}::${db.database}`,
          title: dbNodeTitle,
          isLeaf: true,
        };
      }

      // ── Schema mode ──
      if (hasSchema) {
        type SchemaGroup = { tables: TableInfo[]; views: TableInfo[] };
        const schemaMap = new Map<string, SchemaGroup>();
        for (const t of tableItems) {
          const s = t.schema || 'public';
          if (!schemaMap.has(s)) schemaMap.set(s, { tables: [], views: [] });
          schemaMap.get(s)!.tables.push(t);
        }
        for (const v of viewItems) {
          const s = v.schema || 'public';
          if (!schemaMap.has(s)) schemaMap.set(s, { tables: [], views: [] });
          schemaMap.get(s)!.views.push(v);
        }

        const schemaNodes: any[] = [];
        for (const [schemaName, items] of schemaMap) {
          const prefix = `${connId}::${db.database}::${schemaName}`;
          const tfk = `tables::${prefix}`;
          const vfk = `views::${prefix}`;
          const isTblExp = expandedKeys.includes(tfk);
          const isVwExp = expandedKeys.includes(vfk);

          const filteredTables = sq ? items.tables.filter((t) => t.table_name.toLowerCase().includes(sq)) : items.tables;
          const filteredViews = sq ? items.views.filter((v) => v.table_name.toLowerCase().includes(sq)) : items.views;

          const tablesNode = withFolderInteraction({
            key: tfk,
            title: (
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <TableOutlined style={{ color: 'var(--color-info)', fontSize: 14 }} />
                <span>{t('common.tables', { count: items.tables.length })}</span>
              </span>
            ),
            isLeaf: false,
            children: db.loaded
              ? buildFolderChildren(connId, db.database, prefix, isLoading, true, filteredTables, items.tables, isTblExp, 'table')
              : [
                  {
                    key: `init-tables::${prefix}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {t('common.clickToLoadTables')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
          }, 'tables');

          const viewsNode = withFolderInteraction({
            key: vfk,
            title: (
              <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
                <EyeOutlined style={{ color: 'var(--color-warning)', fontSize: 14 }} />
                <span>{t('common.views', { count: items.views.length })}</span>
              </span>
            ),
            isLeaf: false,
            children: db.loaded
              ? buildFolderChildren(connId, db.database, prefix, isLoading, true, filteredViews, items.views, isVwExp, 'view')
              : [
                  {
                    key: `init-views::${prefix}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {t('common.clickToLoadViews')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
          }, 'views');

          schemaNodes.push({
            key: `schema::${prefix}`,
            title: (
              <div
                style={{ width: '100%' }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  handlers.handleDoubleClick(`schema::${prefix}`);
                }}
              >
                <Dropdown menu={menus.getSchemaMenu(connId, db.database, schemaName)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
                    <FolderOutlined style={{ color: 'var(--color-primary)', fontSize: 12 }} />
                    <span style={{ fontSize: 14, fontWeight: 500 }}>{schemaName}</span>
                  </span>
                </Dropdown>
              </div>
            ),
            isLeaf: false,
            children: sq
              ? [
                  ...(filteredTables.length ? [tablesNode] : []),
                  ...(filteredViews.length ? [viewsNode] : []),
                ]
              : [tablesNode, viewsNode],
          });
        }

        const dbChildren = [...schemaNodes, proceduresNode, functionsNode, triggersNode, sequencesNode];

        return {
          key: `db::${connId}::${db.database}`,
          title: dbNodeTitle,
          children: db.loaded || isDbExpanded ? dbChildren : undefined,
        };
      }

      // ── Non-schema mode (original logic) ──
      const tablesFolderKey = `tables::${connId}::${db.database}`;
      const viewsFolderKey = `views::${connId}::${db.database}`;
      const isTablesFolderExpanded = expandedKeys.includes(tablesFolderKey);
      const isViewsFolderExpanded = expandedKeys.includes(viewsFolderKey);

      const filteredTables = sq
        ? tableItems.filter((t) => t.table_name.toLowerCase().includes(sq))
        : tableItems;
      const filteredViews = sq
        ? viewItems.filter((v) => v.table_name.toLowerCase().includes(sq))
        : viewItems;

      const tablesNode = withFolderInteraction({
        key: tablesFolderKey,
        title: isLoading ? (
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-tertiary)' }}>
            <Spin size="small" />
            <span>{isMongo ? t('common.mongodb.collectionsLoading') : t('common.tablesLoading')}</span>
          </span>
        ) : (
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            {isMongo ? (
              <FileTextOutlined style={{ color: 'var(--color-success)', fontSize: 13 }} />
            ) : (
              <TableOutlined style={{ color: 'var(--color-info)', fontSize: 14 }} />
            )}
            <span>
              {isMongo
                ? t('common.mongodb.collectionsCount', { count: tableItems.length })
                : t('common.tables', { count: tableItems.length })}
            </span>
          </span>
        ),
        isLeaf: false,
        children: !db.loaded
          ? [
              {
                key: `init-tables::${connId}::${db.database}`,
                title: (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                    {isMongo ? t('common.mongodb.clickToLoadCollections') : t('common.clickToLoadTables')}
                  </span>
                ),
                isLeaf: true,
                selectable: false,
              },
            ]
          : isTablesFolderExpanded && tableItems.length > 0
            ? filteredTables.map((table) => ({
                key: `table::${connId}::${db.database}::${table.table_name}`,
                isLeaf: true,
                title: (
                  <TableNode
                    connId={connId}
                    database={db.database}
                    table={table}
                    schema={table.schema}
                    dbType={connections.find((c) => c.id === connId)?.db_type}
                    selectedTableId={selectedTableId}
                    searchQuery={searchText}
                    onTableClick={handlers.handleTableClick}
                    onTableOpen={handlers.onTableOpen}
                    onContextMenu={menus.getTableMenu}
                    onNewQuery={handlers.onNewQuery}
                  />
                ),
              }))
            : tableItems.length > 0
              ? []
              : [
                  {
                    key: `no-tables::${connId}::${db.database}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {isMongo ? t('common.mongodb.noCollections') : t('common.noTables')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
      }, 'tables');

      const viewsNode = withFolderInteraction({
        key: viewsFolderKey,
        title: isLoading ? (
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--text-tertiary)', userSelect: 'none' }}>
            <Spin size="small" />
            <span>{t('common.viewsLoading')}</span>
          </span>
        ) : (
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
            <EyeOutlined style={{ color: 'var(--color-warning)', fontSize: 14 }} />
            <span>{t('common.views', { count: viewItems.length })}</span>
          </span>
        ),
        isLeaf: false,
        children: !db.loaded
          ? [
              {
                key: `init-views::${connId}::${db.database}`,
                title: (
                  <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                    {t('common.clickToLoadViews')}
                  </span>
                ),
                isLeaf: true,
                selectable: false,
              },
            ]
          : isViewsFolderExpanded && viewItems.length > 0
            ? filteredViews.map((view) => ({
                key: `view::${connId}::${db.database}::${view.table_name}`,
                isLeaf: true,
                title: (
                  <ViewNode
                    connId={connId}
                    database={db.database}
                    view={view}
                    schema={view.schema}
                    dbType={connections.find((c) => c.id === connId)?.db_type}
                    selectedTableId={selectedTableId}
                    searchQuery={searchText}
                    onTableClick={handlers.handleTableClick}
                    onTableOpen={handlers.onTableOpen}
                    onViewOpen={handlers.onViewOpen}
                    onContextMenu={menus.getViewMenu}
                    onNewQuery={handlers.onNewQuery}
                  />
                ),
              }))
            : viewItems.length > 0
              ? []
              : [
                  {
                    key: `no-views::${connId}::${db.database}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {t('common.noViews')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ],
      }, 'views');

      const dbChildren = isMongo
        ? sq
          ? [
              ...(filteredTables.length ? [tablesNode] : []),
              ...(filteredViews.length ? [viewsNode] : []),
            ]
          : viewItems.length > 0
            ? [tablesNode, viewsNode]
            : [tablesNode]
        : sq
          ? [
              ...(filteredTables.length ? [tablesNode] : []),
              ...(filteredViews.length ? [viewsNode] : []),
              proceduresNode,
              functionsNode,
              triggersNode,
              sequencesNode,
            ]
          : [tablesNode, viewsNode, proceduresNode, functionsNode, triggersNode, sequencesNode];

      return {
        key: `db::${connId}::${db.database}`,
        title: dbNodeTitle,
        children: db.loaded || isDbExpanded ? dbChildren : undefined,
      };
    };

    const buildConnNode = (conn: Connection) => {
      const dbList = connectionDatabases[conn.id] || [];
      const connMatch = matchesConnection(conn, q);

      const dbNodes: any[] = [];
      for (const db of dbList) {
        const dbMatch = !q || db.database.toLowerCase().includes(q);
        const isDbExpanded = expandedKeys.some((k) =>
          k.startsWith(`db::${conn.id}::${db.database}`)
        );
        const tableItems = db.loaded
          ? db.tables.filter((t: TableInfo) => isBaseTable(t.table_type))
          : isDbExpanded
            ? undefined
            : [];
        const viewItems = db.loaded
          ? db.tables.filter((t: TableInfo) => isView(t.table_type))
          : isDbExpanded
            ? undefined
            : [];

        const tablesMatch = matchTables(tableItems || []);
        const viewsMatch = matchViews(viewItems || []);
        // 存储过程/函数/触发器/序列也参与匹配（需已加载 routines）
        const routinesMatch =
          !q ||
          (db.procedures || []).some((p: string) => p.toLowerCase().includes(q)) ||
          (db.functions || []).some((f: string) => f.toLowerCase().includes(q)) ||
          (db.triggers || []).some((tr: { name?: string }) => tr?.name?.toLowerCase().includes(q)) ||
          (db.sequences || []).some(
            (s: { sequence_name?: string }) => s?.sequence_name?.toLowerCase().includes(q)
          );

        if (q && !dbMatch && !tablesMatch && !viewsMatch && !routinesMatch && !isDbExpanded) continue;

        const dbNode = buildTableNodes(conn.id, db, tableItems, viewItems, isDbExpanded);
        if (dbNode) dbNodes.push(dbNode);
      }

      // 搜索时无命中的连接一律隐藏（含已展开的），避免残留的连接显示误导性的"暂无数据库"占位
      if (q && !connMatch && dbNodes.length === 0) return null;

      const connTitle = (
        <div
          style={{ width: '100%' }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            handlers.handleDoubleClick(conn.id);
          }}
          data-testid={`connection-item-${conn.id}`}
        >
          <Dropdown menu={menus.getConnectionMenu(conn)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, userSelect: 'none' }}>
              {isPro ? (
                <span className={getProBadgeClass(conn.db_type)}>
                  {PRO_BADGE_TEXT[conn.db_type] || 'Db'}
                </span>
              ) : (
                getConnIcon(conn.db_type, conn.status === 'connected')
              )}
              <span
                style={{
                  // Pro 下连接名用正文色 + 500 字重：主色 700 粗字叠在渐变底上会显「一块色块」
                  color: isPro
                    ? 'var(--text-primary)'
                    : conn.status === 'connected'
                      ? 'var(--color-primary)'
                      : undefined,
                  fontWeight: isPro ? 500 : conn.status === 'connected' ? 700 : undefined,
                  userSelect: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {conn.name && (
                  <span
                    style={
                      isPro
                        ? {
                            // Pro 下长名称省略号，完整地址在副行 mono 显示
                            maxWidth: 200,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap' as const,
                            flexShrink: 1,
                            minWidth: 0,
                          }
                        : undefined
                    }
                  >
                    <HighlightText text={conn.name} query={searchText} />
                  </span>
                )}
                <EnvBadge environment={conn.environment} />
                {conn.read_only && <ReadOnlyLock />}
                {/* 状态点固定在行右端：名称长短不一时不会左右跳动 */}
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    marginLeft: 'auto',
                    flexShrink: 0,
                  }}
                >
              {conn.color && (
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: conn.color,
                      display: 'inline-block',
                      marginLeft: 4,
                      border: '1px solid rgba(255,255,255,0.2)',
                    }}
                  />
                )}
                  {conn.status === 'connected' ? (
                    <Tooltip title={t('common.mainLayout.connected')}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                           background: 'var(--color-success)',
                           display: 'inline-block',
                           marginLeft: 6,
                           boxShadow: '0 0 0 3px var(--color-success-alpha-15, rgba(5,150,105,0.15))',
                           flexShrink: 0,
                        }}
                      />
                    </Tooltip>
                  ) : null}
                {conn.status === 'loading' && (
                  <>
                    <Tooltip title={t('common.mainLayout.connecting')}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          background: 'var(--color-warning)',
                          display: 'inline-block',
                          marginLeft: 6,
                          animation: 'pulse 1s infinite',
                        }}
                      />
                    </Tooltip>
                    <Tooltip title={t('common.cancelConnection')}>
                      <span
                        className="hoverable hoverable-danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlers.onCancelConnect?.(conn.id);
                        }}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 18,
                          height: 18,
                          borderRadius: 4,
                          marginLeft: 8,
                          color: 'var(--text-tertiary)',
                          flexShrink: 0,
                        }}
                      >
                        <CloseOutlined style={{ fontSize: 10 }} />
                      </span>
                    </Tooltip>
                  </>
                )}
                </span>
              </span>
              {conn.database && (
                <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                  ({conn.database})
                </span>
              )}
            </div>
          </Dropdown>
          {isPro && conn.host && (
            <div
              style={{
                marginLeft: 26,
                marginTop: -1,
                fontFamily: 'var(--font-family-code)',
                fontSize: 11,
                lineHeight: 1.5,
                color: 'var(--text-tertiary)',
                userSelect: 'none',
              }}
            >
              {conn.host}:{conn.port}
            </div>
          )}
        </div>
      );

      return {
        key: conn.id,
        title: connTitle,
        // 未连接的连接不显示展开箭头，保持双击 / 右键连接的交互；连上后才显示箭头展开库列表
        isLeaf: conn.status !== 'connected',
        children:
          conn.status === 'connected'
            ? dbNodes.length > 0
              ? dbNodes
              : [
                  {
                    key: `loading::${conn.id}`,
                    title: (
                      <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                        {q && dbList.length > 0
                          ? t('common.connectionTreeFilteredEmpty', { query: searchText.trim() })
                          : t('common.noDatabases')}
                      </span>
                    ),
                    isLeaf: true,
                    selectable: false,
                  },
                ]
            : undefined,
      };
    };

    const realGroups = groups.filter((g) => g.id !== 'default');
    for (const group of realGroups) {
      const groupConnNodes = (groupedConnections[group.id] || [])
        .map((conn) => buildConnNode(conn))
        .filter((n) => n !== null && n !== undefined);

      if (groupConnNodes.length === 0 && q) continue;

      const groupKey = `group-${group.id}`;
      const isRenaming = renamingKey === groupKey;

      let groupTitle: React.ReactNode;
      if (isRenaming) {
        groupTitle = (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 1 }}>
            <GlobalInput
              size="small"
              value={renameValue}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setRenameValue(e.target.value)}
              onPressEnter={() => handlers.handleRenameCommit(group.id)}
              onBlur={() => handlers.handleRenameCommit(group.id)}
              autoFocus
              style={{ width: 100, height: 22, padding: '0 4px' }}
              onClick={(e: MouseEvent) => e.stopPropagation()}
            />
          </div>
        );
      } else {
        groupTitle = (
          <div
            style={{ width: '100%' }}
            onDoubleClick={(e) => {
              e.stopPropagation();
              handlers.handleDoubleClick(groupKey);
            }}
          >
            <Dropdown menu={menus.getGroupMenu(group)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingRight: 4,
                  userSelect: 'none',
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                  {/* 分组色只上图标和徽标底，不上名字：分组名用文字色才读得清，也不和
                      语义色（红 = 危险、绿 = 成功）混淆 */}
                  <GroupIcon
                    icon={group.icon}
                    style={{
                      color: iconColorFor(group.color, sidebarSurface).color,
                      fontSize: 13,
                    }}
                  />
                  <span
                    style={{
                      fontWeight: 500,
                      color: 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {group.name}
                  </span>
                </span>
                <Badge
                  count={groupConnNodes.length}
                  style={{
                    ...badgeStyle(group.color),
                    boxShadow: 'none',
                  }}
                />
              </div>
            </Dropdown>
          </div>
        );
      }

      treeNodes.push({
        key: groupKey,
        title: groupTitle,
        isLeaf: false,
        children: groupConnNodes,
      });
    }

    const ungroupedConnNodes = (groupedConnections['ungrouped'] || [])
      .map((conn) => buildConnNode(conn))
      .filter((n) => n !== null && n !== undefined);

    if (ungroupedConnNodes.length > 0 || !q) {
      for (const node of ungroupedConnNodes) {
        treeNodes.push(node);
      }
    }

    return treeNodes;
  }, [
    groups,
    groupedConnections,
    connections,
    searchText,
    connectionDatabases,
    expandedKeys,
    selectedTableId,
    renamingKey,
    renameValue,
    handlers,
    menus,
    setRenameValue,
    isPro,
    sidebarSurface,
  ]);

  return { treeData };
}
