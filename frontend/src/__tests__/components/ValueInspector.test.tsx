/**
 * 单元格检视器：
 * 1. 没有活动单元格时是空态；按内容给出可用视图，默认视图跟着识别类型走
 * 2. 用户手动选的视图在换单元格后沿用
 * 3. 数字时间戳默认按数字显示，点提示才切到时间视图；不带时区的时间字符串可以切换解释方式
 * 4. 可编辑时：应用走 onApply、内容没变不回调、「设为 NULL」回调 'NULL'；格式化 / 压缩只改编辑框
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { App } from 'antd';
import i18n from '../../i18n';
import { ValueInspector } from '../../components/DataTable/ValueInspector';
import { base64OfText } from '../../utils/cellInspector';

const t = (key: string) => i18n.t(key);
const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const fmtUtc = (d: Date) =>
  `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;

function renderInspector(
  props: Partial<React.ComponentProps<typeof ValueInspector>> = {},
  onApply = vi.fn()
) {
  const onClose = vi.fn();
  const utils = render(
    <App>
      <ValueInspector
        hasCell
        value="hello"
        columnName="title"
        onClose={onClose}
        onApply={onApply}
        {...props}
      />
    </App>
  );
  return { ...utils, onClose };
}

beforeEach(() => {
  localStorage.clear();
  // antd 的 TextArea 自适应高度依赖 ResizeObserver
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

describe('ValueInspector 视图与识别', () => {
  it('没有活动单元格时显示空态，不给视图', () => {
    renderInspector({ hasCell: false, value: null, columnName: '' });
    expect(screen.getByTestId('inspector-empty')).toHaveTextContent(t('common.inspector.empty'));
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByTestId('inspector-edit')).toBeNull();
  });

  it('普通文本：只有文本 / Base64 / 十六进制视图，默认文本视图并跟随内容', () => {
    renderInspector({ value: 'hello world' });
    const tabs = screen.getAllByRole('tab').map((el) => el.textContent);
    expect(tabs).toEqual([
      t('common.inspector.views.text'),
      t('common.inspector.views.base64'),
      t('common.inspector.views.hex'),
    ]);
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('hello world');
    expect(screen.getByTestId('inspector-kind')).toHaveTextContent(
      t('common.inspector.kinds.text')
    );
    expect(screen.getByTestId('value-inspector')).toHaveTextContent('11');
    expect(screen.getByTestId('value-inspector')).toHaveTextContent('title');

    // 切到十六进制：UTF-8 字节
    fireEvent.click(screen.getByTestId('inspector-view-hex'));
    expect(screen.getByTestId('inspector-hex')).toHaveTextContent('68 65 6c 6c 6f');
    expect(screen.queryByTestId('inspector-text')).toBeNull();

    // Base64 视图：原文不是 Base64 时给编码结果和「仍然尝试解码」
    fireEvent.click(screen.getByTestId('inspector-view-base64'));
    expect(screen.getByTestId('inspector-b64-encoded')).toHaveTextContent(
      base64OfText('hello world')
    );
    expect(screen.getByTestId('inspector-b64-force')).toBeInTheDocument();
  });

  it('换行开关切换 pre 的样式类', () => {
    renderInspector({ value: 'a\nb' });
    expect(screen.getByTestId('inspector-text').className).toContain('is-wrap');
    fireEvent.click(screen.getByTestId('inspector-wrap'));
    expect(screen.getByTestId('inspector-text').className).not.toContain('is-wrap');
  });

  it('超长文本只渲染开头，点「显示全部」后渲染完整内容', () => {
    const long = 'x'.repeat(200_100);
    renderInspector({ value: long });
    expect(screen.getByTestId('inspector-text').textContent).toHaveLength(200_000);
    fireEvent.click(screen.getByTestId('inspector-show-all'));
    expect(screen.getByTestId('inspector-text').textContent).toHaveLength(200_100);
    expect(screen.queryByTestId('inspector-show-all')).toBeNull();
  });

  it('JSON：默认树形视图，可切到格式化文本；手动选的视图换单元格后沿用', () => {
    const { rerender } = renderInspector({
      value: '{"user":"ada","tags":["a","b"],"nested":{"k":1}}',
      columnType: 'json',
    });
    const tree = screen.getByTestId('inspector-json-tree');
    expect(tree).toHaveTextContent('user:');
    expect(tree).toHaveTextContent('"ada"');
    expect(tree).toHaveTextContent('nested:');
    expect(tree).toHaveTextContent('k:');
    expect(screen.getByTestId('inspector-kind')).toHaveTextContent('JSON');

    // 第三层默认收起，点开后才出现里面的键
    fireEvent.click(screen.getByTestId('inspector-json-text-view'));
    expect(screen.getByTestId('inspector-json-pretty').textContent).toBe(
      '{\n  "user": "ada",\n  "tags": [\n    "a",\n    "b"\n  ],\n  "nested": {\n    "k": 1\n  }\n}'
    );
    expect(screen.queryByTestId('inspector-json-tree')).toBeNull();

    // 用户切到「文本」后，换到另一个 JSON 单元格仍是文本视图（不用每格重新点）
    fireEvent.click(screen.getByTestId('inspector-view-text'));
    rerender(
      <App>
        <ValueInspector hasCell value='{"other":1}' columnName="title" />
      </App>
    );
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('{"other":1}');
    expect(screen.queryByTestId('inspector-json-tree')).toBeNull();
  });

  it('JSON 树：深层节点点开才展开，每层超过上限的子项折叠', () => {
    const value = { deep: { deeper: { leaf: 1 } }, many: Array.from({ length: 103 }, (_, i) => i) };
    renderInspector({ value: JSON.stringify(value) });
    const tree = screen.getByTestId('inspector-json-tree');
    // 前两层默认展开，第三层（deeper）收起；收起的节点不提示「未列出」
    const deeperRow = Array.from(tree.querySelectorAll('.vi-json-row')).find((row) =>
      row.textContent?.includes('deeper:')
    )!;
    expect(deeperRow.textContent).toBe('deeper:{1}');
    expect(tree).not.toHaveTextContent('leaf');
    fireEvent.click(deeperRow.querySelector('button')!);
    expect(tree).toHaveTextContent('leaf:1');

    // many 有 103 项，每层最多列 100 个（下标 0–99），余下的折叠并提示数量
    expect(tree).toHaveTextContent('many:[103]');
    expect(tree).toHaveTextContent('99:99');
    expect(tree).not.toHaveTextContent('100:100');
    expect(tree.textContent?.replace(/\s+/g, '')).toContain(
      i18n.t('common.inspector.jsonMore', { count: 3 }).replace(/\s+/g, '')
    );
  });

  it('可读的 Base64 默认进 Base64 视图并给出解码结果', () => {
    renderInspector({ value: base64OfText('你好，世界') });
    expect(screen.getByTestId('inspector-view-base64').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('inspector-b64-decoded')).toHaveTextContent('你好，世界');
    expect(screen.getByTestId('inspector-kind')).toHaveTextContent('Base64');
  });

  it('含 URL 转义的文本同时给出解码结果', () => {
    renderInspector({ value: '%E4%BD%A0%E5%A5%BD' });
    expect(screen.getByTestId('inspector-url-decoded')).toHaveTextContent('你好');
  });
});

describe('ValueInspector 时间视图', () => {
  it('纯数字时间戳默认按数字显示，点提示后切到时间视图', () => {
    renderInspector({ value: '1700000000000', columnType: 'varchar' });
    expect(screen.getByTestId('inspector-kind')).toHaveTextContent(
      t('common.inspector.kinds.number')
    );
    expect(screen.queryByTestId('inspector-ts-iso')).toBeNull();
    fireEvent.click(screen.getByTestId('inspector-ts-hint'));
    expect(screen.getByTestId('inspector-ts-epoch-s').textContent).toContain('1700000000');
    expect(screen.getByTestId('inspector-ts-epoch-ms').textContent).toContain('1700000000000');
    expect(screen.getByTestId('value-inspector')).toHaveTextContent(
      t('common.inspector.tsUnit.ms')
    );
    // 已经在时间视图里了，提示不再出现
    expect(screen.queryByTestId('inspector-ts-hint')).toBeNull();
  });

  it('列类型是日期时间时，纯数字直接按时间戳显示', () => {
    renderInspector({ value: 1700000000, columnType: 'timestamp' });
    expect(screen.getByTestId('inspector-kind')).toHaveTextContent(
      t('common.inspector.kinds.timestamp')
    );
    expect(screen.getByTestId('inspector-ts-epoch-s').textContent).toContain('1700000000');
  });

  it('不带时区的时间字符串默认按本地时间，可切成按 UTC 解释', () => {
    renderInspector({ value: '2024-06-01 08:30:00' });
    expect(screen.getByTestId('inspector-ts-local-value').textContent).toContain(
      '2024-06-01 08:30:00'
    );
    expect(screen.getByTestId('inspector-ts-utc-value').textContent).toContain(
      fmtUtc(new Date(2024, 5, 1, 8, 30, 0))
    );
    fireEvent.click(screen.getByTestId('inspector-ts-utc'));
    expect(screen.getByTestId('inspector-ts-utc-value').textContent).toContain(
      '2024-06-01 08:30:00'
    );
    expect(screen.getByTestId('inspector-ts-local-value').textContent).toContain(
      fmt(new Date(Date.UTC(2024, 5, 1, 8, 30, 0)))
    );
  });

  it('自带时区的字符串不需要选解释方式', () => {
    renderInspector({ value: '2024-06-01T08:30:00Z' });
    expect(screen.queryByTestId('inspector-ts-zone')).toBeNull();
    expect(screen.getByTestId('inspector-ts-utc-value').textContent).toContain(
      '2024-06-01 08:30:00'
    );
  });
});

describe('ValueInspector 编辑与写回', () => {
  it('不可编辑时不出现编辑入口和底部提示', () => {
    renderInspector({ value: 'hello', editable: false });
    expect(screen.queryByTestId('inspector-edit')).toBeNull();
    expect(screen.queryByText(t('common.inspector.footerHint'))).toBeNull();
  });

  it('应用把编辑框的内容原样交给 onApply；内容没变不回调', () => {
    const onApply = vi.fn();
    renderInspector({ value: 'old', editable: true, onApply }, onApply);
    fireEvent.click(screen.getByTestId('inspector-edit'));
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('old');
    // 原样写回：首尾空白不替用户改
    fireEvent.change(textarea, { target: { value: '  new value  ' } });
    fireEvent.click(screen.getByTestId('inspector-apply'));
    expect(onApply).toHaveBeenCalledWith('  new value  ', undefined);
    expect(screen.queryByRole('textbox')).toBeNull();

    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.click(screen.getByTestId('inspector-apply'));
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('取消不写回，「设为 NULL」回调 NULL', () => {
    const onApply = vi.fn();
    renderInspector({ value: 'old', editable: true, onApply }, onApply);
    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'changed' } });
    fireEvent.click(screen.getByTestId('inspector-cancel'));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('old');

    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.click(screen.getByTestId('inspector-set-null'));
    expect(onApply).toHaveBeenCalledWith('NULL', undefined);
  });

  it('格式化 / 压缩 JSON 只改编辑框，要点了应用才写回', () => {
    const onApply = vi.fn();
    renderInspector({ value: '{"a":1}', editable: true, onApply }, onApply);
    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.click(screen.getByTestId('inspector-json-format'));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('{\n  "a": 1\n}');
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('inspector-json-minify'));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('{"a":1}');
    fireEvent.click(screen.getByTestId('inspector-apply'));
    // 和原文相同：不写回
    expect(onApply).not.toHaveBeenCalled();

    // 不是 JSON 的内容不给格式化 / 压缩
    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '{oops' } });
    expect(screen.queryByTestId('inspector-json-format')).toBeNull();
  });

  it('编辑中换到另一个单元格：改过的内容提交回原来那一格（带着它的 cellKey），没改过就不提交', () => {
    const onApply = vi.fn();
    const { rerender } = renderInspector(
      { value: 'first', editable: true, onApply, cellKey: '1:0' },
      onApply
    );
    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'draft' } });
    rerender(
      <App>
        <ValueInspector hasCell value="second" columnName="title" editable cellKey="2:1" />
      </App>
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByTestId('inspector-text')).toHaveTextContent('second');
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith('draft', '1:0');

    // 再换一格但这次没改：不提交
    fireEvent.click(screen.getByTestId('inspector-edit'));
    rerender(
      <App>
        <ValueInspector hasCell value="third" columnName="title" editable cellKey="0:2" />
      </App>
    );
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('编辑中关掉检视器（卸载）：改过的内容同样提交，不丢', () => {
    const onApply = vi.fn();
    const { unmount } = renderInspector(
      { value: 'first', editable: true, onApply, cellKey: '1:0' },
      onApply
    );
    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed' } });
    unmount();
    expect(onApply).toHaveBeenCalledWith('typed', '1:0');
  });

  it('点过取消再换单元格：不提交', () => {
    const onApply = vi.fn();
    const { rerender } = renderInspector(
      { value: 'first', editable: true, onApply, cellKey: '1:0' },
      onApply
    );
    fireEvent.click(screen.getByTestId('inspector-edit'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed' } });
    fireEvent.click(screen.getByTestId('inspector-cancel'));
    rerender(
      <App>
        <ValueInspector hasCell value="second" columnName="title" editable cellKey="2:1" />
      </App>
    );
    expect(onApply).not.toHaveBeenCalled();
  });

  it('关闭按钮回调 onClose', () => {
    const { onClose } = renderInspector({ value: 'hello' });
    fireEvent.click(screen.getByTestId('inspector-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('复制按钮复制原文', async () => {
    renderInspector({ value: 'copy me' });
    // 复制成功后的提示是异步回调里触发的更新，包进 act
    await act(async () => {
      fireEvent.click(screen.getByTestId('inspector-copy'));
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('copy me');
  });
});
