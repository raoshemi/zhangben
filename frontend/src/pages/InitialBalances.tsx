import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  CheckCircleOutlined,
  DownloadOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import api from '../api/client';
import PageHeader from '../components/PageHeader';
import { useBook } from '../context/BookContext';
import { useAuxCategories, useAuxItems } from '../hooks/useAuxCategories';
import { useBookReady } from '../hooks/useBookReady';
import { useRole } from '../hooks/useRole';
import { exportExcel, readExcel } from '../lib/excel';
import {
  ACCOUNT_CATEGORY_LABEL,
  centsToMoney,
  errorMessage,
  fmtMoney,
  normalizeAmount,
  sanitizeAmount,
  toArray,
  toCents,
} from '../lib/format';

interface AccountRow {
  id: number;
  code: string;
  name: string;
  category: string;
  balanceSide: string;
  level: number;
  parentId: number | null;
  isLeaf: boolean;
  isActive: boolean;
  mnemonic?: string | null;
  auxFlags?: string[] | null;
  isQuantity?: boolean;
  unit?: string | null;
  isForeign?: boolean;
  currencyCode?: string | null;
  initialDebit: string;
  initialCredit: string;
  yearDebit?: string;
  yearCredit?: string;
  initialQty?: string | null;
  initialOrig?: string | null;
}

interface AuxPair {
  auxType: string;
  auxItemId: number;
}

interface OpeningLineRaw {
  id?: number;
  accountId: number;
  auxs: AuxPair[];
  debit: string;
  credit: string;
  yearDebit?: string;
  yearCredit?: string;
  qty?: string | null;
  origAmount?: string | null;
}

interface EditableValues {
  opening: string; // signed in balanceSide direction
  yearDebit: string;
  yearCredit: string;
  qty: string;
  origAmount: string;
}

interface AuxDraftLine {
  key: string;
  auxMap: Record<string, number | undefined>;
  opening: string;
  yearDebit: string;
  yearCredit: string;
  qty: string;
  origAmount: string;
}

interface NumericTotals {
  debitCents: number;
  creditCents: number;
  yearDebitCents: number;
  yearCreditCents: number;
  qtyNum: number;
  origCents: number;
}

const CATEGORY_ORDER = ['asset', 'liability', 'common', 'equity', 'cost', 'pnl'] as const;

const balanceAuxFlags = (a: AccountRow) =>
  (a.auxFlags ?? []).filter((f) => f !== 'cashflow');

function sanitizeSignedAmount(raw: string): string {
  const s = String(raw ?? '').trim();
  const neg = s.startsWith('-');
  const clean = sanitizeAmount(neg ? s.slice(1) : s);
  return neg ? `-${clean}` : clean;
}

function normalizeSignedAmount(raw: string): string {
  const s = String(raw ?? '').trim();
  const neg = s.startsWith('-');
  const norm = normalizeAmount(neg ? s.slice(1) : s);
  if (!norm) return '';
  if (Number(norm) === 0) return '';
  return neg ? `-${norm}` : norm;
}

function sanitizeQty(raw: string): string {
  const s = String(raw ?? '').trim();
  const neg = s.startsWith('-');
  let body = (neg ? s.slice(1) : s).replace(/[^\d.]/g, '');
  const dot = body.indexOf('.');
  if (dot >= 0) {
    body = `${body.slice(0, dot)}.${body.slice(dot + 1).replace(/\./g, '').slice(0, 4)}`;
  }
  return neg ? `-${body}` : body;
}

function normalizeQty(raw: string): string {
  const s = sanitizeQty(raw).trim();
  if (!s || s === '-' || s === '.') return '';
  const n = Number(s);
  if (!Number.isFinite(n) || n === 0) return '';
  return String(Number(n.toFixed(4)));
}

function signedToDebitCredit(signedStr: string, balanceSide: string): { debit: string; credit: string } {
  const cents = toCents(signedStr);
  if (cents === 0) return { debit: '0.00', credit: '0.00' };
  const isCreditSide = balanceSide === 'credit';
  if (cents > 0) {
    const m = centsToMoney(cents);
    return isCreditSide ? { debit: '0.00', credit: m } : { debit: m, credit: '0.00' };
  }
  const m = centsToMoney(-cents);
  return isCreditSide ? { debit: m, credit: '0.00' } : { debit: '0.00', credit: m };
}

function debitCreditToSigned(debit: string, credit: string, balanceSide: string): string {
  const net = toCents(debit) - toCents(credit);
  const signed = balanceSide === 'credit' ? -net : net;
  return signed === 0 ? '' : centsToMoney(signed);
}

function formatYearStart(debitCents: number, creditCents: number, ydCents: number, ycCents: number): string {
  const net = debitCents - creditCents - ydCents + ycCents;
  if (net === 0) return '0.00';
  return `${net > 0 ? '借' : '贷'} ${fmtMoney(centsToMoney(Math.abs(net)))}`;
}

