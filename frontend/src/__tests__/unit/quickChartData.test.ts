/**
 * 查询结果快速图表的数据层：列类型探测、默认配置、分组聚合、调色板。
 * 三个阈值（像日期的比例 80%、类目 500 / 12 组、行数 rowLimit）都取两侧各验一次。
 */
import { describe, it, expect } from 'vitest';
import {
  CATEGORICAL_PALETTE,
  DEFAULT_ROW_LIMIT,
  MAX_GROUPS,
  MAX_LABEL_LENGTH,
  MAX_PIE_GROUPS,
  OTHER_LABEL,
  buildChartData,
  defaultChartConfig,
  detectColumnKind,
  detectColumnKinds,
  getSeriesColors,
} from '../../components/SQLEditor/QuickChart/quickChartData';
import type { QuickChartConfig } from '../../components/SQLEditor/QuickChart/quickChartData';

const config = (patch: Partial<QuickChartConfig> = {}): QuickChartConfig => ({
  type: 'bar',
  dimension: 'cat',
  metrics: ['amount'],
  aggregation: 'sum',
  stacked: false,
  ...patch,
});

const COLUMNS = ['cat', 'amount', 'qty'];

describe('detectColumnKind', () => {
  it('数字和数值样子的字符串都是 number', () => {
    expect(detectColumnKind([1, 2.5, -3, 0, Number.MAX_SAFE_INTEGER])).toBe('number');
    expect(detectColumnKind(['12.5', '-3', '1e3', '.5', '+7', ' 42 '])).toBe('number');
    expect(detectColumnKind([1, '2', 3.5, '1e3'])).toBe('number');
    // null / undefined / 空串不算值
    expect(detectColumnKind([null, undefined, '', 1])).toBe('number');
  });

  it('只前面像数字的不算 number', () => {
    expect(detectColumnKind(['12abc'])).toBe('string');
    expect(detectColumnKind(['1,234'])).toBe('string');
    expect(detectColumnKind([1, '2', 'x'])).toBe('string');
    // NaN / Infinity 不是有限数字
    expect(detectColumnKind([Number.NaN, Number.POSITIVE_INFINITY])).toBe('string');
  });

  it('常见写法的日期时间是 date', () => {
    const dates = [
      '2026-01-02',
      '2026/01/02',
      '2026-01-02 03:04',
      '2026-01-02 03:04:05',
      '2026-01-02T03:04',
      '2026-01-02T03:04:05',
      '2026-01-02T03:04:05.123Z',
      '2026-01-02T03:04:05+08:00',
      '2026-01-02T03:04:05.123456+00:00',
      '2026-01-02 03:04:05 +0800',
      '2026-01-02t03:04:05z',
    ];
    for (const value of dates) expect(detectColumnKind([value]), value).toBe('date');
    // 夹着空值不影响
    expect(detectColumnKind(['2026-01-02', null, '2026-01-03', '', '2026-01-04'])).toBe('date');
    expect(detectColumnKind([new Date('2026-01-02T00:00:00Z')])).toBe('date');
  });

  it('不太像日期时间的字符串不是 date', () => {
    for (const value of [
      '2026-13-02',
      '2026-01-02 25:00',
      '26-01-02',
      '20260102',
      '2026-01',
      '01/02/2026',
      '2026-01-02 is a date',
    ]) {
      expect(detectColumnKind([value]), value).not.toBe('date');
    }
    expect(detectColumnKind([new Date('not a date')])).toBe('string');
  });

  it('时间戳数字：10 位秒级 / 13 位毫秒级，年份在 1990–2100 之间才算', () => {
    expect(detectColumnKind([1700000000, 1700003600])).toBe('date');
    expect(detectColumnKind([1700000000000, 1700003600000])).toBe('date');
    // 位数不对
    expect(detectColumnKind([170000000, 170000360])).toBe('number');
    expect(detectColumnKind([17000000000, 17000036000])).toBe('number');
    expect(detectColumnKind([170000000000, 170000360000])).toBe('number');
    expect(detectColumnKind([17000000000000, 17000036000000])).toBe('number');
    // 位数对、并且落在年份范围里：1990–2100 年。10 位最小是 1000000000，13 位最小是 1000000000000
    expect(detectColumnKind([1000000000, 4102444799])).toBe('date');
    expect(detectColumnKind([1000000000000, 4133980799999])).toBe('date');
    // 位数对、但超出年份范围
    expect(detectColumnKind([5000000000, 5000003600])).toBe('number');
    expect(detectColumnKind([5000000000000, 5000003600000])).toBe('number');
    expect(detectColumnKind([4133980800])).toBe('number');
    expect(detectColumnKind([4133980800000])).toBe('number');
    // 小数不是时间戳
    expect(detectColumnKind([1700000000.5])).toBe('number');
  });

  it('像日期的值要占到 80%', () => {
    const date = '2026-01-02';
    // 4 / 5 = 80%：够
    expect(detectColumnKind([date, date, date, date, 'x'])).toBe('date');
    // 3 / 5 = 60%：不够；剩下的也不全是数字 → string
    expect(detectColumnKind([date, date, date, 'x', 'x'])).toBe('string');
    // 混着数字也一样按比例看
    expect(detectColumnKind([date, date, date, date, 5])).toBe('date');
    expect(detectColumnKind([date, date, date, 5, 5])).toBe('string');
    const hundred = (dateCount: number) => [
      ...Array.from({ length: dateCount }, () => date),
      ...Array.from({ length: 100 - dateCount }, () => 'x'),
    ];
    expect(detectColumnKind(hundred(79))).toBe('string');
    expect(detectColumnKind(hundred(80))).toBe('date');
  });

  it('布尔（含 true / false 字符串）是 boolean', () => {
    expect(detectColumnKind([true, false])).toBe('boolean');
    expect(detectColumnKind(['true', 'false', true, null])).toBe('boolean');
    expect(detectColumnKind([true, 1])).toBe('string');
    expect(detectColumnKind(['yes', 'no'])).toBe('string');
  });

  it('全空是 other，别的非空值是 string', () => {
    expect(detectColumnKind([])).toBe('other');
    expect(detectColumnKind([null, undefined, ''])).toBe('other');
    expect(detectColumnKind(['a', 'b'])).toBe('string');
    expect(detectColumnKind([{ a: 1 }])).toBe('string');
  });

  it('只看前 500 个非空值', () => {
    const numbers = Array.from({ length: 500 }, (_, i) => i);
    // 第 501 个不是数字：没看到
    expect(detectColumnKind([...numbers, 'x'])).toBe('number');
    expect(detectColumnKind([...numbers, 'x', 'y'])).toBe('number');
    // 第 500 个就是它：算
    expect(detectColumnKind([...numbers.slice(0, 499), 'x', 500])).toBe('string');
    // 空值不占名额
    expect(detectColumnKind([...Array.from({ length: 600 }, () => null), 'x'])).toBe('string');
    expect(detectColumnKind([...Array.from({ length: 600 }, () => ''), 1])).toBe('number');
  });

  it('detectColumnKinds：按列给类型', () => {
    expect(
      detectColumnKinds(
        ['id', 'created_at', 'name', 'ok', 'note'],
        [
          [1, '2026-01-02', 'a', true, null],
          [2, '2026-01-03', 'b', false, ''],
        ]
      )
    ).toEqual(['number', 'date', 'string', 'boolean', 'other']);
  });
});

