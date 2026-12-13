/**
 * 单元格检视器的内容分析（纯函数，不依赖 React）：
 * 把一个单元格的值识别成 JSON / 时间戳 / Base64 / 图片 / URL 转义 / 普通文本，
 * 并把各个视图要用的文本先算好。
 *
 * 识别宁可保守：判错类型比不判更烦人，拿不准的一律按文本处理。
 */

export type CellValueKind =
  | 'null'
  | 'boolean'
  | 'number'
  | 'json'
  | 'timestamp'
  | 'base64'
  | 'image'
  | 'text';

export interface TimestampInfo {
  /** 解析出的时间（毫秒） */
  ms: number;
  /** 原始值是纯数字时间戳时的单位；日期时间字符串没有这一项 */
  unit?: 's' | 'ms';
  /** 字符串自带时区（Z / ±HH:mm） */
  hasZone: boolean;
  iso: string;
  utc: string;
  local: string;
  utcText: string;
  epochSeconds: number;
  epochMillis: number;
  /** 本地时区的星期，0 = 周日 */
  weekday: number;
}

export interface JsonInfo {
  value: unknown;
  pretty: string;
  /** 值本身是个 JSON 字符串字面量，里面又是一段 JSON（"{\"a\":1}" 这种双层编码） */
  nested: boolean;
}

export interface Base64Info {
  mime?: string;
  bytes: number;
  /** 解出来是可读文本时才有 */
  text?: string;
}

export interface ImageInfo {
  src: string;
  mime: string;
  bytes: number;
  /** 图片数据来自 data URL、Base64 文本、十六进制文本（HEX(col) / X'..'）还是内联 SVG */
  source: 'data-url' | 'base64' | 'hex' | 'svg';
}

export interface IntegerInfo {
  hex: string;
  octal: string;
  binary: string;
}

export interface InspectedValue {
  kind: CellValueKind;
  /** 文本形式；null 为空串 */
  text: string;
  chars: number;
  bytes: number;
  isLong: boolean;
  json?: JsonInfo;
  /** 能按时间解读时才有：纯数字时间戳，或日期时间字符串 */
  timestamp?: TimestampInfo;
  /**
   * 时间戳解读只是「可能」：10 / 13 位的纯数字有三分之一落在 2001–2100 年里，
   * 普通编号也会撞上。这种值默认仍按数字显示，界面上给个入口让用户自己点开
   */
  timestampAmbiguous: boolean;
  base64?: Base64Info;
  image?: ImageInfo;
  /** 含 %XX 转义且解码结果与原文不同时才有 */
  urlDecoded?: string;
  hex: string;
  hexTruncated: boolean;
  integer?: IntegerInfo;
}

export interface InspectHints {
  /** 列的声明类型；结果集没有列元数据时为空 */
  columnType?: string;
}

/** 十六进制视图最多画这么多字节（4096 行 × 16），再大的值只看开头 */
const MAX_HEX_BYTES = 64 * 1024;
/** 超过这个长度就不做 JSON 解析 / 格式化（几 MB 的 JSON 格式化会卡住界面） */
const MAX_JSON_SOURCE = 512 * 1024;
/** 字节数按 UTF-8 精确统计的上限，超过后按字符数估算 */
const MAX_EXACT_BYTES_CHARS = 4 * 1024 * 1024;
/** Base64 候选的最短长度：短的纯字母数字串（单词、编码）太容易撞上 */
const MIN_BASE64_LEN = 16;
/** 视为「长文本」的字符数：提示换行阅读 */
const LONG_TEXT_CHARS = 300;
/** 时间戳年份范围 2001–2100：范围外的 10 / 13 位数字是普通编号 */
const EPOCH_MIN_S = 1_000_000_000;
const EPOCH_MAX_S = 4_102_444_800;
const EPOCH_MIN_MS = EPOCH_MIN_S * 1000;
const EPOCH_MAX_MS = EPOCH_MAX_S * 1000;
/** 列类型是日期时间类时，纯数字值按时间戳自动解读 */
const DATE_TIME_TYPE_RE = /date|time|year\(|timestamp/i;

const DATETIME_RE =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*(?:(Z)|([+-])(\d{2}):?(\d{2}))?)?$/i;

