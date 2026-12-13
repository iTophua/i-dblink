import { describe, it, expect } from 'vitest';
import {
  base64OfText,
  bytesToHexDump,
  decodeBase64,
  forceDecodeBase64,
  formatRelativeTime,
  inspectValue,
  parseDateTimeString,
  parseEpochDigits,
} from '../../utils/cellInspector';
import { DEFAULT_MARKER } from '../../components/DataTable/utils';

// 1×1 透明 PNG
const PNG_1X1_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('inspectValue 基础类型', () => {
  it('null / 布尔 / DEFAULT 占位', () => {
    const n = inspectValue(null);
    expect(n.kind).toBe('null');
    expect(n.text).toBe('');
    expect(inspectValue(undefined).kind).toBe('null');
    expect(inspectValue(true).kind).toBe('boolean');
    expect(inspectValue(true).text).toBe('true');
    // 网格里 DEFAULT 是 Symbol，String() 会抛错
    const d = inspectValue(DEFAULT_MARKER);
    expect(d.text).toBe('DEFAULT');
    expect(d.kind).toBe('text');
  });

  it('数字给出进制写法；普通数字不按时间戳解读', () => {
    const v = inspectValue(255);
    expect(v.kind).toBe('number');
    expect(v.integer).toEqual({ hex: 'ff', octal: '377', binary: '11111111' });
    expect(v.timestamp).toBeUndefined();
    expect(inspectValue(1.5).integer).toBeUndefined();
    expect(inspectValue(NaN).kind).toBe('text');
    // 大整数字符串（后端对 BIGINT 的返回形式）也能转，前导 0 不影响
    expect(inspectValue('12345678901234567890').integer?.hex).toBe('ab54a98ceb1f0ad2');
    expect(inspectValue('-10').integer).toEqual({ hex: '-a', octal: '-12', binary: '-1010' });
  });

  it('对象值按 JSON 文本展示', () => {
    const v = inspectValue({ a: 1 });
    expect(v.text).toBe('{"a":1}');
    expect(v.kind).toBe('json');
  });
});

describe('inspectValue 时间戳解读', () => {
  it('10 / 13 位纯数字：能解读但不自动当时间戳，列类型是日期时间才直接按时间戳显示', () => {
    const v = inspectValue('1700000000000');
    expect(v.kind).toBe('number');
    expect(v.timestampAmbiguous).toBe(true);
    expect(v.timestamp?.unit).toBe('ms');
    expect(v.timestamp?.ms).toBe(1700000000000);
    expect(v.timestamp?.hasZone).toBe(true);

    const typed = inspectValue('1700000000', { columnType: 'timestamp' });
    expect(typed.kind).toBe('timestamp');
    expect(typed.timestampAmbiguous).toBe(false);
    expect(typed.timestamp?.unit).toBe('s');

    // 整数列里的 13 位数：多半是编号，默认按数字看
    const intTyped = inspectValue(1700000000000, { columnType: 'bigint' });
    expect(intTyped.kind).toBe('number');
    expect(intTyped.timestampAmbiguous).toBe(true);
  });

  it('年份范围外的 10 / 13 位数字不解读', () => {
    expect(parseEpochDigits('999999999')).toBeNull();
    expect(parseEpochDigits('17000000000')).toBeNull();
    expect(parseEpochDigits('170000000012')).toBeNull();
    expect(parseEpochDigits('abc')).toBeNull();
    expect(inspectValue('9999999999').timestamp).toBeUndefined();
    expect(inspectValue('123456789012').timestamp).toBeUndefined();
  });

  it('日期时间字符串：不带时区的默认按本地时间，带时区的换算成 UTC', () => {
    const local = inspectValue('2024-01-02 11:00:00');
    expect(local.kind).toBe('timestamp');
    expect(local.timestampAmbiguous).toBe(false);
    expect(local.timestamp?.hasZone).toBe(false);
    expect(local.timestamp?.local).toBe('2024-01-02 11:00:00');

    const zoned = inspectValue('2024-01-02T11:00:00+08:00');
    expect(zoned.kind).toBe('timestamp');
    expect(zoned.timestamp?.hasZone).toBe(true);
    expect(zoned.timestamp?.utcText).toBe('2024-01-02 03:00:00');
    expect(zoned.timestamp?.ms).toBe(Date.UTC(2024, 0, 2, 3));
    // iso 是本地时间 + 本地时区偏移
    expect(zoned.timestamp?.iso.startsWith(zoned.timestamp.local.replace(' ', 'T'))).toBe(true);
    expect(zoned.timestamp?.iso).toMatch(/[+-]\d{2}:\d{2}$/);

    expect(inspectValue('2024/01/02 11:00').kind).toBe('timestamp');
    expect(inspectValue('2024-01-02').kind).toBe('timestamp');
    // 分量越界不是日期
    expect(inspectValue('2024-13-02').kind).toBe('text');
    expect(inspectValue('2024-01-02 25:00:00').kind).toBe('text');
  });

  it('parseDateTimeString 按所选时区解释不带时区的字符串', () => {
    const asLocal = parseDateTimeString('2024-06-01 08:30:00', false);
    const asUtc = parseDateTimeString('2024-06-01 08:30:00', true);
    expect(asLocal?.local).toBe('2024-06-01 08:30:00');
    expect(asUtc?.utcText).toBe('2024-06-01 08:30:00');
    expect(asUtc?.ms).toBe(Date.UTC(2024, 5, 1, 8, 30));
    expect(asLocal?.ms).toBe(new Date(2024, 5, 1, 8, 30, 0).getTime());
    // 自带时区时忽略 assumeUtc
    const zoned = parseDateTimeString('2024-06-01T08:30:00Z', false);
    expect(zoned?.ms).toBe(asUtc?.ms);
    // 小数秒
    expect(parseDateTimeString('2024-06-01T08:30:00.123Z', true)?.utc).toBe(
      '2024-06-01T08:30:00.123Z'
    );
  });

  it('formatRelativeTime 跟随界面语言', () => {
    const now = Date.UTC(2026, 11, 13, 12, 0, 0);
    expect(formatRelativeTime(now - 3 * 86_400_000, now, 'en-US')).toBe('3 days ago');
    expect(formatRelativeTime(now - 3 * 86_400_000, now, 'zh-CN')).toContain('天');
    expect(formatRelativeTime(now + 2 * 3_600_000, now, 'en-US')).toBe('in 2 hours');
    expect(formatRelativeTime(now - 5 * 60_000, now, 'en-US')).toBe('5 minutes ago');
  });
});

