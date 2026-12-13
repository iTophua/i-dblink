import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { App } from 'antd';
import { ConnectionDialog } from '../../components/ConnectionDialog';

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

describe('ConnectionDialog database type search', () => {
  it('filters database types by name, alias, and category, and shows empty state when no match', () => {
    render(
      <App>
        <ConnectionDialog open onSave={vi.fn()} onCancel={vi.fn()} />
      </App>
    );

    const searchInput = screen.getByTestId('conn-db-type-search');
    expect(screen.getByTestId('db-type-option-mysql')).toBeTruthy();
    expect(screen.getByTestId('db-type-option-greenplum')).toBeTruthy();

    // 按别名搜索 pg → 命中 PostgreSQL，不显示 MySQL
    fireEvent.change(searchInput, { target: { value: 'pg' } });
    expect(screen.getByTestId('db-type-option-postgresql')).toBeTruthy();
    expect(screen.queryByTestId('db-type-option-mysql')).toBeNull();

    // 按别名搜索 es → 命中 Elasticsearch 并按回车快速选中
    fireEvent.change(searchInput, { target: { value: 'es' } });
    expect(screen.getByTestId('db-type-option-elasticsearch')).toBeTruthy();
    fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter' });

    // 按分类名搜索 NoSQL → 命中 Redis / MongoDB 等
    fireEvent.change(searchInput, { target: { value: 'NoSQL' } });
    expect(screen.getByTestId('db-type-option-redis')).toBeTruthy();
    expect(screen.getByTestId('db-type-option-mongodb')).toBeTruthy();

    // 无匹配时显示空态
    fireEvent.change(searchInput, { target: { value: 'nonexistent-xyz' } });
    expect(screen.getByTestId('conn-db-type-empty')).toBeTruthy();
  });
});
