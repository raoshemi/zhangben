import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Input,
  InputNumber,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  CheckCircleFilled,
  CopyOutlined,
  DeleteOutlined,
  PlusOutlined,
  ReloadOutlined,
  WarningFilled,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import api from '../api/client';
import AccountSelect from '../components/AccountSelect';
import AmountInput from '../components/AmountInput';
import { useAccounts, type Account } from '../hooks/useAccounts';
import { useAuxCategories } from '../hooks/useAuxCategories';
import { useBooks } from '../hooks/useBooks';
import {
  VOUCHER_TYPES,
  centsToMoney,
  errorMessage,
  toArray,
  toCents,
} from '../lib/format';

const { Text } = Typography;

interface CashFlowItem {
  id: number;
  code: string;
  name: string;
}

interface AuxItem {
  id: number;
  auxType: string;
  code: string;
  name: string;
  isActive?: boolean;
}

interface Currency {
  id: number;
  code: string;
  name: string;
  rate: string;
  isBase?: boolean;
  isActive?: boolean;
}

type Direction = 'debit' | 'credit';

export interface EntryRow {
  key: string;
  summary: string;
  accountId?: number;
  direction: Direction;
  /** 用户手动改过方向后，选科目不再自动覆盖 */
  directionTouched: boolean;
  amount: string;
  cashflowItemId?: number;
  /** 辅助核算组合：类别编码 → 辅助项 id（金蝶规则：科目启用的每个类别必须且只能选一个） */
  aux: Record<string, number>;
  /** 数量核算 */
  quantity: string;
  unitPrice: string;
  /** 外币核算（币别固定取科目币别） */
  exchangeRate: string;
  originalAmount: string;
}

type RowField = 'summary' | 'account' | 'amount' | 'cashflow' | 'aux' | 'foreign';
type RowErrors = Record<string, Partial<Record<RowField, string>>>;

let rowSeq = 0;
function nextKey() {
  rowSeq += 1;
  return `row-${Date.now()}-${rowSeq}`;
}
function newRow(): EntryRow {
  return {
    key: nextKey(),
    summary: '',
    direction: 'debit',
    directionTouched: false,
    amount: '',
    aux: {},
    quantity: '',
    unitPrice: '',
    exchangeRate: '',
    originalAmount: '',
  };
}

/** 科目的余额维度辅助类别（'cashflow' 是现金科目标记，不是辅助核算） */
export function balanceAuxTypes(account?: Account): string[] {
  return (account?.auxFlags ?? []).filter((f) => f !== 'cashflow');
}

/**
 * GET /vouchers/:id 的分录 → 录入行（供复制/修改凭证时回填）。
 * auxs:[{auxType, auxiliaryItemId}] 转成 { [auxType]: itemId }。
 */
export function entryToRow(entry: {
  summary?: string;
  accountId?: number;
  direction?: string;
  amount?: string | number;
  cashflowItemId?: number | null;
  auxs?: { auxType: string; auxiliaryItemId: number }[];
  quantity?: string | number | null;
  unitPrice?: string | number | null;
  exchangeRate?: string | number | null;
  originalAmount?: string | number | null;
}): EntryRow {
  const aux: Record<string, number> = {};
  for (const a of entry.auxs ?? []) aux[a.auxType] = Number(a.auxiliaryItemId);
  const str = (v: unknown) => (v == null ? '' : String(v));
  return {
    key: nextKey(),
    summary: entry.summary ?? '',
    accountId: entry.accountId,
    direction: entry.direction === 'credit' ? 'credit' : 'debit',
    directionTouched: true,
    amount: str(entry.amount),
    cashflowItemId: entry.cashflowItemId ?? undefined,
    aux,
    quantity: str(entry.quantity),
    unitPrice: str(entry.unitPrice),
    exchangeRate: str(entry.exchangeRate),
    originalAmount: str(entry.originalAmount),
  };
}

/** 只保留数字与一个小数点，最多 digits 位小数 */
function sanitizeDecimal(raw: string, digits: number): string {
  let s = String(raw ?? '').replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot >= 0) {
    s = `${s.slice(0, dot)}.${s.slice(dot + 1).replace(/\./g, '').slice(0, digits)}`;
  }
  return s;
}

