import React, { type JSX, useCallback } from 'react';
import { Layout, Button, Dropdown, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { useTranslation } from 'react-i18next';
import { useThemeColors } from '../../hooks/useThemeColors';
import {
  PlusOutlined,
  ReloadOutlined,
  PlayCircleOutlined,
  SaveOutlined,
  DownloadOutlined,
  ImportOutlined,
  SettingOutlined,
  SunOutlined,
  MoonOutlined,
  LinkOutlined,
  DisconnectOutlined,
  CodeOutlined,
  ConsoleSqlOutlined,
  SyncOutlined,
  SwapOutlined,
  DiffOutlined,
  DashboardOutlined,
  HistoryOutlined,
  FolderOpenOutlined,
  SearchOutlined,
  RobotOutlined,
  LayoutOutlined,
  ApartmentOutlined,
} from '@ant-design/icons';
import { getShortcutMenuLabel, isMacOS } from '../../constants/menuShortcuts';
import { useSettingsStore } from '../../stores/settingsStore';
import { useAIStore } from '../../stores/aiStore';
import { useAIChatStore } from '../../stores/aiChatStore';
import { isNoSQLType } from '../../utils/dbTypes';
import { SidebarToolbox } from './SidebarToolbox';

type ToolbarStyle = React.CSSProperties;

const { Header } = Layout;

interface ToolbarProps {
  /** 侧边栏是否已折叠（用于切换图标） */
  sidebarCollapsed?: boolean;
  /** 点击折叠/展开按钮的回调 */
  onToggleSidebar?: () => void;
  /** bar：独立工具栏（非 mac）；inline：合并进标签栏（mac 通高侧栏布局） */
  variant?: 'bar' | 'inline';
  /** inline 变体的挂载位：left 放视图控制（侧栏开关），right 放文档动作 */
  slot?: 'left' | 'right';
  /** 当前选中的数据库连接类型（NoSQL 时主按钮文案切为「打开控制台」） */
  selectedDbType?: string;
}

export function Toolbar({
  sidebarCollapsed,
  onToggleSidebar,
  variant = 'bar',
  slot = 'right',
  selectedDbType,
}: ToolbarProps = {}): JSX.Element {
  const tc = useThemeColors();
  const isDarkMode = tc.isDark;
  const { t } = useTranslation();
  // selector 必须返回稳定引用：`s.settings.shortcuts || {}` 会在字段缺失时
  // 每次快照都新建对象，触发 useSyncExternalStore 无限重渲染（React 崩溃），
  // 兜底 || {} 放到组件体内做
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts) || {};
  const isMac = isMacOS();
  const aiReady = useAIStore((s) => s.ready);
  const setChatPanelVisible = useAIChatStore((s) => s.setPanelVisible);

  const getLabel = (key: string, text: string) =>
    `${text}${getShortcutMenuLabel(key, shortcuts, isMac)}`;

  const handleMenuAction = useCallback((action: string) => {
    window.dispatchEvent(new CustomEvent('menu-action', { detail: { action } }));
  }, []);

  const handleToggleTheme = useCallback(() => {
    window.dispatchEvent(new CustomEvent('menu-action', { detail: { action: 'toggle-theme' } }));
  }, []);

  const toolbarStyle: ToolbarStyle = {
    height: 44,
    lineHeight: '44px',
    // 工具栏用比卡片深半档的 toolbar 底色，和内容区拉开「窗口骨架」层次
    background: 'var(--background-toolbar)',
    borderBottom: '1px solid var(--border-color)',
    // 通高侧栏布局下，红绿灯落在侧栏上，工具栏仅在侧栏折叠时才需要避让
    padding: isMac && sidebarCollapsed ? '0 12px 0 92px' : '0 12px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexShrink: 0,
  };

  const dividerStyle: React.CSSProperties = {
    width: 1,
    height: 20,
    background: 'var(--border-color)',
    margin: '0 10px',
  };

  const fileMenuItems: MenuProps['items'] = [
    {
      key: 'new-connection',
      icon: <PlusOutlined />,
      label: getLabel('new-connection', t('common.newConnectionLabel')),
    },
    {
      key: 'open-sql-file',
      icon: <FolderOpenOutlined />,
      label: getLabel('open-sql-file', t('common.openSqlFile')),
    },
    { type: 'divider' },
    { key: 'save', icon: <SaveOutlined />, label: getLabel('save', t('common.saveLabel')) },
    { key: 'save-as', label: getLabel('save-as', t('common.saveAs')) },
    { type: 'divider' },
    {
      key: 'import-connections',
      icon: <ImportOutlined />,
      label: getLabel('import', t('common.toolbox.importExportConnections')),
    },
    { type: 'divider' },
    { key: 'exit', label: getLabel('exit', t('common.exitLabel')) },
  ];

  const editMenuItems: MenuProps['items'] = [
    {
      key: 'undo',
      label: getLabel('undo', t('common.undoLabel')),
      icon: <span style={{ fontFamily: 'monospace' }}>↩</span>,
    },
    {
      key: 'redo',
      label: getLabel('redo', t('common.redoLabel')),
      icon: <span style={{ fontFamily: 'monospace' }}>↪</span>,
    },
    { type: 'divider' },
    { key: 'cut', label: getLabel('cut', t('common.cutLabel')) },
    { key: 'copy', label: getLabel('copy', t('common.copyLabel')) },
    { key: 'paste', label: getLabel('paste', t('common.pasteLabel')) },
    { key: 'select-all', label: getLabel('select-all', t('common.selectAllLabel')) },
  ];

  const viewMenuItems: MenuProps['items'] = [
    {
      key: 'refresh',
      icon: <ReloadOutlined />,
      label: getLabel('refresh', t('common.refreshLabel')),
    },
    {
      key: 'toggle-sidebar',
      icon: <LayoutOutlined />,
      label: getLabel('toggle-sidebar', t('common.toolbox.toggleSidebar')),
    },
    { type: 'divider' },
    { key: 'zoom-in', label: getLabel('zoom-in', t('common.zoomInLabel')) },
    { key: 'zoom-out', label: getLabel('zoom-out', t('common.zoomOutLabel')) },
    { key: 'zoom-reset', label: getLabel('zoom-reset', t('common.actualSizeLabel')) },
    { type: 'divider' },
    { key: 'fullscreen', label: getLabel('fullscreen', t('common.fullscreenLabel')) },
  ];

  const connectionMenuItems: MenuProps['items'] = [
    {
      key: 'new-query',
      icon: <CodeOutlined />,
      label: getLabel('new-query', t('common.sqlEditor.newQuery')),
    },
    {
      key: 'execute-query',
      icon: <PlayCircleOutlined />,
      label: getLabel('execute-query', t('common.executeQuery')),
    },
    { type: 'divider' },
    {
      key: 'connect-selected',
      icon: <LinkOutlined />,
      label: getLabel('connect-selected', t('common.connectSelected')),
    },
    {
      key: 'disconnect',
      icon: <DisconnectOutlined />,
      label: getLabel('disconnect', t('common.disconnect')),
    },
    {
      key: 'disconnect-all',
      label: getLabel('close-all', t('common.toolbox.disconnectAll')),
    },
  ];

  const toolsMenuItems: MenuProps['items'] = [
    {
      key: 'data-migration',
      icon: <SwapOutlined />,
      label: t('common.toolbox.dataMigration'),
    },
    {
      key: 'data-sync',
      icon: <SyncOutlined />,
      label: t('common.toolbox.dataSync'),
    },
    {
      key: 'schema-compare',
      icon: <DiffOutlined />,
      label: t('common.toolbox.schemaCompare'),
    },
    {
      key: 'dump-sql',
      icon: <DownloadOutlined />,
      label: t('common.toolbox.dumpSql'),
    },
    { type: 'divider' },
    {
      key: 'model-designer',
      icon: <ApartmentOutlined />,
      label: t('common.toolbox.erDiagram'),
    },
    {
      key: 'connection-monitor',
      icon: <DashboardOutlined />,
      label: t('common.toolbox.connectionMonitor'),
    },
    {
      key: 'operation-log',
      icon: <HistoryOutlined />,
      label: t('common.toolbox.operationLog'),
    },
    { type: 'divider' },
    {
      key: 'command-palette',
      icon: <SearchOutlined />,
      label: getLabel('command-palette', t('common.toolbox.commandPalette')),
    },
    {
      key: 'search',
      label: getLabel('search', t('common.mainLayout.globalSearch')),
    },
    { type: 'divider' },
    { key: 'options', icon: <SettingOutlined />, label: getLabel('options', t('common.options')) },
  ];

  const helpMenuItems: MenuProps['items'] = [
    { key: 'documentation', label: t('common.toolbox.docsHomepage') },
    { key: 'report-issue', label: t('common.toolbox.reportIssue') },
    { type: 'divider' },
    { key: 'check-update', label: t('common.checkUpdateLabel') },
    { key: 'about', label: t('common.aboutLabel') },
  ];

  const buttonStyle: React.CSSProperties = {
    fontSize: 13,
    color: 'var(--text-secondary)',
  };

  // 品牌区已移至通高侧栏顶部（MainLayout 的拖拽条），工具栏只保留操作按钮
  // 视图控制：侧栏显隐（合并行时挂在标签栏最左，紧邻它控制的对象）
  const renderSidebarToggle = () =>
    onToggleSidebar ? (
      <Tooltip title={sidebarCollapsed ? t('common.expand') : t('common.collapse')}>
        <Button
          type="text"
          size="small"
          icon={<LayoutOutlined />}
          onClick={onToggleSidebar}
          data-testid="toolbar-toggle-sidebar"
          style={{
            borderRadius: 6,
            color: sidebarCollapsed ? 'var(--text-tertiary)' : 'var(--color-primary)',
          }}
          aria-label={sidebarCollapsed ? t('common.expand') : t('common.collapse')}
        />
      </Tooltip>
    ) : null;

  // 连接管理：属于侧栏职责，独立工具栏（非 mac）保留，合并行模式不放标签栏
  const renderNewConnection = () => (
    <Button
      type="primary"
      size="small"
      icon={<PlusOutlined />}
      onClick={() => handleMenuAction('new-connection')}
      data-testid="toolbar-new-connection"
      style={{
        borderRadius: 6,
        fontWeight: 500,
        fontSize: 12,
        height: 26,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
      }}
    >
      {t('common.newConnectionBtn')}
    </Button>
  );

  // 文档级主操作：合并行时是标签栏里唯一的实心按钮（NoSQL 连接显示「打开控制台」）
  const isNoSQLActive = isNoSQLType(selectedDbType);
  const renderNewQuery = (primary: boolean) => (
    <Button
      type={primary ? 'primary' : 'text'}
      size="small"
      icon={isNoSQLActive ? <CodeOutlined /> : <ConsoleSqlOutlined />}
      onClick={() => handleMenuAction('new-query')}
      data-testid="toolbar-new-query"
      className={primary ? undefined : 'toolbar-btn'}
      style={{
        borderRadius: 6,
        fontWeight: 500,
        fontSize: 12,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        ...(primary ? { height: 26 } : null),
      }}
    >
      {isNoSQLActive ? t('common.openConsoleBtn') : t('common.newQueryBtn')}
    </Button>
  );

  // 独立工具栏（非 mac）：视图 + 连接 + 文档三个动作横向排列
  const renderToolbarButtons = () => (
    <>
      {renderSidebarToggle()}
      {renderNewConnection()}
      {renderNewQuery(false)}
    </>
  );

  const renderAppButtons = () => (
    <>
      <Tooltip title={aiReady ? t('common.ai') : t('common.aiSettings.notConfigured')}>
        <Button
          type="text"
          size="small"
          icon={<RobotOutlined />}
          onClick={() => setChatPanelVisible(true)}
          data-testid="toolbar-ai"
          style={{
            borderRadius: 6,
            color: aiReady ? 'var(--color-primary)' : 'var(--text-tertiary)',
          }}
          aria-label={aiReady ? t('common.ai') : t('common.aiSettings.notConfigured')}
        />
      </Tooltip>
      <SidebarToolbox variant="icon" />
      <div style={dividerStyle} />
      <Tooltip title={isDarkMode ? t('common.lightMode') : t('common.darkMode')}>
        <Button
          type="text"
          size="small"
          icon={isDarkMode ? <SunOutlined /> : <MoonOutlined />}
          onClick={handleToggleTheme}
          data-testid="toolbar-theme-toggle"
          style={{ borderRadius: 6, color: 'var(--text-secondary)' }}
          aria-label={isDarkMode ? t('common.lightMode') : t('common.darkMode')}
        />
      </Tooltip>
      <Tooltip title={t('common.options')}>
        <Button
          type="text"
          size="small"
          icon={<SettingOutlined />}
          onClick={() => handleMenuAction('options')}
          data-testid="toolbar-settings"
          style={{ borderRadius: 6, color: 'var(--text-secondary)' }}
          aria-label={t('common.options')}
        />
      </Tooltip>
    </>
  );

  // inline 变体：合并行模式只保留文档级操作（侧栏开关 / 新建连接 / 新建查询）；
  // 设置、明暗、快捷键等全局偏好移到侧栏底部（SidebarAppControls）
  if (variant === 'inline') {
    // 左槽：紧跟标签之前的视图控制；右槽：标签栏唯一的文档级主操作
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          paddingRight: slot === 'left' ? 6 : 0,
        }}
      >
        {slot === 'left' ? renderSidebarToggle() : renderNewQuery(true)}
      </div>
    );
  }

  return (
    <>
      <Header style={toolbarStyle} className="toolbar-enhanced toolbar-drag-region">
        <div className="toolbar-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {!isMac && (
            <>
              <Dropdown
                menu={{ items: fileMenuItems, onClick: ({ key }) => handleMenuAction(key) }}
                trigger={['click']}
              >
                <Button type="text" size="small" style={buttonStyle} className="toolbar-btn">
                  {t('common.fileMenu')}
                </Button>
              </Dropdown>
              <Dropdown
                menu={{ items: editMenuItems, onClick: ({ key }) => handleMenuAction(key) }}
                trigger={['click']}
              >
                <Button type="text" size="small" style={buttonStyle} className="toolbar-btn">
                  {t('common.editMenu')}
                </Button>
              </Dropdown>
              <Dropdown
                menu={{ items: viewMenuItems, onClick: ({ key }) => handleMenuAction(key) }}
                trigger={['click']}
              >
                <Button type="text" size="small" style={buttonStyle} className="toolbar-btn">
                  {t('common.viewMenu')}
                </Button>
              </Dropdown>
              <Dropdown
                menu={{ items: connectionMenuItems, onClick: ({ key }) => handleMenuAction(key) }}
                trigger={['click']}
              >
                <Button type="text" size="small" style={buttonStyle} className="toolbar-btn">
                  {t('common.connectionMenu')}
                </Button>
              </Dropdown>
              <Dropdown
                menu={{ items: toolsMenuItems, onClick: ({ key }) => handleMenuAction(key) }}
                trigger={['click']}
              >
                <Button type="text" size="small" style={buttonStyle} className="toolbar-btn">
                  {t('common.toolsMenu')}
                </Button>
              </Dropdown>
              <Dropdown
                menu={{ items: helpMenuItems, onClick: ({ key }) => handleMenuAction(key) }}
                trigger={['click']}
              >
                <Button type="text" size="small" style={buttonStyle} className="toolbar-btn">
                  {t('common.helpMenu')}
                </Button>
              </Dropdown>
              <div style={dividerStyle} />
            </>
          )}
          {renderToolbarButtons()}
        </div>
        <div className="toolbar-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {renderAppButtons()}
        </div>
      </Header>
    </>
  );
}

