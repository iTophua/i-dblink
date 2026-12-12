import type { CSSProperties } from 'react';
import { groupIconFor } from './groupIconItems';

interface GroupIconProps {
  /** 存库的图标值（历史上是 emoji），见 groupIconItems.tsx */
  icon: string | undefined;
  style?: CSSProperties;
  className?: string;
}

/**
 * 分组的图标。存库的 emoji 在这里换成同义的线性图标：各平台字形一致、能跟主题染色；
 * 认不出的值（旧数据、手填）原样显示那个字符。
 * 装饰性的——旁边的分组名就是它的文字说明，对辅助技术隐藏。
 * 和 groupIconItems.tsx 分开放：组件和常量放一个文件会触发 react-refresh/only-export-components
 */
export function GroupIcon({ icon, style, className }: GroupIconProps) {
  return (
    <span
      aria-hidden="true"
      className={className}
      style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, ...style }}
    >
      {groupIconFor(icon) ?? icon}
    </span>
  );
}
