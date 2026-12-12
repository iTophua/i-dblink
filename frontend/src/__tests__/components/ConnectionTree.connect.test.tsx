/**
 * 连接树上的三件事：
 *
 * 1. 未连接的连接带展开箭头，点箭头 = 连接。以前它是叶子节点，只能双击或右键连接，树上没有提示。
 *    没连上时要把刚展开的箭头收回去——节点下面没有子项，留着一个空心的展开态会让人以为库是空的。
 * 2. 分组名用文字色，分组色只上图标和徽标；徽标里的数字要读得出来（色板里的橙、青配白字不到 3:1）。
 * 3. 已加载的库名不再染成 success 绿（浅色模式下只有 2.2–3.2:1），只靠字重区分。
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const t = (key: string) => key;
  return { ...actual, useTranslation: () => ({ t, i18n: { language: 'zh-CN', t } }) };
});

import { EnhancedConnectionTree } from '../../components/ConnectionTree/EnhancedConnectionTree';
import type { Connection, ConnectionGroup } from '../../stores/appStore';
import {
  GROUP_ICON_ITEMS,
  groupIconFor,
} from '../../components/ConnectionTree/components/groupIconItems';
import { badgeColorsFor } from '../../utils/colorContrast';

type TreeProps = React.ComponentProps<typeof EnhancedConnectionTree>;
type DatabaseEntry = TreeProps['connectionDatabases'][string][number];

const GROUP: ConnectionGroup = {
  id: 'prod',
  name: '生产环境',
  icon: '🖥️',
  color: '#F59E0B',
  parent_id: undefined,
};

const connection = (status: Connection['status']): Connection =>
  ({
    id: 'c1',
    name: '主库',
    db_type: 'mysql',
    host: 'h',
    port: 3306,
    username: 'u',
    status,
    group_id: 'prod',
    tables: {},
  }) as unknown as Connection;

const LOADED_DB: DatabaseEntry = {
  database: 'shop',
  tables: [{ table_name: 'users', table_type: 'BASE TABLE' }],
  loaded: true,
  procedures: [],
  functions: [],
  routinesLoaded: false,
};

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

const noop = () => {};

/** 展开状态由外面控制（和 MainLayout 里一样），才能验证「没连上就收回去」 */
function Harness({
  connectSucceeds,
  initialStatus = 'disconnected',
}: {
  connectSucceeds: boolean;
  initialStatus?: Connection['status'];
}) {
  const [status, setStatus] = useState<Connection['status']>(initialStatus);
  const [expandedKeys, setExpandedKeys] = useState<string[]>(['group-prod']);
  const onConnect = vi.fn(async () => {
    if (connectSucceeds) setStatus('connected');
  });
  return (
    <>
      <EnhancedConnectionTree
        connections={[connection(status)]}
        groups={[GROUP]}
        selectedId={null}
        selectedTableId={null}
        onSelect={noop}
        onTableSelect={noop}
        onTableOpen={noop}
        onExpand={noop}
        collapsed={false}
        searchText=""
        expandedKeys={expandedKeys}
        onExpandKeys={setExpandedKeys}
        connectionDatabases={{ c1: [LOADED_DB] }}
        isLoading={false}
        onConnect={onConnect}
        onDisconnect={noop}
        onEditConnection={noop}
        onDeleteConnection={noop}
        onNewQuery={noop}
        onDatabaseExpand={noop}
        onTableExpand={noop}
        onSaveConnection={async () => {}}
        onSaveGroup={async () => {}}
        onDeleteGroup={noop}
      />
      <span data-testid="keys">{expandedKeys.join(',')}</span>
    </>
  );
}

const rowOf = (label: string) =>
  screen.getByText(label).closest('.ant-tree-treenode') as HTMLElement;
const switcherOf = (label: string) =>
  rowOf(label).querySelector('.ant-tree-switcher') as HTMLElement;
const keys = () => screen.getByTestId('keys').textContent;