/** 提交前清理："12." → "12"，".5" → "0.5"；空/非法返回 '' */
function cleanDecimal(raw: string): string {
  let s = String(raw ?? '').trim();
  if (!s || s === '.') return '';
  if (s.endsWith('.')) s = s.slice(0, -1);
  if (s.startsWith('.')) s = `0${s}`;
  return /^\d+(\.\d+)?$/.test(s) ? s : '';
}

function isPositiveDecimal(raw: string): boolean {
  const s = cleanDecimal(raw);
  return !!s && Number(s) > 0;
}

/** 两个十进制字符串精确相乘并四舍五入到 2 位小数（BigInt，避免浮点误差） */
export function mulMoney(a: string, b: string): string | null {
  const parse = (raw: string) => {
    const s = cleanDecimal(raw);
    if (!s) return null;
    const [i, f = ''] = s.split('.');
    return { n: BigInt(`${i}${f}`), scale: f.length };
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  const prod = x.n * y.n;
  const scale = x.scale + y.scale;
  const ten = BigInt(10);
  let cents: bigint;
  if (scale <= 2) {
    cents = prod * ten ** BigInt(2 - scale);
  } else {
    const div = ten ** BigInt(scale - 2);
    cents = (prod + div / BigInt(2)) / div;
  }
  const digits = cents.toString().padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export default function VoucherEdit({
  bookId = 1,
  onSaved,
  onDirtyChange,
}: {
  bookId?: number;
  onSaved?: () => void;
  /** 供外层（如抽屉）判断是否需要"未保存离开"确认 */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [voucherType, setVoucherType] = useState<string>('记');
  const [date, setDate] = useState<Dayjs | null>(dayjs());
  const [attachmentCount, setAttachmentCount] = useState(0);
  const [rows, setRows] = useState<EntryRow[]>(() => [newRow(), newRow()]);
  const [cashFlowItems, setCashFlowItems] = useState<CashFlowItem[]>([]);
  const [auxItems, setAuxItems] = useState<AuxItem[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaTick, setMetaTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [rowErrors, setRowErrors] = useState<RowErrors>({});
  const [errorSummary, setErrorSummary] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | undefined>();

  const { books } = useBooks();
  const book = useMemo(() => books.find((b) => b.id === bookId), [books, bookId]);

  const {
    leafAccounts,
    byId: accountById,
    loading: accountsLoading,
    error: accountsError,
    reload: reloadAccounts,
  } = useAccounts(bookId);
  const { labelOf } = useAuxCategories(bookId);

  /** 辅助核算项按类别分组（下拉只列启用中的项，已选中的停用项保留显示） */
  const auxItemsByType = useMemo(() => {
    const m = new Map<string, AuxItem[]>();
    for (const a of auxItems) {
      const list = m.get(a.auxType) ?? [];
      list.push(a);
      m.set(a.auxType, list);
    }
    return m;
  }, [auxItems]);
  const currencyRateOf = useCallback(
    (code?: string | null) =>
      code ? currencies.find((c) => c.code === code)?.rate ?? '' : '',
    [currencies],
  );

  /** 现金流量项目 / 辅助核算项：与账套绑定，缺失时给出可重试提示而不是静默空下拉 */
  useEffect(() => {
    let cancelled = false;
    setMetaLoading(true);
    setMetaError(null);
    Promise.allSettled([
      api.get('/cashflow', { params: { bookId } }),
      api.get('/auxiliary', { params: { bookId } }),
      api.get('/currencies', { params: { bookId } }),
    ]).then(([cf, aux, cur]) => {
      if (cancelled) return;
      const failed: string[] = [];
      if (cf.status === 'fulfilled') {
        setCashFlowItems(toArray(cf.value.data) as CashFlowItem[]);
      } else {
        setCashFlowItems([]);
        failed.push('现金流量项目');
      }
      if (aux.status === 'fulfilled') {
        setAuxItems(toArray(aux.value.data) as AuxItem[]);
      } else {
        setAuxItems([]);
        failed.push('辅助核算项');
      }
      if (cur.status === 'fulfilled') {
        setCurrencies(
          (toArray(cur.value.data) as Currency[]).map((c) => ({
            ...c,
            rate: c.rate != null ? String(c.rate) : '',
          })),
        );
      } else {
        setCurrencies([]);
        failed.push('币别汇率');
      }
      setMetaError(
        failed.length ? `${failed.join('、')}加载失败，相关字段暂不可选` : null,
      );
      setMetaLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [bookId, metaTick]);

  const accountOf = useCallback(
    (row: EntryRow): Account | undefined =>
      row.accountId != null ? accountById.get(row.accountId) : undefined,
    [accountById],
  );

  // 抽屉/弹窗用它决定「有内容未保存，确认关闭？」避免误关丢单
  const dirty =
    attachmentCount > 0 ||
    rows.some(
      (r) =>
        !!r.summary.trim() ||
        r.accountId != null ||
        toCents(r.amount) > 0 ||
        r.cashflowItemId != null ||
        Object.keys(r.aux).length > 0 ||
        !!r.quantity ||
        !!r.originalAmount,
    );
  const dirtyCbRef = useRef(onDirtyChange);
  useEffect(() => {
    dirtyCbRef.current = onDirtyChange;
  });
  useEffect(() => {
    dirtyCbRef.current?.(dirty);
  }, [dirty]);

  const totals = useMemo(() => {
    let debit = 0;
    let credit = 0;
    for (const r of rows) {
      const cents = toCents(r.amount);
      if (r.direction === 'debit') debit += cents;
      else credit += cents;
    }
    return { debit, credit, diff: debit - credit, balanced: debit === credit };
  }, [rows]);

  const updateRow = (key: string, patch: Partial<EntryRow>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  /**
   * 数量×单价、原币×汇率 自动算本位币金额（两位小数），金额仍可手工改。
   * 外币优先：同时启用数量与外币时，单价视为原币单价，数量×单价 → 原币。
   */
  const updateCalc = (
    key: string,
    patch: Partial<Pick<EntryRow, 'quantity' | 'unitPrice' | 'exchangeRate' | 'originalAmount'>>,
  ) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        const next: EntryRow = { ...r, ...patch };
        const account = r.accountId != null ? accountById.get(r.accountId) : undefined;
        const qtyChanged = 'quantity' in patch || 'unitPrice' in patch;
        if (account?.isQuantity && qtyChanged && isPositiveDecimal(next.quantity) && isPositiveDecimal(next.unitPrice)) {
          const v = mulMoney(next.quantity, next.unitPrice);
          if (v != null) {
            if (account.isForeign) next.originalAmount = v;
            else next.amount = v;
          }
        }
        if (
          account?.isForeign &&
          isPositiveDecimal(next.exchangeRate) &&
          isPositiveDecimal(next.originalAmount) &&
          (qtyChanged || 'exchangeRate' in patch || 'originalAmount' in patch)
        ) {
          const v = mulMoney(next.originalAmount, next.exchangeRate);
          if (v != null) next.amount = v;
        }
        return next;
      }),
    );
    clearFieldError(key, 'foreign');
    clearFieldError(key, 'amount');
  };

  const clearFieldError = (key: string, field: RowField) => {
    setRowErrors((prev) => {
      const rowErr = prev[key];
      if (!rowErr || !rowErr[field]) return prev;
      const nextRow = { ...rowErr };
      delete nextRow[field];
      const next = { ...prev };
      if (Object.keys(nextRow).length === 0) delete next[key];
      else next[key] = nextRow;
      return next;
    });
    setErrorSummary(null);
  };

  /**
   * 科目联动的三件事：
   * 1) 按科目余额方向自动带出借贷方向（用户手动改过则尊重用户）；
   * 2) 摘要为空时用科目名称预填，减少重复打字；
   * 3) 清空与新科目不匹配的现金流量项目 / 辅助核算项，避免后端 400。
   */
  const applyAccount = (key: string, accountId?: number) => {
    const account = accountId != null ? accountById.get(accountId) : undefined;
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        // 新科目仍启用的辅助类别保留已选项（如 1122→2203 都挂客户），其余清空
        const keepTypes = balanceAuxTypes(account);
        const aux: Record<string, number> = {};
        for (const t of keepTypes) if (r.aux[t] != null) aux[t] = r.aux[t];
        const next: EntryRow = {
          ...r,
          accountId,
          cashflowItemId: undefined,
          aux,
          quantity: account?.isQuantity ? r.quantity : '',
          unitPrice: account?.isQuantity ? r.unitPrice : '',
          exchangeRate: account?.isForeign ? currencyRateOf(account.currencyCode) : '',
          originalAmount: '',
        };
        if (account) {
          if (!r.directionTouched) {
            next.direction = account.balanceSide === 'credit' ? 'credit' : 'debit';
          }
          if (!r.summary.trim()) next.summary = account.name;
        } else {
          // 清空科目 = 放弃此前的手工方向，下次选科目重新跟随
          next.directionTouched = false;
          next.direction = 'debit';
        }
        return next;
      }),
    );
    clearFieldError(key, 'account');
    clearFieldError(key, 'aux');
    clearFieldError(key, 'foreign');
  };

  const addRow = (focus = true) => {
    const row = newRow();
    setRows((prev) => [...prev, row]);
    if (focus) setFocusKey(row.key);
  };

  const duplicateRow = (key: string) => {
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.key === key);
      if (idx < 0) return prev;
      const src = prev[idx];
      const copy: EntryRow = {
        ...src,
        key: nextKey(),
        aux: { ...src.aux },
        // 方向、科目、辅助、单价、汇率保留，金额类清空，避免复制出等额分录造成不平衡
        amount: '',
        quantity: '',
        originalAmount: '',
      };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  const removeRow = (key: string) => {
    setRows((prev) => (prev.length > 2 ? prev.filter((r) => r.key !== key) : prev));
    setRowErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setErrorSummary(null);
  };

  const reset = () => {
    setVoucherType('记');
    setDate(dayjs());
    setAttachmentCount(0);
    setRows([newRow(), newRow()]);
    setRowErrors({});
    setErrorSummary(null);
  };

  const validate = () => {
    const errors: RowErrors = {};
    const auxMessages: string[] = [];
    let count = 0;
    rows.forEach((r, idx) => {
      const account = accountOf(r);
      const flags = account?.auxFlags ?? [];
      const e: Partial<Record<RowField, string>> = {};
      if (!r.summary.trim()) e.summary = '必填';
      if (!r.accountId) e.account = '请选择明细科目';
      if (toCents(r.amount) <= 0) e.amount = '金额需大于 0';
      if (flags.includes('cashflow') && !r.cashflowItemId) {
        e.cashflow = '现金/银行科目需指定现金流量项目';
      }
      // 金蝶规则：科目启用的每个辅助类别都必须选一个
      const missing = balanceAuxTypes(account).filter((t) => r.aux[t] == null);
      if (account && missing.length) {
        const names = missing.map(labelOf).join('、');
        e.aux = `需选择：${names}`;
        auxMessages.push(
          `第 ${idx + 1} 行 科目 ${account.code} ${account.name} 需选择辅助核算：${names}`,
        );
      }
      if (account?.isForeign) {
        if (!isPositiveDecimal(r.exchangeRate) || !isPositiveDecimal(r.originalAmount)) {
          e.foreign = '外币科目需填写汇率与原币';
        }
      }
      if (Object.keys(e).length) {
        errors[r.key] = e;
        count += Object.keys(e).length;
      }
    });
    return { errors, count, auxMessages };
  };

  const buildEntries = () =>
    rows.map((r) => {
      const account = accountOf(r);
      const flags = account?.auxFlags ?? [];
      const auxTypes = balanceAuxTypes(account);
      const quantity = account?.isQuantity ? cleanDecimal(r.quantity) : '';
      const unitPrice = account?.isQuantity ? cleanDecimal(r.unitPrice) : '';
      return {
        summary: r.summary.trim(),
        accountId: r.accountId!,
        direction: r.direction,
        amount: toCents(r.amount) > 0 ? centsToMoney(toCents(r.amount)) : r.amount,
        // 科目未启用对应辅助核算时不下发，避免后端「科目未启用 xx 辅助核算」报错
        cashflowItemId: flags.includes('cashflow') ? r.cashflowItemId : undefined,
        auxs: auxTypes
          .filter((t) => r.aux[t] != null)
          .map((t) => ({ auxType: t, auxiliaryItemId: r.aux[t] })),
        // 数量 / 外币字段只对启用了对应核算的科目下发
        ...(quantity ? { quantity } : {}),
        ...(unitPrice ? { unitPrice } : {}),
        ...(account?.isForeign
          ? {
              currencyCode: account.currencyCode ?? '',
              exchangeRate: cleanDecimal(r.exchangeRate),
              originalAmount: cleanDecimal(r.originalAmount),
            }
          : {}),
      };
    });

  const focusFirstError = (errors: RowErrors) => {
    const firstKey = rows.find((r) => errors[r.key])?.key;
    if (!firstKey) return;
    window.setTimeout(() => {
      const el = document.querySelector(`tr[data-row-key="${firstKey}"]`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 0);
  };

  const handleSave = async (keepOpen = false) => {
    if (!date) {
      message.error('请选择凭证日期');
      return;
    }
    if (!totals.balanced) {
      setErrorSummary(
        `借贷不平衡：借方合计 ${centsToMoney(totals.debit)} 元，贷方合计 ${centsToMoney(
          totals.credit,
        )} 元，差额 ${centsToMoney(Math.abs(totals.diff))} 元`,
      );
      message.error(`借贷不平衡，差额 ${centsToMoney(Math.abs(totals.diff))} 元`);
      return;
    }
    if (totals.debit === 0) {
      setErrorSummary('借贷合计不能为 0，请填写分录金额');
      message.error('借贷合计不能为 0');
      return;
    }
    const { errors, count, auxMessages } = validate();
    if (count > 0) {
      setRowErrors(errors);
      const rest = count - auxMessages.length;
      setErrorSummary(
        auxMessages.length
          ? `${auxMessages.join('；')}${rest > 0 ? `；另有 ${rest} 处分录信息需要修正` : ''}`
          : `还有 ${count} 处分录信息需要修正，已在表格中标红`,
      );
      focusFirstError(errors);
      message.error(auxMessages[0] ?? `还有 ${count} 处分录信息需要修正`);
      return;
    }

    const period = date.format('YYYY-MM');
    const payload = {
      bookId,
      period,
      date: date.format('YYYY-MM-DD'),
      voucherType,
      attachmentCount,
      entries: buildEntries(),
    };

    setSaving(true);
    setErrorSummary(null);
    try {
      await api.post('/vouchers', payload);
      message.success(keepOpen ? '已保存，继续录入下一张' : '凭证已保存');
      if (keepOpen) {
        const nextRows = [newRow(), newRow()];
        setRows(nextRows);
        setRowErrors({});
        setFocusKey(nextRows[0].key);
      } else {
        reset();
        onSaved?.();
      }
    } catch (e) {
      const msg = errorMessage(e, '保存失败');
      setErrorSummary(msg);
      message.error(msg);
    } finally {
      setSaving(false);
    }
  };

  // Ctrl/⌘ + S 保存：会计录入时最常按的快捷键
  const saveRef = useRef(handleSave);
  useEffect(() => {
    saveRef.current = handleSave;
  });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveRef.current(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const outOfBookRange =
    !!book &&
    !!date &&
    ((book.startDate && date.isBefore(dayjs(book.startDate), 'day')) ||
      (book.endDate && date.isAfter(dayjs(book.endDate), 'day')));

  const columns: TableColumnsType<EntryRow> = [
    {
      title: '#',
      key: 'seq',
      width: 48,
      align: 'center',
      render: (_, __, index) => (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {index + 1}
        </Text>
      ),
    },
    {
      title: '摘要',
      dataIndex: 'summary',
      width: 230,
      render: (_, r) => (
        <div>
          <Input
            value={r.summary}
            placeholder="摘要"
            maxLength={200}
            autoFocus={focusKey === r.key}
            status={rowErrors[r.key]?.summary ? 'error' : undefined}
            onChange={(e) => {
              updateRow(r.key, { summary: e.target.value });
              clearFieldError(r.key, 'summary');
            }}
            onPressEnter={() => {
              if (rows[rows.length - 1].key === r.key) addRow();
            }}
          />
          {rowErrors[r.key]?.summary && (
            <Text type="danger" style={{ fontSize: 12 }}>
              {rowErrors[r.key]?.summary}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: '科目',
      dataIndex: 'accountId',
      width: 300,
      render: (_, r) => {
        const acc = accountOf(r);
        const rowErr = rowErrors[r.key];
        const small = { fontSize: 12, color: 'rgba(0,0,0,.45)' };
        return (
          <div>
            <AccountSelect
              accounts={leafAccounts}
              value={r.accountId}
              loading={accountsLoading}
              hideInactive
              status={rowErr?.account ? 'error' : ''}
              onChange={(id) => applyAccount(r.key, id)}
              onEnter={() => {
                if (rows[rows.length - 1].key === r.key) addRow();
              }}
            />
            {rowErr?.account && (
              <Text type="danger" style={{ fontSize: 12 }}>
                {rowErr.account}
              </Text>
            )}
            {acc?.isQuantity && (
              <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                <Input
                  size="small"
                  aria-label="数量"
                  placeholder="数量"
                  prefix={<span style={small}>数量</span>}
                  suffix={acc.unit ? <span style={small}>{acc.unit}</span> : undefined}
                  value={r.quantity}
                  inputMode="decimal"
                  onChange={(e) =>
                    updateCalc(r.key, { quantity: sanitizeDecimal(e.target.value, 4) })
                  }
                />
                <Input
                  size="small"
                  aria-label="单价"
                  placeholder="单价"
                  prefix={<span style={small}>单价</span>}
                  value={r.unitPrice}
                  inputMode="decimal"
                  onChange={(e) =>
                    updateCalc(r.key, { unitPrice: sanitizeDecimal(e.target.value, 6) })
                  }
                />
              </div>
            )}
            {acc?.isForeign && (
              <div style={{ display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' }}>
                <Tooltip title="币别取自科目设置">
                  <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                    {acc.currencyCode ?? '—'}
                  </Tag>
                </Tooltip>
                <Input
                  size="small"
                  aria-label="汇率"
                  placeholder="汇率"
                  prefix={<span style={small}>汇率</span>}
                  status={rowErr?.foreign && !isPositiveDecimal(r.exchangeRate) ? 'error' : undefined}
                  value={r.exchangeRate}
                  inputMode="decimal"
                  onChange={(e) =>
                    updateCalc(r.key, { exchangeRate: sanitizeDecimal(e.target.value, 6) })
                  }
                />
                <Input
                  size="small"
                  aria-label="原币"
                  placeholder="原币"
                  prefix={<span style={small}>原币</span>}
                  status={rowErr?.foreign && !isPositiveDecimal(r.originalAmount) ? 'error' : undefined}
                  value={r.originalAmount}
                  inputMode="decimal"
                  onChange={(e) =>
                    updateCalc(r.key, { originalAmount: sanitizeDecimal(e.target.value, 2) })
                  }
                />
              </div>
            )}
            {rowErr?.foreign && (
              <Text type="danger" style={{ fontSize: 12 }}>
                {rowErr.foreign}
              </Text>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <Tooltip title="默认按科目余额方向自动带出，可手动调整">
          <span>方向</span>
        </Tooltip>
      ),
      dataIndex: 'direction',
      width: 110,
      render: (_, r) => {
        const acc =
          r.accountId != null ? accountById.get(r.accountId) : undefined;
        const natural = acc?.balanceSide;
        const opposite = natural != null && r.direction !== natural;
        return (
          <div
            className="voucher-dir"
            style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
          >
            <Segmented
              size="small"
              block
              value={r.direction}
              options={[
                { label: '借', value: 'debit' },
                { label: '贷', value: 'credit' },
              ]}
              onChange={(v) =>
                updateRow(r.key, {
                  direction: v as Direction,
                  directionTouched: true,
                })
              }
            />
            {natural && (
              <span
                style={{
                  fontSize: 11,
                  lineHeight: 1,
                  color: opposite ? '#d46b08' : 'rgba(0,0,0,.45)',
                }}
                title={
                  opposite
                    ? '与科目余额方向相反：仅红字冲销、备抵、汇兑损益等场景使用'
                    : '科目余额方向'
                }
              >
                科目方向：{natural === 'debit' ? '借' : '贷'}
                {opposite && ' ⚠'}
              </span>
            )}
          </div>
        );
      },
    },
    {
      title: '金额',
      dataIndex: 'amount',
      width: 150,
      align: 'right',
      render: (_, r) => (
        <div>
          <AmountInput
            value={r.amount}
            status={rowErrors[r.key]?.amount ? 'error' : ''}
            onChange={(v) => {
              updateRow(r.key, { amount: v });
              clearFieldError(r.key, 'amount');
            }}
            onPressEnter={() => {
              if (rows[rows.length - 1].key === r.key) addRow();
            }}
          />
          {rowErrors[r.key]?.amount && (
            <Text type="danger" style={{ fontSize: 12 }}>
              {rowErrors[r.key]?.amount}
            </Text>
          )}
        </div>
      ),
    },
    {
      title: (
        <Tooltip title="科目启用「现金流量」辅助核算时必填，否则留空">
          <span>
            现金流量项目 <span style={{ color: '#ff4d4f' }}>*</span>
          </span>
        </Tooltip>
      ),
      dataIndex: 'cashflowItemId',
      width: 210,
      render: (_, r) => {
        const flags = accountOf(r)?.auxFlags ?? [];
        const need = flags.includes('cashflow');
        return (
          <div>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              style={{ width: '100%' }}
              status={rowErrors[r.key]?.cashflow ? 'error' : undefined}
              value={r.cashflowItemId}
              disabled={!need}
              placeholder={need ? '必选现金流量项目' : '当前科目无需填列'}
              onChange={(v) => {
                updateRow(r.key, { cashflowItemId: v });
                clearFieldError(r.key, 'cashflow');
              }}
              loading={metaLoading}
              options={cashFlowItems.map((c) => ({
                value: c.id,
                label: `${c.code} ${c.name}`,
              }))}
            />
            {rowErrors[r.key]?.cashflow && (
              <Text type="danger" style={{ fontSize: 12 }}>
                {rowErrors[r.key]?.cashflow}
              </Text>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <Tooltip title="科目启用的每个辅助核算类别都必须选择一个">
          <span>辅助核算</span>
        </Tooltip>
      ),
      dataIndex: 'aux',
      width: 220,
      render: (_, r) => {
        const types = balanceAuxTypes(accountOf(r));
        if (types.length === 0) {
          return (
            <Text type="secondary" style={{ fontSize: 12 }}>
              当前科目未启用
            </Text>
          );
        }
        const auxErr = rowErrors[r.key]?.aux;
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {types.map((t) => {
              const catName = labelOf(t);
              const selected = r.aux[t];
              const options = (auxItemsByType.get(t) ?? [])
                .filter((a) => a.isActive !== false || a.id === selected)
                .map((a) => ({
                  value: a.id,
                  label: `${a.code} ${a.name}${a.isActive === false ? '（已停用）' : ''}`,
                }));
              return (
                <Select
                  key={t}
                  size="small"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  style={{ width: '100%' }}
                  aria-label={catName}
                  title={catName}
                  status={auxErr && selected == null ? 'error' : undefined}
                  value={selected}
                  placeholder={catName}
                  loading={metaLoading}
                  options={options}
                  labelRender={(p) => (
                    <span>
                      <span style={{ color: 'rgba(0,0,0,.45)' }}>{catName}：</span>
                      {p.label}
                    </span>
                  )}
                  notFoundContent={
                    metaLoading ? null : (
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        无可用的{catName}，请先到「系统设置 → 辅助核算」新增
                      </Text>
                    )
                  }
                  onChange={(v?: number) => {
                    setRows((prev) =>
                      prev.map((row) => {
                        if (row.key !== r.key) return row;
                        const aux = { ...row.aux };
                        if (v == null) delete aux[t];
                        else aux[t] = v;
                        return { ...row, aux };
                      }),
                    );
                    if (v != null) {
                      const stillMissing = types.filter((x) => x !== t && r.aux[x] == null);
                      if (stillMissing.length === 0) clearFieldError(r.key, 'aux');
                    }
                  }}
                />
              );
            })}
            {auxErr && (
              <Text type="danger" style={{ fontSize: 12 }}>
                {auxErr}
              </Text>
            )}
          </div>
        );
      },
    },
    {
      title: '',
      key: 'op',
      width: 92,
      fixed: 'right',
      render: (_, r) => (
        <Space size={0}>
          <Tooltip title="复制本行（金额清空）">
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => duplicateRow(r.key)}
            />
          </Tooltip>
          <Tooltip title={rows.length <= 2 ? '至少保留两行分录' : '删除本行'}>
            <Button
              type="text"
              size="small"
              danger
              icon={<DeleteOutlined />}
              disabled={rows.length <= 2}
              onClick={() => removeRow(r.key)}
            />
          </Tooltip>
        </Space>
      ),
    },
  ];

  const emptyAmountRows = rows.filter((r) => toCents(r.amount) === 0);

  return (
    <Card title="凭证录入" size="small">
      {accountsError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={`科目表加载失败：${accountsError}`}
          action={
            <Button size="small" icon={<ReloadOutlined />} onClick={reloadAccounts}>
              重试
            </Button>
          }
        />
      )}
      {metaError && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={metaError}
          action={
            <Button size="small" onClick={() => setMetaTick((t) => t + 1)}>
              重试
            </Button>
          }
        />
      )}
      {outOfBookRange && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={`凭证日期超出版套启用期间：${book?.startDate ?? '—'} ~ ${
            book?.endDate ?? '—'
          }`}
        />
      )}
      {errorSummary && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={errorSummary}
          closable
          onClose={() => setErrorSummary(null)}
        />
      )}

      <Space wrap style={{ marginBottom: 16 }} size={12}>
        <Space size={4}>
          <Text type="secondary">凭证字</Text>
          <Select
            value={voucherType}
            style={{ width: 84 }}
            onChange={setVoucherType}
            options={VOUCHER_TYPES.map((t) => ({ value: t, label: t }))}
          />
        </Space>
        <Space size={4}>
          <Text type="secondary">凭证号</Text>
          <Tooltip title="保存时按期间自动连续编号，不允许手工指定">
            <InputNumber value={undefined} placeholder="自动" disabled style={{ width: 84 }} />
          </Tooltip>
        </Space>
        <Space size={4}>
          <Text type="secondary">日期</Text>
          <DatePicker
            value={date}
            onChange={setDate}
            allowClear={false}
            status={outOfBookRange ? 'warning' : undefined}
          />
        </Space>
        <Space size={4}>
          <Text type="secondary">附件</Text>
          <InputNumber
            min={0}
            value={attachmentCount}
            onChange={(v) => setAttachmentCount(Number(v) || 0)}
            style={{ width: 84 }}
          />
        </Space>
        <Space size={4}>
          <Text type="secondary">账套</Text>
          <Text strong>{book ? book.name : `#${bookId}`}</Text>
        </Space>
      </Space>

      <Table
        rowKey="key"
        size="small"
        columns={columns}
        dataSource={rows}
        pagination={false}
        scroll={{ x: 1450 }}
        loading={accountsLoading && leafAccounts.length === 0}
      />

      <div
        style={{
          marginTop: 16,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <Space size={12} wrap>
          <Button icon={<PlusOutlined />} onClick={() => addRow()}>
            添加分录
          </Button>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Enter 在末行追加分录 · Ctrl/⌘ + S 保存
          </Text>
        </Space>
        <Space size={16} wrap>
          <span>
            借方合计：<b>{centsToMoney(totals.debit)}</b>
          </span>
          <span>
            贷方合计：<b>{centsToMoney(totals.credit)}</b>
          </span>
          {totals.balanced ? (
            <Tag icon={<CheckCircleFilled />} color="green">
              借贷平衡
            </Tag>
          ) : (
            <Tag icon={<WarningFilled />} color="red">
              借贷不平衡（差额 {centsToMoney(Math.abs(totals.diff))}）
            </Tag>
          )}
          {!totals.balanced && emptyAmountRows.length === 1 && (
            <Button
              type="link"
              size="small"
              onClick={() => {
                const target = emptyAmountRows[0];
                const cents = Math.abs(totals.diff);
                updateRow(target.key, {
                  amount: centsToMoney(cents),
                  direction: totals.diff > 0 ? 'credit' : 'debit',
                  directionTouched: true,
                });
                clearFieldError(target.key, 'amount');
              }}
            >
              按差额补足 {centsToMoney(Math.abs(totals.diff))} 元
            </Button>
          )}
        </Space>
      </div>

      <div style={{ marginTop: 16, textAlign: 'right' }}>
        <Space>
          <Button onClick={reset}>重置</Button>
          <Button loading={saving} onClick={() => handleSave(true)} disabled={saving}>
            保存并继续录入
          </Button>
          <Button type="primary" loading={saving} onClick={() => handleSave(false)}>
            保存凭证
          </Button>
        </Space>
      </div>
    </Card>
  );
}
