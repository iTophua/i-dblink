import { describe, it, expect, beforeEach } from 'vitest';
import { draftForPersist, remapTabKeys, viewDefTabKey } from '../../utils/workspaceRestore';
import { useWorkspaceStore } from '../../stores/workspaceStore';

describe('workspaceRestore 工具函数', () => {
  it('草稿为空或超过 200KB 上限时返回 undefined，避免写爆 localStorage', () => {
    expect(draftForPersist(undefined)).toBeUndefined();
    expect(draftForPersist('')).toBeUndefined();
    expect(draftForPersist('SELECT 1')).toBe('SELECT 1');
    expect(draftForPersist('x'.repeat(200_000))).toHaveLength(200_000);
    expect(draftForPersist('x'.repeat(200_001))).toBeUndefined();
  });

  it('视图定义 tab key 带库名和不带库名各按约定拼接', () => {
    expect(viewDefTabKey('v_orders', 'shop', 'c1')).toBe('viewdef-v_orders@shop@c1');
    expect(viewDefTabKey('v_orders', undefined, 'c1')).toBe('viewdef-v_orders@c1');
  });

  it('remapTabKeys 把旧 SQL key 换成新 key 并剔除已关闭的标签', () => {
    const map = { 'sql-old-1': 'sql-new-1', 'sql-old-2': 'sql-new-2' };
    const valid = new Set(['objects', 'sql-new-1', 'users@shop@c1-data']);
    expect(
      remapTabKeys(['sql-old-1', 'sql-old-2', 'users@shop@c1-data', 'gone'], map, valid)
    ).toEqual(['sql-new-1', 'users@shop@c1-data']);
  });
});

describe('workspaceStore 选中连接持久化', () => {
  beforeEach(() => {
    useWorkspaceStore.getState().clearWorkspace();
  });

  it('updateWorkspace 持久化 selectedConnectionId，clearWorkspace 归零', () => {
    expect(useWorkspaceStore.getState().selectedConnectionId).toBeNull();
    useWorkspaceStore.getState().updateWorkspace({ selectedConnectionId: 'conn-prod' });
    expect(useWorkspaceStore.getState().selectedConnectionId).toBe('conn-prod');
    useWorkspaceStore.getState().clearWorkspace();
    expect(useWorkspaceStore.getState().selectedConnectionId).toBeNull();
  });
});