describe('未连接的连接：点箭头 = 连接', () => {
  it('有展开箭头，不是叶子节点', () => {
    render(<Harness connectSucceeds={false} />);
    const switcher = switcherOf('主库');
    expect(switcher).toBeTruthy();
    expect(switcher.className).not.toContain('ant-tree-switcher-noop');
  });

  it('连上之后保持展开', async () => {
    render(<Harness connectSucceeds />);
    await act(async () => {
      fireEvent.click(switcherOf('主库'));
    });
    expect(keys()).toContain('c1');
    // 连上之后下面列出了库
    expect(screen.getByText('shop')).toBeTruthy();
    expect(switcherOf('主库').className).toContain('ant-tree-switcher_open');
  });

  it('没连上就把刚展开的箭头收回去，不留空心的展开态', async () => {
    render(<Harness connectSucceeds={false} />);
    await act(async () => {
      fireEvent.click(switcherOf('主库'));
    });
    expect(screen.getByTestId('keys').textContent).toBe('group-prod');
    expect(switcherOf('主库').className).not.toContain('ant-tree-switcher_open');
    expect(screen.queryByText('shop')).toBeNull();
  });
});

describe('未连接的连接：双击', () => {
  // 双击一直都能连接；这里补的是「没连上就别展开」
  it('没连上时不展开', async () => {
    render(<Harness connectSucceeds={false} />);
    await act(async () => {
      fireEvent.doubleClick(screen.getByTestId('connection-item-c1'));
    });
    expect(screen.getByTestId('keys').textContent).toBe('group-prod');
  });

  it('连上之后展开并列出库', async () => {
    render(<Harness connectSucceeds />);
    await act(async () => {
      fireEvent.doubleClick(screen.getByTestId('connection-item-c1'));
    });
    expect(screen.getByTestId('keys').textContent).toContain('c1');
    expect(screen.getByText('shop')).toBeTruthy();
  });
});

describe('正在连接时', () => {
  it('再点箭头不会重复发起连接', async () => {
    render(<Harness connectSucceeds initialStatus="loading" />);
    await act(async () => {
      fireEvent.click(switcherOf('主库'));
    });
    // 没有发起连接：状态不会变成已连接，展开状态也不动
    expect(screen.getByTestId('keys').textContent).toBe('group-prod');
    expect(screen.queryByText('shop')).toBeNull();
  });
});

describe('分组标题', () => {
  it('名字用文字色而不是分组色', () => {
    render(<Harness connectSucceeds={false} />);
    const name = screen.getByText('生产环境');
    expect(name.getAttribute('style')).toContain('var(--text-primary)');
    expect(name.getAttribute('style')).not.toContain('#F59E0B');
  });

  it('存库的 emoji 换成了线性图标，树上不再出现 emoji 字符', () => {
    render(<Harness connectSucceeds={false} />);
    const row = rowOf('生产环境');
    expect(row.textContent).not.toContain('🖥');
    expect(row.querySelector('.ant-tree-node-content-wrapper svg')).toBeTruthy();
  });

  it('徽标里的数字在分组色上读得出来（≥ 4.5:1）', () => {
    render(<Harness connectSucceeds={false} />);
    const badge = rowOf('生产环境').querySelector('.ant-badge-count') as HTMLElement;
    const { bg, fg, ratio } = badgeColorsFor(GROUP.color);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    // 浏览器把内联样式里的十六进制色规范成 rgb()
    const asRgb = (hex: string) => {
      const [r, g, b] = hex.match(/\w\w/g)!.map((x) => parseInt(x, 16));
      return `rgb(${r}, ${g}, ${b})`;
    };
    expect(badge.style.backgroundColor).toBe(asRgb(bg));
    expect(badge.style.color).toBe(asRgb(fg));
  });
});

describe('已加载的库', () => {
  it('库名不染 success 绿，只靠字重区分', async () => {
    render(<Harness connectSucceeds />);
    await act(async () => {
      fireEvent.click(switcherOf('主库'));
    });
    expect(screen.queryByText('shop')).toBeTruthy();
    const style = screen.getByText('shop').getAttribute('style') || '';
    expect(style).not.toContain('var(--color-success)');
    expect(style).toContain('font-weight: 500');
  });
});

describe('groupIconFor', () => {
  it('分组对话框里的每个图标值都有对应的线性图标', () => {
    for (const item of GROUP_ICON_ITEMS) {
      expect(groupIconFor(item.value), item.value).toBeTruthy();
    }
  });

  it('带不带变体选择符都认；认不出的值返回 null，由调用方原样显示', () => {
    expect(groupIconFor('🖥\uFE0F')).toBe(groupIconFor('🖥'));
    expect(groupIconFor('🦄')).toBeNull();
    expect(groupIconFor(undefined)).toBeNull();
  });
});
