import { describe, it, expect } from 'vitest';
import { applySqlInject } from '../../utils/activeSqlRegistry';
import {
  countDiffChanges,
  diffSql,
  diffSqlLines,
  extractLastSqlBlock,
  leadingKeyword,
  replaceSqlOccurrence,
  stripLastSqlBlock,
  type SqlDiffOp,
} from '../../utils/sqlDiff';

/** 按类型把对比结果拼回文本：same + del 是原文，same + add 是修正后的 */
const join = (ops: SqlDiffOp[], types: SqlDiffOp['type'][]) =>
  ops
    .filter((op) => types.includes(op.type))
    .map((op) => op.text)
    .join('');

describe('diffSql 词法级对比', () => {
  it('找出写错的列名，其余部分相同', () => {
    const ops = diffSql('SELECT id, emial FROM users', 'SELECT id, email FROM users')!;
    expect(join(ops, ['same', 'del'])).toBe('SELECT id, emial FROM users');
    expect(join(ops, ['same', 'add'])).toBe('SELECT id, email FROM users');
    expect(ops.filter((op) => op.type === 'del').map((op) => op.text)).toEqual(['emial']);
    expect(ops.filter((op) => op.type === 'add').map((op) => op.text)).toEqual(['email']);
    expect(countDiffChanges(ops)).toBe(1);
  });

  it('只改了换行和缩进不算改动', () => {
    const ops = diffSql('SELECT a,\n       b\nFROM t', 'SELECT a, b FROM t')!;
    expect(countDiffChanges(ops)).toBe(0);
    expect(ops.some((op) => op.type !== 'same' && !/^\s+$/.test(op.text))).toBe(false);
  });

  it('字符串里的内容按整体比较；删除一列连着逗号算一处改动', () => {
    const del = diffSql(
      "SELECT a, b FROM t WHERE name = 'x, y'",
      "SELECT a FROM t WHERE name = 'x, y'"
    )!;
    expect(join(del, ['same', 'add'])).toBe("SELECT a FROM t WHERE name = 'x, y'");
    expect(countDiffChanges(del)).toBe(1);

    const lit = diffSql("WHERE a = 'foo'", "WHERE a = 'bar'")!;
    expect(lit.filter((op) => op.type === 'del').map((op) => op.text)).toEqual(["'foo'"]);
    expect(lit.filter((op) => op.type === 'add').map((op) => op.text)).toEqual(["'bar'"]);
  });

  it('完全相同 / 完全不同', () => {
    expect(diffSql('SELECT 1', 'SELECT 1')!.every((op) => op.type === 'same')).toBe(true);
    const rew = diffSql('SELECT a FROM t', 'DELETE FROM t')!;
    expect(join(rew, ['same', 'del'])).toBe('SELECT a FROM t');
    expect(join(rew, ['same', 'add'])).toBe('DELETE FROM t');
  });

  it('语句太大时放弃逐处对比，返回 null', () => {
    const big = `${Array.from({ length: 2000 }, (_, i) => `c${i}`).join(', ')} FROM t`;
    expect(diffSql(`SELECT ${big}`, `SELECT ${big}, extra FROM t`)).toBeNull();
    expect(diffSql('', '')).toEqual([]);
  });
});

describe('diffSqlLines 按修正后的文本切行', () => {
  const text = (segs: SqlDiffOp[]) =>
    segs
      .filter((s) => s.type !== 'del')
      .map((s) => s.text)
      .join('');

  it('单行语句：删除和新增留在同一行', () => {
    const lines = diffSqlLines(diffSql('SELECT emial FROM users', 'SELECT email FROM users')!);
    expect(lines).toHaveLength(1);
    expect(lines[0].lineNo).toBe(1);
    expect(text(lines[0].segs)).toBe('SELECT email FROM users');
    expect(lines[0].segs.find((s) => s.type === 'del')?.text).toBe('emial');
    expect(lines[0].segs.find((s) => s.type === 'add')?.text).toBe('email');
  });

  it('多行语句：各行带上修正后文本的行号，没改的行照常', () => {
    const lines = diffSqlLines(
      diffSql('SELECT a\nFROM t1\nWHERE x = 1', 'SELECT a\nFROM t2\nWHERE x = 1')!
    );
    expect(lines.map((l) => l.lineNo)).toEqual([1, 2, 3]);
    expect(lines.map((l) => text(l.segs))).toEqual(['SELECT a', 'FROM t2', 'WHERE x = 1']);
    expect(
      lines[1].segs.filter((s) => s.type !== 'same').map((s) => `${s.type}:${s.text}`)
    ).toEqual(['del:t1', 'add:t2']);
  });

  it('新增一行 / 删除一行', () => {
    const added = diffSqlLines(diffSql('SELECT a\nFROM t', 'SELECT a\nWHERE x = 1\nFROM t')!);
    expect(added.map((l) => l.lineNo)).toEqual([1, 2, 3]);
    expect(added.map((l) => text(l.segs))).toEqual(['SELECT a', 'WHERE x = 1', 'FROM t']);

    const removed = diffSqlLines(diffSql('SELECT a\nWHERE x = 1\nFROM t', 'SELECT a\nFROM t')!);
    // 只被删掉的那一行在修正后的文本里没有行号
    expect(removed.map((l) => l.lineNo)).toEqual([1, undefined, 2]);
    expect(removed.map((l) => text(l.segs))).toEqual(['SELECT a', '', 'FROM t']);
  });
});

