import React, { useState } from 'react';
import { Popover, Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  ToolOutlined,
  SwapOutlined,
  SyncOutlined,
  DiffOutlined,
  ApartmentOutlined,
  DashboardOutlined,
  HistoryOutlined,
  FileTextOutlined,
  PlayCircleOutlined,
  DownloadOutlined,
  ImportOutlined,
  SearchOutlined,
  KeyOutlined,
  RightOutlined,
} from '@ant-design/icons';

interface SidebarToolboxProps {
  /** 侧栏底栏（带文字）或顶部工具栏（纯图标） */
  variant?: 'sidebar' | 'icon';
}

interface ToolboxItem {
  action: string;
  icon: React.ReactNode;
  titleKey: string;
  descKey: string;
}

const DATA_ENGINEERING_ITEMS: ToolboxItem[] = [
  {
    action: 'data-migration',
    icon: <SwapOutlined />,
    titleKey: 'common.toolbox.dataMigration',
    descKey: 'common.toolbox.dataMigrationDesc',
  },
  {
    action: 'data-sync',
    icon: <SyncOutlined />,
    titleKey: 'common.toolbox.dataSync',
    descKey: 'common.toolbox.dataSyncDesc',
  },
  {
    action: 'schema-compare',
    icon: <DiffOutlined />,
    titleKey: 'common.toolbox.schemaCompare',
    descKey: 'common.toolbox.schemaCompareDesc',
  },
  {
    action: 'dump-sql',
    icon: <DownloadOutlined />,
    titleKey: 'common.toolbox.dumpSql',
    descKey: 'common.toolbox.dumpSqlDesc',
  },
];

const ANALYSIS_OPS_ITEMS: ToolboxItem[] = [
  {
    action: 'model-designer',
    icon: <ApartmentOutlined />,
    titleKey: 'common.toolbox.erDiagram',
    descKey: 'common.toolbox.erDiagramDesc',
  },
  {
    action: 'connection-monitor',
    icon: <DashboardOutlined />,
    titleKey: 'common.toolbox.connectionMonitor',
    descKey: 'common.toolbox.connectionMonitorDesc',
  },
  {
    action: 'operation-log',
    icon: <HistoryOutlined />,
    titleKey: 'common.toolbox.operationLog',
    descKey: 'common.toolbox.operationLogDesc',
  },
];

const QUICK_TOOLS: Array<{ action: string; icon: React.ReactNode; titleKey: string }> = [
  {
    action: 'generate-doc',
    icon: <FileTextOutlined />,
    titleKey: 'common.toolbox.generateDoc',
  },
  {
    action: 'run-sql-file',
    icon: <PlayCircleOutlined />,
    titleKey: 'common.toolbox.runSqlFile',
  },
  {
    action: 'import-connections',
    icon: <ImportOutlined />,
    titleKey: 'common.toolbox.importExportConnections',
  },
  {
    action: 'command-palette',
    icon: <SearchOutlined />,
    titleKey: 'common.toolbox.commandPalette',
  },
];

export function SidebarToolbox({ variant = 'sidebar' }: SidebarToolboxProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const triggerAction = (action: string) => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent('menu-action', { detail: { action } }));
  };

  const panelContent = (
    <div className="toolbox-panel" data-testid="sidebar-toolbox-panel" role="menu">
      <div className="toolbox-section">
        <div className="toolbox-section-title">{t('common.toolbox.dataEngineering')}</div>
        <div className="toolbox-list">
          {DATA_ENGINEERING_ITEMS.map((item) => (
            <button
              key={item.action}
              type="button"
              role="menuitem"
              className="toolbox-item"
              data-testid={`toolbox-item-${item.action}`}
              onClick={() => triggerAction(item.action)}
            >
              <span className="toolbox-item-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="toolbox-item-text">
                <span className="toolbox-item-title">{t(item.titleKey)}</span>
                <span className="toolbox-item-desc">{t(item.descKey)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="toolbox-section">
        <div className="toolbox-section-title">{t('common.toolbox.analysisOps')}</div>
        <div className="toolbox-list">
          {ANALYSIS_OPS_ITEMS.map((item) => (
            <button
              key={item.action}
              type="button"
              role="menuitem"
              className="toolbox-item"
              data-testid={`toolbox-item-${item.action}`}
              onClick={() => triggerAction(item.action)}
            >
              <span className="toolbox-item-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="toolbox-item-text">
                <span className="toolbox-item-title">{t(item.titleKey)}</span>
                <span className="toolbox-item-desc">{t(item.descKey)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="toolbox-section">
        <div className="toolbox-section-title">{t('common.toolbox.quickTools')}</div>
        <div className="toolbox-quick-grid">
          {QUICK_TOOLS.map((item) => (
            <button
              key={item.action}
              type="button"
              role="menuitem"
              className="toolbox-quick-btn"
              data-testid={`toolbox-item-${item.action}`}
              onClick={() => triggerAction(item.action)}
            >
              <span style={{ fontSize: 13, display: 'inline-flex' }} aria-hidden="true">
                {item.icon}
              </span>
              <span className="toolbox-quick-label">{t(item.titleKey)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="toolbox-footer">
        <button
          type="button"
          role="menuitem"
          className="toolbox-footer-btn"
          data-testid="toolbox-item-shortcuts"
          onClick={() => triggerAction('open-shortcuts-settings')}
        >
          <KeyOutlined aria-hidden="true" />
          <span>{t('common.toolbox.shortcutsSettings')}</span>
          <RightOutlined className="toolbox-footer-arrow" aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  const label = t('common.toolbox.trigger');
  const tooltip = t('common.toolbox.tooltip');

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement={variant === 'sidebar' ? 'topLeft' : 'bottomRight'}
      arrow={false}
      classNames={{ root: 'sidebar-toolbox-popover' }}
      content={panelContent}
    >
      <Tooltip
        title={open ? '' : tooltip}
        placement={variant === 'sidebar' ? 'topLeft' : 'bottom'}
      >
        <button
          type="button"
          className="hoverable"
          data-testid={variant === 'sidebar' ? 'sidebar-tools' : 'toolbar-tools'}
          aria-label={tooltip}
          aria-haspopup="menu"
          aria-expanded={open}
          style={
            variant === 'sidebar'
              ? {
                  height: 30,
                  padding: '0 8px',
                  borderRadius: 'var(--radius-control)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  fontSize: 12,
                  cursor: 'pointer',
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                  border: 'none',
                  background: open ? 'var(--color-primary-alpha-15)' : 'none',
                  color: open ? 'var(--color-primary)' : 'var(--text-secondary)',
                  transition: 'background 0.15s ease, color 0.15s ease',
                }
              : {
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 14,
                  cursor: 'pointer',
                  border: 'none',
                  background: open ? 'var(--color-primary-alpha-15)' : 'none',
                  color: open ? 'var(--color-primary)' : 'var(--text-secondary)',
                  transition: 'background 0.15s ease, color 0.15s ease',
                }
          }
        >
          <span style={{ fontSize: 15, display: 'inline-flex' }} aria-hidden="true">
            <ToolOutlined />
          </span>
          {variant === 'sidebar' ? label : null}
        </button>
      </Tooltip>
    </Popover>
  );
}
