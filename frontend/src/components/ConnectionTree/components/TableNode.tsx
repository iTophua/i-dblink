import React, { useState } from 'react';
import { Dropdown } from 'antd';
import type { MenuProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { TableOutlined, PlayCircleOutlined, SwapOutlined, FileTextOutlined } from '@ant-design/icons';
import type { TableInfo } from '../../../types/api';
import { TABLE_NODE_STYLE, formatRowCount } from '../utils/tableTypeHelpers';
import { qualifiedTableName } from '../../../utils/qualifiedName';
import { isMongoDBType } from '../../../utils/dbTypes';
import { QuickActionButton } from './QuickActionButton';
import { HighlightText } from './HighlightText';
import { CONTEXT_MENU_ALIGN } from '../types';

interface TableNodeProps {
  connId: string;
  database: string;
  table: TableInfo;
  schema?: string;
  /** 连接的库类型：决定表名要不要带 schema（PG 系、SQL Server 要） */
  dbType?: string;
  selectedTableId: string | null;
  searchQuery?: string;
  onTableClick: (tableName: string, database: string, schema?: string) => void;
  onTableOpen: (tableName: string, database: string) => void;
  onContextMenu: (connId: string, tableName: string, database?: string) => MenuProps;
  onNewQuery: (connId: string, database?: string) => void;
}

export const TableNode = React.memo<TableNodeProps>(
  ({
    connId,
    database,
    table,
    schema,
    dbType,
    selectedTableId,
    searchQuery,
    onTableClick,
    onTableOpen,
    onContextMenu,
    onNewQuery,
  }) => {
    const { t } = useTranslation();
    const [hovered, setHovered] = useState(false);
    const isMongo = isMongoDBType(dbType);
    // 打开数据页、右键菜单都用带 schema 的名字：不带的话 PG 按 search_path 找同名表，
    // 打开（和改）的可能是别的 schema 里的表
    const fullName = qualifiedTableName(table.table_name, schema, dbType);
    const isSelected = selectedTableId === table.table_name || selectedTableId === fullName;
    const backgroundColor = isSelected
      ? 'var(--row-selected-bg)'
      : hovered
        ? 'var(--row-hover-bg)'
        : 'transparent';

    return (
      <Dropdown menu={onContextMenu(connId, fullName, database)} trigger={['contextMenu']} align={CONTEXT_MENU_ALIGN}>
        <span
          style={{
            ...TABLE_NODE_STYLE,
            width: '100%',
            background: backgroundColor,
            border: isSelected ? '1px solid var(--row-selected-bg)' : '1px solid transparent',
          }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onClick={(e) => {
            e.stopPropagation();
            onTableClick(fullName, database, schema);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onTableOpen(fullName, database);
          }}
          data-testid={`table-node-${table.table_name}`}
        >
          {isMongo ? (
            <FileTextOutlined style={{ color: 'var(--color-success)', fontSize: 12 }} />
          ) : (
            <TableOutlined style={{ color: 'var(--color-info)', fontSize: 12 }} />
          )}
          <span
            style={{
              fontSize: 13,
              fontFamily: 'var(--font-family-code)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            <HighlightText text={table.table_name} query={searchQuery} />
          </span>
          {table.row_count != null && (
            <span
              style={{
                fontSize: 11,
                color: 'var(--text-tertiary)',
                marginLeft: 'auto',
                paddingLeft: 8,
                fontFamily: 'var(--font-family-numeric)',
                fontVariantNumeric: 'tabular-nums',
                flexShrink: 0,
              }}
            >
              {formatRowCount(table.row_count)}
            </span>
          )}
          {hovered && (
            <>
              <QuickActionButton
                icon={<PlayCircleOutlined />}
                tooltip={isMongo ? t('common.mongodb.openConsole') : t('common.newQueryTooltip')}
                visible={hovered}
                onClick={(e) => {
                  e.stopPropagation();
                  onNewQuery(connId, database);
                }}
              />
              <QuickActionButton
                icon={<SwapOutlined style={{ fontSize: 10 }} />}
                tooltip={isMongo ? t('common.mongodb.browseDocuments') : t('common.viewDataTooltip')}
                visible={hovered}
                onClick={(e) => {
                  e.stopPropagation();
                  onTableOpen(fullName, database);
                }}
              />
            </>
          )}
        </span>
      </Dropdown>
    );
  }
);
