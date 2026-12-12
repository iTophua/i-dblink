import type { ReleaseNoteItem } from '../api';

export function normalizeVersion(v: string): string {
  const s = (v || '').trim();
  if (s.startsWith('v') || s.startsWith('V')) {
    return s.slice(1);
  }
  return s;
}

interface ParsedSemver {
  nums: [number, number, number];
  pre: string;
}

function parseIntPrefix(s: string): number {
  const match = /^\d+/.exec(s);
  return match ? Number.parseInt(match[0], 10) : 0;
}

function parseSemver(v: string): ParsedSemver {
  let s = normalizeVersion(v);
  const plusIdx = s.indexOf('+');
  if (plusIdx >= 0) s = s.slice(0, plusIdx);
  let pre = '';
  const dashIdx = s.indexOf('-');
  if (dashIdx >= 0) {
    pre = s.slice(dashIdx + 1);
    s = s.slice(0, dashIdx);
  }
  const parts = s.split('.');
  return {
    nums: [
      parseIntPrefix(parts[0] || ''),
      parseIntPrefix(parts[1] || ''),
      parseIntPrefix(parts[2] || ''),
    ],
    pre,
  };
}

function comparePreRelease(a: string, b: string): number {
  const ap = a.split('.');
  const bp = b.split('.');
  const n = Math.min(ap.length, bp.length);
  for (let i = 0; i < n; i += 1) {
    if (ap[i] === bp[i]) continue;
    const aNum = /^\d+$/.test(ap[i]);
    const bNum = /^\d+$/.test(bp[i]);
    if (aNum && bNum) {
      return Number(ap[i]) > Number(bp[i]) ? 1 : -1;
    }
    if (aNum) return -1;
    if (bNum) return 1;
    return ap[i] > bp[i] ? 1 : -1;
  }
  if (ap.length !== bp.length) {
    return ap.length > bp.length ? 1 : -1;
  }
  return 0;
}

/** 比较两个语义化版本号，返回 1 / 0 / -1（与后端 compareVersions 保持一致） */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa.nums[i] > pb.nums[i]) return 1;
    if (pa.nums[i] < pb.nums[i]) return -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return comparePreRelease(pa.pre, pb.pre);
}

/**
 * 筛选关于页默认展示的版本更新记录：
 * - 若存在高于当前 App 版本的新版本：展示「最新版本 → 当前 App 版本」之间的版本（并默认展开待升级的新版本）；
 * - 若当前已是最新版：仅默认展示最新 1 个版本（并默认展开）；
 * - 展开「查看更多」后展示全部已加载版本。
 */
export function selectVisibleReleases(
  releases: ReleaseNoteItem[],
  currentVersion: string,
  showAll: boolean
): {
  visible: ReleaseNoteItem[];
  hiddenCount: number;
  defaultExpandedTags: Record<string, boolean>;
} {
  if (releases.length === 0) {
    return { visible: [], hiddenCount: 0, defaultExpandedTags: {} };
  }

  const newerIndices: number[] = [];
  let currentExactIdx = -1;
  for (let i = 0; i < releases.length; i += 1) {
    const cmp = compareSemver(releases[i].tag_name, currentVersion);
    if (cmp > 0) {
      newerIndices.push(i);
    } else if (cmp === 0 && currentExactIdx === -1) {
      currentExactIdx = i;
    }
  }

  const defaultExpandedTags: Record<string, boolean> = {};
  if (newerIndices.length > 0) {
    for (const idx of newerIndices) {
      defaultExpandedTags[releases[idx].tag_name] = true;
    }
  } else {
    defaultExpandedTags[releases[0].tag_name] = true;
  }

  if (showAll) {
    return { visible: releases, hiddenCount: 0, defaultExpandedTags };
  }

  let endExclusive = 1;
  if (newerIndices.length > 0) {
    const lastNewer = newerIndices[newerIndices.length - 1];
    endExclusive = currentExactIdx > lastNewer ? currentExactIdx + 1 : lastNewer + 1;
  }

  const visible = releases.slice(0, endExclusive);
  return {
    visible,
    hiddenCount: Math.max(0, releases.length - visible.length),
    defaultExpandedTags,
  };
}

/** 判断 Release 正文是否包含实际说明内容（排除仅剩 GitHub 自动生成的裸 Full Changelog 链接） */
export function hasMeaningfulReleaseBody(body: string): boolean {
  const lines = (body || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  const meaningful = lines.filter(
    (line) => !/^\*{0,2}Full Changelog\*{0,2}\s*:\s*https?:\/\/\S+$/i.test(line)
  );
  return meaningful.length > 0;
}