const encoder = new TextEncoder();
const strictDecoder = new TextDecoder('utf-8', { fatal: true });

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function utf8Bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

function isPrintableText(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\t' || ch === '\n' || ch === '\r') continue;
    // 控制字符和替换字符都说明这不是一段可读文本
    if (code < 0x20 || code === 0x7f || code === 0xfffd) return false;
  }
  return true;
}

/** 字节数组的十六进制视图：偏移 + 十六进制 + ASCII 三栏，超限截断 */
export function bytesToHexDump(
  bytes: Uint8Array,
  maxBytes = MAX_HEX_BYTES
): { text: string; truncated: boolean } {
  const limit = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let i = 0; i < limit; i += 16) {
    const chunkEnd = Math.min(i + 16, limit);
    let hex = '';
    let ascii = '';
    for (let j = i; j < chunkEnd; j++) {
      const b = bytes[j];
      // 第 8 个字节后面多留一格便于数位；行尾不留，ASCII 列才能对齐
      hex += b.toString(16).padStart(2, '0') + (j % 8 === 7 && j !== chunkEnd - 1 ? '  ' : ' ');
      ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
    }
    lines.push(`${i.toString(16).padStart(8, '0')}  ${hex.padEnd(49)}  ${ascii}`);
  }
  return { text: lines.join('\n'), truncated: bytes.length > maxBytes };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** 按 Base64 字符集和补位规则解码；不像 Base64（字符集、长度对不上）返回 null */
export function decodeBase64(text: string): Uint8Array | null {
  if (text.length < 4 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  if (text.includes('=')) {
    const body = text.replace(/=+$/, '');
    const paddingNeeded = (4 - (body.length % 4)) % 4;
    if (text.length - body.length !== paddingNeeded) return null;
  }
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function sniffMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  const [a, b, c, d] = bytes;
  if (a === 0x89 && b === 0x50 && c === 0x4e && d === 0x47) return 'image/png';
  if (a === 0xff && b === 0xd8 && c === 0xff) return 'image/jpeg';
  if (a === 0x47 && b === 0x49 && c === 0x46 && d === 0x38) return 'image/gif';
  if (a === 0x42 && b === 0x4d) return 'image/bmp';
  if (a === 0x00 && b === 0x00 && c === 0x01 && d === 0x00) return 'image/x-icon';
  if (a === 0x52 && b === 0x49 && c === 0x46 && d === 0x46) {
    // RIFF 容器：第 8–11 字节是 WEBP 才是图片
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === 'WEBP') return 'image/webp';
  }
  return null;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** 10 位（秒）/ 13 位（毫秒）的纯数字，且落在 2001–2100 年之间 */
export function parseEpochDigits(text: string): { ms: number; unit: 's' | 'ms' } | null {
  if (!/^\d+$/.test(text)) return null;
  if (text.length === 10) {
    const s = Number(text);
    if (s >= EPOCH_MIN_S && s <= EPOCH_MAX_S) return { ms: s * 1000, unit: 's' };
  }
  if (text.length === 13) {
    const ms = Number(text);
    if (ms >= EPOCH_MIN_MS && ms <= EPOCH_MAX_MS) return { ms, unit: 'ms' };
  }
  return null;
}

function yearText(year: number): string {
  return year < 0 ? `-${pad(-year, 4)}` : pad(year, 4);
}

function buildTimestampInfo(
  ms: number,
  opts: { unit?: 's' | 'ms'; hasZone: boolean }
): TimestampInfo {
  const d = new Date(ms);
  const millis = ((ms % 1000) + 1000) % 1000;
  const fraction = millis === 0 ? '' : `.${pad(millis, 3)}`;
  const local = `${yearText(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const utcText = `${yearText(d.getUTCFullYear())}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absOffset = Math.abs(offsetMin);
  const zone = `${sign}${pad(Math.floor(absOffset / 60))}:${pad(absOffset % 60)}`;
  return {
    ms,
    unit: opts.unit,
    hasZone: opts.hasZone,
    iso: `${local.replace(' ', 'T')}${fraction}${zone}`,
    utc: `${utcText.replace(' ', 'T')}${fraction}Z`,
    local,
    utcText,
    epochSeconds: Math.floor(ms / 1000),
    epochMillis: ms,
    weekday: d.getDay(),
  };
}

/**
 * 解析日期时间字符串（`2024-01-02`、`2024-01-02 11:00:00`、`2024-01-02T11:00:00.123+08:00`、
 * `2024/01/02 11:00`）。不带时区的按 assumeUtc 决定当 UTC 还是当本地时间；分量越界（13 月、25 点）返回 null。
 */
export function parseDateTimeString(text: string, assumeUtc: boolean): TimestampInfo | null {
  const m = DATETIME_RE.exec(text.trim());
  if (!m) return null;
  const [, yS, moS, dS, hS, miS, sS, fracS, zS, signS, offHS, offMS] = m;
  const year = Number(yS);
  const month = Number(moS);
  const day = Number(dS);
  const hour = hS ? Number(hS) : 0;
  const minute = hS ? Number(miS) : 0;
  const second = sS ? Number(sS) : 0;
  const millis = fracS ? Math.round(Number(`0.${fracS}`) * 1000) : 0;
  const offH = offHS ? Number(offHS) : 0;
  const offM = offMS ? Number(offMS) : 0;
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offH > 23 ||
    offM > 59
  ) {
    return null;
  }
  const hasZone = Boolean(zS || signS);
  const asUtc = hasZone || assumeUtc;
  let ms = asUtc
    ? Date.UTC(year, month - 1, day, hour, minute, second, millis)
    : new Date(year, month - 1, day, hour, minute, second, millis).getTime();
  if (signS) {
    ms -= (signS === '+' ? 1 : -1) * (offH * 60 + offM) * 60_000;
  }
  if (!Number.isFinite(ms)) return null;
  return buildTimestampInfo(ms, { hasZone });
}

