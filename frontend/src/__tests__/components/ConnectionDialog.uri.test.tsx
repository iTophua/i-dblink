/**
 * 新建连接弹窗顶部的「连接串」：粘贴或输入一条连接串，自动填好类型、主机、端口、账号密码、库和 SSL。
 *
 * 两条原则：
 * - 粘贴进来的连接串只在主机还是空的 / 默认值时自动填充——已经填过的内容不能被悄悄换掉，
 *   要覆盖得显式点「解析并填充」；
 * - 连接串里没写密码时不动密码字段（编辑已有连接时留空 = 沿用已存密码）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from 'antd';

const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
vi.mock('antd', async (importOriginal) => {
  const actual = await importOriginal<typeof import('antd')>();
  return { ...actual, App: { ...actual.App, useApp: () => ({ message }) } };
});

import { ConnectionDialog } from '../../components/ConnectionDialog';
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

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

async function openDialog(props: Partial<React.ComponentProps<typeof ConnectionDialog>> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(
    <App>
      <ConnectionDialog open onCancel={vi.fn()} onSave={onSave} {...props} />
    </App>
  );
  await settle();
  return { onSave };
}

const valueOf = (testId: string) => (screen.getByTestId(testId) as HTMLInputElement).value;

function paste(testId: string, text: string) {
  const el = screen.getByTestId(testId);
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (type: string) => (type === 'text' ? text : '') },
  });
  fireEvent(el, event);
  return event;
}

describe('连接串导入', () => {
  it('主机还是默认值时，粘贴连接串直接填好各字段', async () => {
    await openDialog();
    paste('conn-uri-input', 'postgres://app:p%40ss@db.example.com:5432/orders?sslmode=require');

    expect(screen.getByTestId('db-type-option-postgresql').getAttribute('data-active')).toBe(
      'true'
    );
    expect(valueOf('conn-host-input')).toBe('db.example.com');
    expect(valueOf('conn-port-input')).toBe('5432');
    expect(valueOf('conn-username-input')).toBe('app');
    expect(valueOf('conn-password-input')).toBe('p@ss');
    expect(valueOf('conn-database-input')).toBe('orders');
    // 名称还空着时顺手起一个
    expect(valueOf('conn-name-input')).toBe('orders');
    // 粘贴的内容被拦下，没有留在输入框里
    expect(valueOf('conn-uri-input')).toBe('');
    expect(message.success).toHaveBeenCalledTimes(1);
  });

  it('连接串要求 TLS 时打开 SSL 开关', async () => {
    await openDialog();
    paste('conn-uri-input', 'rediss://cache.local:6380');
    expect(valueOf('conn-host-input')).toBe('cache.local');
    expect(valueOf('conn-port-input')).toBe('6380');

    await act(async () => {
      fireEvent.click(screen.getByText('SSL'));
    });
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });

  it('点按钮按输入框里的内容填充，支持 JDBC 写法', async () => {
    await openDialog();
    fireEvent.change(screen.getByTestId('conn-uri-input'), {
      target: {
        value: 'jdbc:sqlserver://db.corp;databaseName=Sales;user=sa;password=P%40ss',
      },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('conn-uri-import-btn'));
    });

    expect(screen.getByTestId('db-type-option-sqlserver').getAttribute('data-active')).toBe('true');
    expect(valueOf('conn-host-input')).toBe('db.corp');
    expect(valueOf('conn-port-input')).toBe('1433');
    expect(valueOf('conn-username-input')).toBe('sa');
    expect(valueOf('conn-password-input')).toBe('P%40ss');
    expect(valueOf('conn-database-input')).toBe('Sales');
  });

  it('主机已经填过时，粘贴不会覆盖；要覆盖得显式点按钮', async () => {
    await openDialog();
    fireEvent.change(screen.getByTestId('conn-host-input'), { target: { value: 'my.host' } });

    const event = paste('conn-uri-input', 'mysql://root:pw@other.host/app');
    // 没被拦下：内容留在输入框里（jsdom 的粘贴事件不会真的插入文字，这里手动模拟），表单不动
    expect(event.defaultPrevented).toBe(false);
    fireEvent.change(screen.getByTestId('conn-uri-input'), {
      target: { value: 'mysql://root:pw@other.host/app' },
    });
    expect(valueOf('conn-host-input')).toBe('my.host');
    expect(message.success).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('conn-uri-import-btn'));
    });
    expect(valueOf('conn-host-input')).toBe('other.host');
    expect(valueOf('conn-database-input')).toBe('app');
  });

  it('MongoDB 的 SRV 连接串：账号密码各归各位，主机地址放去掉凭据的整条连接串', async () => {
    await openDialog();
    paste(
      'conn-uri-input',
      'mongodb+srv://user:pass@cluster0.abcd.mongodb.net/mydb?retryWrites=true'
    );
    expect(valueOf('conn-host-input')).toBe(
      'mongodb+srv://cluster0.abcd.mongodb.net/mydb?retryWrites=true'
    );
    expect(valueOf('conn-host-input')).not.toContain('pass@');
    expect(valueOf('conn-username-input')).toBe('user');
    expect(valueOf('conn-password-input')).toBe('pass');
  });

  it('编辑已有连接时，连接串里没写密码就不动密码字段', async () => {
    await openDialog({
      editingData: {
        id: 'c1',
        name: '旧连接',
        dbType: 'mysql',
        host: 'old.host',
        port: 3306,
        username: 'old',
        password: 'kept-secret',
      },
    });
    fireEvent.change(screen.getByTestId('conn-uri-input'), {
      target: { value: 'mysql://newuser@new.host/newdb' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('conn-uri-import-btn'));
    });
    expect(valueOf('conn-host-input')).toBe('new.host');
    expect(valueOf('conn-password-input')).toBe('kept-secret');
    // 名称已经有过，不被改掉
    expect(valueOf('conn-name-input')).toBe('旧连接');
  });

  it('不像连接串、或不支持的写法：提示并且表单不动', async () => {
    await openDialog();
    paste('conn-uri-input', 'just some text');
    expect(message.warning).toHaveBeenCalledWith('这不像一条连接串，请检查内容或手动填写');
    expect(valueOf('conn-host-input')).toBe('localhost');

    paste('conn-uri-input', 'ftp://files.example.com/share');
    expect(message.warning).toHaveBeenCalledWith('暂不支持这种连接串写法，请手动填写');
    expect(valueOf('conn-host-input')).toBe('localhost');
    expect(message.success).not.toHaveBeenCalled();
  });
});
