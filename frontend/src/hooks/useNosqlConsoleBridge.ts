import { useEffect, useRef } from 'react';
import type { SqlInjectMode } from '../utils/activeSqlRegistry';
import {
  claimNosqlInject,
  formatRestRequest,
  NOSQL_INJECT_EVENT,
  parseRestRequest,
  registerNosqlConsole,
  reportNosqlInjectResult,
  type NosqlInjectDetail,
} from '../utils/nosqlConsole';

export interface NosqlConsoleBridgeArgs {
  /** 查询页的 tab key；挂在对象页等没有标签页的地方时不传 */
  tabKey?: string;
  connectionId: string;
  dbType: string;
  /** 当前所在的库 / 索引 / bucket */
  database?: string;
  /** 当前聚焦的集合 / 索引 / 键前缀（有就带上） */
  target?: string;
  /** 控制台里当前的命令；REST 控制台用 formatRestRequest 的形式 */
  getText: () => string;
  /** 把 AI 给的一条命令写进控制台；认不出这个写法时返回给用户看的原因（已翻译） */
  applyCommand: (command: string, mode: SqlInjectMode) => string | void;
}

/**
 * 把一个 NoSQL 控制台接进 AI 助手：
 * - 登记到控制台登记表（「引用当前命令」从那里读）；
 * - 监听 ai-nosql-inject，把发给本标签页的命令写进控制台。
 *
 * 回调经 ref 取最新值：登记和监听只在挂载时做一次，控制台里的状态变了也不用重新订阅。
 */
export function useNosqlConsoleBridge(args: NosqlConsoleBridgeArgs): void {
  const { tabKey, connectionId } = args;
  const latest = useRef(args);
  useEffect(() => {
    latest.current = args;
  });

  useEffect(() => {
    const key = tabKey ?? `conn:${connectionId}`;
    const unregister = registerNosqlConsole(key, {
      tabKey,
      connectionId,
      dbType: latest.current.dbType,
      get database() {
        return latest.current.database;
      },
      get target() {
        return latest.current.target;
      },
      getText: () => latest.current.getText(),
    });
    const onInject = (event: Event) => {
      const detail = (event as CustomEvent<NosqlInjectDetail>).detail;
      if (!detail?.command?.trim()) return;
      const current = latest.current;
      // 发给指定标签页的只由那个标签页接；没指定标签页的按连接找，且只认挂在标签页上的控制台
      //（对象页里还可能挂着同一个连接的另一份工作台）
      const mine = detail.tabKey
        ? detail.tabKey === current.tabKey
        : !!current.tabKey && detail.connectionId === current.connectionId;
      if (!mine || !claimNosqlInject()) return;
      const failure = current.applyCommand(detail.command, detail.mode);
      if (failure) reportNosqlInjectResult(false, failure);
    };
    window.addEventListener(NOSQL_INJECT_EVENT, onInject);
    return () => {
      window.removeEventListener(NOSQL_INJECT_EVENT, onInject);
      unregister();
    };
  }, [tabKey, connectionId]);
}

export interface RestConsoleBridgeArgs {
  tabKey?: string;
  connectionId: string;
  dbType: string;
  database?: string;
  method: string;
  path: string;
  body: string;
  setMethod: (method: string) => void;
  setPath: (path: string) => void;
  setBody: (body: string) => void;
  /** 认不出命令写法时给用户看的原因（已翻译） */
  unrecognized: string;
}

/**
 * REST 三件套型控制台（方法 / 路径 / 请求体）接进 AI 助手。
 * AI 给的一条命令解成请求后填进三个输入框；只有请求体的只换请求体，方法和路径沿用。
 */
export function useRestConsoleBridge(args: RestConsoleBridgeArgs): void {
  const { method, path, body, setMethod, setPath, setBody, unrecognized, ...rest } = args;
  useNosqlConsoleBridge({
    ...rest,
    getText: () => formatRestRequest({ method, path, body }),
    applyCommand: (command) => {
      const parsed = parseRestRequest(command);
      if (!parsed) return unrecognized;
      if (parsed.method) setMethod(parsed.method);
      if (parsed.path) setPath(parsed.path);
      if (parsed.body) setBody(parsed.body);
    },
  });
}
