/**
 * i-dblink 主题配置文件
 *
 * 三套预设（Pro / Modern / Ink），每套支持亮暗模式。
 *
 * 颜色约定：浅色模式的语义色取 600 / 700 档、深色模式取亮一档——同一个值既要能当文字
 * （浅底 / 深底 ≥4.5:1，WCAG AA），也要能当填充（上面的白字 / 深字 ≥4.5:1）。改色值时两个
 * 用法都要复核。字号、间距、圆角等非颜色令牌在 style.css。
 */

export type ThemeMode = 'light' | 'dark' | 'system';
export type ThemePreset = 'default' | 'modern' | 'ink' | 'pro';

export interface ThemeColorScheme {
  primary: string;
  primaryHover: string;
  primaryActive: string;
  primaryGradient: string;
  success: string;
  successHover: string;
  successActive: string;
  successGradient: string;
  warning: string;
  warningHover: string;
  warningActive: string;
  warningGradient: string;
  error: string;
  errorHover: string;
  errorActive: string;
  errorGradient: string;
  info: string;
  infoHover: string;
  infoActive: string;
  infoGradient: string;
}

export interface NeutralColors {
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  textDisabled: string;
  border: string;
  borderLight: string;
  borderDark: string;
  background: string;
  backgroundCard: string;
  backgroundToolbar: string;
  backgroundHover: string;
  backgroundActive: string;
  mask: string;
  windowBackground: string;
  // 语义扩展 — 数据密集场景专用
  rowHoverBg: string;
  rowSelectedBg: string;
  rowStripeBg: string;
  headerBg: string;
  /** 工作区画布：介于深窗口底与纯白卡片之间，让卡片能真正「浮」在画布上 */
  surfaceCanvas: string;
  surfaceElevated: string;
  scrollbarThumb: string;
  scrollbarTrack: string;
  // 层级过渡色 - 用于细腻的层次区分
  level1: string; // 底层
  level2: string; // 卡片层
  level3: string; // 悬浮层
  level4: string; // 弹窗层
  // 边框层次
  borderSubtle: string; // 极淡边框 - 分隔同类元素
  borderEmphasis: string; // 强调边框 - 聚焦当前
  borderActive: string; // 激活边框 - 选中状态
}

export interface GlassEffect {
  glassBackground: string;
  glassBorder: string;
  glassBlur: string;
  glassShadow: string;
  glassInnerGlow: string;
  glassHighlight: string;
}

export interface FocusStyle {
  focusRingColor: string;
  focusRingWidth: number;
  focusRingOffset: number;
  focusRingShadow: string;
}

export interface ThemeConfig {
  name: string;
  description: string;
  mode: ThemeMode;
  colors: ThemeColorScheme;
  neutralColors: NeutralColors;
  glassEffect: GlassEffect;
  focusStyle: FocusStyle;
}

// ==================== 数据库类型配色 ====================

// 数据库官方品牌色 —— 全库唯一色值来源（DatabaseIcon 的图标着色与
// ConnectionDialog 的激活态取色均引用此表；此前与 style.css/DatabaseIcon
// 三处各维护一份且值不一致）
export const DB_TYPE_COLORS: Record<string, string> = {
  mysql: '#4479A1',
  postgresql: '#336791',
  sqlite: '#0F80CC',
  sqlserver: '#0078D4',
  oracle: '#EA1B22',
  mariadb: '#003545',
  dameng: '#5E3884',
  kingbase: '#003FA0',
  highgo: '#008080',
  vastbase: '#FE9500',
  clickhouse: '#F9C33C', // ClickHouse 品牌黄（AIoTHouse 同类型沿用）
  tdengine: '#00AAE7', // TDengine 品牌蓝
  redis: '#DC382D', // Redis 品牌红
  mongodb: '#00AA55', // MongoDB 品牌绿
  tidb: '#E30C34', // TiDB 品牌红
  cockroachdb: '#6933FF', // CockroachDB 品牌紫
  oceanbase: '#006EFF', // OceanBase 品牌蓝
  opengauss: '#5B3DF5', // openGauss 品牌靛紫
  doris: '#3B82F6', // Apache Doris 品牌蓝
  starrocks: '#16B5A8', // StarRocks 品牌青绿
  valkey: '#4A5EE8', // Valkey 品牌钴蓝
  elasticsearch: '#005571', // Elasticsearch 品牌深青
  influxdb: '#22ADF6', // InfluxDB 品牌天蓝
  gaussdb: '#C8102E', // GaussDB 品牌红
  redshift: '#8C4FFF', // Amazon Redshift 品牌紫
  greenplum: '#008774', // Greenplum 品牌绿
  timescaledb: '#E5A50A', // TimescaleDB 品牌琥珀黄
  memcached: '#2E7D32', // Memcached 品牌深绿
  couchdb: '#E42528', // CouchDB 品牌红
  meilisearch: '#FF5CAA', // Meilisearch 品牌粉
  default: '#4479A1',
};