/** 相对时间（「3 天前」/「in 2 hours」），语言跟随界面 */
export function formatRelativeTime(ms: number, now: number, lang: string): string {
  const diff = ms - now;
  const abs = Math.abs(diff);
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const MONTH = 30 * DAY;
  const YEAR = 365 * DAY;
  let value: number;
  let unit: Intl.RelativeTimeFormatUnit;
  if (abs >= YEAR) {
    value = Math.round(diff / YEAR);
    unit = 'year';
  } else if (abs >= MONTH) {
    value = Math.round(diff / MONTH);
    unit = 'month';
  } else if (abs >= DAY) {
    value = Math.round(diff / DAY);
    unit = 'day';
  } else if (abs >= HOUR) {
    value = Math.round(diff / HOUR);
    unit = 'hour';
  } else if (abs >= MIN) {
    value = Math.round(diff / MIN);
    unit = 'minute';
  } else {
    value = Math.round(diff / 1000);
    unit = 'second';
  }
  try {
    return new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(value, unit);
  } catch {
    return '';
  }
}

function isContainerValue(value: unknown): value is Record<string, unknown> | unknown[] {
  return value !== null && typeof value === 'object';
}

function tryParseJson(text: string): JsonInfo | undefined {
  const trimmed = text.trim();
  if (trimmed.length < 2 || trimmed.length > MAX_JSON_SOURCE) return undefined;
  // 以引号开头的也可能是被再编码了一层的 JSON（见下）
  if (trimmed[0] !== '{' && trimmed[0] !== '[' && trimmed[0] !== '"') {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  // 双层编码：JSON 字符串字面量里又是一段 JSON（日志表、消息表里很常见），直接看里面那层
  if (typeof parsed === 'string') {
    const inner = parsed.trim();
    if (inner.length >= 2 && (inner[0] === '{' || inner[0] === '[')) {
      try {
        const innerValue: unknown = JSON.parse(inner);
        if (isContainerValue(innerValue)) {
          return { value: innerValue, pretty: JSON.stringify(innerValue, null, 2), nested: true };
        }
      } catch {
        // 里面那层不是 JSON
      }
    }
    // `"hello"` 这种字符串字面量没有结构可看，按普通文本处理
    return undefined;
  }
  if (!isContainerValue(parsed)) return undefined;
  return { value: parsed, pretty: JSON.stringify(parsed, null, 2), nested: false };
}

/** 整数（含超出安全范围的数字字符串）的十六 / 八 / 二进制写法 */
function integerRadix(text: string): IntegerInfo | undefined {
  if (!/^-?\d{1,400}$/.test(text)) return undefined;
  try {
    const n = BigInt(text);
    const magnitude = n < 0n ? -n : n;
    const sign = n < 0n ? '-' : '';
    return {
      hex: sign + magnitude.toString(16),
      octal: sign + magnitude.toString(8),
      binary: sign + magnitude.toString(2),
    };
  } catch {
    return undefined;
  }
}

/** 含 %XX 的串尝试 URL 解码；解不出或解出来一样就当没有 */
function decodeUrlEscapes(text: string): string | undefined {
  if (!/%[0-9a-fA-F]{2}/.test(text)) return undefined;
  try {
    const decoded = decodeURIComponent(text);
    if (decoded !== text && !decoded.includes('\ufffd')) return decoded;
  } catch {
    // 非法的转义序列
  }
  return undefined;
}

/** 从文本里认图片：data URL、Base64 文本、十六进制文本（HEX(col) / X'..' 的输出）、内联 SVG */
function detectImage(text: string): ImageInfo | undefined {
  const dataUrl = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(text);
  if (dataUrl) {
    return {
      src: `data:${dataUrl[1]};base64,${dataUrl[2].replace(/\s/g, '')}`,
      mime: dataUrl[1].toLowerCase(),
      bytes: 0,
      source: 'data-url',
    };
  }
  const trimmed = text.trim();
  if (/^(<\?xml[\s\S]*?<svg[\s>]|<svg[\s>])/i.test(trimmed)) {
    return {
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`,
      mime: 'image/svg+xml',
      bytes: utf8Bytes(trimmed).length,
      source: 'svg',
    };
  }
  // 整串（去掉换行）是 Base64 或十六进制，且开头是图片的魔数
  const compact = trimmed.replace(/\s+/g, '');
  // 纯十六进制串同时符合 Base64 的字符集和长度规则（HEX(col) 的输出就是），两种解读都要看魔数
  const hexMatch = /^(?:0x|\\x|X')?([0-9a-f]+)'?$/i.exec(compact);
  if (hexMatch && hexMatch[1].length >= 16) {
    const bytes = hexToBytes(hexMatch[1]);
    const mime = bytes ? sniffMime(bytes) : null;
    if (bytes && mime) {
      return {
        src: `data:${mime};base64,${bytesToBase64(bytes)}`,
        mime,
        bytes: bytes.length,
        source: 'hex',
      };
    }
  }
  const bytes = decodeBase64(compact);
  if (!bytes) return undefined;
  const mime = sniffMime(bytes);
  if (!mime) return undefined;
  return {
    src: `data:${mime};base64,${bytesToBase64(bytes)}`,
    mime,
    bytes: bytes.length,
    source: 'base64',
  };
}

function detectBase64(text: string): Base64Info | undefined {
  if (text.length < MIN_BASE64_LEN) return undefined;
  let body: string;
  let mime: string | undefined;
  const dataUrl = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(text);
  if (dataUrl) {
    mime = dataUrl[1].toLowerCase();
    body = dataUrl[2].replace(/\s/g, '');
  } else {
    body = text.trim().replace(/\s+/g, '');
  }
  const bytes = decodeBase64(body);
  if (!bytes) return undefined;
  let decoded: string | undefined;
  try {
    const candidate = strictDecoder.decode(bytes);
    if (isPrintableText(candidate)) decoded = candidate;
  } catch {
    // 不是合法的 UTF-8
  }
  // 解出来既不是可读文本、也没有可识别的文件签名：多半只是恰好长得像 Base64 的普通串，不认
  if (!decoded && !mime && !sniffMime(bytes)) return undefined;
  return { mime, bytes: bytes.length, text: decoded };
}

function safeStringify(value: object): string {
  try {
    const s = JSON.stringify(value);
    return s === undefined ? String(value) : s;
  } catch {
    return String(value);
  }
}

/** 文本的 Base64 编码（按 UTF-8） */
export function base64OfText(text: string): string {
  return bytesToBase64(utf8Bytes(text));
}

/**
 * 不做任何「像不像」的判断，按 Base64 规则硬解一段文本（检视器里「仍然尝试解码」用）。
 * 字符集 / 补位对不上返回 null；解出来是可读 UTF-8 给 text，否则只给字节数和十六进制
 */
export function forceDecodeBase64(
  text: string
): { bytes: number; text?: string; hex: string; truncated: boolean } | null {
  const bytes = decodeBase64(text.trim().replace(/\s+/g, ''));
  if (!bytes) return null;
  const hex = bytesToHexDump(bytes);
  let decoded: string | undefined;
  try {
    const candidate = strictDecoder.decode(bytes);
    if (isPrintableText(candidate)) decoded = candidate;
  } catch {
    // 不是合法的 UTF-8
  }
  return { bytes: bytes.length, text: decoded, hex: hex.text, truncated: hex.truncated };
}

/** 截前 n 个字符，不把代理对切成两半 */
function safeHead(text: string, n: number): string {
  if (text.length <= n) return text;
  const head = text.slice(0, n);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

export function inspectValue(value: unknown, hints: InspectHints = {}): InspectedValue {
  // 网格里 DEFAULT 占位是 Symbol，String() 会抛错
  const text =
    typeof value === 'symbol'
      ? (value.description ?? 'DEFAULT')
      : value == null
        ? ''
        : typeof value === 'string'
          ? value
          : typeof value === 'object'
            ? safeStringify(value)
            : String(value);

  const exact = text.length <= MAX_EXACT_BYTES_CHARS;
  const head = exact ? utf8Bytes(text) : utf8Bytes(safeHead(text, MAX_HEX_BYTES * 2));
  const hex = bytesToHexDump(head, MAX_HEX_BYTES);
  const base: InspectedValue = {
    kind: 'text',
    text,
    chars: text.length,
    bytes: exact ? head.length : text.length,
    isLong: text.length > LONG_TEXT_CHARS || text.includes('\n'),
    timestampAmbiguous: false,
    hex: hex.text,
    hexTruncated: hex.truncated || !exact,
  };
  if (value == null) return { ...base, kind: 'null' };
  if (typeof value === 'boolean') return { ...base, kind: 'boolean' };
  if (typeof value === 'symbol') return base;

  const dateTyped = Boolean(hints.columnType && DATE_TIME_TYPE_RE.test(hints.columnType));

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return base;
    const epoch = parseEpochDigits(String(Math.trunc(value)));
    const timestamp = epoch
      ? buildTimestampInfo(epoch.ms, { unit: epoch.unit, hasZone: true })
      : undefined;
    return {
      ...base,
      // 整数列里的 10 / 13 位数默认按数字看；列类型是日期时间才直接按时间戳解读
      kind: timestamp && dateTyped ? 'timestamp' : 'number',
      timestamp,
      timestampAmbiguous: Boolean(timestamp && !dateTyped),
      integer: Number.isInteger(value) ? integerRadix(String(value)) : undefined,
    };
  }

  const trimmed = text.trim();
  if (!trimmed) return base;

  const image = detectImage(text);
  const json = tryParseJson(text);
  const epoch = parseEpochDigits(trimmed);
  // 不带时区的日期时间字符串先按本地时间给一份，界面上可以切成按 UTC 解释
  const timestamp = epoch
    ? buildTimestampInfo(epoch.ms, { unit: epoch.unit, hasZone: true })
    : (parseDateTimeString(trimmed, false) ?? undefined);
  const ambiguous = Boolean(epoch && !dateTyped);
  const base64 = detectBase64(text);

  let kind: CellValueKind = 'text';
  if (image) kind = 'image';
  else if (json) kind = 'json';
  else if (timestamp && !ambiguous) kind = 'timestamp';
  else if (base64?.text) kind = 'base64';
  else if (epoch) kind = 'number';

  return {
    ...base,
    kind,
    image,
    json,
    timestamp,
    timestampAmbiguous: ambiguous,
    base64,
    integer: /^-?\d+$/.test(trimmed) ? integerRadix(trimmed) : undefined,
    urlDecoded: decodeUrlEscapes(text),
  };
}
