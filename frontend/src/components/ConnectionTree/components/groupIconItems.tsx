import {
  CloudServerOutlined,
  DatabaseOutlined,
  FolderOutlined,
  GlobalOutlined,
  HomeOutlined,
  LaptopOutlined,
  ProjectOutlined,
  StarOutlined,
} from '@ant-design/icons';
import type { ReactNode } from 'react';

export interface GroupIconItem {
  /** 存库的值。后端和旧数据里就是这几个 emoji，当作稳定的枚举键用，不要改 */
  value: string;
  /** i18n key */
  labelKey: string;
  icon: ReactNode;
}

/**
 * 分组图标全集。值沿用历史上存进数据库的 emoji（不迁移数据），显示时换成同义的线性图标——
 * 见 <GroupIcon />。要加新图标就在这里加一项，渲染处自动跟上。
 */
export const GROUP_ICON_ITEMS: GroupIconItem[] = [
  { value: '📁', labelKey: 'common.folder', icon: <FolderOutlined /> },
  { value: '🌐', labelKey: 'common.globe', icon: <GlobalOutlined /> },
  { value: '🖥️', labelKey: 'common.server', icon: <CloudServerOutlined /> },
  { value: '💻', labelKey: 'common.computer', icon: <LaptopOutlined /> },
  { value: '🗄️', labelKey: 'common.databaseLabel', icon: <DatabaseOutlined /> },
  { value: '📂', labelKey: 'common.project', icon: <ProjectOutlined /> },
  { value: '🏠', labelKey: 'common.homeLabel', icon: <HomeOutlined /> },
  { value: '⭐', labelKey: 'common.favorite', icon: <StarOutlined /> },
];

/** emoji 的「变体选择符」（U+FE0F）在不同平台 / 输入法下可能带也可能不带，比较前去掉 */
const normalizeIconValue = (value: string) => value.replace(/\uFE0F/g, '').trim();

const BY_VALUE = new Map(GROUP_ICON_ITEMS.map((item) => [normalizeIconValue(item.value), item]));

export const DEFAULT_GROUP_ICON = GROUP_ICON_ITEMS[0].value;

/** 存库值 → 图标；认不出的值（旧数据、手填）返回 null，调用方原样显示那个字符 */
export function groupIconFor(value: string | undefined): ReactNode | null {
  if (!value) return null;
  return BY_VALUE.get(normalizeIconValue(value))?.icon ?? null;
}
