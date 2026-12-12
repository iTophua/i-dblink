/**
 * 全局快捷键录制锁与按键规范化工具。
 *
 * 录制新快捷键时把全局录制态置为 true，让 useMenuShortcuts、MainLayout（⌘K）等
 * 所有全局快捷键监听器立即让路，防止按下目标组合键时把对应功能触发出来。
 */

type Listener = (recording: boolean) => void;

let recordingActive = false;
const listeners = new Set<Listener>();

export function isShortcutRecording(): boolean {
  return recordingActive;
}

export function setShortcutRecording(active: boolean): void {
  if (recordingActive === active) return;
  recordingActive = active;
  for (const fn of listeners) {
    fn(active);
  }
}

export function subscribeShortcutRecording(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Alt', 'Shift']);

function normalizeMainKey(e: KeyboardEvent): string {
  const k = e.key;
  if (!k || MODIFIER_KEYS.has(k)) return '';
  if (k === ' ') return 'space';
  if (k === '+') return '=';
  // 按住 Shift / Alt 时部分按键（如 Shift+1 -> !、Option+letter -> 特殊字符）需要回退到 e.code
  if (e.altKey && e.code) {
    if (e.code.startsWith('Key') && e.code.length === 4) {
      return e.code.slice(3).toLowerCase();
    }
    if (e.code.startsWith('Digit') && e.code.length === 6) {
      return e.code.slice(5);
    }
  }
  return k.length === 1 ? k.toLowerCase() : k.toLowerCase();
}

export interface ParsedShortcutCapture {
  /** 是否按下 Esc 取消 */
  cancel?: boolean;
  /** 是否按下裸 Backspace / Delete 清除禁用 */
  clear?: boolean;
  /** 当前按住的修饰键（用于按住未放时的实时预览） */
  modifiers: string[];
  /** 完整按键串（如 "mod+shift+f"、"f5"）；仅有修饰键时为空 */
  combo: string;
  /** 该按键是否是完整有效的快捷键（含修饰键+主键，或单独 F1-F12 功能键） */
  complete: boolean;
}

export function parseShortcutKeyEvent(e: KeyboardEvent): ParsedShortcutCapture {
  const hasMod = e.metaKey || e.ctrlKey;
  const hasAlt = e.altKey;
  const hasShift = e.shiftKey;

  if (!hasMod && !hasAlt && !hasShift) {
    if (e.key === 'Escape') {
      return { cancel: true, modifiers: [], combo: '', complete: false };
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      return { clear: true, modifiers: [], combo: '', complete: false };
    }
  }

  const modifiers: string[] = [];
  if (hasMod) modifiers.push('mod');
  if (hasAlt) modifiers.push('alt');
  if (hasShift) modifiers.push('shift');

  const mainKey = normalizeMainKey(e);
  if (!mainKey) {
    return { modifiers, combo: '', complete: false };
  }

  const isFunctionKey = /^f([1-9]|1[0-2])$/.test(mainKey);
  const complete = modifiers.length > 0 || isFunctionKey;
  const combo = modifiers.length > 0 ? `${modifiers.join('+')}+${mainKey}` : mainKey;

  return { modifiers, combo, complete };
}

const KEY_TOKEN_ALIASES: Record<string, string> = {
  cmd: 'mod',
  command: 'mod',
  meta: 'mod',
  '⌘': 'mod',
  ctrl: 'mod',
  control: 'mod',
  '⌃': 'ctrl',
  opt: 'alt',
  option: 'alt',
  '⌥': 'alt',
  '⇧': 'shift',
  return: 'enter',
  '↵': 'enter',
  回车: 'enter',
  '→': 'arrowright',
  right: 'arrowright',
  '←': 'arrowleft',
  left: 'arrowleft',
  '↑': 'arrowup',
  up: 'arrowup',
  '↓': 'arrowdown',
  down: 'arrowdown',
  '⇥': 'tab',
  '⌫': 'delete',
  del: 'delete',
  comma: ',',
  '，': ',',
};

/**
 * 将用户搜索输入的按键写法拆成规范化 token 列表（支持符号连写如 "⌘⇧f"、别名如 "cmd+enter" / "shift cmd f"）。
 */
export function tokenizeShortcutQuery(raw: string): string[] {
  const s = raw.trim().toLowerCase();
  if (!s) return [];
  // 先把紧贴在一起的符号（⌘ ⇧ ⌥ ⌃ ↵ → ← ↑ ↓ ⇥ ⌫）前后拆出空格，避免 "⌘⇧f" 被当成单个词
  const spaced = s.replace(/([⌘⇧⌥⌃↵→←↑↓⇥⌫])/g, ' $1 ');
  const parts = spaced
    .split(/[\s+/]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.map((p) => KEY_TOKEN_ALIASES[p] ?? p);
}

function comboToTokenSet(combo: string): Set<string> {
  const parts = combo
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  const set = new Set<string>();
  for (const p of parts) {
    set.add(p);
    // 让搜 "ctrl" 也能命中 "mod"（Windows/Linux 用户习惯），搜 "mod" 也能命中 "ctrl"
    if (p === 'ctrl') set.add('mod');
  }
  return set;
}

/**
 * 判断某动作的描述或多条快捷键是否命中用户的搜索词（支持中文描述、按键符号、别名与无序组合键）。
 */
export function matchesShortcutQuery(
  description: string,
  combos: string[],
  displayText: string,
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  if (description.toLowerCase().includes(q)) return true;
  if (displayText.toLowerCase().includes(q)) return true;
  if (combos.some((c) => c.toLowerCase().includes(q))) return true;

  const tokens = tokenizeShortcutQuery(q);
  if (tokens.length === 0) return true;

  return combos.some((combo) => {
    const tokenSet = comboToTokenSet(combo);
    return tokens.every((tok) => {
      if (tokenSet.has(tok)) return true;
      // 单字/前导 token 允许对主键做前缀匹配（如搜 "arr" 命中 "arrowright"）
      for (const item of tokenSet) {
        if (item.includes(tok)) return true;
      }
      return false;
    });
  });
}

/**
 * 判断某动作的快捷键列表是否包含精确按键（供「按按键搜索」捕获模式使用）。
 */
export function matchesRecordedShortcut(combos: string[], recordedCombo: string): boolean {
  const target = recordedCombo.trim().toLowerCase();
  if (!target) return true;
  const targetTokens = comboToTokenSet(target);
  return combos.some((combo) => {
    const set = comboToTokenSet(combo);
    if (set.size !== targetTokens.size) return false;
    for (const tok of targetTokens) {
      if (!set.has(tok)) return false;
    }
    return true;
  });
}

