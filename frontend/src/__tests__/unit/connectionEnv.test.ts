import { describe, it, expect } from 'vitest';
import {
  normalizeEnvironment,
  environmentMeta,
  isReadOnlyConnection,
} from '../../utils/connectionEnv';
import {
  getErrorMessage,
  localizeBackendMessage,
  isReadOnlyBlockedError,
} from '../../utils/getErrorMessage';
import '../../i18n';

describe('connectionEnv', () => {
  it('归一化环境标签，口径与后端一致，认不出的值视为未设置', () => {
    const cases: Array<[string | undefined, string]> = [
      ['prod', 'prod'],
      ['Production', 'prod'],
      ['生产', 'prod'],
      [' pre ', 'staging'],
      ['预发布', 'staging'],
      ['QA', 'test'],
      ['local', 'dev'],
      ['', ''],
      ['   ', ''],
      [undefined, ''],
      ['whatever', ''],
    ];
    for (const [input, want] of cases) {
      expect(normalizeEnvironment(input)).toBe(want);
    }
  });

  it('四种环境各有自己的颜色，未设置时没有元信息', () => {
    expect(environmentMeta('prod')?.color).toBe('var(--color-error)');
    expect(environmentMeta('staging')?.color).toBe('var(--color-warning)');
    expect(environmentMeta('test')?.color).toBe('var(--color-primary)');
    expect(environmentMeta('dev')?.color).toBe('var(--color-success)');
    expect(environmentMeta('')).toBeUndefined();
    expect(environmentMeta(undefined)).toBeUndefined();
  });

  it('只有显式开启才算只读连接', () => {
    expect(isReadOnlyConnection({ read_only: true })).toBe(true);
    expect(isReadOnlyConnection({ read_only: false })).toBe(false);
    expect(isReadOnlyConnection({})).toBe(false);
    expect(isReadOnlyConnection(undefined)).toBe(false);
  });
});

describe('只读拦截错误的展示', () => {
  it('后端的只读拦截错误换成用户看得懂的话，Wails 的错误信封照样剥掉', () => {
    const blocked = 'READ_ONLY_CONNECTION: connection "prod" is in read-only mode, SQL was blocked';
    expect(getErrorMessage(new Error(blocked))).not.toContain('READ_ONLY_CONNECTION');
    expect(getErrorMessage(`Error: BindingCallFailed: Bound method returned an error: ${blocked}`)).toBe(
      getErrorMessage(blocked)
    );
    expect(isReadOnlyBlockedError(`Error: BindingCallFailed: Bound method returned an error: ${blocked}`)).toBe(
      true
    );
  });

  it('其它错误的行为不变：剥信封、去首尾空白，原文保留', () => {
    expect(
      getErrorMessage('Error: BindingCallFailed: Bound method returned an error: dial timeout  ')
    ).toBe('dial timeout');
    expect(getErrorMessage(new Error('table not found'))).toBe('table not found');
    expect(isReadOnlyBlockedError(new Error('table not found'))).toBe(false);
  });

  it('脚本里逐语句的错误文本走 localizeBackendMessage；空值返回空串', () => {
    expect(localizeBackendMessage('READ_ONLY_CONNECTION: connection "x" is in read-only mode')).not.toContain(
      'READ_ONLY_CONNECTION'
    );
    expect(localizeBackendMessage('syntax error near ;')).toBe('syntax error near ;');
    expect(localizeBackendMessage('')).toBe('');
    expect(localizeBackendMessage(undefined)).toBe('');
  });
});