describe('defaultChartConfig', () => {
  it('有日期列：折线图，维度取日期列，指标取数值列', () => {
    const cfg = defaultChartConfig(
      ['day', 'city', 'amount'],
      [
        ['2026-01-01', 'bj', 10],
        ['2026-01-02', 'sh', 20],
      ]
    );
    expect(cfg).toEqual({
      type: 'line',
      dimension: 'day',
      metrics: ['amount'],
      aggregation: 'sum',
      stacked: false,
    });
  });

  it('没有日期列：柱状图，维度取第一个字符串列；字符串列排在前面也不抢日期列', () => {
    const dated = [
      ['bj', '2026-01-01', 1],
      ['sh', '2026-01-02', 2],
    ];
    expect(defaultChartConfig(['city', 'day', 'amount'], dated)).toMatchObject({
      type: 'line',
      dimension: 'day',
    });
    expect(
      defaultChartConfig(
        ['city', 'amount'],
        [
          ['bj', 1],
          ['sh', 2],
        ]
      )
    ).toMatchObject({ type: 'bar', dimension: 'city' });
  });

  it('数值样子的字符串列也算数值列，最多取前 4 个', () => {
    const columns = ['id', 'a', 'b', 'c', 'd', 'e', 'f'];
    const rows = [[1, '1', '2', '3.5', '4', '5', null]];
    expect(defaultChartConfig(columns, rows).metrics).toEqual(['id', 'a', 'b', 'c']);
    expect(defaultChartConfig(columns, rows).dimension).toBeUndefined();
  });

  it('没有数值列：指标留空、聚合计数，类型是柱状图', () => {
    const cfg = defaultChartConfig(
      ['name', 'flag'],
      [
        ['a', true],
        ['b', false],
      ]
    );
    expect(cfg).toEqual({
      type: 'bar',
      dimension: 'name',
      metrics: [],
      aggregation: 'count',
      stacked: false,
    });
  });

  it('布尔列不当维度；没有可用维度时 dimension 为空', () => {
    expect(defaultChartConfig(['flag', 'amount'], [[true, 1]]).dimension).toBeUndefined();
    expect(defaultChartConfig(['amount'], [[1]]).dimension).toBeUndefined();
  });

  it('空结果集：不抛异常，给一份能用的默认配置', () => {
    expect(defaultChartConfig(['a', 'b'], [])).toEqual({
      type: 'bar',
      dimension: undefined,
      metrics: [],
      aggregation: 'count',
      stacked: false,
    });
  });
});

