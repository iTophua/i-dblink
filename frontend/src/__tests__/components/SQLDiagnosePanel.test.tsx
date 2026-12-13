/**
 * SQL 报错诊断修复抽屉：
 * 1. 打开后收集上下文（表结构、找不到的表的相近名字），以 sql-diagnose 任务发起请求
 * 2. 输出里的最后一个 SQL 代码块成为「修正后的 SQL」，和原语句做行内差异；说明文字里不再重复
 * 3. 写回由用户选：替换原语句 / 追加，都走 ai-sql-inject 并带 tabKey；输出中、被中断、没变化时不能写回
 * 4. AI 没给修正语句、或给的是另一类语句时如实提示
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { App } from 'antd';
import type { ComponentProps } from 'react';
import '../../i18n';
import { api } from '../../api';
import { streamAITask } from '../../services/aiService';
import { useAIStore } from '../../stores/aiStore';
import { SQL_INJECT_EVENT, type SqlInjectDetail } from '../../utils/activeSqlRegistry';
import { SQLDiagnosePanel } from '../../components/SQLEditor/components/SQLDiagnosePanel';
import { buildContextNotes } from '../../utils/sqlDiagnose';

vi.mock('../../services/aiService', () => ({ streamAITask: vi.fn() }));

type PanelProps = ComponentProps<typeof SQLDiagnosePanel>;
const streamAITaskMock = vi.mocked(streamAITask);

const ORIGINAL = 'SELECT id, emial FROM users';
const DB_ERROR = "Unknown column 'emial' in 'field list'";
const DIAGNOSIS =
  '## 原因\n列名写错了。\n\n## 修正后的 SQL\n```sql\nSELECT id, email FROM users\n```';

let onChunk: ((text: string) => void) | null = null;
let finishStream: () => void = () => {};

const renderPanel = (overrides: Partial<PanelProps> = {}) => {
  const onClose = vi.fn();
  const utils = render(
    <App>
      <SQLDiagnosePanel
        open
        onClose={onClose}
        connectionId="c1"
        database="hr"
        sql={ORIGINAL}
        errorMessage={DB_ERROR}
        tabKey="tab-1"
        {...overrides}
      />
    </App>
  );
  return { ...utils, onClose };
};

/** 等 AI 请求发出去，并把一段输出喂进去（不结束流） */
const streamTo = async (text: string, calls = 1) => {
  await waitFor(() => expect(streamAITaskMock).toHaveBeenCalledTimes(calls));
  await act(async () => {
    onChunk?.(text);
  });
};

const finish = async () => {
  await act(async () => {
    finishStream();
  });
};

const listenInject = () => {
  const details: SqlInjectDetail[] = [];
  const listener = (event: Event) => details.push((event as CustomEvent<SqlInjectDetail>).detail);
  window.addEventListener(SQL_INJECT_EVENT, listener);
  return { details, off: () => window.removeEventListener(SQL_INJECT_EVENT, listener) };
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
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  onChunk = null;
  streamAITaskMock.mockImplementation((_req, chunk, _onError, signal) => {
    onChunk = chunk;
    return new Promise<string>((resolve) => {
      finishStream = () => resolve('');
      // 和真实实现一致：停止（abort）时带着已输出的内容结束
      signal?.addEventListener('abort', () => resolve(''));
    });
  });
  vi.spyOn(api, 'prepareSqlDiagnose').mockResolvedValue({
    dbType: 'mysql',
    tableDdl: 'CREATE TABLE `users` (`id` int, `email` varchar(255))',
    missingTables: [],
    warnings: [],
  });
  useAIStore.setState({ ready: true, checkStatus: async () => {} });
});