describe('inspectValue JSON', () => {
  it('对象 / 数组识别为 JSON 并格式化', () => {
    const v = inspectValue('{"b":1,"a":[1,2]}');
    expect(v.kind).toBe('json');
    expect(v.json?.pretty).toBe('{\n  "b": 1,\n  "a": [\n    1,\n    2\n  ]\n}');
    expect(v.json?.nested).toBe(false);
    expect(inspectValue('[1,2]').kind).toBe('json');
  });

  it('双层编码的 JSON 字符串直接看里面那层', () => {
    const v = inspectValue('"{\\"id\\":1,\\"tags\\":[\\"a\\"]}"');
    expect(v.kind).toBe('json');
    expect(v.json?.nested).toBe(true);
    expect(v.json?.pretty).toContain('"id": 1');
  });

  it('以 { 开头但不是 JSON 的按文本处理', () => {
    expect(inspectValue('{not json').kind).toBe('text');
    expect(inspectValue('{').json).toBeUndefined();
    // 普通 JSON 字符串字面量不算 JSON 视图（直接看文本即可）
    expect(inspectValue('"hello"').json).toBeUndefined();
  });
});

describe('inspectValue Base64', () => {
  it('可读文本的 Base64 自动解码', () => {
    const encoded = base64OfText('hello world, 你好');
    const v = inspectValue(encoded);
    expect(v.kind).toBe('base64');
    expect(v.base64?.text).toBe('hello world, 你好');
    expect(v.base64?.bytes).toBe(19);
    // 换行折行的 Base64 也认
    const folded = `${encoded.slice(0, 8)}\n${encoded.slice(8, 16)}\n${encoded.slice(16)}`;
    expect(inspectValue(folded).base64?.text).toBe('hello world, 你好');
  });

  it('太短的、字符集不对的、解不出可读内容的都不认', () => {
    expect(inspectValue('abcd').base64).toBeUndefined();
    expect(inspectValue('not base64!!').base64).toBeUndefined();
    expect(inspectValue('hello world!').base64).toBeUndefined();
    // 32 位十六进制串（MD5）字符集和长度都对得上，但解出来不是可读文本
    expect(inspectValue('d41d8cd98f00b204e9800998ecf8427e').base64).toBeUndefined();
    expect(inspectValue('d41d8cd98f00b204e9800998ecf8427e').kind).toBe('text');
  });

  it('带 MIME 的 data URL 记下 MIME；非图片的不进图片视图', () => {
    const v = inspectValue('data:application/pdf;base64,JVBERi0xLjc=');
    expect(v.base64?.mime).toBe('application/pdf');
    expect(v.base64?.bytes).toBe(8);
    expect(v.image).toBeUndefined();
  });

  it('decodeBase64 / forceDecodeBase64', () => {
    expect(Array.from(decodeBase64('QUJD') ?? [])).toEqual([65, 66, 67]);
    // 补位不对、长度不对
    expect(decodeBase64('Q=')).toBeNull();
    expect(decodeBase64('QUJDA')).toBeNull();
    expect(forceDecodeBase64('%%%')).toBeNull();
    const forced = forceDecodeBase64('iVBORw0KGgo=')!;
    expect(forced.text).toBeUndefined();
    expect(forced.bytes).toBe(8);
    expect(forced.hex).toContain('89 50 4e 47 0d 0a');
  });
});