export default function InitialBalances() {
  const { bookId } = useBook();
  const bookReady = useBookReady();
  const { isReadOnly } = useRole();
  const { labelOf } = useAuxCategories(bookId);
  const { items: auxItems, byId: auxById } = useAuxItems(bookId);

  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [startPeriod, setStartPeriod] = useState('');
  const [needYear, setNeedYear] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockReason, setLockReason] = useState<string | null>(null);
  const [leafValues, setLeafValues] = useState<Record<number, EditableValues>>({});
  const [auxLinesByAcct, setAuxLinesByAcct] = useState<Record<number, AuxDraftLine[]>>({});

  const [activeTab, setActiveTab] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [onlyFilled, setOnlyFilled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const [auxModalAccount, setAuxModalAccount] = useState<AccountRow | null>(null);
  const [auxDrafts, setAuxDrafts] = useState<AuxDraftLine[]>([]);
  const [trialOpen, setTrialOpen] = useState(false);

  const disabled = locked || isReadOnly;

  const load = useCallback(async () => {
    if (!bookId) {
      setAccounts([]);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get('/accounts/initial-balances', { params: { bookId } });
      const data = res.data as {
        startPeriod: string;
        needYear: boolean;
        locked: boolean;
        lockReason: string | null;
        accounts: AccountRow[];
        lines: OpeningLineRaw[];
      };
      const acctList = toArray(data.accounts) as AccountRow[];
      const acctById = new Map(acctList.map((a) => [a.id, a]));
      setAccounts(acctList);
      setStartPeriod(data.startPeriod ?? '');
      setNeedYear(!!data.needYear);
      setLocked(!!data.locked);
      setLockReason(data.lockReason ?? null);

      const valMap: Record<number, EditableValues> = {};
      for (const a of acctList) {
        if (!a.isLeaf || balanceAuxFlags(a).length > 0) continue;
        valMap[a.id] = {
          opening: debitCreditToSigned(a.initialDebit, a.initialCredit, a.balanceSide),
          yearDebit: toCents(a.yearDebit) ? centsToMoney(toCents(a.yearDebit)) : '',
          yearCredit: toCents(a.yearCredit) ? centsToMoney(toCents(a.yearCredit)) : '',
          qty: a.initialQty && Number(a.initialQty) !== 0 ? String(Number(a.initialQty)) : '',
          origAmount: toCents(a.initialOrig) ? centsToMoney(toCents(a.initialOrig)) : '',
        };
      }
      setLeafValues(valMap);

      const linesMap: Record<number, AuxDraftLine[]> = {};
      for (const l of toArray(data.lines) as OpeningLineRaw[]) {
        const acct = acctById.get(l.accountId);
        if (!acct) continue;
        const auxMap: Record<string, number | undefined> = {};
        for (const pair of l.auxs ?? []) {
          auxMap[pair.auxType] = pair.auxItemId;
        }
        const arr = linesMap[l.accountId] ?? [];
        arr.push({
          key: `${l.accountId}-${l.id ?? arr.length}-${Math.random().toString(36).slice(2, 7)}`,
          auxMap,
          opening: debitCreditToSigned(l.debit, l.credit, acct.balanceSide),
          yearDebit: toCents(l.yearDebit) ? centsToMoney(toCents(l.yearDebit)) : '',
          yearCredit: toCents(l.yearCredit) ? centsToMoney(toCents(l.yearCredit)) : '',
          qty: l.qty && Number(l.qty) !== 0 ? String(Number(l.qty)) : '',
          origAmount: toCents(l.origAmount) ? centsToMoney(toCents(l.origAmount)) : '',
        });
        linesMap[l.accountId] = arr;
      }
      setAuxLinesByAcct(linesMap);
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e, '加载期初余额失败'));
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasQtyCol = useMemo(() => accounts.some((a) => a.isQuantity), [accounts]);
  const hasForeignCol = useMemo(() => accounts.some((a) => a.isForeign), [accounts]);

  // Compute totals for every account (leaf direct/aux + parent rollup)
  const totalsByAccount = useMemo(() => {
    const map = new Map<number, NumericTotals>();
    const childrenOf = new Map<number | null, AccountRow[]>();
    for (const a of accounts) {
      const arr = childrenOf.get(a.parentId ?? null) ?? [];
      arr.push(a);
      childrenOf.set(a.parentId ?? null, arr);
    }

    const compute = (a: AccountRow): NumericTotals => {
      const cached = map.get(a.id);
      if (cached) return cached;

      if (a.isLeaf) {
        const flags = balanceAuxFlags(a);
        if (flags.length > 0) {
          const lines = auxLinesByAcct[a.id] ?? [];
          const t: NumericTotals = {
            debitCents: 0,
            creditCents: 0,
            yearDebitCents: 0,
            yearCreditCents: 0,
            qtyNum: 0,
            origCents: 0,
          };
          for (const l of lines) {
            const dc = signedToDebitCredit(l.opening, a.balanceSide);
            t.debitCents += toCents(dc.debit);
            t.creditCents += toCents(dc.credit);
            t.yearDebitCents += toCents(l.yearDebit);
            t.yearCreditCents += toCents(l.yearCredit);
            t.qtyNum += Number(l.qty || 0);
            t.origCents += toCents(l.origAmount);
          }
          map.set(a.id, t);
          return t;
        }
        const v = leafValues[a.id];
        const dc = signedToDebitCredit(v?.opening ?? '', a.balanceSide);
        const t: NumericTotals = {
          debitCents: toCents(dc.debit),
          creditCents: toCents(dc.credit),
          yearDebitCents: toCents(v?.yearDebit),
          yearCreditCents: toCents(v?.yearCredit),
          qtyNum: Number(v?.qty || 0),
          origCents: toCents(v?.origAmount),
        };
        map.set(a.id, t);
        return t;
      }

      const kids = childrenOf.get(a.id) ?? [];
      const sum: NumericTotals = {
        debitCents: 0,
        creditCents: 0,
        yearDebitCents: 0,
        yearCreditCents: 0,
        qtyNum: 0,
        origCents: 0,
      };
      for (const k of kids) {
        const kt = compute(k);
        sum.debitCents += kt.debitCents;
        sum.creditCents += kt.creditCents;
        sum.yearDebitCents += kt.yearDebitCents;
        sum.yearCreditCents += kt.yearCreditCents;
        sum.qtyNum += kt.qtyNum;
        sum.origCents += kt.origCents;
      }
      map.set(a.id, sum);
      return sum;
    };

    for (const a of accounts) compute(a);
    return map;
  }, [accounts, leafValues, auxLinesByAcct]);

  const grandTotals = useMemo(() => {
    let debitCents = 0;
    let creditCents = 0;
    let yearDebitCents = 0;
    let yearCreditCents = 0;
    let yearStartDebitCents = 0;
    let yearStartCreditCents = 0;
    const byCat = new Map<string, { debitCents: number; creditCents: number }>();

    for (const a of accounts) {
      if (!a.isLeaf) continue;
      const t = totalsByAccount.get(a.id);
      if (!t) continue;
      debitCents += t.debitCents;
      creditCents += t.creditCents;
      yearDebitCents += t.yearDebitCents;
      yearCreditCents += t.yearCreditCents;
      const ysNet = t.debitCents - t.creditCents - t.yearDebitCents + t.yearCreditCents;
      if (ysNet > 0) yearStartDebitCents += ysNet;
      else if (ysNet < 0) yearStartCreditCents += -ysNet;

      const cur = byCat.get(a.category) ?? { debitCents: 0, creditCents: 0 };
      cur.debitCents += t.debitCents;
      cur.creditCents += t.creditCents;
      byCat.set(a.category, cur);
    }

    return {
      debitCents,
      creditCents,
      diffCents: debitCents - creditCents,
      yearDebitCents,
      yearCreditCents,
      yearDiffCents: yearDebitCents - yearCreditCents,
      yearStartDebitCents,
      yearStartCreditCents,
      yearStartDiffCents: yearStartDebitCents - yearStartCreditCents,
      byCategory: CATEGORY_ORDER.filter((c) => byCat.has(c)).map((c) => ({
        category: c,
        debitCents: byCat.get(c)!.debitCents,
        creditCents: byCat.get(c)!.creditCents,
      })),
    };
  }, [accounts, totalsByAccount]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts
      .filter((a) => {
        const t = totalsByAccount.get(a.id);
        const hasVal =
          !!t &&
          (t.debitCents !== 0 ||
            t.creditCents !== 0 ||
            t.yearDebitCents !== 0 ||
            t.yearCreditCents !== 0);
        if (!a.isActive && !hasVal) return false;
        if (activeTab !== 'all' && a.category !== activeTab) return false;
        if (onlyFilled && !hasVal) return false;
        if (q) {
          return (
            a.code.toLowerCase().includes(q) ||
            a.name.toLowerCase().includes(q) ||
            (a.mnemonic ?? '').toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((x, y) => (x.code < y.code ? -1 : x.code > y.code ? 1 : 0));
  }, [accounts, totalsByAccount, activeTab, onlyFilled, search]);

  const updateLeafField = (accountId: number, field: keyof EditableValues, value: string) => {
    setLeafValues((prev) => ({
      ...prev,
      [accountId]: {
        ...(prev[accountId] ?? { opening: '', yearDebit: '', yearCredit: '', qty: '', origAmount: '' }),
        [field]: value,
      },
    }));
  };

  const openAuxModal = (acct: AccountRow) => {
    setAuxModalAccount(acct);
    const existing = auxLinesByAcct[acct.id] ?? [];
    setAuxDrafts(existing.map((l) => ({ ...l, auxMap: { ...l.auxMap } })));
  };

  const addAuxDraftRow = () => {
    setAuxDrafts((prev) => [
      ...prev,
      {
        key: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        auxMap: {},
        opening: '',
        yearDebit: '',
        yearCredit: '',
        qty: '',
        origAmount: '',
      },
    ]);
  };

  const confirmAuxModal = () => {
    if (!auxModalAccount) return;
    const flags = balanceAuxFlags(auxModalAccount);
    const seen = new Set<string>();
    for (let i = 0; i < auxDrafts.length; i++) {
      const row = auxDrafts[i];
      const parts: string[] = [];
      for (const f of flags) {
        const id = row.auxMap[f];
        if (!id) {
          message.error(`第 ${i + 1} 行缺少「${labelOf(f)}」`);
          return;
        }
        parts.push(`${f}:${id}`);
      }
      const key = parts.join('|');
      if (seen.has(key)) {
        message.error(`第 ${i + 1} 行的辅助核算组合重复`);
        return;
      }
      seen.add(key);
    }

    setAuxLinesByAcct((prev) => ({
      ...prev,
      [auxModalAccount.id]: auxDrafts.map((d) => ({
        ...d,
        opening: normalizeSignedAmount(d.opening),
        yearDebit: normalizeAmount(d.yearDebit),
        yearCredit: normalizeAmount(d.yearCredit),
        qty: normalizeQty(d.qty),
        origAmount: normalizeSignedAmount(d.origAmount),
      })),
    }));
    setAuxModalAccount(null);
  };

  const save = async () => {
    if (!bookId) return;
    setSaving(true);
    try {
      const items = accounts
        .filter((a) => a.isLeaf && balanceAuxFlags(a).length === 0)
        .map((a) => {
          const v = leafValues[a.id];
          const dc = signedToDebitCredit(v?.opening ?? '', a.balanceSide);
          return {
            accountId: a.id,
            initialDebit: dc.debit,
            initialCredit: dc.credit,
            yearDebit: normalizeAmount(v?.yearDebit ?? '') || '0.00',
            yearCredit: normalizeAmount(v?.yearCredit ?? '') || '0.00',
            initialQty: a.isQuantity ? normalizeQty(v?.qty ?? '') || '0' : undefined,
            initialOrig: a.isForeign ? normalizeSignedAmount(v?.origAmount ?? '') || '0.00' : undefined,
          };
        });

      const lines: {
        accountId: number;
        auxs: AuxPair[];
        debit: string;
        credit: string;
        yearDebit: string;
        yearCredit: string;
        qty?: string;
        origAmount?: string;
      }[] = [];

      for (const a of accounts) {
        if (!a.isLeaf) continue;
        const flags = balanceAuxFlags(a);
        if (flags.length === 0) continue;
        const acctLines = auxLinesByAcct[a.id] ?? [];
        for (const l of acctLines) {
          const auxs = flags
            .map((f) => ({ auxType: f, auxItemId: l.auxMap[f] ?? 0 }))
            .filter((p) => p.auxItemId > 0);
          if (auxs.length !== flags.length) continue;
          const dc = signedToDebitCredit(l.opening, a.balanceSide);
          lines.push({
            accountId: a.id,
            auxs,
            debit: dc.debit,
            credit: dc.credit,
            yearDebit: normalizeAmount(l.yearDebit) || '0.00',
            yearCredit: normalizeAmount(l.yearCredit) || '0.00',
            qty: a.isQuantity ? normalizeQty(l.qty) || '0' : undefined,
            origAmount: a.isForeign ? normalizeSignedAmount(l.origAmount) || '0.00' : undefined,
          });
        }
      }

      const res = await api.put('/accounts/initial-balances', {
        bookId,
        items,
        lines,
      });
      const balanced = res.data?.trial?.balanced ?? true;
      if (balanced) {
        message.success('期初余额已保存，试算平衡');
      } else {
        message.warning('期初余额已保存（当前试算不平衡，建账首期结账前需调整平衡）');
      }
      await load();
    } catch (e) {
      message.error(errorMessage(e, '保存期初余额失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    const exportRows = filteredAccounts
      .filter((a) => a.isLeaf)
      .map((a) => {
        const t = totalsByAccount.get(a.id)!;
        const net = t.debitCents - t.creditCents;
        const signed = a.balanceSide === 'credit' ? -net : net;
        return {
          code: a.code,
          name: a.name,
          side: a.balanceSide === 'credit' ? '贷' : '借',
          opening: centsToMoney(signed),
          yearDebit: centsToMoney(t.yearDebitCents),
          yearCredit: centsToMoney(t.yearCreditCents),
          qty: a.isQuantity ? String(Number(t.qtyNum.toFixed(4))) : '',
          orig: a.isForeign ? centsToMoney(t.origCents) : '',
        };
      });
    await exportExcel(
      `期初余额_${startPeriod || 'export'}.xlsx`,
      '期初余额',
      [
        { header: '科目编码', value: 'code' as const, width: 16 },
        { header: '科目名称', value: 'name' as const, width: 24 },
        { header: '方向', value: 'side' as const, width: 8 },
        { header: '期初余额', value: 'opening' as const, width: 16 },
        ...(needYear
          ? [
              { header: '本年累计借方', value: 'yearDebit' as const, width: 16 },
              { header: '本年累计贷方', value: 'yearCredit' as const, width: 16 },
            ]
          : []),
        ...(hasQtyCol ? [{ header: '数量', value: 'qty' as const, width: 14 }] : []),
        ...(hasForeignCol ? [{ header: '原币金额', value: 'orig' as const, width: 16 }] : []),
      ],
      exportRows,
    );
  };

  const handleImportFile = async (file: File) => {
    try {
      const rows = await readExcel(file);
      const byCode = new Map(accounts.map((a) => [a.code, a]));
      let updated = 0;
      const next = { ...leafValues };
      for (const r of rows) {
        const code = (r['科目编码'] ?? '').trim();
        const acct = byCode.get(code);
        if (!acct || !acct.isLeaf || balanceAuxFlags(acct).length > 0) continue;
        next[acct.id] = {
          opening: normalizeSignedAmount(r['期初余额'] ?? ''),
          yearDebit: normalizeAmount(r['本年累计借方'] ?? ''),
          yearCredit: normalizeAmount(r['本年累计贷方'] ?? ''),
          qty: acct.isQuantity ? normalizeQty(r['数量'] ?? '') : '',
          origAmount: acct.isForeign ? normalizeSignedAmount(r['原币金额'] ?? '') : '',
        };
        updated += 1;
      }
      setLeafValues(next);
      message.success(`已导入 ${updated} 条普通明细科目期初，请核对后点击「保存」`);
    } catch (e) {
      message.error(errorMessage(e, '读取 Excel 失败'));
    }
  };

  const onAmountKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const all = Array.from(document.querySelectorAll<HTMLInputElement>('input.ib-amount'));
    const idx = all.indexOf(e.currentTarget);
    all[idx + 1]?.focus();
  };

  const columns: ColumnsType<AccountRow> = [
    {
      title: '科目编码',
      dataIndex: 'code',
      width: 130,
      render: (code: string, r) => (
        <Typography.Text strong={!r.isLeaf}>{code}</Typography.Text>
      ),
    },
    {
      title: '科目名称',
      dataIndex: 'name',
      width: 240,
      render: (name: string, r) => (
        <Space size={6} style={{ paddingLeft: Math.max(0, (r.level - 1) * 16) }}>
          {r.level > 1 && <Typography.Text type="secondary">└</Typography.Text>}
          <Typography.Text strong={!r.isLeaf}>{name}</Typography.Text>
          {!r.isLeaf && <Tag style={{ marginInlineEnd: 0 }}>汇总</Tag>}
          {!r.isActive && <Tag style={{ marginInlineEnd: 0 }}>停用</Tag>}
        </Space>
      ),
    },
    {
      title: '方向',
      dataIndex: 'balanceSide',
      width: 64,
      align: 'center',
      render: (side: string) => (
        <Tag color={side === 'credit' ? 'orange' : 'blue'}>
          {side === 'credit' ? '贷' : '借'}
        </Tag>
      ),
    },
    ...(hasQtyCol
      ? [
          {
            title: '期初数量',
            width: 120,
            align: 'right' as const,
            render: (_: unknown, r: AccountRow) => {
              if (!r.isQuantity) return <Typography.Text type="secondary">-</Typography.Text>;
              const isAux = balanceAuxFlags(r).length > 0;
              if (!r.isLeaf || isAux) {
                const t = totalsByAccount.get(r.id);
                return Number((t?.qtyNum ?? 0).toFixed(4));
              }
              const val = leafValues[r.id]?.qty ?? '';
              return (
                <Input
                  value={val}
                  disabled={disabled}
                  placeholder="0"
                  style={{ textAlign: 'right' }}
                  onChange={(e) => updateLeafField(r.id, 'qty', sanitizeQty(e.target.value))}
                  onBlur={() => updateLeafField(r.id, 'qty', normalizeQty(val))}
                />
              );
            },
          },
        ]
      : []),
    ...(hasForeignCol
      ? [
          {
            title: '原币期初',
            width: 130,
            align: 'right' as const,
            render: (_: unknown, r: AccountRow) => {
              if (!r.isForeign) return <Typography.Text type="secondary">-</Typography.Text>;
              const isAux = balanceAuxFlags(r).length > 0;
              if (!r.isLeaf || isAux) {
                const t = totalsByAccount.get(r.id);
                return fmtMoney(centsToMoney(t?.origCents ?? 0));
              }
              const val = leafValues[r.id]?.origAmount ?? '';
              return (
                <Input
                  value={val}
                  disabled={disabled}
                  placeholder="0.00"
                  style={{ textAlign: 'right' }}
                  onChange={(e) =>
                    updateLeafField(r.id, 'origAmount', sanitizeSignedAmount(e.target.value))
                  }
                  onBlur={() =>
                    updateLeafField(r.id, 'origAmount', normalizeSignedAmount(val))
                  }
                />
              );
            },
          },
        ]
      : []),
    {
      title: '期初余额',
      width: 160,
      align: 'right',
      render: (_, r) => {
        const t = totalsByAccount.get(r.id);
        const net = (t?.debitCents ?? 0) - (t?.creditCents ?? 0);
        const signed = r.balanceSide === 'credit' ? -net : net;
        const isAux = balanceAuxFlags(r).length > 0;
        if (!r.isLeaf || isAux) {
          const text = (
            <Typography.Text strong={!r.isLeaf}>
              {fmtMoney(centsToMoney(signed))}
            </Typography.Text>
          );
          return !r.isLeaf ? (
            <Tooltip title="汇总科目，自动汇总下级明细，请在下方下级科目行录入">
              {text}
            </Tooltip>
          ) : (
            text
          );
        }
        const val = leafValues[r.id]?.opening ?? '';
        return (
          <Input
            className="ib-amount"
            value={val}
            disabled={disabled}
            placeholder="0.00"
            inputMode="decimal"
            style={{ textAlign: 'right' }}
            onChange={(e) =>
              updateLeafField(r.id, 'opening', sanitizeSignedAmount(e.target.value))
            }
            onBlur={() => updateLeafField(r.id, 'opening', normalizeSignedAmount(val))}
            onKeyDown={onAmountKeyDown}
          />
        );
      },
    },
    ...(needYear
      ? [
          {
            title: '本年累计借方',
            width: 140,
            align: 'right' as const,
            render: (_: unknown, r: AccountRow) => {
              const isAux = balanceAuxFlags(r).length > 0;
              if (!r.isLeaf || isAux) {
                const t = totalsByAccount.get(r.id);
                return fmtMoney(centsToMoney(t?.yearDebitCents ?? 0));
              }
              const val = leafValues[r.id]?.yearDebit ?? '';
              return (
                <Input
                  value={val}
                  disabled={disabled}
                  placeholder="0.00"
                  style={{ textAlign: 'right' }}
                  onChange={(e) =>
                    updateLeafField(r.id, 'yearDebit', sanitizeAmount(e.target.value))
                  }
                  onBlur={() => updateLeafField(r.id, 'yearDebit', normalizeAmount(val))}
                />
              );
            },
          },
          {
            title: '本年累计贷方',
            width: 140,
            align: 'right' as const,
            render: (_: unknown, r: AccountRow) => {
              const isAux = balanceAuxFlags(r).length > 0;
              if (!r.isLeaf || isAux) {
                const t = totalsByAccount.get(r.id);
                return fmtMoney(centsToMoney(t?.yearCreditCents ?? 0));
              }
              const val = leafValues[r.id]?.yearCredit ?? '';
              return (
                <Input
                  value={val}
                  disabled={disabled}
                  placeholder="0.00"
                  style={{ textAlign: 'right' }}
                  onChange={(e) =>
                    updateLeafField(r.id, 'yearCredit', sanitizeAmount(e.target.value))
                  }
                  onBlur={() => updateLeafField(r.id, 'yearCredit', normalizeAmount(val))}
                />
              );
            },
          },
          {
            title: '年初余额',
            width: 140,
            align: 'right' as const,
            render: (_: unknown, r: AccountRow) => {
              const t = totalsByAccount.get(r.id);
              if (!t) return '0.00';
              return formatYearStart(
                t.debitCents,
                t.creditCents,
                t.yearDebitCents,
                t.yearCreditCents,
              );
            },
          },
        ]
      : []),
    {
      title: '辅助明细',
      width: 120,
      align: 'center',
      render: (_, r) => {
        const flags = balanceAuxFlags(r);
        if (!r.isLeaf || flags.length === 0) return null;
        const count = (auxLinesByAcct[r.id] ?? []).length;
        return (
          <Tooltip title={`维度：${flags.map(labelOf).join(' × ')}`}>
            <Button
              size="small"
              type={count > 0 ? 'primary' : 'default'}
              ghost={count > 0}
              onClick={() => openAuxModal(r)}
            >
              辅助核算{count > 0 ? ` (${count})` : ''}
            </Button>
          </Tooltip>
        );
      },
    },
  ];

  const balanceState =
    grandTotals.debitCents === 0 && grandTotals.creditCents === 0
      ? 'todo'
      : grandTotals.diffCents === 0
        ? 'balanced'
        : 'unbalanced';

  const auxModalFlags = auxModalAccount ? balanceAuxFlags(auxModalAccount) : [];

  return (
    <div>
      <PageHeader
        title="期初余额"
        description={
          startPeriod
            ? `建账期间 ${startPeriod}；${needYear ? '年中建账，已开启本年累计借/贷与年初余额倒推；' : ''}支持负数录反向余额与多维辅助组合`
            : '录入各科目建账期初余额'
        }
        extra={
          <Space wrap>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} disabled={!bookReady}>
              刷新
            </Button>
            <Button
              icon={<DownloadOutlined />}
              onClick={() => void handleExport()}
              disabled={!bookReady || accounts.length === 0}
            >
              导出 Excel
            </Button>
            {!disabled && (
              <label>
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportFile(f);
                    e.target.value = '';
                  }}
                />
                <Button icon={<UploadOutlined />} disabled={!bookReady} onClick={(e) => {
                  const input = (e.currentTarget.parentElement as HTMLLabelElement).querySelector('input');
                  input?.click();
                }}>
                  导入 Excel
                </Button>
              </label>
            )}
            <Button onClick={() => setTrialOpen(true)} disabled={!bookReady}>
              试算平衡
            </Button>
            {!isReadOnly && (
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={saving}
                disabled={disabled || !bookReady}
                onClick={() => void save()}
              >
                保存
              </Button>
            )}
          </Space>
        }
      />

      {error && (
        <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />
      )}

      {locked && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={lockReason ?? '建账首期已结账，期初余额已锁定；如需修改请先到「期末处理」反结账'}
        />
      )}

      <Card style={{ marginBottom: 16 }}>
        <Space wrap style={{ width: '100%', justifyContent: 'space-between' }}>
          <Space wrap>
            <Input.Search
              allowClear
              placeholder="按科目编码或名称搜索"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: 240 }}
            />
            <Segmented
              value={onlyFilled ? 'filled' : 'all'}
              onChange={(v) => setOnlyFilled(v === 'filled')}
              options={[
                { label: '全部科目', value: 'all' },
                { label: '仅看有余额', value: 'filled' },
              ]}
            />
          </Space>
          <Space size={16}>
            <Typography.Text>
              期初借方合计：<Typography.Text strong>{fmtMoney(centsToMoney(grandTotals.debitCents))}</Typography.Text>
            </Typography.Text>
            <Typography.Text>
              期初贷方合计：<Typography.Text strong>{fmtMoney(centsToMoney(grandTotals.creditCents))}</Typography.Text>
            </Typography.Text>
            {balanceState === 'balanced' && (
              <Tag icon={<CheckCircleOutlined />} color="success">
                借贷平衡
              </Tag>
            )}
            {balanceState === 'unbalanced' && (
              <Tag icon={<WarningOutlined />} color="warning">
                差额 {fmtMoney(centsToMoney(Math.abs(grandTotals.diffCents)))}（可先保存，首期结账前需调平）
              </Tag>
            )}
            {balanceState === 'todo' && <Tag>待录入</Tag>}
          </Space>
        </Space>

        <Tabs
          activeKey={activeTab}
          onChange={setActiveTab}
          style={{ marginTop: 12 }}
          items={[
            { key: 'all', label: '全部' },
            ...CATEGORY_ORDER.map((c) => ({
              key: c,
              label: ACCOUNT_CATEGORY_LABEL[c] ?? c,
            })),
          ]}
        />

        <Table<AccountRow>
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={filteredAccounts}
          pagination={false}
          size="small"
          scroll={{ x: 'max-content' }}
          rowClassName={(r) => (!r.isLeaf ? 'ib-parent-row' : '')}
          locale={{
            emptyText: '暂无明细科目',
          }}
        />
      </Card>

      <div
        style={{
          position: 'sticky',
          bottom: 0,
          zIndex: 10,
          background: '#fff',
          borderTop: '1px solid #f0f0f0',
          padding: '12px 24px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <Space size={16} wrap>
          <Typography.Text>
            借方合计：<Typography.Text strong>{fmtMoney(centsToMoney(grandTotals.debitCents))}</Typography.Text>
          </Typography.Text>
          <Typography.Text>
            贷方合计：<Typography.Text strong>{fmtMoney(centsToMoney(grandTotals.creditCents))}</Typography.Text>
          </Typography.Text>
          <Typography.Text type={grandTotals.diffCents === 0 ? 'secondary' : 'danger'}>
            差额：{fmtMoney(centsToMoney(Math.abs(grandTotals.diffCents)))}
          </Typography.Text>
        </Space>
        <Space>
          <Button onClick={() => setTrialOpen(true)} disabled={!bookReady}>
            试算平衡
          </Button>
          {!isReadOnly && (
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={disabled || !bookReady}
              onClick={() => void save()}
            >
              保存期初
            </Button>
          )}
        </Space>
      </div>

      {/* 辅助核算组合录入弹窗 */}
      <Modal
        title={
          auxModalAccount
            ? `辅助核算期初：${auxModalAccount.code} ${auxModalAccount.name}（${auxModalAccount.balanceSide === 'credit' ? '贷' : '借'}）`
            : '辅助核算期初'
        }
        open={!!auxModalAccount}
        onCancel={() => setAuxModalAccount(null)}
        onOk={confirmAuxModal}
        okButtonProps={{ disabled }}
        width={needYear ? 980 : 780}
        destroyOnHidden
      >
        {auxModalAccount && (
          <div>
            <Space style={{ marginBottom: 12 }}>
              <Typography.Text type="secondary">
                辅助维度：{auxModalFlags.map(labelOf).join(' × ')}
              </Typography.Text>
            </Space>
            {auxDrafts.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂无辅助核算组合行，点击下方按钮新增"
              />
            ) : (
              <Table<AuxDraftLine>
                rowKey="key"
                dataSource={auxDrafts}
                pagination={false}
                size="small"
                scroll={{ x: 'max-content' }}
                columns={[
                  ...auxModalFlags.map((flag) => {
                    const activeOpts = auxItems.filter(
                      (it) => it.auxType === flag && it.isActive,
                    );
                    return {
                      title: labelOf(flag),
                      width: 170,
                      render: (_: unknown, row: AuxDraftLine, idx: number) => {
                        const selectedId = row.auxMap[flag];
                        const selectedItem = selectedId ? auxById.get(selectedId) : undefined;
                        const opts =
                          selectedItem && !selectedItem.isActive
                            ? [selectedItem, ...activeOpts]
                            : activeOpts;
                        return (
                          <Select
                            style={{ width: '100%' }}
                            showSearch
                            optionFilterProp="label"
                            disabled={disabled}
                            placeholder={`选择${labelOf(flag)}`}
                            value={selectedId}
                            options={opts.map((o) => ({
                              value: o.id,
                              label: `${o.code} ${o.name}${o.isActive ? '' : '（停用）'}`,
                            }))}
                            onChange={(val) =>
                              setAuxDrafts((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? { ...r, auxMap: { ...r.auxMap, [flag]: val } }
                                    : r,
                                ),
                              )
                            }
                          />
                        );
                      },
                    };
                  }),
                  ...(auxModalAccount.isQuantity
                    ? [
                        {
                          title: `数量(${auxModalAccount.unit || '单位'})`,
                          width: 110,
                          render: (_: unknown, row: AuxDraftLine, idx: number) => (
                            <Input
                              value={row.qty}
                              disabled={disabled}
                              style={{ textAlign: 'right' }}
                              onChange={(e) =>
                                setAuxDrafts((prev) =>
                                  prev.map((r, i) =>
                                    i === idx ? { ...r, qty: sanitizeQty(e.target.value) } : r,
                                  ),
                                )
                              }
                            />
                          ),
                        },
                      ]
                    : []),
                  ...(auxModalAccount.isForeign
                    ? [
                        {
                          title: `原币(${auxModalAccount.currencyCode})`,
                          width: 120,
                          render: (_: unknown, row: AuxDraftLine, idx: number) => (
                            <Input
                              value={row.origAmount}
                              disabled={disabled}
                              style={{ textAlign: 'right' }}
                              onChange={(e) =>
                                setAuxDrafts((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? { ...r, origAmount: sanitizeSignedAmount(e.target.value) }
                                      : r,
                                  ),
                                )
                              }
                            />
                          ),
                        },
                      ]
                    : []),
                  {
                    title: '期初余额',
                    width: 130,
                    render: (_: unknown, row: AuxDraftLine, idx: number) => (
                      <Input
                        value={row.opening}
                        disabled={disabled}
                        placeholder="0.00"
                        style={{ textAlign: 'right' }}
                        onChange={(e) =>
                          setAuxDrafts((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? { ...r, opening: sanitizeSignedAmount(e.target.value) }
                                : r,
                            ),
                          )
                        }
                      />
                    ),
                  },
                  ...(needYear
                    ? [
                        {
                          title: '本年累计借方',
                          width: 120,
                          render: (_: unknown, row: AuxDraftLine, idx: number) => (
                            <Input
                              value={row.yearDebit}
                              disabled={disabled}
                              style={{ textAlign: 'right' }}
                              onChange={(e) =>
                                setAuxDrafts((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? { ...r, yearDebit: sanitizeAmount(e.target.value) }
                                      : r,
                                  ),
                                )
                              }
                            />
                          ),
                        },
                        {
                          title: '本年累计贷方',
                          width: 120,
                          render: (_: unknown, row: AuxDraftLine, idx: number) => (
                            <Input
                              value={row.yearCredit}
                              disabled={disabled}
                              style={{ textAlign: 'right' }}
                              onChange={(e) =>
                                setAuxDrafts((prev) =>
                                  prev.map((r, i) =>
                                    i === idx
                                      ? { ...r, yearCredit: sanitizeAmount(e.target.value) }
                                      : r,
                                  ),
                                )
                              }
                            />
                          ),
                        },
                      ]
                    : []),
                  ...(!disabled
                    ? [
                        {
                          title: '操作',
                          width: 70,
                          render: (_: unknown, __: AuxDraftLine, idx: number) => (
                            <Button
                              type="link"
                              danger
                              size="small"
                              onClick={() =>
                                setAuxDrafts((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              删除
                            </Button>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            )}
            {!disabled && (
              <Button
                type="dashed"
                icon={<PlusOutlined />}
                block
                style={{ marginTop: 12 }}
                onClick={addAuxDraftRow}
              >
                新增辅助组合行
              </Button>
            )}
          </div>
        )}
      </Modal>

      {/* 试算平衡弹窗 */}
      <Modal
        title="期初试算平衡"
        open={trialOpen}
        onCancel={() => setTrialOpen(false)}
        footer={
          <Button type="primary" onClick={() => setTrialOpen(false)}>
            关闭
          </Button>
        }
        width={640}
      >
        <Alert
          type={grandTotals.diffCents === 0 ? 'success' : 'warning'}
          showIcon
          style={{ marginBottom: 16 }}
          message={
            grandTotals.diffCents === 0
              ? '期初借贷试算平衡'
              : `期初试算不平衡，借贷差额 ${fmtMoney(centsToMoney(Math.abs(grandTotals.diffCents)))}`
          }
        />
        <Table
          size="small"
          pagination={false}
          rowKey="label"
          dataSource={[
            {
              label: '期初余额',
              debit: fmtMoney(centsToMoney(grandTotals.debitCents)),
              credit: fmtMoney(centsToMoney(grandTotals.creditCents)),
              diff: fmtMoney(centsToMoney(grandTotals.diffCents)),
              balanced: grandTotals.diffCents === 0,
            },
            ...(needYear
              ? [
                  {
                    label: '本年累计',
                    debit: fmtMoney(centsToMoney(grandTotals.yearDebitCents)),
                    credit: fmtMoney(centsToMoney(grandTotals.yearCreditCents)),
                    diff: fmtMoney(centsToMoney(grandTotals.yearDiffCents)),
                    balanced: grandTotals.yearDiffCents === 0,
                  },
                  {
                    label: '年初余额',
                    debit: fmtMoney(centsToMoney(grandTotals.yearStartDebitCents)),
                    credit: fmtMoney(centsToMoney(grandTotals.yearStartCreditCents)),
                    diff: fmtMoney(centsToMoney(grandTotals.yearStartDiffCents)),
                    balanced: grandTotals.yearStartDiffCents === 0,
                  },
                ]
              : []),
          ]}
          columns={[
            { title: '项目', dataIndex: 'label' },
            { title: '借方合计', dataIndex: 'debit', align: 'right' },
            { title: '贷方合计', dataIndex: 'credit', align: 'right' },
            { title: '差额', dataIndex: 'diff', align: 'right' },
            {
              title: '结果',
              dataIndex: 'balanced',
              render: (b: boolean) => (
                <Tag color={b ? 'success' : 'warning'}>{b ? '平衡' : '不平衡'}</Tag>
              ),
            },
          ]}
        />
        <Typography.Title level={5} style={{ marginTop: 16 }}>
          按科目类别汇总（期初）
        </Typography.Title>
        <Table
          size="small"
          pagination={false}
          rowKey="category"
          dataSource={grandTotals.byCategory}
          columns={[
            {
              title: '类别',
              dataIndex: 'category',
              render: (c: string) => ACCOUNT_CATEGORY_LABEL[c] ?? c,
            },
            {
              title: '借方',
              dataIndex: 'debitCents',
              align: 'right',
              render: (v: number) => fmtMoney(centsToMoney(v)),
            },
            {
              title: '贷方',
              dataIndex: 'creditCents',
              align: 'right',
              render: (v: number) => fmtMoney(centsToMoney(v)),
            },
          ]}
        />
      </Modal>
    </div>
  );
}
