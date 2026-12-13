/**
 * 科目编码规则（金蝶默认 4-2-2-2）：各级编码长度，一级 4 位，以下每级 2 位。
 * 下级科目编码 = 上级编码 + 本级长度的数字段。
 */

export const DEFAULT_CODE_RULE = '4-2-2-2';

export function parseCodeRule(rule: string | null | undefined): number[] {
  const segs = String(rule || DEFAULT_CODE_RULE)
    .split('-')
    .map((s) => Number(s.trim()));
  if (segs.length === 0 || segs.some((n) => !Number.isInteger(n) || n < 1 || n > 9)) {
    return parseCodeRule(DEFAULT_CODE_RULE);
  }
  return segs;
}

/** 校验规则字符串：1~9 位一段，最多 10 级，一级至少 3 位 */
export function validateCodeRule(rule: string): string | null {
  const parts = rule.split('-').map((s) => s.trim());
  if (parts.length < 1 || parts.length > 10) return '编码规则最多 10 级';
  for (const p of parts) {
    if (!/^[1-9]$/.test(p)) return '每级编码长度应为 1~9 的数字，用「-」分隔，如 4-2-2-2';
  }
  if (Number(parts[0]) < 3) return '一级科目编码长度至少 3 位';
  return null;
}

/** 某一级（1 起）的累计编码长度 */
export function codeLengthAt(rule: number[], level: number): number {
  return rule.slice(0, level).reduce((s, n) => s + n, 0);
}

/** 根据编码长度推断级次；不符合规则时返回 null */
export function levelOfCode(rule: number[], code: string): number | null {
  let total = 0;
  for (let i = 0; i < rule.length; i += 1) {
    total += rule[i];
    if (code.length === total) return i + 1;
    if (code.length < total) return null;
  }
  return null;
}

/** 已有下级编码 → 下一个建议编码（本级段数字 +1，从 01 开始） */
export function nextChildCode(
  rule: number[],
  parentCode: string,
  parentLevel: number,
  siblingCodes: string[],
): string | null {
  if (parentLevel >= rule.length) return null;
  const segLen = rule[parentLevel];
  let max = 0;
  for (const c of siblingCodes) {
    if (!c.startsWith(parentCode) || c.length !== parentCode.length + segLen) continue;
    const n = Number(c.slice(parentCode.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  const next = max + 1;
  if (String(next).length > segLen) return null;
  return parentCode + String(next).padStart(segLen, '0');
}
