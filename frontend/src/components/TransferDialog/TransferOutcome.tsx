/**
 * TransferOutcome — 导入 / 导出跑完后的结果区：数字统计、说明、文件位置、错误明细。
 * 各个弹窗只负责把自己的结果翻成统计项，长相和文案位置在这里统一。
 */
import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button } from 'antd';
import { FolderOpenOutlined } from '@ant-design/icons';
import { api } from '../../api';
import { getErrorMessage } from '../../utils/getErrorMessage';

export interface OutcomeStat {
  label: string;
  value: React.ReactNode;
  tone?: 'danger' | 'warning';
}

export type OutcomeTone = 'info' | 'warning' | 'danger';

export interface TransferOutcomeProps {
  stats: OutcomeStat[];
  /** 说明条：截断、中止、取消这类要让用户看到的话 */
  notes?: Array<{ tone: OutcomeTone; text: string }>;
  /** 导入失败明细（后端最多给前 20 条，带行号） */
  errors?: string[];
  /** 导出文件的位置：有就显示文件行和「在文件管理器中显示」 */
  path?: string;
  testId: string;
}

export const TransferOutcome: React.FC<TransferOutcomeProps> = ({
  stats,
  notes = [],
  errors = [],
  path,
  testId,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const reveal = useCallback(async () => {
    try {
      await api.openInFolder(path ?? '');
    } catch (err: unknown) {
      message.error(`${t('common.transfer.revealFailed')}: ${getErrorMessage(err)}`);
    }
  }, [message, path, t]);

  return (
    <div className="xf-outcome" data-testid={`${testId}-outcome`}>
      {stats.length > 0 && (
        <div className="xf-stats">
          {stats.map((stat) => (
            <div key={stat.label} className={`xf-stat${stat.tone ? ` is-${stat.tone}` : ''}`}>
              <span className="xf-stat-label">{stat.label}</span>
              <span className="xf-stat-value">{stat.value}</span>
            </div>
          ))}
        </div>
      )}

      {notes.map((note) => (
        <Alert
          key={note.text}
          type={note.tone === 'danger' ? 'error' : note.tone}
          showIcon={note.tone !== 'info'}
          title={note.text}
          className="xf-note"
        />
      ))}

      {path && (
        <div className="xf-path-row">
          <span className="xf-path" title={path} data-testid={`${testId}-path`}>
            {path}
          </span>
          <Button
            size="small"
            icon={<FolderOpenOutlined />}
            onClick={() => void reveal()}
            data-testid={`${testId}-reveal`}
          >
            {t('common.transfer.revealInFolder')}
          </Button>
        </div>
      )}

      {errors.length > 0 && (
        <div className="xf-errors">
          <div className="xf-errors-title">{t('common.transfer.errorsTitle')}</div>
          <pre className="xf-errors-list" data-testid={`${testId}-errors`}>
            {errors.join('\n')}
          </pre>
        </div>
      )}
    </div>
  );
};
