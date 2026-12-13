/**
 * TransferDialog — 导入 / 导出 / 分析类弹窗共用的外壳：标题、主体、底部按钮和运行中的用时。
 *
 * 约定：弹窗组件由父组件条件渲染（`{open && <XDialog … />}`），所以这里没有 open 属性，
 * 每次打开都是全新的表单状态。底部三种形态：
 * - 还没跑：「取消」+ 主按钮
 * - 运行中：只有「取消执行」（关闭按钮、遮罩点击、Esc 都不响应，免得后端还在写、界面已经没了）
 * - 跑完了（完成 / 取消 / 失败）：只有「完成」
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, Space, Typography } from 'antd';
import { StopOutlined } from '@ant-design/icons';
import { formatDurationMs } from '../../utils/formatUnits';
import './transfer-dialog.css';

const { Text } = Typography;

export interface TransferDialogProps {
  title: React.ReactNode;
  /** 主体宽度，默认 560 */
  width?: number;
  running: boolean;
  /** 运行中已经用的时间（毫秒） */
  elapsedMs: number;
  /** 跑完了（完成 / 取消 / 失败）：底部只剩「完成」 */
  finished: boolean;
  /** 必填项没填、输入不合法时主按钮置灰 */
  runDisabled?: boolean;
  runLabel: React.ReactNode;
  /** 主按钮是危险操作（导入前清空这类）时用红色 */
  runDanger?: boolean;
  /**
   * 运行中也允许关窗：任务在服务端继续跑的那种（Reindex），关窗只是不再盯进度。
   * 默认关着——导入 / 导出关了窗后端还在写，只能先取消
   */
  closableWhileRunning?: boolean;
  onRun: () => void;
  onCancelRun: () => void;
  onClose: () => void;
  /** data-testid 前缀：按钮是 `${testId}-run` / `-cancel-run` / `-dismiss` / `-close` */
  testId: string;
  children: React.ReactNode;
}

export const TransferDialog: React.FC<TransferDialogProps> = ({
  title,
  width = 560,
  running,
  elapsedMs,
  finished,
  runDisabled,
  runLabel,
  runDanger = false,
  closableWhileRunning = false,
  onRun,
  onCancelRun,
  onClose,
  testId,
  children,
}) => {
  const { t } = useTranslation();
  const mayClose = !running || closableWhileRunning;

  return (
    <Modal
      open
      title={title}
      width={width}
      onCancel={onClose}
      closable={mayClose}
      mask={{ closable: mayClose }}
      keyboard={mayClose}
      transitionName=""
      maskTransitionName=""
      destroyOnHidden
      footer={
        <div className="xf-dialog-footer">
          {running && (
            <Text type="secondary" className="xf-elapsed" data-testid={`${testId}-elapsed`}>
              {t('common.transfer.elapsed', { time: formatDurationMs(elapsedMs) })}
            </Text>
          )}
          <Space size={8}>
            {running ? (
              <>
                {closableWhileRunning && (
                  <Button onClick={onClose} data-testid={`${testId}-dismiss`}>
                    {t('common.close')}
                  </Button>
                )}
                <Button
                  danger
                  icon={<StopOutlined />}
                  onClick={onCancelRun}
                  data-testid={`${testId}-cancel-run`}
                >
                  {t('common.transfer.cancelRun')}
                </Button>
              </>
            ) : finished ? (
              <Button type="primary" onClick={onClose} data-testid={`${testId}-close`}>
                {t('common.transfer.done')}
              </Button>
            ) : (
              <>
                <Button onClick={onClose} data-testid={`${testId}-dismiss`}>
                  {t('common.cancel')}
                </Button>
                <Button
                  type="primary"
                  danger={runDanger}
                  disabled={runDisabled}
                  onClick={onRun}
                  data-testid={`${testId}-run`}
                >
                  {runLabel}
                </Button>
              </>
            )}
          </Space>
        </div>
      }
    >
      {children}
    </Modal>
  );
};