describe('extractLastSqlBlock / stripLastSqlBlock', () => {
  it('取最后一个 SQL 代码块；流式输出中围栏还没到时取到末尾', () => {
    const md = '## 原因\n列名写错了。\n\n## 修正后的 SQL\n```sql\nSELECT email FROM users\n```\n';
    expect(extractLastSqlBlock(md)).toBe('SELECT email FROM users');
    expect(extractLastSqlBlock('## 原因\n说明\n```sql\nSEL')).toBe('SEL');
    expect(extractLastSqlBlock('```sql\nSELECT 1\n```\n说明\n```SQL\nSELECT 2;\n```')).toBe(
      'SELECT 2;'
    );
  });

  it('没有代码块、代码块还是空的、别的语言的代码块都不算', () => {
    expect(extractLastSqlBlock('## 原因\n需要先建表。')).toBeNull();
    expect(extractLastSqlBlock('```sql\n')).toBeNull();
    expect(extractLastSqlBlock('```json\n{"a":1}\n```')).toBeNull();
    expect(extractLastSqlBlock('```\nSELECT 1\n```')).toBe('SELECT 1');
  });

  it('stripLastSqlBlock 去掉最后一个代码块（含围栏），保留说明', () => {
    expect(stripLastSqlBlock('## 原因\n写错了\n\n```sql\nSELECT 1\n```')).toBe('## 原因\n写错了');
    // 代码块是它上面那个小标题下唯一的内容时，小标题一起去掉；标题下还有别的正文时保留
    expect(stripLastSqlBlock('## 原因\n写错了\n\n## 修正后的 SQL\n```sql\nSELECT 1\n```')).toBe(
      '## 原因\n写错了'
    );
    expect(stripLastSqlBlock('## 修正后的 SQL\n说明一句\n\n```sql\nSELECT 1\n```')).toBe(
      '## 修正后的 SQL\n说明一句'
    );
    // 结束围栏不会被当成另一个代码块的开始
    expect(stripLastSqlBlock('说明\n```sql\nSELECT 1\n```')).toBe('说明');
    expect(stripLastSqlBlock('```sql\nSELECT 1')).toBe('');
    expect(stripLastSqlBlock('没有代码块')).toBe('没有代码块');
  });
});

describe('applySqlInject', () => {
  it('replace / append / replace-sql', () => {
    expect(applySqlInject('old', { mode: 'replace', sql: 'new' })).toEqual({
      text: 'new',
      outcome: 'replaced-all',
    });
    expect(applySqlInject('a;', { mode: 'append', sql: 'b' })).toEqual({
      text: 'a;\nb',
      outcome: 'appended',
    });
    expect(applySqlInject('', { mode: 'append', sql: 'b' })).toEqual({
      text: 'b',
      outcome: 'appended',
    });
    const hit = applySqlInject('SELECT a;\nSELECT b;', {
      mode: 'replace-sql',
      sql: 'SELECT c',
      targetSql: 'SELECT b',
    });
    expect(hit).toEqual({ text: 'SELECT a;\nSELECT c;', outcome: 'replaced-statement' });
  });

  // 执行之后编辑器内容又改过：找不到原语句时退回追加，整段替换会连带删掉别的语句
  it('replace-sql 找不到原语句时退回追加', () => {
    expect(
      applySqlInject('SELECT a;', { mode: 'replace-sql', sql: 'SELECT c', targetSql: 'SELECT b' })
    ).toEqual({ text: 'SELECT a;\nSELECT c', outcome: 'appended' });
    expect(applySqlInject('SELECT a;', { mode: 'replace-sql', sql: 'SELECT c' })).toEqual({
      text: 'SELECT a;\nSELECT c',
      outcome: 'appended',
    });
  });
});

describe('leadingKeyword', () => {
  it('跳过注释取主关键字；WITH 取后面的主语句', () => {
    expect(leadingKeyword('select 1')).toBe('SELECT');
    expect(leadingKeyword('-- 注释\n/* 块 */ UPDATE t SET a = 1')).toBe('UPDATE');
    expect(leadingKeyword('WITH x AS (SELECT 1) SELECT * FROM x')).toBe('SELECT');
    expect(leadingKeyword('')).toBe('');
  });
});

describe('replaceSqlOccurrence', () => {
  it('只换掉目标语句那一处，其余内容和缩进不动', () => {
    const r = replaceSqlOccurrence('SELECT a;\nSELECT b;\n', 'SELECT b', '  SELECT c  ');
    expect(r).toEqual({ text: 'SELECT a;\nSELECT c;\n', replaced: true });
    expect(replaceSqlOccurrence('    SELECT b', 'SELECT b', 'SELECT c').text).toBe('    SELECT c');
    // 目标自己带的首尾空白不算
    expect(replaceSqlOccurrence('SELECT b', '  SELECT b\n', 'SELECT c').text).toBe('SELECT c');
  });

  it('找不到目标、或目标为空时原样返回', () => {
    expect(replaceSqlOccurrence('SELECT a', 'SELECT b', 'SELECT c')).toEqual({
      text: 'SELECT a',
      replaced: false,
    });
    expect(replaceSqlOccurrence('SELECT a', '   ', 'SELECT c').replaced).toBe(false);
  });

  it('目标出现多次时换第一处', () => {
    const r = replaceSqlOccurrence('SELECT 1;\nSELECT 1;', 'SELECT 1', 'SELECT 2');
    expect(r.text).toBe('SELECT 2;\nSELECT 1;');
  });
});
