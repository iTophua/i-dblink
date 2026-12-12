import { Theme } from '@glideapps/glide-data-grid';
import type { ThemeColors } from '../../hooks/useThemeColors';

type GlideThemeInput = Pick<ThemeColors, 'isDark' | 'primary' | 'primaryHover' | 'primaryActive' | 'textPrimary' | 'textSecondary' | 'textTertiary' | 'textDisabled' | 'background' | 'backgroundCard' | 'backgroundToolbar' | 'backgroundHover' | 'backgroundActive' | 'border' | 'borderLight'>;

export function buildGlideTheme(tc: GlideThemeInput): Partial<Theme> {
  const p = tc.primary;
  const ph = tc.primaryHover;
  const hexToRgba = (hex: string, alpha: number) => {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };

  if (tc.isDark) {
    return {
      fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', Roboto, sans-serif",
      baseFontStyle: '13px',
      headerFontStyle: '600 13px',
      editorFontSize: '13px',
      cellHorizontalPadding: 8,
      cellVerticalPadding: 3,
      borderColor: tc.border || '#1E3A5F',
      drilldownBorder: tc.border || '#1E3A5F',
      accentColor: ph,
      accentLight: hexToRgba(ph, 0.15),
      accentFg: '#FFFFFF',
      textDark: tc.textPrimary,
      // 行号、受保护单元格等次要文字。此前取三级色再压 50% 透明，深色下只有 1.9:1
      textMedium: tc.textTertiary,
      textLight: tc.textTertiary,
      textBubble: tc.background,
      textHeader: tc.textPrimary,
      textHeaderSelected: ph,
      bgIconHeader: tc.backgroundToolbar,
      fgIconHeader: tc.textTertiary,
      bgHeader: tc.backgroundToolbar,
      bgHeaderHasFocus: tc.backgroundActive,
      bgHeaderHovered: tc.backgroundHover,
      bgBubble: tc.border || '#1E3A5F',
      bgBubbleSelected: tc.backgroundCard,
      bgSearchResult: '#2A2510',
      bgCell: tc.backgroundCard,
      bgCellMedium: tc.backgroundToolbar,
      linkColor: ph,
      headerIconSize: 16,
      markerFontStyle: '11px',
      lineHeight: 22,
    };
  }

  return {
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', Roboto, sans-serif",
    baseFontStyle: '13px',
    headerFontStyle: '600 13px',
    editorFontSize: '13px',
    cellHorizontalPadding: 8,
    cellVerticalPadding: 3,
    borderColor: tc.borderLight || '#E2E8F0',
    drilldownBorder: tc.borderLight || '#E2E8F0',
    accentColor: p,
    accentLight: hexToRgba(p, 0.08),
    accentFg: '#FFFFFF',
    textDark: tc.textPrimary,
    textMedium: tc.textSecondary,
    textLight: tc.textTertiary,
    textBubble: '#FFFFFF',
    textHeader: tc.textPrimary,
    textHeaderSelected: p,
    bgIconHeader: tc.backgroundCard,
    fgIconHeader: tc.textSecondary,
    bgHeader: tc.backgroundToolbar,
    bgHeaderHasFocus: tc.backgroundActive,
    bgHeaderHovered: tc.backgroundHover,
    bgBubble: tc.backgroundToolbar,
    bgBubbleSelected: tc.backgroundActive || '#DBEAFE',
    bgSearchResult: '#FEF3C7',
    bgCell: tc.backgroundCard,
    bgCellMedium: tc.backgroundToolbar,
    linkColor: p,
    headerIconSize: 16,
    markerFontStyle: '11px',
    lineHeight: 22,
  };
}
