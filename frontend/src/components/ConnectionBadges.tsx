import React from 'react';
import { Tooltip } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { environmentMeta } from '../utils/connectionEnv';

const badgeStyle = (color: string, bg: string): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  padding: '0 4px',
  borderRadius: 4,
  fontSize: 10,
  fontWeight: 700,
  lineHeight: '14px',
  letterSpacing: 0.2,
  color,
  background: bg,
  whiteSpace: 'nowrap',
});

interface EnvBadgeProps {
  /** 连接的 environment 字段；未设置或认不出时不渲染 */
  environment?: string | null;
  style?: React.CSSProperties;
}

/** 环境徽标（生产 / 预发 / 测试 / 开发），连接树、标签页、状态栏共用 */
export const EnvBadge: React.FC<EnvBadgeProps> = ({ environment, style }) => {
  const { t } = useTranslation();
  const meta = environmentMeta(environment);
  if (!meta) return null;
  return (
    <span style={{ ...badgeStyle(meta.color, meta.bg), ...style }}>{t(meta.shortKey)}</span>
  );
}

interface ReadOnlyLockProps {
  style?: React.CSSProperties;
}

/** 只读连接的锁标记：悬浮说明「只读连接」 */
export const ReadOnlyLock: React.FC<ReadOnlyLockProps> = ({ style }) => {
  const { t } = useTranslation();
  return (
    <Tooltip title={t('common.connectionEnv.readOnly')}>
      <LockOutlined
        aria-label={t('common.connectionEnv.readOnly')}
        style={{ fontSize: 11, color: 'var(--text-secondary)', flexShrink: 0, ...style }}
      />
    </Tooltip>
  );
};