// ==================== 主题装配 ====================

function getSystemMode(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/**
 * 按主题名和色值装配一份完整配置。
 *
 * 这里只放界面真正消费的东西：颜色令牌（applyThemeVars 把它们写成 --color-* / --* CSS 变量）、
 * 玻璃质感和焦点环。字号、间距、圆角、阴影、动效、层级的唯一来源是 style.css 里的 CSS 变量，
 * 不要在 TypeScript 里再抄一份。
 */
function createThemeConfig(
  name: string,
  description: string,
  mode: ThemeMode,
  colors: ThemeColorScheme,
  neutralColors: NeutralColors,
  glassEffect: GlassEffect,
  focusStyle: FocusStyle
): ThemeConfig {
  return {
    name,
    description,
    mode: mode === 'system' ? getSystemMode() : mode,
    colors,
    neutralColors,
    glassEffect,
    focusStyle,
  };
}

// ==================== Modern 主题配色（Sequel Ace / TablePlus 风格）====================

// ---------- Modern 专属增强效果 ----------

const MODERN_GLASS_LIGHT: GlassEffect = {
  glassBackground: 'rgba(255, 255, 255, 0.72)',
  glassBorder: 'rgba(0, 0, 0, 0.04)',
  glassBlur: 'blur(20px)',
  glassShadow: '0 4px 24px rgba(0,0,0,0.05), 0 0 0 0.5px rgba(0,0,0,0.03)',
  glassInnerGlow: 'inset 0 1px 0 rgba(255,255,255,0.86)',
  glassHighlight: 'linear-gradient(180deg, rgba(255,255,255,0.55) 0%, rgba(255,255,255,0) 35%)',
};

const MODERN_GLASS_DARK: GlassEffect = {
  glassBackground: 'rgba(28, 30, 32, 0.62)',
  glassBorder: 'rgba(255, 255, 255, 0.06)',
  glassBlur: 'blur(24px)',
  glassShadow: '0 8px 32px rgba(0,0,0,0.45), 0 0 0 0.5px rgba(255,255,255,0.04)',
  glassInnerGlow: 'inset 0 1px 0 rgba(255,255,255,0.04)',
  glassHighlight: 'linear-gradient(180deg, rgba(255,255,255,0.03) 0%, rgba(255,255,255,0) 35%)',
};

const MODERN_FOCUS_LIGHT: FocusStyle = {
  focusRingColor: 'rgba(7, 126, 111, 0.4)',
  focusRingWidth: 2,
  focusRingOffset: 2,
  focusRingShadow: '0 0 0 2px rgba(7,126,111,0.12)',
};

const MODERN_FOCUS_DARK: FocusStyle = {
  focusRingColor: 'rgba(45, 212, 191, 0.5)',
  focusRingWidth: 2,
  focusRingOffset: 2,
  focusRingShadow: '0 0 0 2px rgba(45,212,191,0.15), 0 0 16px rgba(45,212,191,0.06)',
};

// ---------- Modern 配色常量 ----------

const MODERN_LIGHT: ThemeColorScheme = {
  // 主色：温润青碧 — 加深一档保证浅色底上文本对比度 ≥4.5（AA）；hover / active 往深走
  primary: '#077E6F',
  primaryHover: '#056B5E',
  primaryActive: '#04534A',
  primaryGradient: 'linear-gradient(135deg, #066E62 0%, #077E6F 100%)',
  // success 用 green 而非 emerald — 与 teal 主色拉开色相距离，避免「成功≈主色」；取 700 档，白底作文字 5:1
  success: '#15803D',
  successHover: '#166534',
  successActive: '#14532D',
  successGradient: 'linear-gradient(135deg, #15803D 0%, #166534 100%)',
  warning: '#B45309',
  warningHover: '#92400E',
  warningActive: '#78350F',
  warningGradient: 'linear-gradient(135deg, #B45309 0%, #92400E 100%)',
  error: '#DC2626',
  errorHover: '#B91C1C',
  errorActive: '#991B1B',
  errorGradient: 'linear-gradient(135deg, #DC2626 0%, #B91C1C 100%)',
  info: '#2563EB',
  infoHover: '#1D4ED8',
  infoActive: '#1E40AF',
  infoGradient: 'linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%)',
};

const MODERN_DARK: ThemeColorScheme = {
  // 主色：辉光青碧 — 暗色背景上更大色差，按钮悬浮感更强
  primary: '#2DD4BF',
  primaryHover: '#5EEAD4',
  primaryActive: '#14B8A6',
  primaryGradient: 'linear-gradient(135deg, #14B8A6 0%, #3DDBC9 100%)',
  // success 用亮 green — 与 teal 主色在深底上也分得清
  success: '#4ADE80',
  successHover: '#86EFAC',
  successActive: '#34D399',
  successGradient: 'linear-gradient(135deg, #4ADE80 0%, #86EFAC 100%)',
  warning: '#F59E0B',
  warningHover: '#FBBF24',
  warningActive: '#D97706',
  warningGradient: 'linear-gradient(135deg, #F59E0B 0%, #FBBF24 100%)',
  error: '#F87171',
  errorHover: '#FCA5A5',
  errorActive: '#EF4444',
  errorGradient: 'linear-gradient(135deg, #F87171 0%, #FCA5A5 100%)',
  info: '#38BDF8',
  infoHover: '#7DD3FC',
  infoActive: '#0EA5E9',
  infoGradient: 'linear-gradient(135deg, #38BDF8 0%, #7DD3FC 100%)',
};

// Modern：与 default 相同的暖中性骨架，仅极轻微偏冷青，选中态保留青碧染色
const MODERN_LIGHT_NEUTRAL: NeutralColors = {
  textPrimary: '#1B1F21',
  textSecondary: '#485055',
  textTertiary: '#656C6E',
  textDisabled: '#8A97A5',
  border: '#D9DEDD',
  borderLight: '#E7EBEA',
  borderDark: '#C2CAC8',
  background: '#FAFCFB',
  backgroundCard: '#FFFFFF',
  backgroundToolbar: '#F5F8F7',
  backgroundHover: '#EEF3F1',
  backgroundActive: '#DCEFEB',
  mask: 'rgba(20, 32, 30, 0.32)',
  windowBackground: '#FAFCFB',
  rowHoverBg: '#EEF3F1',
  rowSelectedBg: '#DCEFEB',
  rowStripeBg: 'rgba(20, 32, 30, 0.02)',
  headerBg: '#F3F7F5',
  surfaceCanvas: '#F1F4F2',
  surfaceElevated: '#FFFFFF',
  scrollbarThumb: 'rgba(20, 32, 30, 0.16)',
  scrollbarTrack: 'rgba(20, 32, 30, 0.03)',
  level1: '#F1F4F2',
  level2: '#F5F8F7',
  level3: '#FAFCFB',
  level4: '#FFFFFF',
  borderSubtle: '#E8EDEB',
  borderEmphasis: '#C2CAC8',
  borderActive: '#077E6F',
};

const MODERN_DARK_NEUTRAL: NeutralColors = {
  // 文本 — 暖白 + 渐进灰，避免刺眼的纯白
  textPrimary: '#F2F2F4',
  textSecondary: '#A0A0A6',
  textTertiary: '#999DA1',
  textDisabled: '#6E757C',
  // 边框 — 可见但不生硬，让卡片有清晰边界
  border: '#2D3034',
  borderLight: '#25282B',
  borderDark: '#393C40',
  // 背景层级 — Linear 风：深蓝灰基底，卡片/工具栏/悬浮逐级浮起
  background: '#1B1E22',
  backgroundCard: '#24272C',
  backgroundToolbar: '#202328',
  backgroundHover: '#2E3237',
  backgroundActive: '#1A3A35',
  mask: 'rgba(0, 0, 0, 0.6)',
  windowBackground: '#1B1E22',
  rowHoverBg: '#2E3237',
  rowSelectedBg: '#1A3A35',
  rowStripeBg: 'rgba(255, 255, 255, 0.012)',
  headerBg: '#202328',
  surfaceCanvas: '#1B1E22',
  surfaceElevated: '#2B2E33',
  scrollbarThumb: 'rgba(255, 255, 255, 0.16)',
  scrollbarTrack: 'rgba(255, 255, 255, 0.025)',
  // 层级过渡 — 底层到卡片跃升，之后逐级收敛
  level1: '#1B1E22',
  level2: '#24272C',
  level3: '#2B2E33',
  level4: '#35383D',
  borderSubtle: '#232629',
  borderEmphasis: '#43464B',
  borderActive: '#2DD4BF',
};

// ==================== Ink 墨色主题配色 ====================
// 设计理念：浓墨淡彩，黑白灰基底 + 朱砂红点缀
// 灵感：中国水墨画「焦浓重淡清」五墨色阶

const INK_LIGHT: ThemeColorScheme = {
  primary: '#000000',
  primaryHover: '#333333',
  primaryActive: '#000000',
  primaryGradient: 'linear-gradient(135deg, #000000 0%, #333333 100%)',
  // 浓墨淡彩：唯一彩色让给朱砂红（error/危险操作），success/warning/info 保持墨阶
  success: '#333333',
  successHover: '#555555',
  successActive: '#000000',
  successGradient: 'linear-gradient(135deg, #333333 0%, #555555 100%)',
  warning: '#666666',
  warningHover: '#888888',
  warningActive: '#555555',
  warningGradient: 'linear-gradient(135deg, #666666 0%, #888888 100%)',
  error: '#C0392B',
  errorHover: '#D65A4E',
  errorActive: '#A93226',
  errorGradient: 'linear-gradient(135deg, #C0392B 0%, #D65A4E 100%)',
  info: '#666666',
  infoHover: '#888888',
  infoActive: '#555555',
  infoGradient: 'linear-gradient(135deg, #666666 0%, #888888 100%)',
};

const INK_DARK: ThemeColorScheme = {
  primary: '#FFFFFF',
  primaryHover: '#CCCCCC',
  primaryActive: '#FFFFFF',
  primaryGradient: 'linear-gradient(135deg, #FFFFFF 0%, #CCCCCC 100%)',
  success: '#CCCCCC',
  successHover: '#EEEEEE',
  successActive: '#FFFFFF',
  successGradient: 'linear-gradient(135deg, #CCCCCC 0%, #EEEEEE 100%)',
  warning: '#999999',
  warningHover: '#BBBBBB',
  warningActive: '#888888',
  warningGradient: 'linear-gradient(135deg, #999999 0%, #BBBBBB 100%)',
  error: '#E05A4E',
  errorHover: '#E87870',
  errorActive: '#C74A3F',
  errorGradient: 'linear-gradient(135deg, #E05A4E 0%, #E87870 100%)',
  info: '#999999',
  infoHover: '#BBBBBB',
  infoActive: '#888888',
  infoGradient: 'linear-gradient(135deg, #999999 0%, #BBBBBB 100%)',
};

// Ink：纯中性灰阶，同样用近白侧栏 + 浅灰工作区，避免深色块破坏极简感
const INK_LIGHT_NEUTRAL: NeutralColors = {
  textPrimary: '#1A1A1A',
  textSecondary: '#444444',
  textTertiary: '#656565',
  textDisabled: '#8C8C8C',
  border: '#D6D6D6',
  borderLight: '#E6E6E6',
  borderDark: '#BEBEBE',
  background: '#FBFBFB',
  backgroundCard: '#FFFFFF',
  backgroundToolbar: '#F6F6F6',
  backgroundHover: '#EFEFEF',
  backgroundActive: '#E2E2E2',
  mask: 'rgba(0, 0, 0, 0.32)',
  windowBackground: '#FBFBFB',
  rowHoverBg: '#F2F2F2',
  rowSelectedBg: '#E6E6E6',
  rowStripeBg: 'rgba(0, 0, 0, 0.02)',
  headerBg: '#F4F4F4',
  surfaceCanvas: '#F1F1F1',
  surfaceElevated: '#FFFFFF',
  scrollbarThumb: 'rgba(0, 0, 0, 0.16)',
  scrollbarTrack: 'rgba(0, 0, 0, 0.03)',
  level1: '#F1F1F1',
  level2: '#F6F6F6',
  level3: '#FBFBFB',
  level4: '#FFFFFF',
  borderSubtle: '#E9E9E9',
  borderEmphasis: '#BEBEBE',
  borderActive: '#1A1A1A',
};

const INK_DARK_NEUTRAL: NeutralColors = {
  // 文本 — 暖白 + 渐进灰，避免纯白的刺眼
  textPrimary: '#EDEDED',
  textSecondary: '#B8B8B8',
  textTertiary: '#979797',
  textDisabled: '#6E6E6E',
  // 边框 — 深灰，极简但可见
  border: '#2E2E2E',
  borderLight: '#252525',
  borderDark: '#3A3A3A',
  // 背景层级 — 深灰（非纯黑），卡片略浅一档，保留极简但更柔和
  background: '#161616',
  backgroundCard: '#1E1E1E',
  backgroundToolbar: '#1A1A1A',
  backgroundHover: '#282828',
  backgroundActive: '#303030',
  mask: 'rgba(0, 0, 0, 0.65)',
  windowBackground: '#161616',
  rowHoverBg: '#282828',
  rowSelectedBg: '#303030',
  rowStripeBg: 'rgba(255, 255, 255, 0.012)',
  headerBg: '#1A1A1A',
  surfaceCanvas: '#161616',
  surfaceElevated: '#242424',
  scrollbarThumb: 'rgba(255, 255, 255, 0.16)',
  scrollbarTrack: 'rgba(255, 255, 255, 0.025)',
  level1: '#161616',
  level2: '#1E1E1E',
  level3: '#242424',
  level4: '#2C2C2C',
  borderSubtle: '#222222',
  borderEmphasis: '#3A3A3A',
  borderActive: '#EDEDED',
};

const INK_GLASS_LIGHT: GlassEffect = {
  glassBackground: 'rgba(255, 255, 255, 0.9)',
  glassBorder: 'rgba(0, 0, 0, 0.08)',
  glassBlur: 'blur(16px)',
  glassShadow: '0 4px 20px rgba(0, 0, 0, 0.06), 0 0 0 0.5px rgba(0, 0, 0, 0.05)',
  glassInnerGlow: 'inset 0 1px 0 rgba(255, 255, 255, 0.8)',
  glassHighlight:
    'linear-gradient(180deg, rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0) 30%)',
};

const INK_GLASS_DARK: GlassEffect = {
  glassBackground: 'rgba(0, 0, 0, 0.85)',
  glassBorder: 'rgba(255, 255, 255, 0.06)',
  glassBlur: 'blur(20px)',
  glassShadow: '0 8px 32px rgba(0, 0, 0, 0.5), 0 0 0 0.5px rgba(255, 255, 255, 0.03)',
  glassInnerGlow: 'inset 0 1px 0 rgba(255, 255, 255, 0.03)',
  glassHighlight:
    'linear-gradient(180deg, rgba(255, 255, 255, 0.03) 0%, rgba(255, 255, 255, 0) 30%)',
};

const INK_FOCUS_LIGHT: FocusStyle = {
  focusRingColor: 'rgba(0, 0, 0, 0.35)',
  focusRingWidth: 2,
  focusRingOffset: 2,
  focusRingShadow: '0 0 0 2px rgba(0, 0, 0, 0.08)',
};

const INK_FOCUS_DARK: FocusStyle = {
  focusRingColor: 'rgba(255, 255, 255, 0.45)',
  focusRingWidth: 2,
  focusRingOffset: 2,
  focusRingShadow: '0 0 0 2px rgba(255, 255, 255, 0.1), 0 0 12px rgba(255, 255, 255, 0.03)',
};

// ==================== Pro 主题（Linear / Warp 式：环境光 + 靛紫渐变 + 玻璃质感）====================
// 设计语言：高级感来自「光」而非面板颜色——环境辉光、渐变品牌标、发光选中态。
// 浅色是冷白微紫（区别于 default 的暖米灰），深色是近黑玻璃。
// 配套的视觉增强在 styles/pro-theme.css（ambient / gradient / glow），此处只负责令牌。

const PRO_LIGHT: ThemeColorScheme = {
  // 主色 — 靛蓝，取在 indigo-500 与 600 之间：作文字用时在卡片、窗口、悬停行、选中行上都 ≥4.5:1
  // （#6366F1 在窗口底上只有 4.03）。浅色模式的 hover / active 往深走——变浅会让白字对比度掉到 4.5 以下
  primary: '#5457E8',
  primaryHover: '#4F46E5',
  primaryActive: '#4338CA',
  // 主按钮渐变：两端白字都 ≥4.5:1（#6366F1 → #8B5CF6 只有 4.47 → 4.23）
  primaryGradient: 'linear-gradient(135deg, #5457E8 0%, #7C3AED 100%)',
  // 语义色 — 浅色模式用 600 / 700 档：同一个值既能做填充（白字 ≥4.5）也能做文字和图标（浅底 ≥4.5）。
  // 500 档（#10B981 / #F59E0B）在白底上当文字只有 2.5 / 2.2
  success: '#047857',
  successHover: '#065F46',
  successActive: '#064E3B',
  successGradient: 'linear-gradient(135deg, #047857 0%, #065F46 100%)',
  warning: '#B45309',
  warningHover: '#92400E',
  warningActive: '#78350F',
  warningGradient: 'linear-gradient(135deg, #B45309 0%, #92400E 100%)',
  error: '#DC2626',
  errorHover: '#B91C1C',
  errorActive: '#991B1B',
  errorGradient: 'linear-gradient(135deg, #DC2626 0%, #B91C1C 100%)',
  info: '#2563EB',
  infoHover: '#1D4ED8',
  infoActive: '#1E40AF',
  infoGradient: 'linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%)',
};

const PRO_DARK: ThemeColorScheme = {
  // 主色 — 深底上提亮一档，作文字 6:1
  primary: '#818CF8',
  primaryHover: '#A5B4FC',
  primaryActive: '#6366F1',
  // 主按钮渐变：深色下配白字，两端都要压到白字 ≥4.5:1（#5E70E8 → #8B9CF8 只有 4.23 → 2.56）
  primaryGradient: 'linear-gradient(135deg, #4F46E5 0%, #7C3AED 100%)',
  // 语义色 — 深底上用亮一档的值，作文字都 ≥6:1
  success: '#34D399',
  successHover: '#6EE7B7',
  successActive: '#10B981',
  successGradient: 'linear-gradient(135deg, #34D399 0%, #6EE7B7 100%)',
  warning: '#FBBF24',
  warningHover: '#FCD34D',
  warningActive: '#F59E0B',
  warningGradient: 'linear-gradient(135deg, #FBBF24 0%, #FCD34D 100%)',
  error: '#F87171',
  errorHover: '#FCA5A5',
  errorActive: '#EF4444',
  errorGradient: 'linear-gradient(135deg, #F87171 0%, #FCA5A5 100%)',
  info: '#60A5FA',
  infoHover: '#93C5FD',
  infoActive: '#3B82F6',
  infoGradient: 'linear-gradient(135deg, #60A5FA 0%, #93C5FD 100%)',
};

const PRO_LIGHT_NEUTRAL: NeutralColors = {
  textPrimary: '#191B23',
  textSecondary: '#4A4E5C',
  textTertiary: '#626878',
  textDisabled: '#A0A6B4',
  border: '#E3E5EE',
  borderLight: '#EDEEF4',
  borderDark: '#C9CDDC',
  background: '#F2F3F8',
  backgroundCard: '#FFFFFF',
  backgroundToolbar: '#F4F5FA',
  backgroundHover: '#ECEDF4',
  backgroundActive: '#E4E6F6',
  mask: 'rgba(20, 22, 35, 0.4)',
  windowBackground: '#F6F7FB',
  rowHoverBg: '#F2F3F9',
  rowSelectedBg: '#E9EBFA',
  rowStripeBg: 'rgba(24, 28, 45, 0.02)',
  headerBg: '#F5F6FA',
  surfaceCanvas: '#F6F7FB',
  surfaceElevated: '#FFFFFF',
  scrollbarThumb: 'rgba(24, 28, 45, 0.18)',
  scrollbarTrack: 'rgba(24, 28, 45, 0.03)',
  level1: '#F2F3F8',
  level2: '#F6F7FB',
  level3: '#FAFBFD',
  level4: '#FFFFFF',
  borderSubtle: '#ECEEF4',
  borderEmphasis: '#C9CDDC',
  borderActive: '#6366F1',
};

const PRO_DARK_NEUTRAL: NeutralColors = {
  textPrimary: '#E8EAF2',
  textSecondary: '#A4AAB9',
  textTertiary: '#868C9A',
  textDisabled: '#565D6E',
  border: 'rgba(255, 255, 255, 0.09)',
  borderLight: 'rgba(255, 255, 255, 0.06)',
  borderDark: 'rgba(255, 255, 255, 0.14)',
  background: '#101118',
  backgroundCard: '#12141B',
  backgroundToolbar: '#14161E',
  backgroundHover: 'rgba(255, 255, 255, 0.05)',
  backgroundActive: 'rgba(99, 102, 241, 0.16)',
  mask: 'rgba(0, 0, 0, 0.65)',
  windowBackground: '#0C0D12',
  rowHoverBg: 'rgba(255, 255, 255, 0.03)',
  rowSelectedBg: 'rgba(99, 102, 241, 0.18)',
  rowStripeBg: 'rgba(255, 255, 255, 0.015)',
  headerBg: '#14161E',
  surfaceCanvas: '#0C0D12',
  surfaceElevated: '#1A1D26',
  scrollbarThumb: 'rgba(255, 255, 255, 0.16)',
  scrollbarTrack: 'rgba(255, 255, 255, 0.03)',
  level1: '#0C0D12',
  level2: '#12141B',
  level3: '#1A1D26',
  level4: '#22262F',
  borderSubtle: 'rgba(255, 255, 255, 0.045)',
  borderEmphasis: 'rgba(255, 255, 255, 0.14)',
  borderActive: '#818CF8',
};

const PRO_GLASS_LIGHT: GlassEffect = {
  glassBackground: 'rgba(255, 255, 255, 0.82)',
  glassBorder: 'rgba(99, 102, 241, 0.12)',
  glassBlur: 'blur(20px)',
  glassShadow: '0 8px 32px rgba(99, 102, 241, 0.10), 0 0 0 0.5px rgba(24, 28, 45, 0.05)',
  glassInnerGlow: 'inset 0 1px 0 rgba(255, 255, 255, 0.85)',
  glassHighlight:
    'linear-gradient(180deg, rgba(255, 255, 255, 0.6) 0%, rgba(255, 255, 255, 0) 35%)',
};

const PRO_GLASS_DARK: GlassEffect = {
  glassBackground: 'rgba(18, 20, 27, 0.78)',
  glassBorder: 'rgba(255, 255, 255, 0.07)',
  glassBlur: 'blur(24px)',
  glassShadow: '0 12px 40px rgba(0, 0, 0, 0.5), 0 0 0 0.5px rgba(255, 255, 255, 0.04)',
  glassInnerGlow: 'inset 0 1px 0 rgba(255, 255, 255, 0.05)',
  glassHighlight:
    'linear-gradient(180deg, rgba(255, 255, 255, 0.04) 0%, rgba(255, 255, 255, 0) 35%)',
};

const PRO_FOCUS_LIGHT: FocusStyle = {
  focusRingColor: 'rgba(99, 102, 241, 0.4)',
  focusRingWidth: 2,
  focusRingOffset: 2,
  focusRingShadow: '0 0 0 3px rgba(99, 102, 241, 0.14)',
};

const PRO_FOCUS_DARK: FocusStyle = {
  focusRingColor: 'rgba(129, 140, 248, 0.5)',
  focusRingWidth: 2,
  focusRingOffset: 2,
  focusRingShadow: '0 0 0 3px rgba(99, 102, 241, 0.18), 0 0 16px rgba(99, 102, 241, 0.12)',
};

// ==================== 导出所有主题配置 ====================

export const THEMES = {
  // default 即 Pro 设计（环境光 + 靛紫渐变 + 玻璃质感），无需切换主题开箱即是
  default: {
    light: createThemeConfig(
      'Pro',
      'Pro 浅色',
      'light',
      PRO_LIGHT,
      PRO_LIGHT_NEUTRAL,
      PRO_GLASS_LIGHT,
      PRO_FOCUS_LIGHT
    ),
    dark: createThemeConfig(
      'Pro',
      'Pro 深色',
      'dark',
      PRO_DARK,
      PRO_DARK_NEUTRAL,
      PRO_GLASS_DARK,
      PRO_FOCUS_DARK
    ),
  },
  modern: {
    light: createThemeConfig(
      'Modern',
      '现代主题',
      'light',
      MODERN_LIGHT,
      MODERN_LIGHT_NEUTRAL,
      MODERN_GLASS_LIGHT,
      MODERN_FOCUS_LIGHT
    ),
    dark: createThemeConfig(
      'Modern',
      '现代主题',
      'dark',
      MODERN_DARK,
      MODERN_DARK_NEUTRAL,
      MODERN_GLASS_DARK,
      MODERN_FOCUS_DARK
    ),
  },
  ink: {
    light: createThemeConfig(
      'Ink',
      '墨色主题',
      'light',
      INK_LIGHT,
      INK_LIGHT_NEUTRAL,
      INK_GLASS_LIGHT,
      INK_FOCUS_LIGHT
    ),
    dark: createThemeConfig(
      'Ink',
      '墨色主题',
      'dark',
      INK_DARK,
      INK_DARK_NEUTRAL,
      INK_GLASS_DARK,
      INK_FOCUS_DARK
    ),
  },
  // 兼容别名：本开发周期内曾以独立 'pro' 预设发布，保留映射避免已选用户失效
  pro: {
    light: createThemeConfig(
      'Pro',
      'Pro 浅色',
      'light',
      PRO_LIGHT,
      PRO_LIGHT_NEUTRAL,
      PRO_GLASS_LIGHT,
      PRO_FOCUS_LIGHT
    ),
    dark: createThemeConfig(
      'Pro',
      'Pro 深色',
      'dark',
      PRO_DARK,
      PRO_DARK_NEUTRAL,
      PRO_GLASS_DARK,
      PRO_FOCUS_DARK
    ),
  },
} as const;

export function getThemeConfig(mode: ThemeMode, preset?: ThemePreset): ThemeConfig {
  const effectiveMode = mode === 'system' ? getSystemMode() : mode;
  const themeName = preset ?? 'default';

  if (themeName === 'modern') {
    return THEMES.modern[effectiveMode];
  }
  if (themeName === 'ink') {
    return THEMES.ink[effectiveMode];
  }
  if (themeName === 'pro') {
    return THEMES.pro[effectiveMode];
  }
  return THEMES.default[effectiveMode];
}

export const THEME_PRESETS_LIST = [
  {
    value: 'default' as ThemePreset,
    label: '默认主题',
    description: '环境光与靛紫渐变，Linear / Warp 式高级质感',
  },
  { value: 'modern' as ThemePreset, label: '现代主题', description: '清新简约，Teal 青碧风格' },
  { value: 'ink' as ThemePreset, label: '墨色主题', description: '浓墨淡彩，朱砂红点缀的东方美学' },
];
