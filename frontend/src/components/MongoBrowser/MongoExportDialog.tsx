/**
 * MongoExportDialog — 将当前 MongoDB 集合导出到本地文件（JSON Lines / JSON 数组 / CSV）。
 * 后端导出走临时文件原子落盘，中途取消不会留下半截文件。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, App, Button, Input, InputNumber, Segmented, Spin, Tag } from 'antd';
import { api } from '../../api';
import { useTransferTask } from '../../hooks/useTransferTask';
import type { TransferResult } from '../../types/api';
import { getErrorMessage } from '../../utils/getErrorMessage';
import { pickExportPath } from '../../utils/transferFiles';
import { TransferDialog, TransferOutcome } from '../TransferDialog';
import {
  EXPORT_FORMATS,
  buildExportOptions,
  defaultFileStem,
  exportNotes,
  exportStats,
  parseJsonObjectField,
  parseLimit,
  type MongoExportFormat,
} from './mongoTransfer';

export interface MongoExportDialogProps {
  connectionId: string;
  database: string;
  collection: string;
  onClose: () => void;
  onExported?: (result: TransferResult) => void;
}

const FORMAT_LABEL_KEY: Record<MongoExportFormat, string> = {
  jsonl: 'common.mongoTransfer.formatJsonl',
  json: 'common.mongoTransfer.formatJson',
  csv: 'common.mongoTransfer.formatCsv',
};

export const MongoExportDialog: React.FC<MongoExportDialogProps> = ({
  connectionId,
  database,
  collection,
  onClose,
  onExported,
}) => {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const task = useTransferTask<TransferResult>();

  const [format, setFormat] = useState<MongoExportFormat>('jsonl');
  const [filterText, setFilterText] = useState('');
  const [projectionText, setProjectionText] = useState('');
  const [sortText, setSortText] = useState('');
  const [limitText, setLimitText] = useState('');
  const [savePath, setSavePath] = useState('');
  const [pickingPath, setPickingPath] = useState(false);

  const mountedRef = useRef(true);
  const handledResultRef = useRef<TransferResult | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (task.phase === 'done' && task.result && handledResultRef.current !== task.result) {
      handledResultRef.current = task.result;
      message.success(t('common.mongoTransfer.exportDone'));
      onExported?.(task.result);
    }
  }, [message, onExported, t, task.phase, task.result]);

  const filterCheck = parseJsonObjectField(filterText);
  const projectionCheck = parseJsonObjectField(projectionText);
  const sortCheck = parseJsonObjectField(sortText);
  const limitValue = parseLimit(limitText);

  const runDisabled =
    !filterCheck.ok || !projectionCheck.ok || !sortCheck.ok || limitValue === null || pickingPath;

  const chooseSavePath = async (): Promise<string> => {
    const ext = EXPORT_FORMATS.find((item) => item.value === format)?.ext ?? format;
    const stem = defaultFileStem(collection, new Date());
    try {
      const picked = await pickExportPath(`${stem}.${ext}`, format);
      if (!mountedRef.current) return '';
      if (picked) {
        setSavePath(picked);
      }
      return picked;
    } catch (err: unknown) {
      if (mountedRef.current) {
        message.error(getErrorMessage(err));
      }
      return '';
    }
  };

  const handleFormatChange = (next: MongoExportFormat) => {
    setFormat(next);
    // 切换格式后旧路径扩展名不再匹配，清空以免误写
    if (savePath) {
      setSavePath('');
    }
  };

  const handlePickPath = async () => {
    if (pickingPath || task.running) return;
    setPickingPath(true);
    try {
      await chooseSavePath();
    } finally {
      if (mountedRef.current) setPickingPath(false);
    }
  };

  const handleRun = async () => {
    if (runDisabled || task.running) return;
    let targetPath = savePath;
    if (!targetPath) {
      setPickingPath(true);
      try {
        targetPath = await chooseSavePath();
      } finally {
        if (mountedRef.current) setPickingPath(false);
      }
      if (!mountedRef.current || !targetPath) return;
    }
    const opts = buildExportOptions({
      filter: filterText,
      projection: projectionText,
      sort: sortText,
      limit: limitText,
      format,
    });
    task.run(() =>
      api.mongoExportCollectionToFile(connectionId, database, collection, opts, targetPath)
    );
  };

  return (
    <TransferDialog
      title={t('common.mongoTransfer.exportTitle')}
      running={task.running}
      elapsedMs={task.elapsedMs}
      finished={task.finished}
      runDisabled={runDisabled}
      runLabel={t('common.export')}
      onRun={() => void handleRun()}
      onCancelRun={task.cancel}
      onClose={onClose}
      testId="mongo-export"
    >
      <div data-testid="mongo-export-dialog">
        {!task.finished ? (
          <div className="xf-form">
            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.targetCollection')}</span>
              <div className="xf-row-control">
                <Tag
                  style={{
                    margin: 0,
                    width: 'fit-content',
                    fontFamily: 'var(--font-family-code)',
                    fontSize: 12,
                  }}
                >
                  {database}.{collection}
                </Tag>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.format')}</span>
              <div className="xf-row-control">
                <div style={{ width: 'fit-content' }}>
                  <Segmented
                    size="small"
                    disabled={task.running}
                    value={format}
                    onChange={(val) => handleFormatChange(val as MongoExportFormat)}
                    options={EXPORT_FORMATS.map((item) => ({
                      value: item.value,
                      label: t(FORMAT_LABEL_KEY[item.value]),
                    }))}
                    data-testid="mongo-export-format"
                  />
                </div>
                <span className="xf-hint">
                  {format === 'csv'
                    ? t('common.mongoTransfer.csvFormatHint')
                    : t('common.mongoTransfer.extJsonHint')}
                </span>
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.filter')}</span>
              <div className="xf-row-control">
                <Input.TextArea
                  size="small"
                  autoSize={{ minRows: 1, maxRows: 2 }}
                  disabled={task.running}
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                  placeholder="{}"
                  status={!filterCheck.ok ? 'error' : undefined}
                  style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                  data-testid="mongo-export-filter"
                />
                {!filterCheck.ok && (
                  <span
                    className="xf-hint"
                    style={{ color: 'var(--color-error)' }}
                    data-testid="mongo-export-filter-error"
                  >
                    {t('common.transfer.invalidJsonObject', { message: filterCheck.message })}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.projection')}</span>
              <div className="xf-row-control">
                <Input.TextArea
                  size="small"
                  autoSize={{ minRows: 1, maxRows: 2 }}
                  disabled={task.running}
                  value={projectionText}
                  onChange={(e) => setProjectionText(e.target.value)}
                  placeholder={t('common.optional')}
                  status={!projectionCheck.ok ? 'error' : undefined}
                  style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                  data-testid="mongo-export-projection"
                />
                {!projectionCheck.ok && (
                  <span className="xf-hint" style={{ color: 'var(--color-error)' }}>
                    {t('common.transfer.invalidJsonObject', { message: projectionCheck.message })}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.sort')}</span>
              <div className="xf-row-control">
                <Input.TextArea
                  size="small"
                  autoSize={{ minRows: 1, maxRows: 2 }}
                  disabled={task.running}
                  value={sortText}
                  onChange={(e) => setSortText(e.target.value)}
                  placeholder={t('common.optional')}
                  status={!sortCheck.ok ? 'error' : undefined}
                  style={{ fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                  data-testid="mongo-export-sort"
                />
                {!sortCheck.ok && (
                  <span className="xf-hint" style={{ color: 'var(--color-error)' }}>
                    {t('common.transfer.invalidJsonObject', { message: sortCheck.message })}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.mongoTransfer.limit')}</span>
              <div className="xf-row-control">
                <InputNumber
                  size="small"
                  min="1"
                  stringMode
                  changeOnBlur={false}
                  disabled={task.running}
                  value={limitText || null}
                  onChange={(val) => setLimitText(val == null ? '' : String(val))}
                  onInput={(text) => setLimitText(text)}
                  placeholder={t('common.mongoTransfer.limitPlaceholder')}
                  status={limitValue === null ? 'error' : undefined}
                  style={{ width: 120 }}
                  data-testid="mongo-export-limit"
                />
                {limitValue === null && (
                  <span className="xf-hint" style={{ color: 'var(--color-error)' }}>
                    {t('common.mongoTransfer.invalidLimit')}
                  </span>
                )}
              </div>
            </div>

            <div className="xf-row">
              <span className="xf-row-label">{t('common.transfer.savePath')}</span>
              <div className="xf-row-control">
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <Input
                    size="small"
                    readOnly
                    value={savePath}
                    title={savePath || undefined}
                    placeholder={t('common.transfer.noSavePath')}
                    style={{ flex: 1, fontFamily: 'var(--font-family-code)', fontSize: 12 }}
                    data-testid="mongo-export-path"
                  />
                  <Button
                    size="small"
                    disabled={task.running || pickingPath}
                    onClick={() => void handlePickPath()}
                    data-testid="mongo-export-pick-path"
                  >
                    {t('common.transfer.pickSavePath')}
                  </Button>
                </div>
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
            stats={exportStats(task.result, t)}
            notes={exportNotes(task.result, t)}
            path={task.result.path}
            testId="mongo-export"
          />
        ) : task.phase === 'cancelled' ? (
          <Alert
            type="info"
            showIcon
            title={t('common.transfer.cancelled')}
            description={t('common.mongoTransfer.exportCancelledNote')}
            data-testid="mongo-export-cancelled"
          />
        ) : (
          <Alert type="error" showIcon title={task.error} data-testid="mongo-export-error" />
        )}
      </div>
    </TransferDialog>
  );
};
