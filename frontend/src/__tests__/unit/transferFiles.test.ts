/**
 * 文件对话框与路径处理：
 * 1. 选文件 / 选保存位置（取消返回空串）
 * 2. 保存路径缺扩展名时补上、已有扩展名的不动
 * 3. CancelError 的判定
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Dialogs } from '@wailsio/runtime';
import { SaveExportFileDialog } from '../../../bindings/idblink/backend/app';
import {
  baseName,
  extensionOf,
  isCancelError,
  pickExportPath,
  pickImportFile,
  withExtension,
} from '../../utils/transferFiles';
import { api } from '../../api';
import { mockGetMonitorActivity, mockGetMonitorSample } from '../setupTests';

const FILTERS = [{ DisplayName: 'JSON', Pattern: '*.json' }];

describe('pickImportFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('用原生打开对话框选一个文件，直接返回路径', async () => {
    vi.mocked(Dialogs.OpenFile).mockResolvedValue('/data/in.json');
    await expect(pickImportFile(FILTERS, 'choose')).resolves.toBe('/data/in.json');
    expect(Dialogs.OpenFile).toHaveBeenCalledWith({
      Title: 'choose',
      CanChooseFiles: true,
      CanChooseDirectories: false,
      AllowsMultipleSelection: false,
      Filters: FILTERS,
    });
  });

  it('取消（空串）返回空串；个别平台回数组时取第一个', async () => {
    vi.mocked(Dialogs.OpenFile).mockResolvedValue('');
    await expect(pickImportFile(FILTERS, 'choose')).resolves.toBe('');
    vi.mocked(Dialogs.OpenFile).mockResolvedValue(['/data/a.json', '/data/b.json']);
    await expect(pickImportFile(FILTERS, 'choose')).resolves.toBe('/data/a.json');
  });

  it('对话框出错时原样抛出，不当作取消吞掉', async () => {
    vi.mocked(Dialogs.OpenFile).mockRejectedValue(new Error('dialog unavailable'));
    await expect(pickImportFile(FILTERS, 'choose')).rejects.toThrow('dialog unavailable');
  });
});

describe('pickExportPath', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('格式名原样交给保存对话框；选中的路径没有扩展名时按默认文件名补上', async () => {
    vi.mocked(SaveExportFileDialog).mockResolvedValue('/data/redis-db0');
    await expect(pickExportPath('redis-db0.json', 'json')).resolves.toBe('/data/redis-db0.json');
    expect(SaveExportFileDialog).toHaveBeenCalledWith('redis-db0.json', 'json');
  });

  it('用户已经写了别的扩展名就不动；取消返回空串', async () => {
    vi.mocked(SaveExportFileDialog).mockResolvedValue('/data/dump.redis');
    await expect(pickExportPath('keys.json', 'json')).resolves.toBe('/data/dump.redis');
    vi.mocked(SaveExportFileDialog).mockResolvedValue('');
    await expect(pickExportPath('keys.json', 'json')).resolves.toBe('');
    // 绑定返回 null（老版本运行时）也按取消处理
    vi.mocked(SaveExportFileDialog).mockResolvedValue(null as unknown as string);
    await expect(pickExportPath('keys.json', 'json')).resolves.toBe('');
  });
});

describe('withExtension / extensionOf / baseName', () => {
  it('只在文件名没有扩展名时追加', () => {
    expect(withExtension('/data/out', 'jsonl')).toBe('/data/out.jsonl');
    expect(withExtension('/data/out.json', 'jsonl')).toBe('/data/out.json');
    // 目录名里带点不算扩展名
    expect(withExtension('/etc/.config/dump', 'txt')).toBe('/etc/.config/dump.txt');
    expect(withExtension('', 'jsonl')).toBe('');
    expect(withExtension('/data/out', '')).toBe('/data/out');
  });

  it('扩展名小写、不带点；隐藏文件 .bashrc 的点不算扩展名', () => {
    expect(extensionOf('a.JSONL')).toBe('jsonl');
    expect(extensionOf('/x/y/z.csv')).toBe('csv');
    expect(extensionOf('.bashrc')).toBe('');
    expect(extensionOf('noext')).toBe('');
  });

  it('baseName 取最后一段，兼容两种分隔符', () => {
    expect(baseName('/a/b/c.json')).toBe('c.json');
    expect(baseName('C:\\a\\b.txt')).toBe('b.txt');
    expect(baseName('')).toBe('');
  });
});

describe('isCancelError', () => {
  it('只认运行时的 CancelError（按 name）', () => {
    expect(isCancelError(Object.assign(new Error('cancelled'), { name: 'CancelError' }))).toBe(
      true
    );
    expect(isCancelError(new Error('context canceled'))).toBe(false);
    expect(isCancelError('CancelError')).toBe(false);
    expect(isCancelError(null)).toBe(false);
    expect(isCancelError(undefined)).toBe(false);
  });
});

describe('api 封装对空结果的兜底', () => {
  it('导入 / 导出 / 分析结果里的数组字段为 null 时补成空数组', async () => {
    mockGetMonitorSample.mockResolvedValueOnce({
      dbType: 'redis',
      sampledAtMs: 1,
      supported: true,
      gauges: null,
      counters: null,
      info: null,
      warnings: null,
    } as never);
    const sample = await api.getMonitorSample('c1');
    expect(sample.gauges).toEqual([]);
    expect(sample.counters).toEqual([]);
    expect(sample.info).toEqual([]);
    expect(sample.warnings).toEqual([]);

    mockGetMonitorActivity.mockResolvedValueOnce({
      supported: true,
      columns: null,
      rows: null,
      truncated: false,
      warnings: null,
    } as never);
    const activity = await api.getMonitorActivity('c1');
    expect(activity.columns).toEqual([]);
    expect(activity.rows).toEqual([]);
    expect(activity.warnings).toEqual([]);
  });
});
