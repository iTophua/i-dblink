/**
 * Elasticsearch 索引导出弹窗：通过 Scroll API 把索引文档流式写为 JSON Lines。
 * 后端按临时文件 + 重命名原子落盘，中途取消不会留下不完整文件。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Input, InputNumber, Select, Spin, Switch } from 'antd';
import { api } from '../../api';
import type { TransferResult } from '../../types/api';
import { useTransferTask } from '../../hooks/useTransferTask';
import { formatBytes, formatCount, formatDurationMs } from '../../utils/formatUnits';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { pickExportPath } from '../../utils/transferFiles';
import { TransferDialog, TransferOutcome } from '../TransferDialog';
import type { OutcomeStat, OutcomeTone } from '../TransferDialog';
import {
  DEFAULT_BATCH_SIZE,
  buildExportOptions,
  defaultFileStem,
  parseBatchSize,
  parseJsonObjectField,
  parseOptionalInt,
} from './esTransfer';
import './es-transfer.css';

export interface ESExportDialogProps {
  connectionId: string;
  indices: Array<{ index: string; docsCount: number }>;
  defaultIndex: string;
  onClose: () => void;
  onExported?: (result: TransferResult) => void;
}

export const ESExportDialog: React.FC<ESExportDialogProps> = ({
  connectionId,
  indices,
  defaultIndex,
  onClose,
  onExported,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const task = useTransferTask<TransferResult>();

  const [selectedIndex, setSelectedIndex] = useState(() => defaultIndex || indices[0]?.index || '');
  const [query, setQuery] = useState('');
  const [sourceOnly, setSourceOnly] = useState(false);
  const [maxDocsInput, setMaxDocsInput] = useState('');
  const [batchSizeInput, setBatchSizeInput] = useState(String(DEFAULT_BATCH_SIZE));
  const [path, setPath] = useState('');
  const [pickingPath, setPickingPath] = useState(false);

  const unmountedRef = useRef(false);
  const notifiedResultRef = useRef<TransferResult | null>(null);
  const onExportedRef = useRef(onExported);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  useEffect(() => {
    onExportedRef.current = onExported;
  }, [onExported]);

  useEffect(() => {
    if (task.phase !== 'done' || !task.result) return;
    if (notifiedResultRef.current === task.result) return;
    notifiedResultRef.current = task.result;
    message.success(t('common.esTransfer.exportSuccess', { count: formatCount(task.result.rows) }));
    onExportedRef.current?.(task.result);
  }, [message, t, task.phase, task.result]);

  const indexOptions = useMemo(
    () => indices.map((item) => ({ value: item.index, label: item.index })),
    [indices]
  );

  const selectedInfo = useMemo(
    () => indices.find((item) => item.index === selectedIndex) ?? null,
    [indices, selectedIndex]
  );

  const queryCheck = useMemo(() => parseJsonObjectField(query), [query]);
  const maxDocsValue = useMemo(() => parseOptionalInt(maxDocsInput, 0), [maxDocsInput]);
  const batchSizeValue = useMemo(
    () => parseBatchSize(batchSizeInput, DEFAULT_BATCH_SIZE),
    [batchSizeInput]
  );

  const formInvalid =
    !selectedIndex ||
    !queryCheck.ok ||
    maxDocsValue === null ||
    batchSizeValue === null ||
    pickingPath;

  const handleIndexChange = (nextIndex: string) => {
    setSelectedIndex(nextIndex);
    // 切换索引后清掉之前挑的路径，免得把新索引写进旧索引名的文件里
    if (path) {
      setPath('');
    }
  };

  const handlePickPath = async (): Promise<string> => {
    if (!selectedIndex || pickingPath) return '';
    setPickingPath(true);
    try {
      const picked = await pickExportPath(
        `${defaultFileStem(selectedIndex, new Date())}.jsonl`,
        'jsonl'
      );
      if (unmountedRef.current) return '';
      if (picked) {
        setPath(picked);
      }
      return picked;
    } catch (err: unknown) {
      if (!unmountedRef.current) {
        message.error(getErrorMessage(err));
      }
      return '';
    } finally {
      if (!unmountedRef.current) {
        setPickingPath(false);
      }
    }
  };

  const handleRun = async () => {
    if (formInvalid) return;
    let targetPath = path;
    if (!targetPath) {
      targetPath = await handlePickPath();
      if (!targetPath || unmountedRef.current) return;
    }
    const opts = buildExportOptions({
      query,
      sourceOnly,
      maxDocs: maxDocsInput,
      batchSize: batchSizeInput,
    });
    task.run(() => api.esExportIndexToFile(connectionId, selectedIndex, opts, targetPath));
  };

  const outcomeStats = useMemo<OutcomeStat[]>(() => {
    if (!task.result) return [];
    return [
      {
        label: t('common.esTransfer.exportedDocs'),
        value: formatCount(task.result.rows),
      },
      {
        label: t('common.transfer.fileSize'),
        value: formatBytes(task.result.bytes),
      },
      {
        label: t('common.transfer.duration'),
        value: formatDurationMs(task.result.duration_ms),
      },
    ];
  }, [t, task.result]);

  const outcomeNotes = useMemo<Array<{ tone: OutcomeTone; text: string }>>(() => {
    if (!task.result?.truncated) return [];
    return [{ tone: 'info', text: t('common.transfer.truncatedNote') }];
  }, [t, task.result]);

  return (
    <TransferDialog
      title={t('common.esTransfer.exportTitle')}
      running={task.running}
      elapsedMs={task.elapsedMs}
      finished={task.finished}
      runDisabled={formInvalid}
      runLabel={t('common.esTransfer.exportAction')}
      onRun={() => void handleRun()}
      onCancelRun={task.cancel}
      onClose={onClose}
      testId="es-export"
    >
      <div data-testid="es-export-dialog">
        {task.finished ? (
          task.phase === 'done' && task.result ? (
            <TransferOutcome
              stats={outcomeStats}
              notes={outcomeNotes}
              path={task.result.path}
              testId="es-export"
            />
          ) : task.phase === 'cancelled' ? (
            <Alert
              type="info"
              showIcon
              title={t('common.transfer.cancelled')}
              description={t('common.esTransfer.cancelNoFileNote')}
            />
          ) : (
            <Alert type="error" showIcon title={task.error} />
          )
        ) : (
          <div className="xf-form">
            {task.running && (
              <div className="es-xf-running">
                <Spin size="small" />
                <span>{t('common.transfer.running')}</span>
              </div>
            )}

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.index')}</span>
              <div className="xf-row-control">
                <div className="es-xf-inline">
                  <Select
                    size="small"
                    showSearch
                    optionFilterProp="label"
                    popupMatchSelectWidth={false}
                    styles={{ popup: { root: { minWidth: 240 } } }}
                    value={selectedIndex || undefined}
                    onChange={handleIndexChange}
                    disabled={task.running}
                    options={indexOptions}
                    className="es-xf-grow"
                    data-testid="es-export-index"
                  />
                  {selectedInfo && (
                    <span className="es-xf-meta">
                      {t('common.esTransfer.docsCountMeta', {
                        count: formatCount(selectedInfo.docsCount),
                      })}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.query')}</span>
              <div className="xf-row-control">
                <Input.TextArea
                  size="small"
                  rows={3}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  disabled={task.running}
                  placeholder="{}"
                  status={queryCheck.ok ? undefined : 'error'}
                  className="es-xf-code"
                  data-testid="es-export-query"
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
              <span className="xf-row-label">{t('common.esTransfer.sourceOnly')}</span>
              <div className="xf-row-control">
                <div className="es-xf-inline">
                  <Switch
                    size="small"
                    checked={sourceOnly}
                    onChange={setSourceOnly}
                    disabled={task.running}
                    data-testid="es-export-source-only"
                  />
                  <span className="xf-hint">{t('common.esTransfer.sourceOnlyHint')}</span>
                </div>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.esTransfer.maxDocs')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  stringMode
                  changeOnBlur={false}
                  value={maxDocsInput}
                  onChange={(v) => setMaxDocsInput(v === null ? '' : String(v))}
                  disabled={task.running}
                  placeholder={t('common.esTransfer.maxDocsPlaceholder')}
                  status={maxDocsValue === null ? 'error' : undefined}
                  style={{ width: 160 }}
                  data-testid="es-export-max-docs"
                />
                {maxDocsValue === null && (
                  <span className="es-xf-error">{t('common.esTransfer.invalidMaxDocs')}</span>
                )}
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
                  disabled={task.running}
                  status={batchSizeValue === null ? 'error' : undefined}
                  style={{ width: 160 }}
                  data-testid="es-export-batch"
                />
                {batchSizeValue === null && (
                  <span className="es-xf-error">{t('common.esTransfer.invalidBatchSize')}</span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.transfer.savePath')}</span>
              <div className="xf-row-control">
                <div className="es-xf-inline">
                  <Input
                    size="small"
                    readOnly
                    value={path}
                    placeholder={t('common.transfer.noSavePath')}
                    className="es-xf-grow es-xf-code"
                    data-testid="es-export-path"
                  />
                  <Button
                    size="small"
                    disabled={task.running || pickingPath}
                    onClick={() => void handlePickPath()}
                    data-testid="es-export-pick-path"
                  >
                    {t('common.transfer.pickSavePath')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </TransferDialog>
  );
};
