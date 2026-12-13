/**
 * NoSQL 控制台桥（useNosqlConsoleBridge / useRestConsoleBridge）：
 * 1. 按 tabKey 把命令发给对应的查询页；没指定 tabKey 时按连接找
 * 2. 「引用当前命令」从登记表读；REST 控制台读出来是「方法 路径 + 请求体」
 * 3. 认不出写法时回报原因；卸载后注销
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { useState } from 'react';
import { useNosqlConsoleBridge, useRestConsoleBridge } from '../../hooks/useNosqlConsoleBridge';
import {
  clearNosqlConsoles,
  injectCommandToConsole as injectRaw,
  joinCommand,
  listNosqlConsoles,
  readNosqlCommand,
} from '../../utils/nosqlConsole';
import '../../i18n';

function TextConsole({
  tabKey,
  connectionId,
  initial = '',
  unrecognized,
}: {
  tabKey?: string;
  connectionId: string;
  initial?: string;
  unrecognized?: string;
}) {
  const [text, setText] = useState(initial);
  useNosqlConsoleBridge({
    tabKey,
    connectionId,
    dbType: 'redis',
    database: 'db0',
    getText: () => text,
    applyCommand: (cmd, mode) => {
      setText((prev) => joinCommand(prev, cmd, mode));
      return unrecognized;
    },
  });
  return <div data-testid={`text-${tabKey ?? 'none'}`}>{text || '(empty)'}</div>;
}

function RestConsole({ tabKey, connectionId }: { tabKey: string; connectionId: string }) {
  const [method, setMethod] = useState('GET');
  const [path, setPath] = useState('_cluster/health');
  const [body, setBody] = useState('');
  useRestConsoleBridge({
    tabKey,
    connectionId,
    dbType: 'elasticsearch',
    method,
    path,
    body,
    setMethod,
    setPath,
    setBody,
    unrecognized: 'bad-request',
  });
  return (
    <div data-testid={`rest-${tabKey}`}>
      {method} {path} |{body}|
    </div>
  );
}

/** 派发命令会触发控制台的 setState：包进 act，DOM 断言才看得到结果 */
function injectAct(detail: Parameters<typeof injectRaw>[0]) {
  let outcome!: ReturnType<typeof injectRaw>;
  act(() => {
    outcome = injectRaw(detail);
  });
  return outcome;
}

beforeEach(() => clearNosqlConsoles());
afterEach(() => clearNosqlConsoles());

describe('useNosqlConsoleBridge', () => {
  it('命令只落到 tabKey 对应的那个查询页；同一连接的另一个页不动', () => {
    render(
      <>
        <TextConsole tabKey="t1" connectionId="c1" />
        <TextConsole tabKey="t2" connectionId="c1" />
      </>
    );
    expect(injectAct({ tabKey: 't1', command: 'GET a', mode: 'replace' })).toEqual({
      handled: true,
      applied: true,
      reason: '',
    });
    expect(screen.getByTestId('text-t1').textContent).toBe('GET a');
    expect(screen.getByTestId('text-t2').textContent).toBe('(empty)');

    // append 接在已有命令后面
    expect(injectAct({ tabKey: 't1', command: 'GET b', mode: 'append' }).applied).toBe(true);
    expect(screen.getByTestId('text-t1').textContent).toBe('GET a\nGET b');
    expect(injectAct({ tabKey: 't404', command: 'x', mode: 'replace' }).handled).toBe(false);
  });

  it('没指定 tabKey 时按连接找；对象页里没挂在标签页上的工作台不接', () => {
    render(
      <>
        <TextConsole connectionId="c1" initial="OLD" />
        <TextConsole tabKey="t1" connectionId="c1" />
      </>
    );
    expect(injectAct({ connectionId: 'c1', command: 'GET a', mode: 'replace' }).handled).toBe(true);
    expect(screen.getByTestId('text-t1').textContent).toBe('GET a');
    expect(screen.getByTestId('text-none').textContent).toBe('OLD');
  });

  it('登记表里的内容跟着控制台更新；卸载后注销', () => {
    const { unmount } = render(
      <>
        <TextConsole tabKey="t1" connectionId="c1" initial="OLD" />
        <RestConsole tabKey="r1" connectionId="c2" />
      </>
    );
    expect(
      listNosqlConsoles()
        .map((c) => [c.tabKey, c.dbType, c.database])
        .sort()
    ).toEqual([
      ['r1', 'elasticsearch', undefined],
      ['t1', 'redis', 'db0'],
    ]);
    expect(readNosqlCommand('t1')).toEqual({ sql: 'OLD', selection: '' });
    expect(readNosqlCommand('r1')?.sql).toBe('GET _cluster/health');

    act(() => {
      injectAct({ tabKey: 't1', command: 'NEW', mode: 'replace' });
    });
    expect(readNosqlCommand('t1')).toEqual({ sql: 'NEW', selection: '' });

    unmount();
    expect(listNosqlConsoles()).toHaveLength(0);
    expect(readNosqlCommand('t1')).toBeNull();
  });

  it('控制台认不出写法：applied=false 并带回原因', () => {
    render(<TextConsole tabKey="t1" connectionId="c1" unrecognized="看不懂" />);
    expect(injectAct({ tabKey: 't1', command: '???', mode: 'replace' })).toEqual({
      handled: true,
      applied: false,
      reason: '看不懂',
    });
  });
});

describe('useRestConsoleBridge', () => {
  it('把一条 REST 命令解成方法 / 路径 / 请求体；只有请求体时方法和路径不动', () => {
    render(<RestConsole tabKey="r1" connectionId="c2" />);
    act(() => {
      injectAct({
        tabKey: 'r1',
        command: 'POST /orders/_search\n{"query": {"match_all": {}}}',
        mode: 'replace',
      });
    });
    expect(screen.getByTestId('rest-r1').textContent).toBe(
      'POST orders/_search |{"query": {"match_all": {}}}|'
    );

    act(() => {
      injectAct({ tabKey: 'r1', command: '{"size": 5}', mode: 'replace' });
    });
    expect(screen.getByTestId('rest-r1').textContent).toBe('POST orders/_search |{"size": 5}|');
  });

  it('认不出的写法不改动任何输入框', () => {
    render(<RestConsole tabKey="r1" connectionId="c2" />);
    const outcome = injectAct({
      tabKey: 'r1',
      command: 'hello there',
      mode: 'replace',
    });
    expect(outcome).toEqual({ handled: true, applied: false, reason: 'bad-request' });
    expect(screen.getByTestId('rest-r1').textContent).toBe('GET _cluster/health ||');
  });
});
