/**
 * QuickChart 组件：默认配置、配置栏、空态、状态行、导出 PNG、hover 提示。
 *
 * <canvas> 的 2D 上下文换成记录型替身（measureText 按每个字符 6px 估宽度，其余方法都是 vi.fn()），
 * 这里验证的是「画了 / 重画了 / 用了什么主题色」，像素长什么样要在真实浏览器里看。
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from 'antd';
import { MAX_GROUPS } from '../../components/SQLEditor/QuickChart/quickChartData';
import QuickChartDefault, { QuickChart } from '../../components/SQLEditor/QuickChart';
import { api } from '../../api';

// setupTests 对 bindings 模块的 vi.mock 里没有 SaveExportFileDialog / WriteExportFile，而测试文件里再
// vi.mock 同一个模块盖不掉它（仍然报 "No SaveExportFileDialog export is defined"）。所以盯 api 这一层：
// 组件走的就是 api.saveExportFileDialog → api.writeExportFile
const mockSaveExportFileDialog = vi.spyOn(api, 'saveExportFileDialog');
const mockWriteExportFile = vi.spyOn(api, 'writeExportFile');

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  const t = (key: string) => key;
  return { ...actual, useTranslation: () => ({ t, i18n: { language: 'zh-CN', t } }) };
});

type Mock = ReturnType<typeof vi.fn>;
/** 属性（fillStyle、font…）每次被赋的值，按先后排 */
type History = Map<string, unknown[]>;
/**
 * 2D 上下文的替身：方法是 vi.fn()；赋过值的属性存着最后一次的值，
 * 历次赋值记在 history 里
 */
type RecordingContext = { history: History } & Record<string, Mock>;

/** jsdom 量不到宽度，给一个固定的画布宽度 */
const CANVAS_WIDTH = 640;
/** 替身的文字宽度：每个字符 6px（和字号无关），够用来验证截断和抽稀 */
const CHAR_WIDTH = 6;
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo=';
const contexts = new WeakMap<HTMLCanvasElement, RecordingContext>();
/** 按创建顺序记下每个 canvas 和它的替身：导出 PNG 用的是现建的一个离屏 canvas */
const allCanvases: { canvas: HTMLCanvasElement; context: RecordingContext }[] = [];

/** 同一个 canvas 每次 getContext 拿到的都是同一个替身，调用次数能跨多次绘制累计 */
function contextFor(canvas: HTMLCanvasElement): RecordingContext {
  const cached = contexts.get(canvas);
  if (cached) return cached;
  const methods = new Map<string, Mock>();
  const history: History = new Map();
  const assigned: Record<string, unknown> = {};
  const context = new Proxy(assigned, {
    get(target, prop: string) {
      if (prop === 'history') return history;
      if (prop in target) return target[prop];
      if (!methods.has(prop)) {
        methods.set(
          prop,
          prop === 'measureText'
            ? vi.fn((text: string) => ({ width: String(text).length * CHAR_WIDTH }))
            : vi.fn()
        );
      }
      return methods.get(prop);
    },
    set(target, prop: string, value) {
      target[prop] = value;
      const values = history.get(prop) ?? [];
      values.push(value);
      history.set(prop, values);
      return true;
    },
  }) as unknown as RecordingContext;
  contexts.set(canvas, context);
  allCanvases.push({ canvas, context });
  return context;
}

const CITY_COLUMNS = ['city', 'amount'];
const CITY_ROWS = [
  ['bj', 10],
  ['sh', 20],
  ['gz', 30],
];

function chartElement(props: Partial<React.ComponentProps<typeof QuickChart>> = {}) {
  return (
    <App>
      <QuickChart columns={CITY_COLUMNS} rows={CITY_ROWS} isDark={false} {...props} />
    </App>
  );
}

function mainContext(): RecordingContext {
  const canvas = screen.getByTestId('quick-chart-canvas').querySelector('canvas');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('canvas 没有渲染出来');
  return canvas.getContext('2d') as unknown as RecordingContext;
}

const paints = () => (mainContext().clearRect as Mock).mock.calls.length;

