/**
 * RedisImportDialog — 从本工具导出的 JSON 文件导入键到目标 Redis 逻辑库。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Input, InputNumber, Segmented, Select, Spin, Switch } from 'antd';
import { api } from '../../api';
import { useTransferTask } from '../../hooks/useTransferTask';
import type { ImportResult } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { baseName, pickImportFile } from '../../utils/transferFiles';
import { TransferDialog, TransferOutcome } from '../TransferDialog';
import {
  buildImportOptions,
  importNotes,
  importStats,
  parseBatchSize,
  REDIS_BATCH_DEFAULT,
  REDIS_BATCH_MAX,
  REDIS_BATCH_MIN,
  type RedisDbOption,
  type RedisImportMode,
  type RedisImportTtlMode,
} from './redisTransfer';
import './redis-transfer.css';

export interface RedisImportDialogProps {
  connectionId: string;
  db: number;
  dbs: RedisDbOption[];
  onClose: () => void;
  /** 跑过一次（完成 / 取消 / 失败）后关窗时调用：取消、失败之前写进去的键也要刷新出来 */
  onImported?: (result: ImportResult | null) => void;
}

export const RedisImportDialog: React.FC<RedisImportDialogProps> = ({
  connectionId,
  db,
  dbs,
  onClose,
  onImported,
}) => {
  const { t } = useTranslation();
  const { message, modal } = App.useApp();

  const [filePath, setFilePath] = useState<string>('');
  const [targetDb, setTargetDb] = useState<number>(db);
  const [mode, setMode] = useState<RedisImportMode>('overwrite');
  const [ttlMode, setTtlMode] = useState<RedisImportTtlMode>('file');
  const [flushDb, setFlushDb] = useState<boolean>(false);
  const [batchText, setBatchText] = useState<string>(String(REDIS_BATCH_DEFAULT));
  const [picking, setPicking] = useState<boolean>(false);

  const task = useTransferTask<ImportResult>();
  const mountedRef = useRef(true);
  const notifiedResultRef = useRef<ImportResult | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (task.phase === 'done' && task.result && notifiedResultRef.current !== task.result) {
      notifiedResultRef.current = task.result;
      if (task.result.failed === 0) {
        message.success(t('common.redisTools.importDone'));
      }
    }
  }, [message, t, task.phase, task.result]);

  const batchValue = parseBatchSize(batchText);
  const runDisabled = picking || !filePath.trim() || batchValue === null;

  const dbSelectOptions =
    dbs.length > 0
      ? dbs.map((d) => ({ value: d.index, label: d.label }))
      : [{ value: targetDb, label: `db${targetDb}` }];

  const handlePickFile = async () => {
    setPicking(true);
    try {
      const picked = await pickImportFile(
        [{ DisplayName: t('common.redisTools.jsonFiles'), Pattern: '*.json' }],
        t('common.redisTools.pickImportTitle')
      );
      if (mountedRef.current && picked) {
        setFilePath(picked);
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        message.error(getErrorMessage(err));
      }
    } finally {
      if (mountedRef.current) {
        setPicking(false);
      }
    }
  };

  const startImport = () => {
    if (!filePath.trim() || batchValue === null) return;
    const opts = buildImportOptions({
      path: filePath,
      db: targetDb,
      mode,
      ttlMode,
      flushDb,
      batchSize: batchValue,
    });
    task.run(() => api.redisImportFile(connectionId, opts));
  };

  const handleRun = () => {
    if (!filePath.trim() || batchValue === null || picking) return;
    if (flushDb) {
      const dbLabel = dbs.find((d) => d.index === targetDb)?.label ?? `db${targetDb}`;
      modal.confirm({
        title: t('common.redis.confirmFlushTitle'),
        content: t('common.redisTools.confirmFlushImport', { name: dbLabel }),
        okType: 'danger',
        okText: t('common.import'),
        cancelText: t('common.cancel'),
        onOk: () => {
          startImport();
        },
      });
      return;
    }
    startImport();
  };

  const handleClose = () => {
    if (task.running) return;
    // 关窗时再通知外部刷新：结果页还在看的时候不触发多余扫描；取消 / 失败之前写进去的键也要刷出来
    if (task.finished) {
      onImported?.(task.result);
    }
    onClose();
  };

  return (
    <TransferDialog
      title={t('common.redisTools.importTitle')}
      running={task.running}
      elapsedMs={task.elapsedMs}
      finished={task.finished}
      runDisabled={runDisabled}
      runLabel={t('common.import')}
      runDanger={flushDb}
      onRun={handleRun}
      onCancelRun={task.cancel}
      onClose={handleClose}
      testId="redis-import"
    >
      <div data-testid="redis-import-dialog">
        {/* 运行中表单留在原处只是置灰：弹窗高度不跳，参数也看得见 */}
        {!task.finished && (
          <div className="xf-form">
            <div className="xf-row">
              <span className="xf-row-label">{t('common.transfer.filePath')}</span>
              <div className="xf-row-control">
                <div className="redis-xf-path-picker">
                  <Input
                    size="small"
                    readOnly
                    value={filePath ? baseName(filePath) : ''}
                    title={filePath}
                    placeholder={t('common.transfer.noFilePicked')}
                    className="redis-xf-code"
                    data-testid="redis-import-file"
                  />
                  <Button
                    size="small"
                    loading={picking}
                    disabled={task.running}
                    onClick={() => void handlePickFile()}
                    data-testid="redis-import-pick-file"
                  >
                    {t('common.transfer.pickFile')}
                  </Button>
                </div>
                <span className="xf-hint">{t('common.redisTools.importJsonOnlyHint')}</span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.targetDb')}</span>
              <div className="xf-row-control">
                <Select
                  size="small"
                  value={targetDb}
                  onChange={setTargetDb}
                  options={dbSelectOptions}
                  popupMatchSelectWidth={false}
                  disabled={task.running}
                  style={{ width: 180 }}
                  data-testid="redis-import-db"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.conflictMode')}</span>
              <div className="xf-row-control">
                <div>
                  <Segmented
                    size="small"
                    value={mode}
                    onChange={(v) => setMode(v as RedisImportMode)}
                    disabled={task.running}
                    options={[
                      { value: 'overwrite', label: t('common.redisTools.modeOverwrite') },
                      { value: 'skip', label: t('common.redisTools.modeSkip') },
                    ]}
                    data-testid="redis-import-mode"
                  />
                </div>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.ttlMode')}</span>
              <div className="xf-row-control">
                <Select
                  size="small"
                  value={ttlMode}
                  onChange={(v) => setTtlMode(v as RedisImportTtlMode)}
                  disabled={task.running}
                  popupMatchSelectWidth={false}
                  style={{ width: 220 }}
                  options={[
                    { value: 'file', label: t('common.redisTools.ttlFile') },
                    { value: 'keep', label: t('common.redisTools.ttlKeep') },
                    { value: 'none', label: t('common.redisTools.ttlNone') },
                  ]}
                  data-testid="redis-import-ttl"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.flushBeforeImport')}</span>
              <div className="xf-row-control">
                <div className="redis-xf-inline-switch">
                  <Switch
                    size="small"
                    checked={flushDb}
                    onChange={setFlushDb}
                    disabled={task.running}
                    data-testid="redis-import-flush"
                  />
                </div>
                <span className="xf-hint redis-xf-hint-danger">
                  {t('common.redisTools.flushHint')}
                </span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.redisTools.batchSize')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  min={REDIS_BATCH_MIN}
                  max={REDIS_BATCH_MAX}
                  defaultValue={REDIS_BATCH_DEFAULT}
                  changeOnBlur={false}
                  disabled={task.running}
                  status={batchValue === null ? 'error' : undefined}
                  onChange={(v) => setBatchText(v === null || v === undefined ? '' : String(v))}
                  onInput={(text) => setBatchText(text)}
                  style={{ width: 140 }}
                  data-testid="redis-import-batch"
                />
                <span className={batchValue === null ? 'xf-hint redis-xf-hint-danger' : 'xf-hint'}>
                  {batchValue === null
                    ? t('common.redisTools.invalidRangeInt', {
                        min: REDIS_BATCH_MIN,
                        max: REDIS_BATCH_MAX,
                      })
                    : t('common.redisTools.batchHint')}
                </span>
              </div>
            </div>
          </div>
        )}

        {task.running && (
          <div className="redis-xf-running" data-testid="redis-import-running">
            <Spin size="small" />
            <span>{t('common.transfer.running')}</span>
          </div>
        )}

        {task.phase === 'done' && task.result && (
          <TransferOutcome
            stats={importStats(task.result, t)}
            notes={importNotes(task.result, t)}
            errors={task.result.errors ?? []}
            testId="redis-import"
          />
        )}

        {task.phase === 'cancelled' && (
          <Alert
            type="info"
            showIcon
            title={t('common.transfer.cancelled')}
            description={t('common.transfer.cancelPartialNote')}
            data-testid="redis-import-cancelled"
          />
        )}

        {task.phase === 'failed' && (
          <Alert type="error" showIcon title={task.error} data-testid="redis-import-error" />
        )}
      </div>
    </TransferDialog>
  );
};
