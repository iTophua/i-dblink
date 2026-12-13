/**
 * TransferDialog（导入 / 导出弹窗的外壳）与 TransferOutcome（结果区）：
 * 1. 底部三种形态：未运行（取消 + 执行）、运行中（只有取消执行 + 用时，不能关）、跑完（只有完成）
 * 2. runDisabled 时执行按钮置灰
 * 3. 结果区：统计、说明条（danger → 错误样式）、失败明细、文件行 + 定位按钮
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { App as AntdApp } from 'antd';
import { OpenInFolder } from '../../../bindings/idblink/backend/app';
import { TransferDialog, TransferOutcome } from '../../components/TransferDialog';
import '../../i18n';

function renderDialog(overrides: Partial<ComponentProps<typeof TransferDialog>> = {}) {
  const onRun = vi.fn();
  const onCancelRun = vi.fn();
  const onClose = vi.fn();
  render(
    <AntdApp>
      <TransferDialog
        title="导出"
        running={false}
        elapsedMs={0}
        finished={false}
        runLabel="导出"
        onRun={onRun}
        onCancelRun={onCancelRun}
        onClose={onClose}
        testId="xf"
        {...overrides}
      >
        <div data-testid="xf-body">body</div>
      </TransferDialog>
    </AntdApp>
  );
  return { onRun, onCancelRun, onClose };
}

describe('TransferDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('还没跑：取消关窗、执行触发 onRun', () => {
    const { onRun, onClose } = renderDialog();
    expect(screen.getByTestId('xf-body')).toBeInTheDocument();
    expect(screen.queryByTestId('xf-cancel-run')).toBeNull();
    fireEvent.click(screen.getByTestId('xf-run'));
    expect(onRun).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('xf-dismiss'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('runDisabled：执行按钮置灰', () => {
    renderDialog({ runDisabled: true });
    expect(screen.getByTestId('xf-run')).toBeDisabled();
  });

  it('运行中：只有「取消执行」，显示用时，右上角没有关闭按钮', () => {
    const { onCancelRun, onRun } = renderDialog({ running: true, elapsedMs: 1500 });
    expect(screen.getByTestId('xf-elapsed').textContent).toContain('1.5 s');
    expect(screen.queryByTestId('xf-run')).toBeNull();
    expect(screen.queryByTestId('xf-dismiss')).toBeNull();
    expect(document.querySelector('.ant-modal-close')).toBeNull();
    fireEvent.click(screen.getByTestId('xf-cancel-run'));
    expect(onCancelRun).toHaveBeenCalledTimes(1);
    expect(onRun).not.toHaveBeenCalled();
  });

  it('closableWhileRunning：运行中也能关窗（任务在服务端继续跑的那种），取消执行和关闭各走各的', () => {
    const { onCancelRun, onClose } = renderDialog({
      running: true,
      elapsedMs: 0,
      closableWhileRunning: true,
    });
    expect(document.querySelector('.ant-modal-close')).not.toBeNull();
    fireEvent.click(screen.getByTestId('xf-dismiss'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCancelRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('xf-cancel-run'));
    expect(onCancelRun).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('跑完了：只有「完成」，点了关窗', () => {
    const { onClose } = renderDialog({ finished: true });
    expect(screen.queryByTestId('xf-run')).toBeNull();
    expect(screen.queryByTestId('xf-dismiss')).toBeNull();
    fireEvent.click(screen.getByTestId('xf-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('runDanger：执行按钮是危险样式', () => {
    renderDialog({ runDanger: true });
    expect(screen.getByTestId('xf-run').className).toContain('ant-btn-dangerous');
  });
});

describe('TransferOutcome', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('渲染统计项（危险 / 警告色调）、说明条和失败明细', () => {
    render(
      <AntdApp>
        <TransferOutcome
          testId="oc"
          stats={[
            { label: '读取', value: '10' },
            { label: '失败', value: '3', tone: 'danger' },
            { label: '更新', value: '1', tone: 'warning' },
          ]}
          notes={[
            { tone: 'info', text: '结果被截断' },
            { tone: 'danger', text: '导入已中止' },
          ]}
          errors={['line 3: duplicate key', 'line 7: invalid json']}
        />
      </AntdApp>
    );
    const outcome = screen.getByTestId('oc-outcome');
    expect(outcome.textContent).toContain('读取');
    expect(outcome.textContent).toContain('10');
    expect(outcome.querySelectorAll('.xf-stat.is-danger')).toHaveLength(1);
    expect(outcome.querySelectorAll('.xf-stat.is-warning')).toHaveLength(1);
    // danger 的说明条按 antd 的 error 样式渲染
    expect(outcome.querySelectorAll('.ant-alert-error')).toHaveLength(1);
    expect(outcome.querySelectorAll('.ant-alert-info')).toHaveLength(1);
    expect(screen.getByTestId('oc-errors').textContent).toBe(
      'line 3: duplicate key\nline 7: invalid json'
    );
    // 没给路径：不显示文件行和定位按钮
    expect(screen.queryByTestId('oc-reveal')).toBeNull();
  });

  it('给了路径：显示路径，「在文件管理器中显示」调 openInFolder', async () => {
    render(
      <AntdApp>
        <TransferOutcome testId="oc" stats={[]} path="/tmp/out.jsonl" />
      </AntdApp>
    );
    expect(screen.getByTestId('oc-path').textContent).toBe('/tmp/out.jsonl');
    fireEvent.click(screen.getByTestId('oc-reveal'));
    // api.openInFolder 里是动态 import，慢一拍
    await waitFor(() => expect(OpenInFolder).toHaveBeenCalledWith('/tmp/out.jsonl'));
  });

  it('定位失败时给出错误提示而不是抛异常', async () => {
    vi.mocked(OpenInFolder).mockRejectedValueOnce(new Error('no handler'));
    render(
      <AntdApp>
        <TransferOutcome testId="oc" stats={[]} path="/tmp/out.jsonl" />
      </AntdApp>
    );
    fireEvent.click(screen.getByTestId('oc-reveal'));
    expect(await screen.findByText('定位文件失败: no handler')).toBeInTheDocument();
  });
});