/** 画一次图，返回所有写进画布的文字（图例、刻度、类目轴标签，按绘制顺序） */
async function drawnText(rows: unknown[][], columns: string[] = CITY_COLUMNS) {
  const { unmount } = render(chartElement({ columns, rows }));
  await waitForPaint();
  const texts = (mainContext().fillText as Mock).mock.calls.map((call) => call[0]);
  unmount();
  return texts;
}

/** 等到至少画过一次（绘制在 rAF 里，是异步的） */
async function waitForPaint(count = 1) {
  await waitFor(() => expect(paints()).toBeGreaterThanOrEqual(count));
}

/** 在 antd Select 里选一项：先展开，再点下拉里的选项 */
async function pick(testId: string, label: string) {
  // antd 6 的 Select：data-testid 落在 .ant-select 根节点上，展开要按它里面的 combobox 输入框
  const root = screen.getByTestId(testId);
  fireEvent.mouseDown(root.querySelector('input[role="combobox"]') ?? root);
  // 下拉里同一项会渲染两份（可见列表 + 无障碍用的隐藏列表），点最后一份即可
  const options = await screen.findAllByText(label, {
    selector: '.ant-select-item-option-content',
  });
  await act(async () => {
    fireEvent.click(options[options.length - 1]);
  });
}

const resizeObservers: ResizeObserverStub[] = [];

/** 记录型 ResizeObserver：监听 / 断开都留痕，jsdom 里不会真的回调 */
class ResizeObserverStub {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor() {
    resizeObservers.push(this);
  }
}

const clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

beforeAll(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement
  ) {
    return contextFor(this) as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(PNG_DATA_URL);
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => CANVAS_WIDTH,
  });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  // antd Select 的虚拟列表依赖 ResizeObserver，jsdom 里没有；画布也靠它跟随容器宽度
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (clientWidthDescriptor) {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDescriptor);
  } else {
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  }
});