describe('SQLDiagnosePanel', () => {
  it('显示报错和失败的语句；收集上下文后以 sql-diagnose 任务发起请求', async () => {
    renderPanel();
    expect(screen.getByTestId('sql-diagnose-error').textContent).toContain(DB_ERROR);
    expect(screen.getByTestId('sql-diagnose-original').textContent).toBe(ORIGINAL);
    // 上下文还没收集回来时表结构是「—」
    expect(screen.getByTestId('sql-diagnose-context').textContent).toContain('表结构: —');

    await waitFor(() => expect(streamAITaskMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('sql-diagnose-context').textContent).toContain('表结构: ✓');
    expect(api.prepareSqlDiagnose).toHaveBeenCalledWith('c1', ORIGINAL, 'hr');
    expect(streamAITaskMock.mock.calls[0][0]).toMatchObject({
      taskId: 'sql-diagnose',
      sql: ORIGINAL,
      databaseType: 'mysql',
      tableInfo: 'CREATE TABLE `users` (`id` int, `email` varchar(255))',
      context: { error_message: DB_ERROR, context_notes: '' },
    });
  });

  it('找不到的表带着相近表名进补充信息', async () => {
    vi.spyOn(api, 'prepareSqlDiagnose').mockResolvedValue({
      dbType: 'mysql',
      missingTables: [{ table: 'usres', candidates: ['USERS', 'user'] }],
      warnings: ['DDL for usres: table not found'],
    });
    renderPanel();
    await waitFor(() => expect(streamAITaskMock).toHaveBeenCalledTimes(1));
    expect(streamAITaskMock.mock.calls[0][0].context?.context_notes).toBe(
      'Table "usres" was not found. Tables with similar names in the same database: USERS, user.'
    );
    expect(screen.getByTestId('sql-diagnose-missing-table').textContent).toContain('USERS, user');
    expect(screen.getByTestId('sql-diagnose-ddl').textContent).toContain('—');
  });

  it('输出里的 SQL 代码块成为修正语句：行内差异 + 改动数；说明里不再重复代码块', async () => {
    renderPanel();
    await streamTo(DIAGNOSIS);

    const fix = screen.getByTestId('sql-diagnose-fix');
    expect(fix).toBeInTheDocument();
    const diff = screen.getByTestId('sql-diagnose-diff');
    expect(diff.querySelector('.sd-del')?.textContent).toBe('emial');
    expect(diff.querySelector('.sd-add')?.textContent).toBe('email');
    expect(diff.textContent).toContain('SELECT id,');
    expect(screen.getByTestId('sql-diagnose-change-count').textContent).toContain('1');
    // 说明文字只剩原因那一段
    const markdown = document.querySelector('.ai-md')?.textContent ?? '';
    expect(markdown).toContain('列名写错了');
    expect(markdown).not.toContain('SELECT id, email FROM users');

    // 流还在输出：不能写回
    expect(screen.getByTestId('sql-diagnose-replace')).toBeDisabled();
    expect(screen.getByTestId('sql-diagnose-append')).toBeDisabled();

    await finish();
    expect(screen.getByTestId('sql-diagnose-replace')).toBeEnabled();
    expect(screen.queryByTestId('sql-diagnose-nofix')).toBeNull();
  });

  it('视图切换：修正后 / 原语句', async () => {
    renderPanel();
    await streamTo(DIAGNOSIS);
    await finish();
    fireEvent.click(screen.getByRole('radio', { name: '修正后' }));
    expect(screen.getByTestId('sql-diagnose-view-fixed').textContent).toBe(
      'SELECT id, email FROM users'
    );
    fireEvent.click(screen.getByRole('radio', { name: '原语句' }));
    expect(screen.getByTestId('sql-diagnose-view-original').textContent).toBe(ORIGINAL);
  });

  it('「替换原语句」只换出错的那一句，「追加」保留原文：都带 tabKey，写回后关闭', async () => {
    const { onClose } = renderPanel();
    await streamTo(DIAGNOSIS);
    await finish();
    const inject = listenInject();
    try {
      fireEvent.click(screen.getByTestId('sql-diagnose-replace'));
      expect(inject.details).toEqual([
        {
          mode: 'replace-sql',
          sql: 'SELECT id, email FROM users',
          targetSql: ORIGINAL,
          tabKey: 'tab-1',
        },
      ]);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      inject.off();
    }

    cleanup();
    const second = listenInject();
    try {
      renderPanel();
      await streamTo(DIAGNOSIS);
      await finish();
      fireEvent.click(screen.getByTestId('sql-diagnose-append'));
      expect(second.details).toEqual([
        {
          mode: 'append',
          sql: 'SELECT id, email FROM users',
          targetSql: ORIGINAL,
          tabKey: 'tab-1',
        },
      ]);
    } finally {
      second.off();
    }
  });

  it('修正语句和原语句相同：提示并禁用写回', async () => {
    renderPanel();
    await streamTo(`## 原因\n没法改。\n\n\`\`\`sql\n${ORIGINAL}\n\`\`\``);
    await finish();
    expect(screen.getByTestId('sql-diagnose-fix')).toHaveTextContent('相同');
    expect(screen.getByTestId('sql-diagnose-replace')).toBeDisabled();
    expect(screen.getByTestId('sql-diagnose-append')).toBeDisabled();
  });

  it('输出被停止后：修正语句可能不完整，不能写回', async () => {
    renderPanel();
    await streamTo('## 原因\n写错了\n\n```sql\nSELECT id, ema');
    // 用户点了停止：关抽屉按钮在输出中是「停止」
    fireEvent.click(document.querySelector('.ant-drawer-close')!);
    await waitFor(() => expect(screen.getByTestId('sql-diagnose-replace')).toBeDisabled());
    expect(screen.getByTestId('sql-diagnose-fix')).toHaveTextContent('中断');
    await finish();
    expect(screen.getByTestId('sql-diagnose-replace')).toBeDisabled();
  });

  it('AI 没给修正语句 / 给的是另一类语句：如实提示，不提供写回', async () => {
    renderPanel();
    await streamTo('## 原因\n用户没有这张表的查询权限，需要先授权。');
    await finish();
    expect(screen.getByTestId('sql-diagnose-nofix')).toHaveTextContent('没有给出修正后的语句');
    expect(screen.queryByTestId('sql-diagnose-fix')).toBeNull();

    cleanup();
    renderPanel();
    await streamTo('## 原因\n表不存在，先建表：\n\n```sql\nCREATE TABLE users (id int);\n```');
    await finish();
    expect(screen.getByTestId('sql-diagnose-nofix')).toHaveTextContent('另一条语句');
    expect(screen.queryByTestId('sql-diagnose-fix')).toBeNull();
    // 这条 DDL 留在说明里给人看
    expect(document.querySelector('.ai-md')?.textContent).toContain('CREATE TABLE users');
  });

  it('AI 没配置：给出提示，不发请求', async () => {
    useAIStore.setState({ ready: false });
    renderPanel();
    await waitFor(() =>
      expect(screen.getByTestId('sql-diagnose-error-ai').textContent).toContain('未配置')
    );
    expect(api.prepareSqlDiagnose).not.toHaveBeenCalled();
    expect(streamAITaskMock).not.toHaveBeenCalled();
  });

  it('AI 请求失败：显示原因并可以重试', async () => {
    streamAITaskMock.mockRejectedValue(new Error('provider down'));
    renderPanel();
    await waitFor(() =>
      expect(screen.getByTestId('sql-diagnose-error-ai').textContent).toContain('provider down')
    );
    streamAITaskMock.mockImplementation((_req, chunk) => {
      onChunk = chunk;
      return new Promise<string>((resolve) => {
        finishStream = () => resolve('');
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /重试/ }));
    });
    await streamTo(DIAGNOSIS, 2);
    await finish();
    expect(screen.getByTestId('sql-diagnose-replace')).toBeEnabled();
  });

  it('没有要诊断的语句时不发请求', async () => {
    renderPanel({ sql: '   ' });
    await act(async () => {});
    expect(api.prepareSqlDiagnose).not.toHaveBeenCalled();
    expect(streamAITaskMock).not.toHaveBeenCalled();
  });
});

