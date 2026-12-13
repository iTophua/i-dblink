/**
 * 单个 SQL 草稿落盘的上限。超长的不存（localStorage 放不下，写失败会连整个工作区一起丢），
 * 重启后这个标签页恢复成空的。
 */
const MAX_PERSISTED_DRAFT_CHARS = 200_000;

/** 编辑中的 SQL 正文 → 要落盘的内容；空的或超长的返回 undefined（不存） */
export function draftForPersist(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text.length > MAX_PERSISTED_DRAFT_CHARS ? undefined : text;
}

/**
 * 视图定义标签页的 key：由连接、库、视图名拼出来。保存时不存 key，重启后按同样的规则重新拼。
 */
export function viewDefTabKey(
  viewName: string,
  database: string | undefined,
  connectionId: string
): string {
  return database
    ? `viewdef-${viewName}@${database}@${connectionId}`
    : `viewdef-${viewName}@${connectionId}`;
}

/**
 * 分屏里的标签页 key 换成重启后的新 key（SQL 标签页重启后会换 key，见 TabPanel 的恢复逻辑），
 * 对应标签页已经不在的丢掉。
 */
export function remapTabKeys(
  keys: readonly string[],
  keyMap: Record<string, string>,
  validKeys: ReadonlySet<string>
): string[] {
  return keys.map((key) => keyMap[key] ?? key).filter((key) => validKeys.has(key));
}