describe('buildChartData：分组与标签', () => {
  it('按首次出现的顺序分组，同一类的行累加', () => {
    const data = buildChartData(
      COLUMNS,
      [
        ['b', 1, 10],
        ['a', 2, 20],
        ['b', 3, 30],
      ],
      config({ metrics: ['amount', 'qty'] })
    );
    expect(data.labels).toEqual(['b', 'a']);
    expect(data.series).toEqual([
      { key: 'amount', values: [4, 2] },
      { key: 'qty', values: [40, 20] },
    ]);
    expect(data.groupCount).toBe(2);
    expect(data.truncated).toBe(false);
    expect(data.rowsTruncated).toBe(false);
  });

  it('标签：NULL、数字 / 布尔原样、对象转 JSON、超长截到 60 字符', () => {
    const long = 'x'.repeat(100);
    const data = buildChartData(
      ['cat', 'amount'],
      [
        [null, 1],
        [12.5, 2],
        [true, 3],
        [{ id: 7, name: 'n' }, 4],
        [long, 5],
        ['', 6],
      ],
      config()
    );
    expect(data.labels).toEqual([
      'NULL',
      '12.5',
      'true',
      '{"id":7,"name":"n"}',
      'x'.repeat(60),
      '',
    ]);
    expect(data.labels[4]).toHaveLength(MAX_LABEL_LENGTH);
  });

  it('截断不会把代理对（emoji）切成两半', () => {
    const emojis = buildChartData(['cat', 'amount'], [['😀'.repeat(80), 1]], config());
    expect(emojis.labels[0]).toBe('😀'.repeat(30));
    // 第 60 个代码单元正好是一个 emoji 的前半截：整个 emoji 都不要
    const edge = buildChartData(
      ['cat', 'amount'],
      [['a'.repeat(59) + '😀'.repeat(30), 1]],
      config()
    );
    expect(edge.labels[0]).toBe('a'.repeat(59));
  });

  it('标签正好 60 个字符不动，61 个才截到 60', () => {
    const data = buildChartData(
      ['cat', 'amount'],
      [
        ['a'.repeat(60), 1],
        ['b'.repeat(61), 2],
        ['c'.repeat(1000), 3],
      ],
      config()
    );
    expect(data.labels).toEqual(['a'.repeat(60), 'b'.repeat(60), 'c'.repeat(60)]);
  });

  it('date 列的值原样当标签；不选维度时每行一组、标签是行号', () => {
    const dated = buildChartData(
      ['day', 'amount'],
      [
        ['2026-01-02', 1],
        ['2026-01-01', 2],
      ],
      config({ type: 'line', dimension: 'day' })
    );
    expect(dated.labels).toEqual(['2026-01-02', '2026-01-01']);

    const numbered = buildChartData(
      ['cat', 'amount'],
      [
        ['a', 1],
        ['a', 2],
        ['b', 3],
      ],
      config({ dimension: undefined })
    );
    expect(numbered.labels).toEqual(['#1', '#2', '#3']);
    expect(numbered.series[0].values).toEqual([1, 2, 3]);
    expect(numbered.groupCount).toBe(3);
  });
});