describe('buildContextNotes', () => {
  it('找不到的表带候选名；有候选时不再重复 DDL 告警；其它告警保留；超长截断', () => {
    expect(buildContextNotes(null)).toBe('');
    expect(buildContextNotes({ dbType: 'mysql' })).toBe('');
    expect(buildContextNotes({ dbType: 'mysql', missingTables: [], warnings: [] })).toBe('');
    expect(
      buildContextNotes({
        dbType: 'mysql',
        missingTables: [
          { table: 'usres', candidates: ['USERS', 'user'] },
          { table: 'zzz', candidates: [] },
        ],
        warnings: ['DDL for usres: not found', 'DDL for zzz: not found'],
      })
    ).toBe(
      'Table "usres" was not found. Tables with similar names in the same database: USERS, user.\n' +
        'Table "zzz" was not found, and no table with a similar name exists in the same database.'
    );
    // 没有候选表时，DDL 告警本身也是有用的线索
    expect(
      buildContextNotes({ dbType: 'mysql', warnings: ['DDL for t: permission denied', ''] })
    ).toBe('Notes from context collection:\n- DDL for t: permission denied');
    const long = buildContextNotes({ dbType: 'mysql', warnings: ['x'.repeat(5000)] });
    expect(long).toHaveLength(2003);
    expect(long.endsWith('...')).toBe(true);
  });
});
