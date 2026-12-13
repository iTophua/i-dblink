/**
 * RedisExportDialog — 将指定逻辑库匹配模式的键导出到文件（JSON 可再导入 / RESTORE 命令脚本）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Input, InputNumber, Segmented, Select, Spin, Switch } from 'antd';
import { api } from '../../api';
import { useTransferTask } from '../../hooks/useTransferTask';
import type { TransferResult } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { pickExportPath } from '../../utils/transferFiles';
import { TransferDialog, TransferOutcome } from '../TransferDialog';
import {
  buildExportOptions,
  defaultFileStem,
  exportExtension,
  exportNotes,
  exportStats,
  parseOptionalInt,
  type RedisDbOption,
  type RedisExportFormat,
} from './redisTransfer';
import './redis-transfer.css';

export interface RedisExportDialogProps {
  connectionId: string;
  db: number;
  defaultPattern: string;
  dbs: RedisDbOption[];
  onClose: () => void;
  onExported?: (result: TransferResult) => void;
}

export const RedisExportDialog: React.FC<RedisExportDialogProps> = ({
  connectionId,
  db,
  defaultPattern,
  dbs,
  onClose,
  onExported,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();

  const [targetDb, setTargetDb] = useState<number>(db);
  const [pattern, setPattern] = useState<string>(defaultPattern || '*');
  const [format, setFormat] = useState<RedisExportFormat>('json');
  const [includeTtl, setIncludeTtl] = useState<boolean>(true);
  const [limitText, setLimitText] = useState<string>('');
  const [maxElementsText, setMaxElementsText] = useState<string>('');
  const [savePath, setSavePath] = useState<string>('');
  const [picking, setPicking] = useState<boolean>(false);

  const task = useTransferTask<TransferResult>();
  const mountedRef = useRef(true);
  const notifiedResultRef = useRef<TransferResult | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (task.phase === 'done' && task.result && notifiedResultRef.current !== task.result) {
      notifiedResultRef.current = task.result;
      message.success(t('common.redisTools.exportDone'));
      onExported?.(task.result);
    }
  }, [message, onExported, t, task.phase, task.result]);

  const limitValue = parseOptionalInt(limitText, 0);
  const maxElementsValue = parseOptionalInt(maxElementsText, 0);
  const runDisabled = picking || limitValue === null || maxElementsValue === null;

  const dbSelectOptions =
    dbs.length > 0
      ? dbs.map((d) => ({ value: d.index, label: d.label }))
      : [{ value: targetDb, label: `db${targetDb}` }];

  const pickPath = useCallback(async (): Promise<string> => {
    setPicking(true);
    try {
      const ext = exportExtension(format);
      const defaultName = `${defaultFileStem(`redis-db${targetDb}`, new Date())}.${ext}`;
      const picked = await pickExportPath(defaultName, ext);
      if (mountedRef.current && picked) {
        setSavePath(picked);
      }
      return picked;
    } catch (err: unknown) {
      if (mountedRef.current) {
        message.error(getErrorMessage(err));
      }
      return '';
    } finally {
      if (mountedRef.current) {
        setPicking(false);
      }
    }
  }, [format, message, targetDb]);

  const handleFormatChange = (val: string | number) => {
    setFormat(val as RedisExportFormat);
    // 切换格式后旧路径扩展名不再匹配，清空以免写错类型
    setSavePath('');
  };

  const handleRun = async () => {
    if (limitValue === null || maxElementsValue === null || picking) return;
    let targetPath = savePath.trim();
    if (!targetPath) {
      targetPath = await pickPath();
      if (!targetPath || !mountedRef.current) return;
    }
    const opts = buildExportOptions({
      db: targetDb,
      pattern,
      format,
      includeTtl,
      limit: limitValue,
      maxElementsPerKey: maxElementsValue,
    });
    task.run(() => api.redisExportKeysToFile(connectionId, opts, targetPath));
  };

  return (
    <TransferDialog
      title={t('common.redisTools.exportTitle')}
      running={task.running}
      elapsedMs={task.elapsedMs}
      finished={task.finished}
      runDisabled={runDisabled}
      runLabel={t('common.export')}
      onRun={() => void handleRun()}
      onCancelRun={task.cancel}
      onClose={onClose}
      testId="redis-export"
    >
      <div data-testid="redis-export-dialog">
        {/* 运行中表单留在原处只是置灰：弹窗高度不跳，参数也看得见 */}
        {!task.finished && (
          <div className="xf-form">
            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.db')}</span>
              <div className="xf-row-control">
                <Select
                  size="small"
                  value={targetDb}
                  onChange={setTargetDb}
                  options={dbSelectOptions}
                  popupMatchSelectWidth={false}
                  disabled={task.running}
                  style={{ width: 180 }}
                  data-testid="redis-export-db"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.pattern')}</span>
              <div className="xf-row-control">
                <Input
                  size="small"
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  placeholder="*"
                  disabled={task.running}
                  className="redis-xf-code"
                  data-testid="redis-export-pattern"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.format')}</span>
              <div className="xf-row-control">
                <div>
                  <Segmented
                    size="small"
                    value={format}
                    onChange={handleFormatChange}
                    disabled={task.running}
                    options={[
                      { value: 'json', label: t('common.redisTools.formatJson') },
                      { value: 'commands', label: t('common.redisTools.formatCommands') },
                    ]}
                    data-testid="redis-export-format"
                  />
                </div>
                <span className="xf-hint">
                  {format === 'json'
                    ? t('common.redisTools.formatJsonHint')
                    : t('common.redisTools.formatCommandsHint')}
                </span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.includeTtl')}</span>
              <div className="xf-row-control">
                <div className="redis-xf-inline-switch">
                  <Switch
                    size="small"
                    checked={includeTtl}
                    onChange={setIncludeTtl}
                    disabled={task.running}
                    data-testid="redis-export-ttl"
                  />
                </div>
                <span className="xf-hint">{t('common.redisTools.includeTtlHint')}</span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.limit')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  min={0}
                  changeOnBlur={false}
                  disabled={task.running}
                  placeholder={t('common.redisTools.unlimitedPlaceholder')}
                  status={limitValue === null ? 'error' : undefined}
                  onChange={(v) => setLimitText(v === null || v === undefined ? '' : String(v))}
                  onInput={(text) => setLimitText(text)}
                  style={{ width: 200 }}
                  data-testid="redis-export-limit"
                />
                {limitValue === null && (
                  <span className="xf-hint redis-xf-hint-danger">
                    {t('common.redisTools.invalidNonNegInt')}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.maxElementsPerKey')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  min={0}
                  changeOnBlur={false}
                  disabled={task.running}
                  placeholder={t('common.redisTools.unlimitedPlaceholder')}
                  status={maxElementsValue === null ? 'error' : undefined}
                  onChange={(v) =>
                    setMaxElementsText(v === null || v === undefined ? '' : String(v))
                  }
                  onInput={(text) => setMaxElementsText(text)}
                  style={{ width: 200 }}
                  data-testid="redis-export-max-elements"
                />
                <span
                  className={maxElementsValue === null ? 'xf-hint redis-xf-hint-danger' : 'xf-hint'}
                >
                  {maxElementsValue === null
                    ? t('common.redisTools.invalidNonNegInt')
                    : t('common.redisTools.maxElementsHint')}
                </span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.transfer.savePath')}</span>
              <div className="xf-row-control">
                <div className="redis-xf-path-picker">
                  <Input
                    size="small"
                    readOnly
                    value={savePath}
                    title={savePath}
                    placeholder={t('common.transfer.noSavePath')}
                    className="redis-xf-code"
                    data-testid="redis-export-path"
                  />
                  <Button
                    size="small"
                    loading={picking}
                    disabled={task.running}
                    onClick={() => void pickPath()}
                    data-testid="redis-export-pick-path"
                  >
                    {t('common.transfer.pickSavePath')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {task.running && (
          <div className="redis-xf-running" data-testid="redis-export-running">
            <Spin size="small" />
            <span>{t('common.transfer.running')}</span>
          </div>
        )}

        {task.phase === 'done' && task.result && (
          <TransferOutcome
            stats={exportStats(task.result, t)}
            notes={exportNotes(task.result, t)}
            path={task.result.path}
            testId="redis-export"
          />
        )}

        {task.phase === 'cancelled' && (
          <Alert
            type="info"
            showIcon
            title={t('common.transfer.cancelled')}
            description={t('common.redisTools.exportCancelNote')}
            data-testid="redis-export-cancelled"
          />
        )}

        {task.phase === 'failed' && (
          <Alert type="error" showIcon title={task.error} data-testid="redis-export-error" />
        )}
      </div>
    </TransferDialog>
  );
};
