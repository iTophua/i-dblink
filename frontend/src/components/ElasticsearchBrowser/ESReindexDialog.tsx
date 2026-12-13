/**
 * Elasticsearch Reindex 弹窗：表单阶段提交异步 _reindex 任务，
 * 进度阶段以 setTimeout 链式轮询任务状态，支持服务端取消与关闭弹窗（后台继续运行）。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Input, InputNumber, Progress, Segmented, Select, Switch } from 'antd';
import { ArrowRightOutlined, ReloadOutlined } from '@ant-design/icons';
import { api } from '../../api';
import type { ESReindexTaskStatus } from '../../types/api';
import { formatCount, formatDurationMs } from '../../utils/formatUnits';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { TransferDialog, TransferOutcome } from '../TransferDialog';
import type { OutcomeTone } from '../TransferDialog';
import {
  DEFAULT_BATCH_SIZE,
  POLL_INTERVAL_MS,
  buildReindexOptions,
  isValidIndexName,
  parseBatchSize,
  parseJsonObjectField,
  reindexPercent,
  reindexProcessed,
  reindexState,
  reindexStats,
} from './esTransfer';
import type { ESReindexConflicts, ESReindexOpType } from './esTransfer';
import './es-transfer.css';

export interface ESReindexDialogProps {
  connectionId: string;
  indices: Array<{ index: string }>;
  defaultIndex: string;
  onClose: () => void;
  onFinished?: (status: ESReindexTaskStatus) => void;
}

export const ESReindexDialog: React.FC<ESReindexDialogProps> = ({
  connectionId,
  indices,
  defaultIndex,
  onClose,
  onFinished,
}) => {
  const { t } = useTranslation();

  // 表单状态
  const [sourceIndex, setSourceIndex] = useState(() => defaultIndex || indices[0]?.index || '');
  const [destIndex, setDestIndex] = useState('');
  const [query, setQuery] = useState('');
  const [opType, setOpType] = useState<ESReindexOpType>('index');
  const [conflicts, setConflicts] = useState<ESReindexConflicts>('proceed');
  const [pipeline, setPipeline] = useState('');
  const [requireAlias, setRequireAlias] = useState(false);
  const [batchSizeInput, setBatchSizeInput] = useState(String(DEFAULT_BATCH_SIZE));
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');

  // 任务进度状态
  const [stage, setStage] = useState<'form' | 'progress'>('form');
  const [taskId, setTaskId] = useState('');
  const [pollEpoch, setPollEpoch] = useState(0);
  const [status, setStatus] = useState<ESReindexTaskStatus | null>(null);
  const [pollError, setPollError] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelNotice, setCancelNotice] = useState('');
  const [cancelError, setCancelError] = useState('');

  const unmountedRef = useRef(false);
  const closedRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishedNotifiedRef = useRef(false);
  const onFinishedRef = useRef(onFinished);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  useEffect(() => {
    onFinishedRef.current = onFinished;
  }, [onFinished]);

  // 链式 setTimeout 轮询：上一次返回后再排下一次，慢响应不会堆叠；完成 / 出错 / 关闭时立即停止
  useEffect(() => {
    if (stage !== 'progress' || !taskId) return;
    let active = true;

    const clearPendingTimer = () => {
      if (pollTimerRef.current !== null) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };

    const poll = () => {
      if (!active || closedRef.current) return;
      void api
        .esGetTaskStatus(connectionId, taskId)
        .then((nextStatus) => {
          if (!active || closedRef.current) return;
          setStatus(nextStatus);
          setPollError('');
          if (nextStatus.completed) {
            if (!finishedNotifiedRef.current) {
              finishedNotifiedRef.current = true;
              onFinishedRef.current?.(nextStatus);
            }
            return;
          }
          clearPendingTimer();
          pollTimerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
        })
        .catch((err: unknown) => {
          if (!active || closedRef.current) return;
          setPollError(getErrorMessage(err));
        });
    };

    poll();

    return () => {
      active = false;
      clearPendingTimer();
    };
  }, [connectionId, pollEpoch, stage, taskId]);

  const indexOptions = useMemo(
    () => indices.map((item) => ({ value: item.index, label: item.index })),
    [indices]
  );

  const destValid = destIndex.length > 0 && isValidIndexName(destIndex);
  const destSameAsSource = destIndex.length > 0 && destIndex === sourceIndex;
  const destExists =
    destValid && !destSameAsSource && indices.some((item) => item.index === destIndex);
  const queryCheck = useMemo(() => parseJsonObjectField(query), [query]);
  const batchSizeValue = useMemo(
    () => parseBatchSize(batchSizeInput, DEFAULT_BATCH_SIZE),
    [batchSizeInput]
  );

  const formInvalid =
    !sourceIndex ||
    !destValid ||
    destSameAsSource ||
    !queryCheck.ok ||
    batchSizeValue === null ||
    starting;

  const taskState = status ? reindexState(status) : 'running';
  const isRunning = stage === 'progress' && taskState === 'running';
  const isFinished = stage === 'progress' && taskState !== 'running';

  const handleClose = () => {
    // 关闭窗口只停前端轮询，不向 ES 发取消——服务端任务继续跑
    closedRef.current = true;
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    onClose();
  };

  const handleStart = async () => {
    if (formInvalid) return;
    setStarting(true);
    setStartError('');
    try {
      const opts = buildReindexOptions({
        query,
        opType,
        conflicts,
        pipeline,
        requireAlias,
        batchSize: batchSizeInput,
      });
      const handle = await api.esReindex(connectionId, sourceIndex, destIndex, opts);
      if (unmountedRef.current || closedRef.current) return;
      if (!handle.taskId) {
        setStartError(t('common.esTransfer.missingTaskId'));
        return;
      }
      finishedNotifiedRef.current = false;
      setTaskId(handle.taskId);
      setStatus(null);
      setPollError('');
      setCancelNotice('');
      setCancelError('');
      setStage('progress');
    } catch (err: unknown) {
      if (!unmountedRef.current && !closedRef.current) {
        setStartError(getErrorMessage(err));
      }
    } finally {
      if (!unmountedRef.current && !closedRef.current) {
        setStarting(false);
      }
    }
  };

  const handleCancelTask = async () => {
    if (!taskId || cancelling) return;
    setCancelling(true);
    setCancelError('');
    try {
      await api.esCancelTask(connectionId, taskId);
      if (unmountedRef.current || closedRef.current) return;
      setCancelNotice(t('common.esTransfer.cancelRequested'));
      setPollError('');
      // 推进轮询世代：丢弃取消前仍在途的状态响应，并立刻向服务端拉一次最新状态
      setPollEpoch((n) => n + 1);
    } catch (err: unknown) {
      if (!unmountedRef.current && !closedRef.current) {
        setCancelError(getErrorMessage(err));
      }
    } finally {
      if (!unmountedRef.current && !closedRef.current) {
        setCancelling(false);
      }
    }
  };

  const handleRetryPoll = () => {
    setPollError('');
    setPollEpoch((n) => n + 1);
  };

  const stats = useMemo(() => (status ? reindexStats(status, t) : []), [status, t]);

  const outcomeNotes = useMemo<Array<{ tone: OutcomeTone; text: string }>>(() => {
    if (!status) return [];
    const list: Array<{ tone: OutcomeTone; text: string }> = [];
    const state = reindexState(status);
    if (state === 'done') {
      list.push({
        tone: 'info',
        text: t('common.esTransfer.reindexDoneNote', {
          time: formatDurationMs(status.tookMs || status.runningTimeMs),
        }),
      });
    } else if (state === 'failed') {
      list.push({
        tone: 'danger',
        text: status.error,
      });
    }
    if (status.versionConflicts > 0) {
      list.push({
        tone: 'warning',
        text: t('common.esTransfer.versionConflictsNote', {
          count: formatCount(status.versionConflicts),
        }),
      });
    }
    return list;
  }, [status, t]);

  const percent = status ? reindexPercent(status) : 0;
  const progressStatus =
    taskState === 'done' ? 'success' : taskState === 'failed' ? 'exception' : 'active';

  return (
    <TransferDialog
      title={t('common.esTransfer.reindexTitle')}
      running={isRunning}
      elapsedMs={status?.runningTimeMs ?? 0}
      finished={isFinished}
      runDisabled={formInvalid}
      runLabel={t('common.esTransfer.start')}
      onRun={() => void handleStart()}
      onCancelRun={() => void handleCancelTask()}
      onClose={handleClose}
      closableWhileRunning
      testId="es-reindex"
    >
      <div data-testid="es-reindex-dialog">
        {stage === 'form' ? (
          <div className="xf-form">
            {startError && <Alert type="error" showIcon title={startError} />}

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.sourceIndex')}</span>
              <div className="xf-row-control">
                <Select
                  size="small"
                  showSearch
                  optionFilterProp="label"
                  popupMatchSelectWidth={false}
                  styles={{ popup: { root: { minWidth: 240 } } }}
                  value={sourceIndex || undefined}
                  onChange={setSourceIndex}
                  disabled={starting}
                  options={indexOptions}
                  data-testid="es-reindex-source"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.destIndex')}</span>
              <div className="xf-row-control">
                <Input
                  size="small"
                  value={destIndex}
                  onChange={(e) => setDestIndex(e.target.value)}
                  disabled={starting}
                  placeholder={t('common.esTransfer.destIndexPlaceholder')}
                  status={
                    destIndex.length > 0 && (!destValid || destSameAsSource) ? 'error' : undefined
                  }
                  className="es-xf-code"
                  data-testid="es-reindex-dest"
                />
                {destIndex.length > 0 && !destValid && (
                  <span className="es-xf-error">{t('common.esTransfer.invalidIndexName')}</span>
                )}
                {destValid && destSameAsSource && (
                  <span className="es-xf-error">{t('common.esTransfer.sameIndexError')}</span>
                )}
                {destExists && (
                  <Alert type="warning" showIcon title={t('common.esTransfer.destExistsNote')} />
                )}
              </div>
            </div>

            <div className="es-xf-section-label">{t('common.esTransfer.advancedSection')}</div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.query')}</span>
              <div className="xf-row-control">
                <Input.TextArea
                  size="small"
                  rows={2}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  disabled={starting}
                  placeholder="{}"
                  status={queryCheck.ok ? undefined : 'error'}
                  className="es-xf-code"
                  data-testid="es-reindex-query"
                />
                {queryCheck.ok ? (
                  <span className="xf-hint">{t('common.esTransfer.queryHint')}</span>
                ) : (
                  <span className="es-xf-error">
                    {t('common.transfer.invalidJsonObject', { message: queryCheck.message })}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.opType')}</span>
              <div className="xf-row-control">
                <div style={{ width: 'fit-content' }}>
                  <Segmented
                    size="small"
                    value={opType}
                    onChange={(v) => setOpType(v as ESReindexOpType)}
                    disabled={starting}
                    options={[
                      { value: 'index', label: 'index' },
                      { value: 'create', label: 'create' },
                    ]}
                    data-testid="es-reindex-op-type"
                  />
                </div>
                <span className="xf-hint">{t('common.esTransfer.opTypeHint')}</span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.conflicts')}</span>
              <div className="xf-row-control">
                <div style={{ width: 'fit-content' }}>
                  <Segmented
                    size="small"
                    value={conflicts}
                    onChange={(v) => setConflicts(v as ESReindexConflicts)}
                    disabled={starting}
                    options={[
                      { value: 'proceed', label: 'proceed' },
                      { value: 'abort', label: 'abort' },
                    ]}
                    data-testid="es-reindex-conflicts"
                  />
                </div>
                <span className="xf-hint">{t('common.esTransfer.conflictsHint')}</span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.pipeline')}</span>
              <div className="xf-row-control">
                <Input
                  size="small"
                  value={pipeline}
                  onChange={(e) => setPipeline(e.target.value)}
                  disabled={starting}
                  placeholder={t('common.optional')}
                  className="es-xf-code"
                  data-testid="es-reindex-pipeline"
                />
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.requireAlias')}</span>
              <div className="xf-row-control">
                <div className="es-xf-inline">
                  <Switch
                    size="small"
                    checked={requireAlias}
                    onChange={setRequireAlias}
                    disabled={starting}
                    data-testid="es-reindex-require-alias"
                  />
                  <span className="xf-hint">{t('common.esTransfer.requireAliasHint')}</span>
                </div>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.batchSize')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  stringMode
                  changeOnBlur={false}
                  value={batchSizeInput}
                  onChange={(v) => setBatchSizeInput(v === null ? '' : String(v))}
                  disabled={starting}
                  status={batchSizeValue === null ? 'error' : undefined}
                  style={{ width: 160 }}
                  data-testid="es-reindex-batch"
                />
                {batchSizeValue === null && (
                  <span className="es-xf-error">{t('common.esTransfer.invalidBatchSize')}</span>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="es-xf-progress-body">
            <div className="es-xf-progress-header">
              <div className="es-xf-route">
                <span className="es-xf-route-names" title={`${sourceIndex} → ${destIndex}`}>
                  <span>{sourceIndex}</span>
                  <ArrowRightOutlined />
                  <span>{destIndex}</span>
                </span>
                {status && status.total > 0 && (
                  <span className="es-xf-meta">
                    {t('common.esTransfer.progressCount', {
                      processed: formatCount(reindexProcessed(status)),
                      total: formatCount(status.total),
                    })}
                  </span>
                )}
              </div>
              <span className="es-xf-task-id" title={taskId}>
                {t('common.esTransfer.taskIdLabel', { id: taskId })}
              </span>
            </div>

            <div data-testid="es-reindex-progress">
              <Progress percent={percent} status={progressStatus} size="small" />
            </div>

            {/* 任务在服务端继续跑：这时候关窗（右上角 X / 底部「关闭」）只是不再盯进度 */}
            {isRunning && (
              <div className="es-xf-bg-hint" data-testid="es-reindex-bg-hint">
                <span className="xf-hint">{t('common.esTransfer.taskKeepsRunning')}</span>
              </div>
            )}

            {cancelNotice && <Alert type="info" showIcon title={cancelNotice} />}

            {cancelError && <Alert type="error" showIcon title={cancelError} />}

            {pollError && (
              <Alert
                type="error"
                showIcon
                title={t('common.esTransfer.pollFailed')}
                description={pollError}
                action={
                  <Button
                    size="small"
                    icon={<ReloadOutlined />}
                    onClick={handleRetryPoll}
                    data-testid="es-reindex-retry"
                  >
                    {t('common.esTransfer.retry')}
                  </Button>
                }
              />
            )}

            <div data-testid="es-reindex-stats">
              <TransferOutcome stats={stats} notes={outcomeNotes} testId="es-reindex" />
            </div>
          </div>
        )}
      </div>
    </TransferDialog>
  );
};
