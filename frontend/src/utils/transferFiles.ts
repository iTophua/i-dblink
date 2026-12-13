/**
 * NoSQL 文件导入导出用到的原生文件对话框、路径处理和取消判定。
 *
 * 对话框只在前端经 Wails 运行时 / 绑定调用，不经 HTTP handler，MCP 里也没有对应工具——
 * 后端的导入导出接口只收路径，路径只能来自这里弹出的对话框。
 */
import { Dialogs } from '@wailsio/runtime';
import { api } from '../api';

/** 原生文件对话框的过滤器（和 @wailsio/runtime 的 FileFilter 同形） */
export interface TransferFileFilter {
  DisplayName: string;
  /** 分号分隔的通配，如 `*.jsonl;*.ndjson` */
  Pattern: string;
}

/**
 * 选一个要导入的文件。用户取消时运行时返回空串；其它错误原样抛出，
 * 免得点了「选择文件」没反应又不知道为什么
 */
export async function pickImportFile(
  filters: TransferFileFilter[],
  title: string
): Promise<string> {
  const picked = await Dialogs.OpenFile({
    Title: title,
    CanChooseFiles: true,
    CanChooseDirectories: false,
    AllowsMultipleSelection: false,
    Filters: filters,
  });
  return (Array.isArray(picked) ? picked[0] : picked) ?? '';
}

/**
 * 选导出的保存位置。format 是后端 exportFileFilter 认的格式名
 * （json / jsonl / csv / redis…），决定对话框里的文件类型过滤
 */
export async function pickExportPath(defaultName: string, format: string): Promise<string> {
  const path = await api.saveExportFileDialog(defaultName, format);
  return withExtension(path ?? '', extensionOf(defaultName));
}

/** 路径没有扩展名时补上（保存面板不一定自动追加）；已经带扩展名的不动 */
export function withExtension(path: string, ext: string): string {
  if (!path || !ext) return path;
  const base = path.split(/[\\/]/).pop() ?? '';
  if (base.includes('.')) return path;
  return `${path}.${ext}`;
}

/** 文件名的扩展名（小写、不带点）；没有返回空串 */
export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** 文件名部分（去掉目录），路径为空时返回空串 */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? '';
}

/**
 * Ctx 绑定被 cancel() 后的拒绝原因：Wails 运行时的 CancelError（`name === 'CancelError'`）。
 * 取消不算失败，界面上不要按错误提示
 */
export function isCancelError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'CancelError';
}