describe('inspectValue 图片', () => {
  it('Base64 文本、data URL、十六进制文本都能认出图片', () => {
    const fromB64 = inspectValue(PNG_1X1_B64);
    expect(fromB64.kind).toBe('image');
    expect(fromB64.image?.mime).toBe('image/png');
    expect(fromB64.image?.source).toBe('base64');
    expect(fromB64.image?.src.startsWith('data:image/png;base64,')).toBe(true);

    const fromDataUrl = inspectValue(`data:image/png;base64,${PNG_1X1_B64}`);
    expect(fromDataUrl.kind).toBe('image');
    expect(fromDataUrl.image?.source).toBe('data-url');

    // HEX(col) / X'..' 的输出：PNG 魔数
    const fromHex = inspectValue('89504E470D0A1A0A0000000D49484452');
    expect(fromHex.kind).toBe('image');
    expect(fromHex.image?.source).toBe('hex');
    expect(fromHex.image?.mime).toBe('image/png');

    expect(inspectValue('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>').image?.mime).toBe(
      'image/svg+xml'
    );
  });

  it('不是图片魔数的十六进制 / Base64 不进图片视图', () => {
    expect(inspectValue('0123456789abcdef0123456789abcdef').image).toBeUndefined();
    expect(inspectValue('d41d8cd98f00b204e9800998ecf8427e').image).toBeUndefined();
  });
});

describe('inspectValue 其它', () => {
  it('含 %XX 转义的文本给出 URL 解码结果', () => {
    const v = inspectValue('%E4%BD%A0%E5%A5%BD%20world');
    expect(v.kind).toBe('text');
    expect(v.urlDecoded).toBe('你好 world');
    expect(inspectValue('hello').urlDecoded).toBeUndefined();
    expect(inspectValue('%E4%BD').urlDecoded).toBeUndefined();
  });

  it('字符数 / 字节数 / 长文本标记', () => {
    const v = inspectValue('你好\n');
    expect(v.chars).toBe(3);
    expect(v.bytes).toBe(7);
    expect(v.isLong).toBe(true);
    expect(inspectValue('abc').isLong).toBe(false);
    expect(inspectValue('x'.repeat(301)).isLong).toBe(true);
  });

  it('bytesToHexDump 三栏对齐，部分行的 ASCII 列不跑位', () => {
    const bytes = new Uint8Array(20).fill(0x41);
    const { text, truncated } = bytesToHexDump(bytes);
    expect(truncated).toBe(false);
    const [first, second] = text.split('\n');
    expect(first).toContain('00000000');
    expect(first.endsWith('AAAAAAAAAAAAAAAA')).toBe(true);
    expect(second).toContain('00000010');
    expect(second.endsWith('AAAA')).toBe(true);
    expect(first.indexOf('AAAAAAAAAAAAAAAA')).toBe(second.indexOf('AAAA'));
    expect(bytesToHexDump(new Uint8Array(3), 2).truncated).toBe(true);
    expect(inspectValue('AB').hex).toContain('41 42');
    expect(inspectValue('AB').hexTruncated).toBe(false);
  });
});