describe('buildChartData：聚合', () => {
  const rows = [
    ['a', 1],
    ['a', '2.5'],
    ['a', null],
    ['a', 'x'],
    ['a', ''],
    ['b', 10],
  ];

  it('sum / avg / min / max 只算能转成数字的值', () => {
    const sum = (aggregation: QuickChartConfig['aggregation']) =>
      buildChartData(['cat', 'amount'], rows, config({ aggregation })).series[0].values;
    expect(sum('sum')).toEqual([3.5, 10]);
    expect(sum('avg')).toEqual([1.75, 10]);
    expect(sum('min')).toEqual([1, 10]);
    expect(sum('max')).toEqual([2.5, 10]);
  });

  it('count 数非空值：null 不算，空串和文本都算', () => {
    const data = buildChartData(['cat', 'amount'], rows, config({ aggregation: 'count' }));
    // a：1、'2.5'、'x'、'' → 4；b：10 → 1
    expect(data.series[0].values).toEqual([4, 1]);
  });

  it('count 可以用在字符串列上', () => {
    const data = buildChartData(
      ['cat', 'note'],
      [
        ['a', 'x'],
        ['b', null],
        ['a', ''],
      ],
      config({ metrics: ['note'], aggregation: 'count' })
    );
    expect(data.labels).toEqual(['a', 'b']);
    expect(data.series[0].values).toEqual([2, 0]);
  });

  it('一组里一个能计的值都没有：留 NaN（绘制时断开 / 不画柱）', () => {
    const data = buildChartData(
      ['cat', 'amount'],
      [
        ['a', 1],
        ['b', 'x'],
        ['c', null],
      ],
      config()
    );
    expect(data.labels).toEqual(['a', 'b', 'c']);
    expect(data.series[0].values[0]).toBe(1);
    expect(data.series[0].values[1]).toBeNaN();
    expect(data.series[0].values[2]).toBeNaN();
    // min / max 同样是 NaN
    const minMax = ['min', 'max'] as const;
    for (const aggregation of minMax) {
      expect(
        buildChartData(['cat', 'amount'], [['b', 'x']], config({ aggregation })).series[0].values[0]
      ).toBeNaN();
    }
  });

  it('负数照常聚合', () => {
    const data = buildChartData(
      ['cat', 'amount'],
      [
        ['a', -5],
        ['a', 2],
      ],
      config()
    );
    expect(data.series[0].values).toEqual([-3]);
  });
});

