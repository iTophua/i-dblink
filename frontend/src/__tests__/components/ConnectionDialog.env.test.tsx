/**
 * 连接弹窗里的环境标签与只读开关，以及编辑连接时的回显。
 *
 * 回显这一段是个回归：handleEditConnection 组装编辑数据时没带标记颜色，
 * 每次编辑连接（哪怕只改名字）保存后颜色都会被清空。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, renderHook } from '@testing-library/react';
import { App } from 'antd';
import type { Connection } from '../../stores/appStore';

const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  return { ...actual, App: { ...actual.App, useApp: () => ({ message }) } };
});

import { ConnectionDialog } from '../../components/ConnectionDialog';
import { useConnectionManager } from '../../components/MainLayout/hooks/useConnectionManager';
import '../../i18n';

beforeEach(() => {
  vi.clearAllMocks();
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

/** 弹窗打开后有个微任务在重置表单，等它跑完再操作 */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

async function pickEnvironment(label: string) {
  const root = screen.getByTestId('conn-environment-select');
  await act(async () => {
    fireEvent.mouseDown(root.querySelector('input[role="combobox"]') ?? root);
  });
  // 选项标签是「色点 + 文字」的节点，按文字找，取可见下拉里的那一个（无障碍列表里还有一份）
  const option = await waitFor(() => {
    const hits = screen
      .getAllByText(label)
      .filter((el) => el.closest('.ant-select-dropdown:not(.ant-select-dropdown-hidden)'));
    expect(hits.length).toBeGreaterThan(0);
    return hits[0];
  });
  await act(async () => {
    fireEvent.click(option);
  });
}

/** MySQL 连接的必填项：名称、用户名、密码（主机默认 localhost） */
async function fillRequired() {
  fireEvent.change(screen.getByTestId('conn-name-input'), { target: { value: '订单库' } });
  fireEvent.change(screen.getByTestId('conn-username-input'), { target: { value: 'app' } });
  fireEvent.change(screen.getByTestId('conn-password-input'), { target: { value: 'secret' } });
}

describe('新建连接：环境与只读开关', () => {
  it('默认不设环境、不是只读', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <App>
        <ConnectionDialog open onCancel={vi.fn()} onSave={onSave} />
      </App>
    );
    await settle();
    await fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByTestId('conn-save-btn'));
    });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ environment: '', readOnly: false });
  });

  it('选了生产环境并打开只读开关后随保存一起提交', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <App>
        <ConnectionDialog open onCancel={vi.fn()} onSave={onSave} />
      </App>
    );
    await settle();
    await fillRequired();
    await pickEnvironment('生产');
    await act(async () => {
      fireEvent.click(screen.getByTestId('conn-read-only-switch'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('conn-save-btn'));
    });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ environment: 'prod', readOnly: true });
  });
});

describe('编辑连接', () => {
  it('环境与只读开关按已存的值回显', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <App>
        <ConnectionDialog
          open
          onCancel={vi.fn()}
          onSave={onSave}
          editingData={{
            id: 'c1',
            name: '订单库',
            dbType: 'mysql',
            host: 'h',
            port: 3306,
            username: 'u',
            environment: 'prod',
            readOnly: true,
          }}
        />
      </App>
    );
    await settle();
    expect(screen.getByTestId('conn-read-only-switch')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('生产')).toBeTruthy();
  });

  it('handleEditConnection 把标记颜色、环境、只读一并带进编辑数据（以前会丢颜色）', async () => {
    const conn = {
      id: 'c1',
      name: '订单库',
      db_type: 'mysql',
      host: 'h',
      port: 3306,
      username: 'u',
      status: 'connected',
      color: '#ff4d4f',
      environment: 'staging',
      read_only: true,
    } as unknown as Connection;

    const { result } = renderHook(() => useConnectionManager({ tabPanelRef: { current: null } }), {
      wrapper: App,
    });
    await act(async () => {
      await result.current.handleEditConnection(conn);
    });

    expect(result.current.editingConnection).toMatchObject({
      id: 'c1',
      color: '#ff4d4f',
      environment: 'staging',
      readOnly: true,
    });
    expect(result.current.connectionDialogOpen).toBe(true);
  });
});
