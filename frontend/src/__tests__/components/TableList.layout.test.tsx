/**
 * 表列表的列宽下限与横向滚动：
 * 打开右侧表详情面板后列表变窄，表名列仍守住 320px 下限不再被硬压截断；
 * 列总宽超出视口时由行滚动区横向滚动，表头留在滚动容器外（规避 WKWebView
 * sticky + contain 错位）并通过 scrollLeft 同步对齐。
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
const getTables = vi.fn();

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  if (!('ResizeObserver' in window)) {
    // @ts-expect-error 测试环境补齐浏览器 API
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const t = (key: string) => key;
  return { ...actual, useTranslation: () => ({ t, i18n: { language: 'zh-CN', t } }) };
});

vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  return { ...actual, App: { ...actual.App, useApp: () => ({ message }) } };
});

vi.mock('../../hooks/useApi', () => ({
  useDatabase: () => ({ getTables }),
}));

import { TableList } from '../../components/TableList';
import { useAppStore } from '../../stores/appStore';
import type { Connection } from '../../stores/appStore';

const connect = (dbType: string) =>
  ({
    id: 'c1',
    name: 'c1',
    db_type: dbType,
    host: 'h',
    port: 3306,
    username: 'u',
    status: 'connected',
    ssh_enabled: false,
    ssl_enabled: false,
    ssl_skip_verify: false,
  }) as unknown as Connection;

const seedTables = () =>
  useAppStore.setState({
    tableDataCache: {
      'c1::appdb': {
        tables: [
          {
            table_name: 'base_collection_params_config_value',
            table_type: 'BASE TABLE',
            comment: '采集参数配置值',
            row_count: 1200,
            data_size: '64 KB',
            engine: 'InnoDB',
          },
        ],
        loaded: true,
        loading: false,
      },
    },
  });

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  getTables.mockResolvedValue([]);
  seedTables();
});

describe('TableList 列宽下限与横向滚动同步', () => {
  it('MySQL 默认 7 列：表名最小 320px，表头与行容器共用 956px 最小宽度且允许横向滚动', () => {
    useAppStore.setState({ connections: [connect('mysql')] });
    render(<TableList connectionId="c1" database="appdb" />);

    const header = screen.getByTestId('tablelist-header');
    const scroller = screen.getByTestId('tablelist-rows-scroller');
    const rowsInner = screen.getByTestId('tablelist-rows-inner');

    expect(header.style.gridTemplateColumns).toContain('minmax(320px, 1.5fr)');
    expect(header.style.gridTemplateColumns).toContain('minmax(140px, 1fr)');
    // 320 + 140 + 80 + 80 + 72 + 120 + 120 + 24(padding) = 956
    expect(rowsInner.style.minWidth).toBe('956px');
    expect(header.style.minWidth).toBe('calc(956px + var(--rows-scrollbar-w, 0px))');
    expect(scroller.style.overflow).toBe('auto');
  });

  it('PG 默认 2 列：最小宽度按表名 + 注释 + 内边距计算（484px）', () => {
    useAppStore.setState({ connections: [connect('postgresql')] });
    render(<TableList connectionId="c1" database="appdb" />);

    const rowsInner = screen.getByTestId('tablelist-rows-inner');
    // 320 + 140 + 24 = 484
    expect(rowsInner.style.minWidth).toBe('484px');
  });

  it('手动覆盖列宽后，表头与行容器最小宽度同步更新', () => {
    localStorage.setItem('tablelist-col-widths', JSON.stringify({ table_name: 420 }));
    useAppStore.setState({ connections: [connect('mysql')] });
    render(<TableList connectionId="c1" database="appdb" />);

    const header = screen.getByTestId('tablelist-header');
    const rowsInner = screen.getByTestId('tablelist-rows-inner');
    // 420 + 140 + 80 + 80 + 72 + 120 + 120 + 24 = 1056
    expect(rowsInner.style.minWidth).toBe('1056px');
    expect(header.style.minWidth).toBe('calc(1056px + var(--rows-scrollbar-w, 0px))');
  });

  it('行区域横向滚动时，表头外层视口同步 scrollLeft', () => {
    useAppStore.setState({ connections: [connect('mysql')] });
    render(<TableList connectionId="c1" database="appdb" />);

    const headerViewport = screen.getByTestId('tablelist-header-viewport');
    const scroller = screen.getByTestId('tablelist-rows-scroller');

    scroller.scrollLeft = 180;
    fireEvent.scroll(scroller);

    expect(headerViewport.scrollLeft).toBe(180);
  });
});