describe('buildChartData：组数上限', () => {
  const manyRows = (count: number) => Array.from({ length: count }, (_, i) => [`g${i}`, i + 1]);

  it('柱状图 / 折线图最多 500 组，只留前面出现的', () => {
    for (const type of ['bar', 'line'] as const) {
      const full = buildChartData(['cat', 'amount'], manyRows(MAX_GROUPS), config({ type }));
      expect(full.labels).toHaveLength(MAX_GROUPS);
      expect(full.groupCount).toBe(MAX_GROUPS);
      expect(full.truncated).toBe(false);

      const over = buildChartData(['cat', 'amount'], manyRows(MAX_GROUPS + 1), config({ type }));
      expect(over.labels).toHaveLength(MAX_GROUPS);
      expect(over.labels[0]).toBe('g0');
      expect(over.labels[MAX_GROUPS - 1]).toBe(`g${MAX_GROUPS - 1}`);
      expect(over.groupCount).toBe(MAX_GROUPS + 1);
      expect(over.truncated).toBe(true);
      // 行数没超 rowLimit，不算 rowsTruncated
      expect(over.rowsTruncated).toBe(false);
    }
  });

  it('饼图最多 12 组：12 组刚好不截断', () => {
    const data = buildChartData(
      ['cat', 'amount'],
      manyRows(MAX_PIE_GROUPS),
      config({ type: 'pie' })
    );
    expect(data.labels).toHaveLength(MAX_PIE_GROUPS);
    expect(data.labels).not.toContain(OTHER_LABEL);
    expect(data.truncated).toBe(false);
    expect(data.groupCount).toBe(MAX_PIE_GROUPS);
  });

  it('饼图 13 组：前 11 组 + 「其他」，「其他」是其余各组加起来', () => {
    const data = buildChartData(
      ['cat', 'amount'],
      manyRows(MAX_PIE_GROUPS + 1),
      config({ type: 'pie' })
    );
    expect(data.labels).toEqual([
      ...'0123456789'.split('').map((i) => `g${i}`),
      'g10',
      OTHER_LABEL,
    ]);
    // g11 = 12、g12 = 13
    expect(data.series).toEqual([
      { key: 'amount', values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 25] },
    ]);
    expect(data.groupCount).toBe(MAX_PIE_GROUPS + 1);
    expect(data.truncated).toBe(true);
  });

  it('饼图只用第一个指标', () => {
    const data = buildChartData(
      ['cat', 'amount', 'qty'],
      [
        ['a', 1, 100],
        ['b', 2, 200],
      ],
      config({ type: 'pie', metrics: ['amount', 'qty'] })
    );
    expect(data.series.map((series) => series.key)).toEqual(['amount']);
  });

  it('饼图的「其他」按原始值重新聚合（不是各组聚合结果再聚合一遍）', () => {
    // 13 组：a 三行，b–k 各一行，l 两行，m 一行。饼图留前 11 组（a–k），l、m 并进「其他」
    const base: unknown[][] = [
      ['a', 10],
      ['a', 10],
      ['a', 10],
      ...'bcdefghijk'.split('').map((name) => [name, 1]),
      ['l', 1],
      ['l', 3],
    ];
    const aggregate = (aggregation: QuickChartConfig['aggregation'], extra: unknown[][] = []) =>
      buildChartData(['cat', 'amount'], [...base, ...extra], config({ type: 'pie', aggregation }))
        .series[0].values;
    const other = 11;

    // 12 组：不截断
    expect(aggregate('sum')).toHaveLength(MAX_PIE_GROUPS);
    // 各组平均值是 10、1…、2、9；按原始值算是 (1 + 3 + 9) / 3
    expect(aggregate('avg', [['m', 9]])[other]).toBeCloseTo(13 / 3, 10);
    expect(aggregate('sum', [['m', 9]])[other]).toBe(13);
    expect(aggregate('count', [['m', 9]])[other]).toBe(3);
    expect(aggregate('min', [['m', 9]])[other]).toBe(1);
    expect(aggregate('max', [['m', 9]])[other]).toBe(9);
    // 留下来的组照常
    expect(aggregate('avg', [['m', 9]])[0]).toBe(10);
  });

  it('结果集里本来就有「其他」这一组时并进同一个，不出现两个', () => {
    const rows = [...manyRows(12), [OTHER_LABEL, 500]];
    const data = buildChartData(['cat', 'amount'], rows, config({ type: 'pie' }));
    expect(data.labels.filter((label) => label === OTHER_LABEL)).toHaveLength(1);
    expect(data.labels).toHaveLength(MAX_PIE_GROUPS);
    expect(data.labels[data.labels.length - 1]).toBe(OTHER_LABEL);
    // g11(12) + 原有的「其他」(500)
    expect(data.series[0].values[data.series[0].values.length - 1]).toBe(512);
  });
});