export default Toolbar;

/** 侧栏底部全局入口：AI / 工具箱 / 明暗 / 设置
 *  带文字标签的 44px 工具条——将跨库迁移、数据/结构同步等工具收拢到统一浮层入口 */
export function SidebarAppControls(): JSX.Element {
  const { t } = useTranslation();
  const tc = useThemeColors();
  const isDarkMode = tc.isDark;
  const aiReady = useAIStore((s) => s.ready);
  const setChatPanelVisible = useAIChatStore((s) => s.setPanelVisible);

  const dispatch = (action: string) =>
    window.dispatchEvent(new CustomEvent('menu-action', { detail: { action } }));

  const itemStyle: React.CSSProperties = {
    height: 30,
    padding: '0 8px',
    borderRadius: 'var(--radius-control)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    color: 'var(--text-secondary)',
    // 与侧栏搜索框/树文本统一 12px，11px 在 44px 栏里显得发虚
    fontSize: 12,
    cursor: 'pointer',
    flexShrink: 0,
    whiteSpace: 'nowrap',
    transition: 'background 0.15s ease, color 0.15s ease',
  };

  const renderButton = (it: {
    key: string;
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
    title: string;
    active?: boolean;
    testId: string;
    tooltipPlacement?: 'top' | 'topLeft' | 'topRight';
    tooltipOffset?: [number, number];
  }) => (
    <Tooltip
      key={it.key}
      title={it.title}
      placement={it.tooltipPlacement ?? 'top'}
      align={it.tooltipOffset ? { offset: it.tooltipOffset } : undefined}
    >
      {/* 用真正的 <button>：保证键盘可达性 */}
      <button
        type="button"
        className="hoverable"
        onClick={it.onClick}
        data-testid={it.testId}
        aria-label={it.title}
        style={{
          ...itemStyle,
          background: 'none',
          border: 'none',
          color: it.active ? 'var(--color-primary)' : 'var(--text-secondary)',
        }}
      >
        <span style={{ fontSize: 15, display: 'inline-flex' }} aria-hidden="true">
          {it.icon}
        </span>
        {it.label}
      </button>
    </Tooltip>
  );

  return (
    <div
      className="toolbar-no-drag"
      style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%' }}
    >
      {/* 左侧「AI / 工具箱」，右侧「外观 / 设置」：两组各自紧凑排列 */}
      {renderButton({
        key: 'ai',
        icon: <RobotOutlined />,
        label: t('common.toolbox.aiShort'),
        onClick: () => setChatPanelVisible(true),
        title: aiReady ? t('common.ai') : t('common.aiSettings.notConfigured'),
        active: aiReady,
        testId: 'sidebar-ai',
        tooltipPlacement: 'topLeft',
        tooltipOffset: [6, 0],
      })}
      <SidebarToolbox variant="sidebar" />
      <span style={{ flex: 1 }} />
      {renderButton({
        key: 'theme',
        icon: isDarkMode ? <SunOutlined /> : <MoonOutlined />,
        label: isDarkMode ? t('common.themeLightShort') : t('common.themeDarkShort'),
        onClick: () => dispatch('toggle-theme'),
        title: isDarkMode ? t('common.switchToLightMode') : t('common.switchToDarkMode'),
        testId: 'sidebar-theme-toggle',
      })}
      {renderButton({
        key: 'settings',
        icon: <SettingOutlined />,
        label: t('common.settingsLabel'),
        onClick: () => dispatch('options'),
        title: t('common.options'),
        testId: 'sidebar-settings',
        tooltipPlacement: 'topRight',
      })}
    </div>
  );
}

/** 品牌区（logo + iDBLink）：挂在通高侧栏顶部的拖拽条内，红绿灯右侧 */
export function ToolbarBrand(): JSX.Element {
  return (
    <div
      className="toolbar-no-drag"
      style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}
    >
      <div
        className="brand-mark"
        style={{
          width: 22,
          height: 22,
          borderRadius: 6,
          background: 'var(--color-primary)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
          <path
            d="M12 2L2 7L12 12L22 7L12 2Z"
            stroke="white"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.95"
          />
          <path
            d="M2 17L12 22L22 17"
            stroke="white"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.7"
          />
          <path
            d="M2 12L12 17L22 12"
            stroke="white"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity="0.5"
          />
        </svg>
      </div>
      <span
        style={{
          fontSize: 13,
          fontWeight: 600,
          color: 'var(--text-primary)',
          letterSpacing: 0.2,
          whiteSpace: 'nowrap',
        }}
      >
        iDBLink
      </span>
    </div>
  );
}
