/**
 * SQL 差异对比与写回（纯函数，不依赖 React）。
 *
 * 用在「AI 诊断修复」：把 AI 给出的修正语句和原语句做词法级的行内对比，
 * 以及把修正结果写回编辑器时只换掉原语句那一处。对比按 token 做，空白 token 之间视为相等——
 * AI 顺手换了换行 / 缩进不算改动。
 */

export interface SqlDiffOp {
  type: 'same' | 'add' | 'del';
  text: string;
}

export interface SqlDiffLine {
  segs: SqlDiffOp[];
  /** 修正后文本里的行号；只包含删除内容的行为空 */
  lineNo?: number;
}

/** token 两两比较的乘积上限：再大的语句退回整段替换的显示方式 */
const MAX_DIFF_CELLS = 2_500_000;

const WS_RE = /^\s+$/;

// 顺序有意义：空白、注释（-- / # / 块注释）、字符串与引用标识符、数字、标识符、运算符
const TOKEN_RE =
  /(\s+)|(--[^\n]*|#(?![>-])[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|([nN]?'(?:[^'\\]|\\[\s\S]|'')*'?|"(?:[^"\\]|\\[\s\S]|"")*"?|`(?:[^`]|``)*`?|\[[^\]\n]*\]?)|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*)|(<=>|<>|!=|>=|<=|==|\|\||::|->>|#>>|#>|->|:=|\?\?|[^\s])/g;

interface Token {
  text: string;
  ws: boolean;
}

function tokenizeSql(text: string): Token[] {
  const tokens: Token[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const raw = m[0];
    tokens.push({ text: raw, ws: WS_RE.test(raw) });
  }
  return tokens;
}

function tokenEqual(a: Token, b: Token): boolean {
  if (a.ws || b.ws) return a.ws && b.ws;
  return a.text === b.text;
}

/** 最长公共子序列（滚动成整张表，回溯用）。规模超限时返回 null */
function diffSqlTokens(oldTokens: Token[], newTokens: Token[]): SqlDiffOp[] | null {
  const n = oldTokens.length;
  const m = newTokens.length;
  if (n * m > MAX_DIFF_CELLS) return null;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = 1; i <= n; i++) {
    const row = i * width;
    for (let j = 1; j <= m; j++) {
      table[row + j] = tokenEqual(oldTokens[i - 1], newTokens[j - 1])
        ? table[row - width + j - 1] + 1
        : Math.max(table[row - width + j], table[row + j - 1]);
    }
  }
  // 回溯得到的是逆序；同样的 token 取修正后文本里的写法
  const reversed: SqlDiffOp[] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (tokenEqual(oldTokens[i - 1], newTokens[j - 1])) {
      reversed.push({ type: 'same', text: newTokens[j - 1].text });
      i--;
      j--;
    } else if (table[(i - 1) * width + j] >= table[i * width + j - 1]) {
      reversed.push({ type: 'del', text: oldTokens[i - 1].text });
      i--;
    } else {
      reversed.push({ type: 'add', text: newTokens[j - 1].text });
      j--;
    }
  }
  while (i > 0) reversed.push({ type: 'del', text: oldTokens[--i].text });
  while (j > 0) reversed.push({ type: 'add', text: newTokens[--j].text });

  // 每一段改动里先列删除、再列新增，并把相邻的同类型 token 合并。空白 token 不并进去：
  // 后面按行切分时要认得出哪些 op 只是空白
  const ops: SqlDiffOp[] = [];
  let dels: SqlDiffOp[] = [];
  let adds: SqlDiffOp[] = [];
  const flushChange = () => {
    if (dels.length > 0) ops.push({ type: 'del', text: dels.map((d) => d.text).join('') });
    if (adds.length > 0) ops.push({ type: 'add', text: adds.map((a) => a.text).join('') });
    dels = [];
    adds = [];
  };
  for (let k = reversed.length - 1; k >= 0; k--) {
    const op = reversed[k];
    if (WS_RE.test(op.text)) {
      flushChange();
      ops.push(op);
    } else if (op.type === 'del') {
      dels.push(op);
    } else if (op.type === 'add') {
      adds.push(op);
    } else {
      flushChange();
      const last = ops[ops.length - 1];
      if (last && last.type === 'same') last.text += op.text;
      else ops.push({ type: 'same', text: op.text });
    }
  }
  flushChange();
  return ops;
}

/**
 * 词法级行内对比。返回 null 表示语句太大（比较的格子数超限），调用方退回整段替换的展示。
 * 空白 token 之间一律相等：改了换行 / 缩进不算改动。
 */
export function diffSql(oldText: string, newText: string): SqlDiffOp[] | null {
  return diffSqlTokens(tokenizeSql(oldText), tokenizeSql(newText));
}

/** 改动处的数量：连续的删除 / 新增算一处，中间夹的空白不打断 */
export function countDiffChanges(ops: SqlDiffOp[]): number {
  let count = 0;
  let inChange = false;
  for (const op of ops) {
    if (WS_RE.test(op.text)) continue;
    const changed = op.type !== 'same';
    if (changed && !inChange) count++;
    inChange = changed;
  }
  return count;
}

/**
 * 把 token 级的对比结果按修正后文本的换行切成行。删除的内容留在它被替换的那一行里（行内对比）。
 * 原文里的一个换行在修正后只是改了写法时，只断一次行，免得删除和新增被拆到两行。
 * 行号按修正后的文本数：整行都被删掉的行没有行号。
 */
