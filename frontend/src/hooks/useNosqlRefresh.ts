import { useEffect, useRef } from 'react';

/**
 * 连接树右键「刷新」、新建 / 删除索引等操作完成后派发 `nosql-refresh`，
 * 右侧已打开的 NoSQL 工作台跟着重拉数据（树和右侧是两套独立的数据源）。
 *
 * detail 带了 database 时只通知对应库 / 索引 / Bucket 的工作台；没带则这个连接的全部刷新。
 */
export function useNosqlRefresh(
  connectionId: string,
  database: string | undefined,
  handler: () => void
) {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ connectionId?: string; database?: string }>).detail;
      if (detail?.connectionId && detail.connectionId !== connectionId) return;
      if (detail?.database && database && detail.database !== database) return;
      handlerRef.current();
    };
    window.addEventListener('nosql-refresh', listener);
    return () => window.removeEventListener('nosql-refresh', listener);
  }, [connectionId, database]);
}