describe('buildChartData：rowLimit', () => {
  const rows = Array.from({ length: 10 }, (_, i) => [`g${i}`, i + 1]);

  it('先按 rowLimit 截行再分组，并标出 rowsTruncated', () => {
    const data = buildChartData(['cat', 'amount'], rows, config(), 5);
    expect(data.labels).toEqual(['g0', 'g1', 'g2', 'g3', 'g4']);
    expect(data.series[0].values).toEqual([1, 2, 3, 4, 5]);
    expect(data.groupCount).toBe(5);
    expect(data.rowsTruncated).toBe(true);
    expect(data.truncated).toBe(false);
  });

  it('行数正好等于 rowLimit 不算截断', () => {
    expect(buildChartData(['cat', 'amount'], rows, config(), 10).rowsTruncated).toBe(false);
    expect(buildChartData(['cat', 'amount'], rows, config(), 11).rowsTruncated).toBe(false);
  });

  it('不传 rowLimit 默认 5000', () => {
    const many = Array.from({ length: DEFAULT_ROW_LIMIT }, (_, i) => [i % 3, 1]);
    expect(buildChartData(['cat', 'amount'], many, config()).rowsTruncated).toBe(false);
    expect(buildChartData(['cat', 'amount'], [...many, [0, 1]], config()).rowsTruncated).toBe(true);
    expect(DEFAULT_ROW_LIMIT).toBe(5000);
  });

  it('无效的 rowLimit（0、负数、NaN）按默认值处理', () => {
    for (const rowLimit of [0, -1, Number.NaN]) {
      expect(buildChartData(['cat', 'amount'], rows, config(), rowLimit).rowsTruncated).toBe(false);
      expect(buildChartData(['cat', 'amount'], rows, config(), rowLimit).labels).toHaveLength(10);
    }
  });

  it('截行之后的组数不会再触发组数上限的提示', () => {
    const many = Array.from({ length: 600 }, (_, i) => [i, 1]);
    const data = buildChartData(['cat', 'amount'], many, config(), 100);
    expect(data.groupCount).toBe(100);
    expect(data.truncated).toBe(false);
    expect(data.rowsTruncated).toBe(true);
  });
});

