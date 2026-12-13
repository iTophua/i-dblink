/**
 * MongoImportDialog — 从本地文件（JSON Lines / JSON 数组 / CSV）导入文档到 MongoDB 集合。
 * 支持新增 / upsert、出错跳过或即停、以及导入临时集合后整体替换原集合（失败自动中止不伤原集合）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Input, InputNumber, Segmented, Spin, Switch, Tag } from 'antd';
import { api } from '../../api';
import { useTransferTask } from '../../hooks/useTransferTask';
import type { ImportResult } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { baseName, pickImportFile } from '../../utils/transferFiles';
import { TransferDialog, TransferOutcome } from '../TransferDialog';
import {
  DEFAULT_IMPORT_BATCH_SIZE,
  MAX_IMPORT_BATCH_SIZE,
  MIN_IMPORT_BATCH_SIZE,
  buildImportOptions,
  detectImportFormat,
  importNotes,
  importStats,
  parseBatchSize,
  type MongoImportFormat,
  type MongoImportMode,
} from './mongoTransfer';

export interface MongoImportDialogProps {
  connectionId: string;
  database: string;
  collection: string;
  onClose: (didRun?: boolean) => void;
  onImported?: (result: ImportResult) => void;
}

const DETECTED_FORMAT_LABEL: Record<Exclude<MongoImportFormat, ''>, string> = {
  jsonl: 'JSONL',
  json: 'JSON',
  csv: 'CSV',
};

export const MongoImportDialog: React.FC<MongoImportDialogProps> = ({
  connectionId,
  database,
  collection,
  onClose,
  onImported,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const task = useTransferTask<ImportResult>();

  const [filePath, setFilePath] = useState('');
  const [targetCollection, setTargetCollection] = useState(collection);
  const [mode, setMode] = useState<MongoImportMode>('insert');
  const [upsertKeysText, setUpsertKeysText] = useState('_id');
  const [stopOnError, setStopOnError] = useState(false);
  const [dropFirst, setDropFirst] = useState(false);
  const [batchSizeText, setBatchSizeText] = useState(String(DEFAULT_IMPORT_BATCH_SIZE));
  const [pickingFile, setPickingFile] = useState(false);

  const mountedRef = useRef(true);
  const handledResultRef = useRef<ImportResult | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (task.phase === 'done' && task.result && handledResultRef.current !== task.result) {
      handledResultRef.current = task.result;
      if (task.result.failed === 0 && !task.result.aborted) {
        message.success(t('common.mongoTransfer.importDone'));
      } else {
        message.warning(t('common.mongoTransfer.importPartial'));
      }
      onImported?.(task.result);
    }
  }, [message, onImported, t, task.phase, task.result]);

  const detectedFormat = filePath ? detectImportFormat(filePath) : '';
  const trimmedCollection = targetCollection.trim();
  const collectionInvalid = trimmedCollection.length === 0;
  const batchSizeValue = parseBatchSize(batchSizeText);
  const batchInvalid = batchSizeValue === null;

  const runDisabled = !filePath || collectionInvalid || batchInvalid || pickingFile;

  const handleClose = useCallback(() => {
    onClose(task.finished);
  }, [onClose, task.finished]);

  const handlePickFile = async () => {
    if (pickingFile || task.running) return;
    setPickingFile(true);
    try {
      const picked = await pickImportFile(
        [
          {
            DisplayName: t('common.mongoTransfer.jsonLinesFiles'),
            Pattern: '*.jsonl;*.ndjson',
          },
          {
            DisplayName: t('common.mongoTransfer.jsonFiles'),
            Pattern: '*.json',
          },
          {
            DisplayName: 'CSV',
            Pattern: '*.csv',
          },
        ],
        t('common.mongoTransfer.pickImportTitle')
      );
      if (!mountedRef.current) return;
      if (picked) {
        setFilePath(picked);
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        message.error(getErrorMessage(err));
      }
    } finally {
      if (mountedRef.current) {
        setPickingFile(false);
      }
    }
  };

  const handleRun = () => {
    if (runDisabled || task.running) return;
    const opts = buildImportOptions({
      path: filePath,
      format: detectedFormat,
      mode,
      upsertKeys: upsertKeysText,
      stopOnError,
      dropFirst,
      batchSize: batchSizeText,
    });
    task.run(() => api.mongoImportFile(connectionId, database, trimmedCollection, opts));
  };

  return (
    <TransferDialog
      title={t('common.mongoTransfer.importTitle')}
      running={task.running}
      elapsedMs={task.elapsedMs}
      finished={task.finished}
      runDisabled={runDisabled}
      runLabel={t('common.import')}
      runDanger={dropFirst}
      onRun={handleRun}
      onCancelRun={task.cancel}
      onClose={handleClose}
      testId="mongo-import"
    >
      <div data-testid="mongo-import-dialog">
        {!task.finished ? (
          <div className="xf-form">
            <div className="xf-row">
              <span className="xf-row-label">{t('common.transfer.filePath')}</span>
              <div className="xf-row-control">
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Input
                    size="small"
                    readOnly
                    value={filePath ? baseName(filePath) : ''}
                    title={filePath || undefined}
                    placeholder={t('common.transfer.noFilePicked')}
                    style={{ flex: 1, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                    data-testid="mongo-import-file"
                  />
                  <Button
                    size="small"
                    disabled={task.running || pickingFile}
                    onClick={() => void handlePickFile()}
                    data-testid="mongo-import-pick-file"
                  >
                    {t('common.transfer.pickFile')}
                  </Button>
                </div>
                {filePath && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Tag
                      style={{
                        margin: 0,
                        fontSize: 11,
                        fontFamily: detectedFormat ? 'var(--font-family-code)' : undefined,
                      }}
                      data-testid="mongo-import-format-tag"
                    >
                      {detectedFormat
                        ? DETECTED_FORMAT_LABEL[detectedFormat]
                        : t('common.mongoTransfer.formatAuto')}
                    </Tag>
                  </div>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.targetCollection')}</span>
              <div className="xf-row-control">
                <Input
                  size="small"
                  disabled={task.running}
                  value={targetCollection}
                  onChange={(e) => setTargetCollection(e.target.value)}
                  status={collectionInvalid ? 'error' : undefined}
                  style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                  data-testid="mongo-import-collection"
                />
                {collectionInvalid ? (
                  <span className="xf-hint" style={{ color: 'var(--color-error)' }}>
                    {t('common.mongoTransfer.collectionRequired')}
                  </span>
                ) : (
                  <span className="xf-hint" style={{ fontFamily: 'var(--font-family-code)' }}>
                    {database}.{trimmedCollection}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.mode')}</span>
              <div className="xf-row-control">
                <div style={{ width: 'fit-content' }}>
                  <Segmented
                    size="small"
                    disabled={task.running}
                    value={mode}
                    onChange={(val) => setMode(val as MongoImportMode)}
                    options={[
                      { value: 'insert', label: t('common.mongoTransfer.modeInsert') },
                      { value: 'upsert', label: t('common.mongoTransfer.modeUpsert') },
                    ]}
                    data-testid="mongo-import-mode"
                  />
                </div>
              </div>
            </div>

            {mode === 'upsert' && (
              <div className="xf-row">
                <span className="xf-row-label">{t('common.mongoTransfer.upsertKeys')}</span>
                <div className="xf-row-control">
                  <Input
                    size="small"
                    disabled={task.running}
                    value={upsertKeysText}
                    onChange={(e) => setUpsertKeysText(e.target.value)}
                    placeholder="_id"
                    style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                    data-testid="mongo-import-upsert-keys"
                  />
                  <span className="xf-hint">{t('common.mongoTransfer.upsertKeysHint')}</span>
                </div>
              </div>
            )}

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.onError')}</span>
              <div className="xf-row-control">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 3 }}>
                  <Switch
                    size="small"
                    disabled={task.running}
                    checked={stopOnError}
                    onChange={setStopOnError}
                    data-testid="mongo-import-stop-on-error"
                  />
                  <span style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                    {t('common.mongoTransfer.stopOnError')}
                  </span>
                </div>
                <span className="xf-hint">{t('common.mongoTransfer.stopOnErrorHint')}</span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.replaceCollection')}</span>
              <div className="xf-row-control">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 3 }}>
                  <Switch
                    size="small"
                    disabled={task.running}
                    checked={dropFirst}
                    onChange={setDropFirst}
                    data-testid="mongo-import-drop-first"
                  />
                  <span
                    style={{
                      fontSize: 12,
                      color: dropFirst ? 'var(--color-error)' : 'var(--text-primary)',
                    }}
                  >
                    {t('common.mongoTransfer.dropFirstLabel')}
                  </span>
                </div>
                {dropFirst && (
                  <span className="xf-hint" style={{ color: 'var(--color-error)' }}>
                    {t('common.mongoTransfer.dropFirstHint')}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.batchSize')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  min={String(MIN_IMPORT_BATCH_SIZE)}
                  max={String(MAX_IMPORT_BATCH_SIZE)}
                  stringMode
                  changeOnBlur={false}
                  disabled={task.running}
                  value={batchSizeText || null}
                  onChange={(val) => setBatchSizeText(val == null ? '' : String(val))}
                  onInput={(text) => setBatchSizeText(text)}
                  placeholder={String(DEFAULT_IMPORT_BATCH_SIZE)}
                  status={batchInvalid ? 'error' : undefined}
                  style={{ width: 120 }}
                  data-testid="mongo-import-batch"
                />
                {batchInvalid ? (
                  <span className="xf-hint" style={{ color: 'var(--color-error)' }}>
                    {t('common.mongoTransfer.invalidBatchSize')}
                  </span>
                ) : (
                  <span className="xf-hint">{t('common.mongoTransfer.batchSizeHint')}</span>
                )}
              </div>
            </div>

            {task.running && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: 'var(--background-toolbar)',
                  border: '1px solid var(--border)',
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                }}
              >
                <Spin size="small" />
                <span>{t('common.transfer.running')}</span>
              </div>
            )}
          </div>
        ) : task.phase === 'done' && task.result ? (
          <TransferOutcome
            stats={importStats(task.result, t)}
            notes={importNotes(task.result, t)}
            errors={task.result.errors}
            testId="mongo-import"
          />
        ) : task.phase === 'cancelled' ? (
          <Alert
            type="warning"
            showIcon
            title={t('common.transfer.cancelled')}
            description={
              dropFirst
                ? t('common.mongoTransfer.cancelDropFirstNote')
                : t('common.transfer.cancelPartialNote')
            }
            data-testid="mongo-import-cancelled"
          />
        ) : (
          <Alert type="error" showIcon title={task.error} data-testid="mongo-import-error" />
        )}
      </div>
    </TransferDialog>
  );
};