export function diffSqlLines(ops: SqlDiffOp[]): SqlDiffLine[] {
  const lines: SqlDiffLine[] = [];
  let segs: SqlDiffOp[] = [];

  const emitText = (op: SqlDiffOp, text: string) => {
    const parts = text.split('\n');
    for (let p = 0; p < parts.length; p++) {
      if (p > 0) {
        lines.push({ segs });
        segs = [];
      }
      if (parts[p] !== '') segs.push({ type: op.type, text: parts[p] });
    }
  };

  let i = 0;
  while (i < ops.length) {
    const op = ops[i];
    const next = ops[i + 1];
    if (
      op.type === 'del' &&
      next &&
      next.type === 'add' &&
      WS_RE.test(op.text) &&
      WS_RE.test(next.text) &&
      op.text.includes('\n') &&
      next.text.includes('\n')
    ) {
      // 同一个换行位置：按修正后的写法断行，原文的空白不再单独占一行
      emitText(next, next.text);
      i += 2;
      continue;
    }
    emitText(op, op.text);
    i++;
  }
  lines.push({ segs });
  // 末尾的换行会多切出一个空行，去掉
  if (lines.length > 1 && lines[lines.length - 1].segs.length === 0) lines.pop();

  let lineNo = 1;
  for (const line of lines) {
    if (line.segs.some((seg) => seg.type !== 'del' && !WS_RE.test(seg.text))) {
      line.lineNo = lineNo++;
    }
  }
  return lines;
}

// 代码块的开始围栏：带 SQL 类语言标记，或不带语言标记；后面必须紧跟换行
const SQL_BLOCK_OPEN =
  /```(?:sql|mysql|postgres|postgresql|sqlite|oracle|plsql|tsql|clickhouse)?[ \t]*\r?\n/gi;

interface SqlBlockPos {
  /** 开始围栏的起点 */
  openStart: number;
  /** 围栏之后、代码正文开始处 */
  bodyStart: number;
  /** 代码正文结束处（不含结束围栏）；结束围栏还没到时是文本末尾 */
  bodyEnd: number;
  closed: boolean;
}

/**
 * 找最后一个 SQL 代码块的位置。结束围栏（``` 加换行）长得和「不带语言标记的开始围栏」一样，
 * 所以要跳过上一个代码块自己的结束围栏。
 */
function findLastSqlBlock(markdown: string): SqlBlockPos | null {
  SQL_BLOCK_OPEN.lastIndex = 0;
  let last: SqlBlockPos | null = null;
  let searchFrom = 0;
  for (const m of markdown.matchAll(SQL_BLOCK_OPEN)) {
    const openStart = m.index!;
    if (openStart < searchFrom) continue;
    const bodyStart = openStart + m[0].length;
    const closeAt = markdown.indexOf('```', bodyStart);
    const closed = closeAt >= 0;
    last = { openStart, bodyStart, bodyEnd: closed ? closeAt : markdown.length, closed };
    searchFrom = closed ? closeAt + 3 : markdown.length;
  }
  return last;
}

/**
 * 取 Markdown 里最后一个 SQL 代码块的内容。流式输出到一半时结束的围栏还没到，
 * 这时取到文本末尾——界面据此在输出过程中就展示修正语句。没有代码块返回 null。
 */
export function extractLastSqlBlock(markdown: string): string | null {
  const block = findLastSqlBlock(markdown);
  if (!block) return null;
  const trimmed = markdown.slice(block.bodyStart, block.bodyEnd).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 去掉最后一个 SQL 代码块（连同围栏：它单独展示，不必在说明文字里再出现一遍）。
 * 代码块是它上面那个小标题下唯一的内容时，把小标题也去掉——留一个空标题没有意义
 */
export function stripLastSqlBlock(markdown: string): string {
  const block = findLastSqlBlock(markdown);
  if (!block) return markdown;
  const end = block.closed ? block.bodyEnd + 3 : markdown.length;
  let head = `${markdown.slice(0, block.openStart)}${markdown.slice(end)}`.trimEnd();
  if (block.openStart >= head.length) {
    // 代码块在最后：看它前面紧挨着的是不是一个只剩它自己的小标题
    const heading = /(?:^|\n)(#{1,6})[^\n]*\n*$/.exec(head);
    if (heading) head = head.slice(0, heading.index).trimEnd();
  }
  return head;
}

/** 语句的主关键字：跳过前导注释；WITH 开头的取后面第一条主语句的关键字 */
export function leadingKeyword(sql: string): string {
  const bare = sql
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ')
    .trim();
  const words = bare.match(/[A-Za-z]+/g) ?? [];
  const first = (words[0] ?? '').toUpperCase();
  if (first !== 'WITH') return first;
  for (const w of words.slice(1)) {
    const upper = w.toUpperCase();
    if (['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'REPLACE', 'VALUES'].includes(upper)) {
      return upper;
    }
  }
  return first;
}

/**
 * 把 text 里第一次出现的 target（整段匹配，忽略首尾空白）换成 replacement，其余内容原样保留。
 * 编辑器里可能还有别的语句，修正结果只应换掉出错的那一句。
 * 找不到 target（或它为空）时不改动原文，replaced 为 false，由调用方决定怎么办。
 */
export function replaceSqlOccurrence(
  text: string,
  target: string,
  replacement: string
): { text: string; replaced: boolean } {
  const needle = target.trim();
  if (!needle) return { text, replaced: false };
  const lead = text.length - text.trimStart().length;
  const body = text.slice(lead);
  const idx = body.indexOf(needle);
  if (idx < 0) return { text, replaced: false };
  return {
    text:
      text.slice(0, lead) +
      body.slice(0, idx) +
      replacement.trim() +
      body.slice(idx + needle.length),
    replaced: true,
  };
}
