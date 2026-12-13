import type { ConnectionOutput } from '../types/api';

/** 连接的环境标签；空串表示未设置 */
export type ConnectionEnvironment = '' | 'prod' | 'staging' | 'test' | 'dev';

export interface EnvironmentMeta {
  value: Exclude<ConnectionEnvironment, ''>;
  /** 完整名称（下拉选项、提示） */
  labelKey: string;
  /** 徽标里的缩写 */
  shortKey: string;
  /** 文字色；底色取同色的 15% 淡底 */
  color: string;
  bg: string;
}

export const ENVIRONMENTS: EnvironmentMeta[] = [
  {
    value: 'prod',
    labelKey: 'common.connectionEnv.prod',
    shortKey: 'common.connectionEnv.prodShort',
    color: 'var(--color-error)',
    bg: 'var(--color-error-alpha-15)',
  },
  {
    value: 'staging',
    labelKey: 'common.connectionEnv.staging',
    shortKey: 'common.connectionEnv.stagingShort',
    color: 'var(--color-warning)',
    bg: 'var(--color-warning-alpha-15)',
  },
  {
    value: 'test',
    labelKey: 'common.connectionEnv.test',
    shortKey: 'common.connectionEnv.testShort',
    color: 'var(--color-primary)',
    bg: 'var(--color-primary-alpha-15)',
  },
  {
    value: 'dev',
    labelKey: 'common.connectionEnv.dev',
    shortKey: 'common.connectionEnv.devShort',
    color: 'var(--color-success)',
    bg: 'var(--color-success-alpha-15)',
  },
];

/** 归一化环境标签，口径与后端 normalizeEnvironment 一致；认不出的值视为未设置 */
export function normalizeEnvironment(value?: string | null): ConnectionEnvironment {
  switch ((value || '').trim().toLowerCase()) {
    case 'prod':
    case 'production':
    case '生产':
    case '生产环境':
      return 'prod';
    case 'staging':
    case 'stage':
    case 'pre':
    case '预发':
    case '预发布':
    case '预发布环境':
      return 'staging';
    case 'test':
    case 'testing':
    case 'qa':
    case '测试':
    case '测试环境':
      return 'test';
    case 'dev':
    case 'development':
    case 'local':
    case '开发':
    case '开发环境':
      return 'dev';
    default:
      return '';
  }
}

export function environmentMeta(value?: string | null): EnvironmentMeta | undefined {
  const normalized = normalizeEnvironment(value);
  return ENVIRONMENTS.find((meta) => meta.value === normalized);
}

export function isReadOnlyConnection(
  conn?: Pick<ConnectionOutput, 'read_only'> | null
): boolean {
  return !!conn?.read_only;
}
