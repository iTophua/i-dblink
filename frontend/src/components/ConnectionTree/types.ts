import type { DropdownProps } from 'antd';
import type { Connection, ConnectionGroup } from '../../stores/appStore';
import type { ObjectTypeFilter, TableInfo } from '../../types/api';

/**
 * 右键菜单视口对齐配置：
 * antd 默认 bottomLeft 仅启用翻转（adjustY）而未启用平移（shiftY），
 * 窗口中部右键长菜单时上下翻转都会超界导致底部被截断；开启 shiftX/shiftY 可沿视口边缘平移保证完整显示。
 */
export const CONTEXT_MENU_ALIGN: NonNullable<DropdownProps['align']> = {
  offset: [0, 0],
  overflow: {
    adjustX: true,
    adjustY: true,
    shiftX: true,
    shiftY: true,
  },
};

export type ConnectionTreeProps = {
  connections: Connection[];
  groups: ConnectionGroup[];
  selectedId: string | null;
  selectedTableId: string | null;
  onSelect: (id: string | null) => void;
  onTableSelect: (table: string | null, database?: string) => void;
  onObjectTypeSelect?: (objectType: ObjectTypeFilter, database?: string, schema?: string) => void;
  onTableOpen: (tableName: string, database?: string) => void;
  onViewOpen?: (viewName: string, database?: string) => void;
  onOpenDesigner?: (tableName: string, database?: string) => void;
  onOpenViewDefinition?: (viewName: string, database?: string) => void;
  onExpand: (connectionId: string, expanded: boolean) => void;
  /** 取消进行中的连接（网络不通时不必等拨号超时） */
  onCancelConnect?: (connectionId: string) => void;
  collapsed: boolean;
  searchText: string;
  /** 搜索态下用户展开/双击连接节点时自动清除搜索（意图从"找连接"转为"浏览连接"） */
  onClearSearch?: () => void;
  expandedKeys: string[];
  onExpandKeys: (keys: string[]) => void;
  connectionDatabases: Record<
    string,
    {
      database: string;
      tables: TableInfo[];
      loaded: boolean;
      loadFailed?: boolean;
      procedures?: string[];
      functions?: string[];
      triggers?: import('../../types/api').TriggerInfo[];
      sequences?: import('../../types/api').SequenceInfo[];
      routinesLoaded?: boolean;
    }[]
  >;
  isLoading: boolean;
  onConnect: (connectionId: string) => Promise<void> | void;
  onDisconnect: (connectionId: string) => void;
  onEditConnection: (connection: Connection) => void;
  /** 复制连接：打开预填源数据的新增连接对话框，确认后才添加 */
  onCopyConnection?: (connection: Connection) => Promise<void> | void;
  onDeleteConnection: (connectionId: string) => void;
  onNewQuery: (connectionId: string, database?: string) => void;
  /** 双击或右键 NoSQL 叶子库节点（Redis DB / ES 索引 / InfluxDB Bucket 等）时，在右侧打开独立浏览 Tab */
  onBrowseDatabase?: (connectionId: string, database: string) => void;
  /** 库删掉后收尾：关标签页并从树移除 */
  onDatabaseDropped?: (connectionId: string, database: string) => void;
  /** 表 / 集合改名或删掉后收尾：关掉旧名字的数据标签页 */
  onTableRenamed?: (connectionId: string, database: string, oldName: string) => void;
  /** 「表」目录右键新建表 */
  onTableNew?: (database?: string) => void;
  /** 「视图」目录右键新建视图 */
  onViewCreate?: (database?: string) => void;
  onOpenRoutine?: (
    connectionId: string,
    database: string,
    name: string,
    type: 'procedure' | 'function'
  ) => void;
  onOpenTrigger?: (connectionId: string, database: string, name: string) => void;
  onDatabaseExpand: (connectionId: string, database: string) => void;
  onDatabaseRefresh?: (connectionId: string, database: string) => void;
  onDatabaseClose?: (connectionId: string, database: string) => void;
  onDatabaseProperties?: (connectionId: string, databaseName: string) => void;
  onBackupRestore?: (connectionId: string, database: string, mode: 'backup' | 'restore') => void;
  onLoadDatabases?: (connectionId: string) => void;
  onTableExpand: (connectionId: string, database: string, tableName: string) => void;
  onSaveConnection: (data: any) => Promise<void>;
  onSaveGroup: (data: {
    id?: string;
    name: string;
    icon: string;
    color: string;
    parent_id?: string;
  }) => void;
  onDeleteGroup: (id: string) => void;
  onCreateConnection?: () => void;
  onImportConnections?: () => void;
  onBatchManage?: () => void;
  onRefreshConnections?: () => void;
};