describe('buildChartData：空输入与不存在的列', () => {
  const empty = { labels: [], series: [], groupCount: 0, truncated: false, rowsTruncated: false };

  it('rows 为空 / metrics 为空 / 指标列不存在：返回空结果，不抛异常', () => {
    const rows = [['a', 1]];
    expect(buildChartData(COLUMNS, [], config())).toEqual(empty);
    expect(buildChartData(COLUMNS, rows, config({ metrics: [] }))).toEqual(empty);
    expect(buildChartData(COLUMNS, rows, config({ metrics: ['nope'] }))).toEqual(empty);
  });

  it('不存在的指标列被忽略，存在的照常', () => {
    const data = buildChartData(
      COLUMNS,
      [['a', 1, 10]],
      config({ metrics: ['nope', 'amount', 'ghost', 'qty'] })
    );
    expect(data.series.map((series) => series.key)).toEqual(['amount', 'qty']);
  });

  it('不存在的维度列当作没选维度：每行一组', () => {
    const data = buildChartData(
      COLUMNS,
      [
        ['a', 1],
        ['a', 2],
      ],
      config({ dimension: 'nope' })
    );
    expect(data.labels).toEqual(['#1', '#2']);
    expect(data.series[0].values).toEqual([1, 2]);
  });

  it('同一个指标列选了两遍只出一条系列', () => {
    const data = buildChartData(COLUMNS, [['a', 1, 10]], config({ metrics: ['amount', 'amount'] }));
    expect(data.series).toEqual([{ key: 'amount', values: [1] }]);
  });
});

describe('CATEGORICAL_PALETTE', () => {
  const toRgb = (hex: string) =>
    [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
  const luminance = (hex: string) => {
    const [r, g, b] = toRgb(hex).map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  /** CIE Lab 及色差（ΔE76） */
  const lab = (hex: string) => {
    const [r, g, b] = toRgb(hex).map((channel) => {
      const value = channel / 255;
      return value > 0.04045 ? ((value + 0.055) / 1.055) ** 2.4 : value / 12.92;
    });
    const toXyz = (value: number) =>
      value > 0.008856 ? Math.cbrt(value) : 7.787 * value + 16 / 116;
    const x = toXyz((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
    const y = toXyz(r * 0.2126 + g * 0.7152 + b * 0.0722);
    const z = toXyz((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const deltaE = (a: string, b: string) =>
    Math.hypot(...lab(a).map((channel, i) => channel - lab(b)[i]));

  it('12 个不重复的十六进制颜色', () => {
    expect(CATEGORICAL_PALETTE).toHaveLength(12);
    expect(new Set(CATEGORICAL_PALETTE).size).toBe(12);
    for (const color of CATEGORICAL_PALETTE) expect(color).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('除占位的第一位，其余在所有预设的浅色底和深色底上对比度都不低于 3:1', () => {
    // 最深的浅色底（Pro / Modern / Ink 的窗口底）和最亮的深色底（Modern 的卡片）
    const backgrounds = [
      '#F2F3F8',
      '#FAFCFB',
      '#FBFBFB',
      '#12141B',
      '#1B1E22',
      '#24272C',
      '#161616',
    ];
    for (const color of CATEGORICAL_PALETTE.slice(1)) {
      for (const background of backgrounds) {
        expect(contrast(color, background), `${color} on ${background}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('除占位的第一位，其余两两可分（ΔE ≥ 20）', () => {
    const colors = CATEGORICAL_PALETTE.slice(1);
    for (let i = 0; i < colors.length; i++) {
      for (let j = i + 1; j < colors.length; j++) {
        expect(deltaE(colors[i], colors[j]), `${colors[i]} vs ${colors[j]}`).toBeGreaterThanOrEqual(
          20
        );
      }
    }
  });

  it('getSeriesColors：第一条是主题主色，其余依次取色板，超过 11 条就循环', () => {
    expect(getSeriesColors(0, '#123456')).toEqual([]);
    expect(getSeriesColors(3, '#123456')).toEqual(['#123456', '#EA580C', '#DB2777']);
    const thirteen = getSeriesColors(13, '#123456');
    expect(thirteen).toHaveLength(13);
    expect(thirteen[0]).toBe('#123456');
    expect(thirteen.slice(1, 12)).toEqual([...CATEGORICAL_PALETTE.slice(1)]);
    expect(thirteen[12]).toBe(CATEGORICAL_PALETTE[1]);
    // 没给主色：用色板第一位的占位色
    expect(getSeriesColors(2, '')[0]).toBe(CATEGORICAL_PALETTE[0]);
  });
});
