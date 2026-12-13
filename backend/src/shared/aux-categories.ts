/**
 * 辅助核算类别定义（对齐金蝶精斗云「设置 → 辅助核算」）。
 *
 * - 系统预置类别：客户 / 供应商 / 职员 / 部门 / 项目 / 存货 / 银行账户，
 *   每类有固定的扩展字段（联系人、税号、规格型号……），不能删除。
 * - 自定义类别：用户新建，可定义最多 8 个文本扩展字段。
 *
 * 类别以 code 关联：auxiliary_item.aux_type、account.aux_flags、voucher_entry_aux.aux_type。
 */

export interface AuxFieldDef {
  key: string;
  label: string;
  /** text：文本；aux:<code>：引用另一类别的辅助项（如职员所属部门） */
  type?: 'text' | `aux:${string}`;
}

export interface SystemAuxCategory {
  code: string;
  name: string;
  sortOrder: number;
  fields: AuxFieldDef[];
}

export const SYSTEM_AUX_CATEGORIES: SystemAuxCategory[] = [
  {
    code: 'customer',
    name: '客户',
    sortOrder: 1,
    fields: [
      { key: 'contact', label: '联系人' },
      { key: 'phone', label: '手机' },
      { key: 'taxNo', label: '纳税人识别号' },
      { key: 'address', label: '地址' },
    ],
  },
  {
    code: 'supplier',
    name: '供应商',
    sortOrder: 2,
    fields: [
      { key: 'contact', label: '联系人' },
      { key: 'phone', label: '手机' },
      { key: 'taxNo', label: '纳税人识别号' },
      { key: 'address', label: '地址' },
    ],
  },
  {
    code: 'employee',
    name: '职员',
    sortOrder: 3,
    fields: [
      { key: 'department', label: '所属部门', type: 'aux:department' },
      { key: 'position', label: '职务' },
      { key: 'phone', label: '手机' },
      { key: 'idNo', label: '身份证号' },
    ],
  },
  {
    code: 'department',
    name: '部门',
    sortOrder: 4,
    fields: [
      { key: 'manager', label: '负责人' },
      { key: 'phone', label: '电话' },
    ],
  },
  {
    code: 'project',
    name: '项目',
    sortOrder: 5,
    fields: [
      { key: 'manager', label: '负责人' },
      { key: 'phone', label: '电话' },
    ],
  },
  {
    code: 'inventory',
    name: '存货',
    sortOrder: 6,
    fields: [
      { key: 'spec', label: '规格型号' },
      { key: 'unit', label: '计量单位' },
      { key: 'category', label: '存货类别' },
    ],
  },
  {
    code: 'bank',
    name: '银行账户',
    sortOrder: 7,
    fields: [
      { key: 'accountNo', label: '银行账号' },
      { key: 'bankName', label: '开户行' },
    ],
  },
];

export const SYSTEM_AUX_CODES = SYSTEM_AUX_CATEGORIES.map((c) => c.code);

/** 自定义类别最多可定义的扩展字段数 */
export const MAX_CUSTOM_FIELDS = 8;

/** 现金科目标记（不是辅助核算类别，存放在 aux_flags 里） */
export const CASHFLOW_FLAG = 'cashflow';

/** 科目的余额型辅助类别（剔除现金科目标记），保持类别排序稳定 */
export function balanceAuxTypesOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => String(x)).filter((x) => x !== CASHFLOW_FLAG);
}

/** 辅助组合键：按类别编码排序后的 "type:itemId|type:itemId" */
export function auxKeyOf(auxs: { auxType: string; auxItemId: number }[]): string {
  return [...auxs]
    .sort((a, b) => (a.auxType < b.auxType ? -1 : a.auxType > b.auxType ? 1 : 0))
    .map((a) => `${a.auxType}:${a.auxItemId}`)
    .join('|');
}

/**
 * 编码自动递增：取最后一个「前缀 + 数字」编码，数字部分 +1 并保持位数；
 * 没有可参照的编码时返回 fallback（默认 001）。
 */
export function nextSequentialCode(codes: string[], fallback = '001'): string {
  let best: { prefix: string; num: number; width: number } | null = null;
  for (const c of codes) {
    const m = /^(.*?)(\d+)$/.exec(c);
    if (!m) continue;
    const num = Number(m[2]);
    if (!best || num > best.num || (num === best.num && m[1] > best.prefix)) {
      best = { prefix: m[1], num, width: m[2].length };
    }
  }
  if (!best) return fallback;
  const next = String(best.num + 1).padStart(best.width, '0');
  return `${best.prefix}${next}`;
}