beforeEach(() => {
  mockSaveExportFileDialog.mockReset().mockResolvedValue('/tmp/sales.png');
  mockWriteExportFile.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('QuickChart', () => {
  it('默认导出和具名导出是同一个组件', () => {
    expect(QuickChartDefault).toBe(QuickChart);
  });

  it('挂载时按结果集生成默认配置：类型 / 维度 / 指标', async () => {
    render(
      chartElement({
        columns: ['day', 'city', 'amount', 'qty'],
        rows: [
          ['2026-01-01', 'bj', 10, 1],
          ['2026-01-02', 'sh', 20, 2],
        ],
      })
    );
    expect(screen.getByTestId('quick-chart')).toBeInTheDocument();
    // 有日期列 → 折线图
    expect(screen.getByRole('radio', { name: 'common.quickChart.typeLine' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'common.quickChart.typeBar' })).not.toBeChecked();
    expect(
      within(screen.getByTestId('quick-chart-dimension')).getByText('day')
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('quick-chart-metrics')).getByText('amount')
    ).toBeInTheDocument();
    expect(within(screen.getByTestId('quick-chart-metrics')).getByText('qty')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('quick-chart-aggregation')).getByText('common.quickChart.aggSum')
    ).toBeInTheDocument();
    // 柱状图 / 折线图才有堆叠开关
    expect(screen.getByTestId('quick-chart-stacked')).toBeInTheDocument();

    // 画布带可访问名称，并且真的画了
    expect(screen.getByRole('img', { name: 'common.quickChart.ariaLabel' })).toBeInTheDocument();
    await waitForPaint();
    expect((mainContext().fillText as Mock).mock.calls.length).toBeGreaterThan(0);
  });

  it('切换类型会重绘；饼图隐藏堆叠开关', async () => {
    render(chartElement());
    await waitForPaint();
    expect((mainContext().arc as Mock).mock.calls.length).toBe(0);

    const before = paints();
    fireEvent.click(screen.getByRole('radio', { name: 'common.quickChart.typePie' }));
    expect(screen.queryByTestId('quick-chart-stacked')).toBeNull();
    await waitFor(() => expect(paints()).toBeGreaterThan(before));
    // 饼图画的是扇区
    expect((mainContext().arc as Mock).mock.calls.length).toBeGreaterThan(0);

    const afterPie = paints();
    fireEvent.click(screen.getByRole('radio', { name: 'common.quickChart.typeLine' }));
    expect(screen.getByTestId('quick-chart-stacked')).toBeInTheDocument();
    await waitFor(() => expect(paints()).toBeGreaterThan(afterPie));
  });

  it('isDark 变了会重绘，并换成深色主题的网格线颜色', async () => {
    const { rerender } = render(chartElement());
    await waitForPaint();
    // Pro 浅色的 0 轴线（borderDark）；它是柱状图最后画的一条线
    expect(mainContext().strokeStyle).toBe('#C9CDDC');

    const before = paints();
    rerender(chartElement({ isDark: true }));
    await waitFor(() => expect(paints()).toBeGreaterThan(before));
    expect(mainContext().strokeStyle).toBe('rgba(255, 255, 255, 0.14)');
  });

  it('空态：结果集没有行', () => {
    render(chartElement({ rows: [] }));
    expect(screen.getByTestId('quick-chart-empty')).toHaveTextContent(
      'common.quickChart.emptyNoRows'
    );
    expect(screen.queryByTestId('quick-chart-canvas')).toBeNull();
    expect(screen.queryByTestId('quick-chart-status')).toBeNull();
    expect(screen.getByTestId('quick-chart-export')).toBeDisabled();
  });

  it('空态：没有数值列时默认按计数、指标留空；换成别的聚合就提示没有数值列', async () => {
    render(
      chartElement({
        columns: ['name'],
        rows: [['a'], ['b']],
      })
    );
    expect(screen.getByTestId('quick-chart-empty')).toHaveTextContent(
      'common.quickChart.emptyNoMetric'
    );
    expect(screen.getByTestId('quick-chart-aggregation')).toHaveTextContent(
      'common.quickChart.aggCount'
    );
    // 没有组可数时状态行只报行数
    expect(screen.getByTestId('quick-chart-status')).toHaveTextContent(
      'common.quickChart.statusRows'
    );
    expect(screen.queryByTestId('quick-chart-canvas')).toBeNull();
    expect(screen.getByTestId('quick-chart-export')).toBeDisabled();

    await pick('quick-chart-aggregation', 'common.quickChart.aggSum');
    expect(screen.getByTestId('quick-chart-empty')).toHaveTextContent(
      'common.quickChart.emptyNoNumber'
    );
    expect(screen.getByTestId('quick-chart-export')).toBeDisabled();
  });

  it('纵轴刻度：小范围的整数用整数步长；有负值时刻度跨过 0', async () => {
    // 0–2 的计数：刻度是 0 / 1 / 2，不是 0.25 / 0.5 / 0.75
    const counts = await drawnText([
      ['a', 2],
      ['b', 1],
      ['c', 0],
    ]);
    expect(counts).toEqual(expect.arrayContaining(['amount', 'a', 'b', 'c', '0', '1', '2']));
    expect(counts).not.toContain('0.5');

    // −30 到 10：刻度 −30 / −20 / −10 / 0 / 10，两头不白白多出一大截
    const signed = await drawnText([
      ['a', -30],
      ['b', 10],
    ]);
    expect(signed).toEqual(expect.arrayContaining(['-30', '-20', '-10', '0', '10']));
    expect(signed).not.toContain('-100');

    // −200 到 2,140：为了凑够 5 条把轴拉到 −1,000 ~ 3,000 不划算，宁可 7 条刻度也要两头留白少
    const wide = await drawnText([
      ['a', -200],
      ['b', 2140],
    ]);
    expect(wide).toEqual(
      expect.arrayContaining(['-500', '0', '500', '1,000', '1,500', '2,000', '2,500'])
    );
    expect(wide).not.toContain('-1,000');
  });

  it('类目轴标签：太密的隔几个画一个，画出来的都是完整的', async () => {
    // 14 个日期标签，每个 60px 宽，一格只有 42px：隔一个画一个
    const days = Array.from({ length: 14 }, (_, i) => [
      new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      i + 1,
    ]);
    const texts = await drawnText(days, ['day', 'v']);
    expect(texts.filter((text) => String(text).startsWith('2026-'))).toEqual([
      '2026-01-01',
      '2026-01-03',
      '2026-01-05',
      '2026-01-07',
      '2026-01-09',
      '2026-01-11',
      '2026-01-13',
    ]);
    // 不是先截成「20…」再画
    expect(texts.some((text) => String(text).endsWith('…'))).toBe(false);
  });

  it('类目轴标签：超长的截断加省略号，短的不受影响，也不会因为别人长就被挤掉', async () => {
    const texts = await drawnText([
      ['仓'.repeat(60), 10],
      ['短', 20],
      ['库'.repeat(60), 30],
    ]);
    const truncated = texts.filter((text) => /^[仓库]+…$/.test(String(text)));
    expect(truncated).toHaveLength(2);
    // 最宽 140px
    for (const label of truncated)
      expect(label.length).toBeLessThanOrEqual(Math.floor(140 / CHAR_WIDTH));
    expect(texts).toContain('短');
  });

  it('状态行：共多少行、多少组', () => {
    render(chartElement());
    const status = screen.getByTestId('quick-chart-status');
    expect(status).toHaveTextContent('common.quickChart.status');
    expect(status).not.toHaveTextContent('Truncated');
  });

  it('状态行：组数超过上限时说明只显示了前多少组', () => {
    render(
      chartElement({
        rows: Array.from({ length: MAX_GROUPS + 1 }, (_, i) => [`g${i}`, i + 1]),
      })
    );
    const status = screen.getByTestId('quick-chart-status');
    expect(status).toHaveTextContent('common.quickChart.status');
    expect(status).toHaveTextContent('common.quickChart.statusGroupsTruncated');
    expect(status).not.toHaveTextContent('common.quickChart.statusRowsTruncated');
  });

  it('状态行：行数超过 rowLimit 时说明只统计了前多少行', () => {
    render(chartElement({ rowLimit: 2 }));
    const status = screen.getByTestId('quick-chart-status');
    expect(status).toHaveTextContent('common.quickChart.status');
    expect(status).toHaveTextContent('common.quickChart.statusRowsTruncated');
    expect(status).not.toHaveTextContent('common.quickChart.statusGroupsTruncated');
  });

  it('导出 PNG：保存对话框 → 写文件 → 成功提示', async () => {
    render(chartElement({ exportName: 'sales' }));
    await waitForPaint();
    fireEvent.click(screen.getByTestId('quick-chart-export'));

    await waitFor(() => expect(mockWriteExportFile).toHaveBeenCalled());
    expect(mockSaveExportFileDialog).toHaveBeenCalledTimes(1);
    expect(mockSaveExportFileDialog).toHaveBeenCalledWith('sales.png', 'png');
    // 写进去的是不带 data: 前缀的 base64
    expect(mockWriteExportFile).toHaveBeenCalledTimes(1);
    expect(mockWriteExportFile).toHaveBeenCalledWith('/tmp/sales.png', 'iVBORw0KGgo=');
    expect(await screen.findByText('common.quickChart.exportSuccess')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('quick-chart-export')).not.toBeDisabled());
  });

  it('导出 PNG：没给 exportName 时文件名是 chart.png', async () => {
    render(chartElement());
    await waitForPaint();
    fireEvent.click(screen.getByTestId('quick-chart-export'));
    await waitFor(() => expect(mockWriteExportFile).toHaveBeenCalled());
    expect(mockSaveExportFileDialog).toHaveBeenCalledWith('chart.png', 'png');
  });

  it('导出的是 1200 × 620 的 2 倍图：自带底色，带图例和轴，字号比屏幕上大一档', async () => {
    const { rerender } = render(chartElement());
    await waitForPaint();
    const FONT = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    const exportOnce = async () => {
      const before = allCanvases.length;
      fireEvent.click(screen.getByTestId('quick-chart-export'));
      await waitFor(() => expect(mockWriteExportFile).toHaveBeenCalled());
      expect(allCanvases).toHaveLength(before + 1);
      return allCanvases[allCanvases.length - 1];
    };

    const light = await exportOnce();
    // 逻辑尺寸 1200 × 620，放大 2 倍
    expect([light.canvas.width, light.canvas.height]).toEqual([2400, 1240]);
    expect(light.context.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);
    // 先铺一层当前主题的卡片底色，透明 PNG 贴到别处是黑底
    expect(light.context.fillRect).toHaveBeenCalledWith(0, 0, 1200, 620);
    expect(light.context.history.get('fillStyle')?.[0]).toBe('#FFFFFF');
    // 刻度 13、图例 14（屏幕上是 11 / 12），都在字号阶梯上
    const fonts = light.context.history.get('font') as string[];
    expect(fonts).toContain(`13px ${FONT}`);
    expect(fonts).toContain(`14px ${FONT}`);
    expect(fonts.every((font) => /^(11|12|13|14)px /.test(font))).toBe(true);
    // 轴、网格线和图例文字
    expect(light.context.stroke.mock.calls.length).toBeGreaterThan(0);
    expect(light.context.fillText.mock.calls.length).toBeGreaterThan(5);

    // 深色主题导出的就是深色底
    rerender(chartElement({ isDark: true }));
    const dark = await exportOnce();
    expect(dark.context.history.get('fillStyle')?.[0]).toBe('#12141B');
  });

  it('取消保存：不写文件，也不提示', async () => {
    mockSaveExportFileDialog.mockResolvedValue('');
    render(chartElement());
    await waitForPaint();
    fireEvent.click(screen.getByTestId('quick-chart-export'));

    await waitFor(() => expect(mockSaveExportFileDialog).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockWriteExportFile).not.toHaveBeenCalled();
    expect(screen.queryByText('common.quickChart.exportSuccess')).toBeNull();
    expect(screen.queryByText(/^quickChart.exportFailed/)).toBeNull();
    // 按钮从 loading 恢复
    await waitFor(() => expect(screen.getByTestId('quick-chart-export')).not.toBeDisabled());
  });

  it('写文件失败：提示导出失败，按钮恢复', async () => {
    mockWriteExportFile.mockRejectedValueOnce(new Error('disk full'));
    render(chartElement());
    await waitForPaint();
    fireEvent.click(screen.getByTestId('quick-chart-export'));

    expect(
      await screen.findByText('common.quickChart.exportFailed: disk full')
    ).toBeInTheDocument();
    expect(screen.queryByText('common.quickChart.exportSuccess')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('quick-chart-export')).not.toBeDisabled());
  });

  it('hover：提示框列出标签和各指标的值，移开后消失', async () => {
    render(chartElement());
    await waitForPaint();
    const surface = screen.getByTestId('quick-chart-canvas');
    expect(screen.queryByTestId('quick-chart-tooltip')).toBeNull();

    // 三个类目平分绘图区（596px，从 x = 32 起）：x = 300 落在第二组（sh）上
    const before = paints();
    fireEvent.mouseMove(surface, { clientX: 300, clientY: 150 });
    const tooltip = screen.getByTestId('quick-chart-tooltip');
    expect(tooltip).toHaveTextContent('sh');
    expect(tooltip).toHaveTextContent('amount');
    expect(tooltip).toHaveTextContent('20');
    // 鼠标停着的时候不动它，提示框跟着鼠标定位
    expect(tooltip).toHaveStyle({ position: 'absolute', 'pointer-events': 'none' });
    expect(tooltip).toHaveStyle({ visibility: 'visible' });
    // hover 的那一组要重画：高亮它（先给这一组衬一层主色的底，压暗其余的）
    await waitFor(() => expect(paints()).toBeGreaterThan(before));
    // 画布 640 × 320：图例一行（20px）在上、和绘图区之间留 8px，类目标签（11px 字 + 留白）在下，
    // 绘图区是 y 36–293、x 32–628（左边 12 + 最宽的刻度文字 "10" 12px + 8）；衬底是第二组（x = 32 + 596 / 3）那一整列
    expect(mainContext().fillRect).toHaveBeenCalledWith(
      expect.closeTo(32 + 596 / 3, 6),
      36,
      expect.closeTo(596 / 3, 6),
      257
    );
    // 类目轴的文字颜色不被系列色带跑
    expect(mainContext().fillStyle).toBe('#4A4E5C');

    fireEvent.mouseLeave(surface);
    expect(screen.queryByTestId('quick-chart-tooltip')).toBeNull();
  });

  it('hover：移到绘图区外提示框消失', async () => {
    render(chartElement());
    await waitForPaint();
    const surface = screen.getByTestId('quick-chart-canvas');
    fireEvent.mouseMove(surface, { clientX: 300, clientY: 150 });
    expect(screen.getByTestId('quick-chart-tooltip')).toBeInTheDocument();
    // 最上面的图例区
    fireEvent.mouseMove(surface, { clientX: 330, clientY: 5 });
    expect(screen.queryByTestId('quick-chart-tooltip')).toBeNull();
  });

  it('饼图 hover 扇区：提示值和占比', async () => {
    render(
      chartElement({
        rows: [
          ['bj', 10],
          ['sh', 30],
        ],
      })
    );
    await waitForPaint();
    fireEvent.click(screen.getByRole('radio', { name: 'common.quickChart.typePie' }));
    await waitForPaint(2);

    // 画布 640 宽 → 图例在右侧，饼图占左边 371px：圆心 (185.5, 160)、半径 148。
    // bj 占 25%（12 点到 3 点），取 45° 方向、离圆心 100px 的点
    fireEvent.mouseMove(screen.getByTestId('quick-chart-canvas'), { clientX: 256, clientY: 89 });
    const tooltip = screen.getByTestId('quick-chart-tooltip');
    expect(tooltip).toHaveTextContent('bj');
    expect(tooltip).toHaveTextContent('10 (25%)');

    // 圆外
    fireEvent.mouseMove(screen.getByTestId('quick-chart-canvas'), { clientX: 330, clientY: 89 });
    expect(screen.queryByTestId('quick-chart-tooltip')).toBeNull();
  });

  it('换了列结构就回到默认配置；列不变、只换数据时沿用当前配置', async () => {
    const { rerender } = render(chartElement());
    await waitForPaint();
    fireEvent.click(screen.getByRole('radio', { name: 'common.quickChart.typePie' }));
    expect(screen.getByRole('radio', { name: 'common.quickChart.typePie' })).toBeChecked();

    // 同样的列、新的行数组（父组件每次渲染都给新引用）：还是饼图
    rerender(
      chartElement({
        columns: [...CITY_COLUMNS],
        rows: CITY_ROWS.map((row) => [...row]),
      })
    );
    expect(screen.getByRole('radio', { name: 'common.quickChart.typePie' })).toBeChecked();

    // 列结构变了：按新的结果集重新猜
    rerender(
      chartElement({
        columns: ['day', 'amount'],
        rows: [
          ['2026-01-01', 1],
          ['2026-01-02', 2],
        ],
      })
    );
    expect(screen.getByRole('radio', { name: 'common.quickChart.typeLine' })).toBeChecked();
    expect(
      within(screen.getByTestId('quick-chart-dimension')).getByText('day')
    ).toBeInTheDocument();
  });

  it('卸载时断开 ResizeObserver，之后不再绘制', async () => {
    const { unmount } = render(chartElement());
    await waitForPaint();
    const canvas = screen.getByTestId('quick-chart-canvas').querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('canvas 没有渲染出来');
    const clearRect = canvas.getContext('2d') as unknown as RecordingContext;
    const observer = resizeObservers[resizeObservers.length - 1];
    expect(observer.observe).toHaveBeenCalledTimes(1);
    const painted = (clearRect.clearRect as Mock).mock.calls.length;

    unmount();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect((clearRect.clearRect as Mock).mock.calls.length).toBe(painted);
  });

  it('拿不到 2D 上下文时不报错，界面照常', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(null);
    render(chartElement());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(screen.getByTestId('quick-chart-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('quick-chart-export')).not.toBeDisabled();
  });
});
