import i18n from '../i18n';

/** 后端只读拦截的错误标识：错误文本以它开头（见 backend/readonly_guard.go） */
export const READ_ONLY_ERROR_CODE = 'READ_ONLY_CONNECTION';

function rawMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

/** 剥掉 Wails v3 绑定的错误信封前缀，还原业务错误原文 */
function stripErrorEnvelope(message: string): string {
  return message
    .replace(/^Error: /, '')
    .replace(/^BindingCallFailed: /, '')
    .replace(/^(Bound method returned an error|failed to call binding): /, '')
    .trim();
}

/**
 * 把后端的只读拦截错误换成一句用户看得懂的话（原文是给 MCP 客户端和日志看的英文）。
 * SQL 脚本里逐语句的错误是直接从结果里取的文本，不经过 getErrorMessage，展示前要过这里。
 */
export function localizeBackendMessage(message: string | null | undefined): string {
  if (!message) return '';
  const stripped = stripErrorEnvelope(message);
  return stripped.startsWith(READ_ONLY_ERROR_CODE)
    ? i18n.t('common.connectionEnv.readOnlyBlocked')
    : stripped;
}

/** 错误是否来自只读连接的拦截 */
export function isReadOnlyBlockedError(err: unknown): boolean {
  return stripErrorEnvelope(rawMessage(err)).startsWith(READ_ONLY_ERROR_CODE);
}

/**
 * Safely extract an error message from an unknown catch parameter.
 * Avoids the need for `catch (err: any)` while keeping message extraction concise.
 */
export function getErrorMessage(err: unknown): string {
  return localizeBackendMessage(rawMessage(err));
}
