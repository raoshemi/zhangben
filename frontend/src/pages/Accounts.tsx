import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Key, ReactNode } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Upload,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  DownloadOutlined,
  PlusOutlined,
  SearchOutlined,
  SettingOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import { useAccounts, type Account } from '../hooks/useAccounts';
import { useAuxCategories } from '../hooks/useAuxCategories';
import { useBook } from '../context/BookContext';
import { useRole } from '../hooks/useRole';
import { bookNotReadyHint, useBookReady } from '../hooks/useBookReady';
import api from '../api/client';
import { exportExcel, readExcel } from '../lib/excel';
import { ACCOUNT_CATEGORY_LABEL, errorMessage, toArray } from '../lib/format';

const { Text } = Typography;

const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const CASH_FLAG = 'cashflow';
const DEFAULT_RULE = '4-2-2-2';
const CATEGORY_ORDER = ['asset', 'liability', 'common', 'equity', 'cost', 'pnl'];

interface AccountNode extends Account {
  children?: AccountNode[];
}

interface Usage {
  entryCount: number;
  childCount: number;
  hasOpening: boolean;
  assetCount: number;
  hasData: boolean;
}

interface Currency {
  id: number;
  code: string;
  name: string;
  isBase: boolean;
  isActive: boolean;
}

interface ImportResult {
  created: number;
  skipped: number;
  errors: { row: number; message: string }[];
}

type EditorState =
  | {
      mode: 'create';
      parent: Account | null;
      category: string;
      suggestedCode: string;
      codeLength: number;
      /** 上级原为明细且已有数据：数据迁移到新下级，核算设置强制继承上级 */
      inherit: boolean;
    }
  | { mode: 'edit'; account: Account; parent: Account | null; usage: Usage; codeLength: number };

interface FormValues {
  code: string;
  name: string;
  mnemonic?: string;
  category: string;
  balanceSide: 'debit' | 'credit';
  auxFlags: string[];
  isCash: boolean;
  isQuantity: boolean;
  unit?: string;
  isForeign: boolean;
  currencyCode?: string;
}

/** "4-2-2-2" → [4,2,2,2]；非法时返回 null */
export function parseCodeRule(rule: string | null | undefined): number[] | null {
  const s = String(rule ?? '').trim();
  if (!/^\d+(-\d+)*$/.test(s)) return null;
  const segs = s.split('-').map(Number);
  if (segs.some((n) => !Number.isInteger(n) || n < 1 || n > 9)) return null;
  return segs;
}

function codeLengthAt(segs: number[], level: number): number {
  return segs.slice(0, level).reduce((a, b) => a + b, 0);
}

const balanceAux = (flags: string[] | undefined) => (flags ?? []).filter((x) => x !== CASH_FLAG);
const defaultSide = (category: string): 'debit' | 'credit' =>
  ['asset', 'cost', 'common'].includes(category) ? 'debit' : 'credit';
const sideLabel = (v: string) => (v === 'debit' ? '借' : '贷');

function usageText(u: Usage): string {
  const parts: string[] = [];
  if (u.entryCount > 0) parts.push(`凭证 ${u.entryCount} 条`);
  if (u.hasOpening) parts.push('期初');
  if (u.assetCount > 0) parts.push('固定资产引用');
  return parts.join('/') || '业务数据';
}

export default function Accounts() {
  const { bookId, book } = useBook();
  const bookReady = useBookReady();
  const { isReadOnly, canManageSettings } = useRole();
  const canWrite = bookReady && canManageSettings && !isReadOnly;
  const writeHint = !bookReady ? bookNotReadyHint() : '仅财务主管/管理员可维护会计科目';

  const { accounts, byId, loading, error, reload } = useAccounts(bookId);
  const aux = useAuxCategories(bookId);

  const [activeCat, setActiveCat] = useState<string>('asset');
  const [keyword, setKeyword] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Key[]>([]);

  const [codeRule, setCodeRule] = useState(DEFAULT_RULE);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [opening, setOpening] = useState(false);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  const segs = useMemo(() => parseCodeRule(codeRule) ?? [4, 2, 2, 2], [codeRule]);

  const loadBookRule = useCallback(() => {
    if (!bookId) return;
    api
      .get(`/books/${bookId}`)
      .then(({ data }) => {
        const r = data && typeof data === 'object' ? (data as { codeRule?: string }).codeRule : null;
        setCodeRule(r && parseCodeRule(r) ? r : DEFAULT_RULE);
      })
      .catch(() => setCodeRule(DEFAULT_RULE));
  }, [bookId]);

  useEffect(() => {
    loadBookRule();
  }, [loadBookRule]);

  useEffect(() => {
    if (!bookId) {
      setCurrencies([]);
      return;
    }
    let cancelled = false;
    api
      .get('/currencies', { params: { bookId } })
      .then(({ data }) => {
        if (!cancelled) setCurrencies(toArray(data) as Currency[]);
      })
      .catch(() => {
        if (!cancelled) setCurrencies([]);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId]);

  // 默认展开所有汇总科目，「一级 → 明细」层级一眼可见
  useEffect(() => {
    setExpandedKeys(accounts.filter((a) => !a.isLeaf).map((a) => a.id));
  }, [accounts]);

  const visible = useMemo(
    () => accounts.filter((a) => showInactive || a.isActive !== false),
    [accounts, showInactive],
  );

  const presentCats = useMemo(() => {
    const set = new Set(accounts.map((a) => a.category));
    return CATEGORY_ORDER.filter((c) => set.has(c));
  }, [accounts]);

  const q = keyword.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!q) return visible;
    return visible.filter(
      (a) =>
        a.code.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        (a.mnemonic ?? '').toLowerCase().includes(q),
    );
  }, [visible, q]);

  const countByCat = useMemo(() => {
    const m = new Map<string, number>();
    matches.forEach((a) => m.set(a.category, (m.get(a.category) ?? 0) + 1));
    return m;
  }, [matches]);

  // 当前页签不存在于账套时回落到第一个；搜索时若当前页签无结果，自动跳到第一个有结果的页签
  useEffect(() => {
    if (presentCats.length === 0) return;
    if (!presentCats.includes(activeCat)) {
      setActiveCat(presentCats[0]);
      return;
    }
    if (q && !countByCat.get(activeCat)) {
      const hit = presentCats.find((c) => countByCat.get(c));
      if (hit) setActiveCat(hit);
    }
  }, [presentCats, activeCat, q, countByCat]);

  const treeData = useMemo<AccountNode[]>(() => {
    const inCat = matches.filter((a) => a.category === activeCat);
    // 搜索时退化为平铺列表：避免父级被过滤掉导致子级"消失"
    if (q) return inCat.map((a) => ({ ...a, children: undefined }));
    const map = new Map<number, AccountNode>();
    inCat.forEach((a) => map.set(a.id, { ...a, children: undefined }));
    const roots: AccountNode[] = [];
    inCat.forEach((a) => {
      const node = map.get(a.id)!;
      const parent = a.parentId != null ? map.get(a.parentId) : undefined;
      if (parent) parent.children = [...(parent.children ?? []), node];
      else roots.push(node);
    });
    return roots;
  }, [matches, activeCat, q]);

  const stats = useMemo(() => {
    const leaves = accounts.filter((a) => a.isLeaf).length;
    const inactive = accounts.filter((a) => a.isActive === false).length;
    return { total: accounts.length, leaves, inactive };
  }, [accounts]);

  // ---------------- 打开新增 / 编辑 ----------------
  const fetchUsage = async (id: number): Promise<Usage> => {
    const { data } = await api.get(`/accounts/${id}/usage`);
    const u = (data ?? {}) as Partial<Usage>;
    return {
      entryCount: Number(u.entryCount ?? 0),
      childCount: Number(u.childCount ?? 0),
      hasOpening: !!u.hasOpening,
      assetCount: Number(u.assetCount ?? 0),
      hasData: !!u.hasData,
    };
  };

  const openCreateTop = async () => {
    if (!bookId) return;
    setOpening(true);
    try {
      const { data } = await api.get('/accounts/next-code', { params: { bookId } });
      setEditor({
        mode: 'create',
        parent: null,
        category: activeCat,
        suggestedCode: String(data?.code ?? ''),
        codeLength: Number(data?.codeLength) || segs[0],
        inherit: false,
      });
    } catch {
      setEditor({
        mode: 'create',
        parent: null,
        category: activeCat,
        suggestedCode: '',
        codeLength: segs[0],
        inherit: false,
      });
    } finally {
      setOpening(false);
    }
  };

  const openCreateChild = async (parent: Account) => {
    if (!bookId) return;
    setOpening(true);
    try {
      let inherit = false;
      if (parent.isLeaf) {
        const u = await fetchUsage(parent.id);
        if (u.hasData) {
          const ok = await new Promise<boolean>((resolve) => {
            Modal.confirm({
              title: '上级科目已有数据',
              content: `上级科目「${parent.code} ${parent.name}」已有数据（${usageText(u)}），新增下级后这些数据将转移到新科目，且新科目继承上级的辅助核算、数量、外币设置。是否继续？`,
              okText: '继续',
              cancelText: '取消',
              onOk: () => resolve(true),
              onCancel: () => resolve(false),
            });
          });
          if (!ok) return;
          inherit = true;
        }
      }
      const { data } = await api.get('/accounts/next-code', {
        params: { bookId, parentId: parent.id },
      });
      setEditor({
        mode: 'create',
        parent,
        category: parent.category,
        suggestedCode: String(data?.code ?? ''),
        codeLength: Number(data?.codeLength) || codeLengthAt(segs, parent.level + 1),
        inherit,
      });
    } catch (e) {
      message.error(errorMessage(e, '获取下级科目编码失败'));
    } finally {
      setOpening(false);
    }
  };

  const openEdit = async (account: Account) => {
    setOpening(true);
    try {
      const usage = await fetchUsage(account.id);
      setEditor({
        mode: 'edit',
        account,
        parent: account.parentId != null ? (byId.get(account.parentId) ?? null) : null,
        usage,
        codeLength: codeLengthAt(segs, account.level),
      });
    } catch (e) {
      message.error(errorMessage(e, '获取科目使用情况失败'));
    } finally {
      setOpening(false);
    }
  };

  // ---------------- 启用 / 停用 / 删除 ----------------
  const patchActive = async (a: Account, isActive: boolean) => {
    try {
      await api.patch(`/accounts/${a.id}`, { isActive });
      message.success(
        isActive
          ? a.parentId != null
            ? `已启用「${a.code} ${a.name}」（上级科目一并启用）`
            : `已启用「${a.code} ${a.name}」`
          : `已停用「${a.code} ${a.name}」`,
      );
      reload();
    } catch (e) {
      message.error(errorMessage(e, isActive ? '启用失败' : '停用失败'));
    }
  };

  const toggleActive = (a: Account) => {
    if (a.isActive === false) {
      void patchActive(a, true);
      return;
    }
    Modal.confirm({
      title: `停用科目「${a.code} ${a.name}」？`,
      content: a.isLeaf
        ? '停用后该科目不能再用于录入凭证；有余额的科目不能停用。'
        : '停用后该科目及其全部下级科目将一并停用，不能再用于录入凭证；有余额的科目不能停用。',
      okText: '停用',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => patchActive(a, false),
    });
  };

  const remove = async (a: Account) => {
    try {
      await api.delete(`/accounts/${a.id}`);
      message.success(`已删除「${a.code} ${a.name}」`);
      reload();
    } catch (e) {
      message.error(errorMessage(e, '删除科目失败'));
    }
  };

  // ---------------- 导入 / 导出 ----------------
  const doExport = async () => {
    const rows = [...accounts].sort((a, b) => a.code.localeCompare(b.code));
    try {
      await exportExcel<Account>(
        `会计科目${book?.name ? `_${book.name}` : ''}`,
        '会计科目',
        [
          { header: '科目编码', value: 'code', width: 14 },
          { header: '科目名称', value: 'name', width: 24 },
          { header: '助记码', value: (r) => r.mnemonic ?? '', width: 12 },
          { header: '类别', value: (r) => ACCOUNT_CATEGORY_LABEL[r.category] ?? r.category, width: 8 },
          { header: '余额方向', value: (r) => sideLabel(r.balanceSide), width: 10 },
          {
            header: '辅助核算',
            value: (r) => balanceAux(r.auxFlags).map(aux.labelOf).join('、'),
            width: 24,
          },
          { header: '计量单位', value: (r) => (r.isQuantity ? (r.unit ?? '') : ''), width: 10 },
          { header: '币别', value: (r) => (r.isForeign ? (r.currencyCode ?? '') : ''), width: 8 },
          { header: '状态', value: (r) => (r.isActive === false ? '停用' : '启用'), width: 8 },
        ],
        rows,
      );
    } catch (e) {
      message.error(errorMessage(e, '导出失败'));
    }
  };

  const downloadTemplate = async () => {
    type Row = Record<string, string>;
    const headers = ['科目编码', '科目名称', '类别', '余额方向', '辅助核算', '计量单位', '币别', '助记码'];
    const sample: Row[] = [
      {
        科目编码: '1122',
        科目名称: '应收账款',
        类别: '资产',
        余额方向: '借',
        辅助核算: '客户',
        计量单位: '',
        币别: '',
        助记码: 'YSZK',
      },
      {
        科目编码: '100201',
        科目名称: '美元户',
        类别: '',
        余额方向: '借',
        辅助核算: '',
        计量单位: '',
        币别: 'USD',
        助记码: 'MYH',
      },
      {
        科目编码: '140301',
        科目名称: '钢材',
        类别: '',
        余额方向: '借',
        辅助核算: '存货、项目',
        计量单位: '吨',
        币别: '',
        助记码: 'GC',
      },
    ];
    try {
      await exportExcel<Row>(
        '会计科目导入模板',
        '会计科目',
        headers.map((h) => ({ header: h, value: (r: Row) => r[h], width: h === '科目名称' ? 20 : 12 })),
        sample,
      );
    } catch (e) {
      message.error(errorMessage(e, '下载模板失败'));
    }
  };

  const doImport = async (file: File) => {
    if (!bookId) return;
    setImporting(true);
    try {
      const raw = await readExcel(file);
      const rows = raw
        .map((r) => ({
          code: (r['科目编码'] ?? '').trim(),
          name: (r['科目名称'] ?? '').trim(),
          category: (r['类别'] ?? '').trim() || undefined,
          balanceSide: (r['余额方向'] ?? '').trim() || undefined,
          auxNames: (r['辅助核算'] ?? '')
            .split(/[、,，/]/)
            .map((s) => s.trim())
            .filter(Boolean),
          unit: (r['计量单位'] ?? '').trim() || undefined,
          currencyCode: (r['币别'] ?? '').trim().toUpperCase() || undefined,
          mnemonic: (r['助记码'] ?? '').trim() || undefined,
        }))
        .filter((r) => r.code || r.name);
      if (rows.length === 0) {
        message.warning('文件中没有可导入的科目，请使用导入模板填写');
        return;
      }
      const { data } = await api.post('/accounts/import', { bookId, rows });
      const result: ImportResult = {
        created: Number(data?.created ?? 0),
        skipped: Number(data?.skipped ?? 0),
        errors: Array.isArray(data?.errors) ? data.errors : [],
      };
      setImportOpen(false);
      setImportResult(result);
      reload();
    } catch (e) {
      message.error(errorMessage(e, '导入失败，请检查文件格式'));
    } finally {
      setImporting(false);
    }
  };

  // ---------------- 表格列 ----------------
  const maxLevel = segs.length;
  const opLink = (
    label: string,
    onClick: () => void,
    opts: { disabled?: boolean; hint?: string; danger?: boolean } = {},
  ): ReactNode => {
    const btn = (
      <Button
        type="link"
        size="small"
        danger={opts.danger}
        disabled={opts.disabled}
        onClick={onClick}
        style={{ paddingInline: 4 }}
      >
        {label}
      </Button>
    );
    return opts.disabled && opts.hint ? <Tooltip title={opts.hint}>{btn}</Tooltip> : btn;
  };

  const columns: ColumnsType<AccountNode> = [
    {
      title: '科目编码',
      dataIndex: 'code',
      width: 180,
      render: (v: string, r) => (
        <span style={{ fontFamily: MONO, color: r.isActive === false ? '#bfbfbf' : undefined }}>{v}</span>
      ),
    },
    {
      title: '科目名称',
      dataIndex: 'name',
      render: (v: string, r) => (
        <Space size={6}>
          <span
            style={{
              fontWeight: r.isLeaf ? 400 : 600,
              color: r.isActive === false ? '#bfbfbf' : undefined,
            }}
          >
            {v}
          </span>
          {!r.isLeaf && <Tag style={{ marginInlineEnd: 0 }}>汇总</Tag>}
          {r.isActive === false && <Tag style={{ marginInlineEnd: 0 }}>停用</Tag>}
        </Space>
      ),
    },
    {
      title: '助记码',
      dataIndex: 'mnemonic',
      width: 100,
      render: (v?: string | null) => (v ? v : <Text type="secondary">—</Text>),
    },
    {
      title: '余额方向',
      dataIndex: 'balanceSide',
      width: 80,
      align: 'center',
      render: sideLabel,
    },
    {
      title: '辅助核算',
      dataIndex: 'auxFlags',
      width: 200,
      render: (flags: string[]) => {
        const list = balanceAux(flags);
        if (list.length === 0) return <Text type="secondary">—</Text>;
        return (
          <Space size={4} wrap>
            {list.map((x) => (
              <Tag key={x} color="blue" style={{ marginInlineEnd: 0 }}>
                {aux.labelOf(x)}
              </Tag>
            ))}
          </Space>
        );
      },
    },
    {
      title: '现金科目',
      dataIndex: 'auxFlags',
      width: 80,
      align: 'center',
      render: (flags: string[]) =>
        (flags ?? []).includes(CASH_FLAG) ? (
          <Tag color="green" style={{ marginInlineEnd: 0 }}>
            是
          </Tag>
        ) : (
          <Text type="secondary">—</Text>
        ),
    },
    {
      title: '数量核算',
      dataIndex: 'unit',
      width: 90,
      align: 'center',
      render: (_: unknown, r) =>
        r.isQuantity ? r.unit || '是' : <Text type="secondary">—</Text>,
    },
    {
      title: '外币核算',
      dataIndex: 'currencyCode',
      width: 90,
      align: 'center',
      render: (_: unknown, r) =>
        r.isForeign ? r.currencyCode || '是' : <Text type="secondary">—</Text>,
    },
    {
      title: '状态',
      dataIndex: 'isActive',
      width: 70,
      align: 'center',
      render: (v?: boolean) => (v === false ? <Tag>停用</Tag> : <Tag color="success">启用</Tag>),
    },
    {
      title: '操作',
      key: 'op',
      width: 230,
      render: (_: unknown, r) => {
        const inactive = r.isActive === false;
        const atMax = r.level >= maxLevel;
        return (
          <Space size={0} split={<span style={{ color: '#f0f0f0' }}>|</span>}>
            {opLink('新增下级', () => void openCreateChild(r), {
              disabled: !canWrite || inactive || atMax || opening,
              hint: !canWrite
                ? writeHint
                : inactive
                  ? '停用科目不能新增下级'
                  : atMax
                    ? `编码规则 ${codeRule} 最多 ${maxLevel} 级`
                    : undefined,
            })}
            {opLink('编辑', () => void openEdit(r), {
              disabled: !canWrite || opening,
              hint: !canWrite ? writeHint : undefined,
            })}
            {opLink(inactive ? '启用' : '停用', () => toggleActive(r), {
              disabled: !canWrite,
              hint: !canWrite ? writeHint : undefined,
            })}
            {canWrite ? (
              <Popconfirm
                title={`删除科目「${r.code} ${r.name}」？`}
                description="有下级、凭证、期初或固定资产引用的科目不能删除"
                okText="删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => remove(r)}
              >
                <Button type="link" size="small" danger style={{ paddingInline: 4 }}>
                  删除
                </Button>
              </Popconfirm>
            ) : (
              opLink('删除', () => {}, { disabled: true, danger: true, hint: writeHint })
            )}
          </Space>
        );
      },
    },
  ];

  const writeBtn = (node: ReactNode) =>
    canWrite ? node : <Tooltip title={writeHint}>{node}</Tooltip>;

  return (
    <div style={{ padding: 24 }}>
      <PageHeader
        title="会计科目"
        description={
          accounts.length
            ? `共 ${stats.total} 个科目（明细 ${stats.leaves} 个${stats.inactive ? `，停用 ${stats.inactive} 个` : ''}）· 编码规则 ${codeRule} · 仅明细科目可用于凭证分录`
            : '科目表由账套初始化生成，按类别分页、按级次树形展示'
        }
      />

      <Card size="small" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <Space wrap size={12}>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索编码 / 名称 / 助记码"
              style={{ width: 240 }}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <Checkbox checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)}>
              显示停用科目
            </Checkbox>
          </Space>
          <Space wrap size={8}>
            {writeBtn(
              <Button
                type="primary"
                icon={<PlusOutlined />}
                disabled={!canWrite || presentCats.length === 0 || opening}
                onClick={() => void openCreateTop()}
              >
                新增科目
              </Button>,
            )}
            {writeBtn(
              <Button icon={<UploadOutlined />} disabled={!canWrite} onClick={() => setImportOpen(true)}>
                导入
              </Button>,
            )}
            <Button
              icon={<DownloadOutlined />}
              disabled={accounts.length === 0}
              onClick={() => void doExport()}
            >
              导出
            </Button>
            <Button icon={<SettingOutlined />} disabled={!bookReady} onClick={() => setRuleOpen(true)}>
              编码规则
            </Button>
          </Space>
        </div>
      </Card>

      {error && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={`科目表加载失败：${error}`}
          action={
            <Button size="small" onClick={reload}>
              重试
            </Button>
          }
        />
      )}

      <Card size="small">
        {presentCats.length > 0 && (
          <Tabs
            activeKey={activeCat}
            onChange={setActiveCat}
            items={presentCats.map((c) => ({
              key: c,
              label: (
                <span>
                  <span>{ACCOUNT_CATEGORY_LABEL[c]}</span>
                  {q ? (
                    <Text type="secondary" style={{ marginInlineStart: 4 }}>
                      ({countByCat.get(c) ?? 0})
                    </Text>
                  ) : null}
                </span>
              ),
            }))}
            style={{ marginBottom: 8 }}
          />
        )}
        <Table
          rowKey="id"
          dataSource={treeData}
          columns={columns}
          loading={loading}
          pagination={false}
          size="small"
          expandable={{
            expandedRowKeys: expandedKeys,
            onExpandedRowsChange: (keys) => setExpandedKeys([...keys]),
          }}
          scroll={{ x: 1100, y: 'calc(100vh - 360px)' }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  !bookReady
                    ? bookNotReadyHint()
                    : q
                      ? '没有匹配的科目，试试其他关键字'
                      : accounts.length === 0
                        ? '该账套暂无科目'
                        : '该类别下暂无科目'
                }
              />
            ),
          }}
        />
      </Card>

      {editor && bookId != null && (
        <AccountFormModal
          editor={editor}
          bookId={bookId}
          codeRule={codeRule}
          auxOptions={aux.options}
          labelOf={aux.labelOf}
          currencies={currencies}
          onCancel={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            reload();
          }}
        />
      )}

      {ruleOpen && bookId != null && (
        <CodeRuleModal
          bookId={bookId}
          current={codeRule}
          onCancel={() => setRuleOpen(false)}
          onSaved={(r) => {
            setRuleOpen(false);
            setCodeRule(r);
            loadBookRule();
          }}
        />
      )}

      <Modal
        title="导入会计科目"
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        footer={null}
        destroyOnHidden
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          <ul style={{ paddingInlineStart: 18, margin: 0 }}>
            <li>按编码规则 {codeRule} 自动识别级次与上级科目，上级须已存在或在同一文件中</li>
            <li>一级科目须填写类别（资产/负债/共同/权益/成本/损益），下级继承上级类别</li>
            <li>辅助核算填类别名称，多个用「、」分隔；填写计量单位即启用数量核算，填写币别即启用外币核算</li>
            <li>编码已存在的科目将跳过，不会覆盖</li>
          </ul>
        </Typography.Paragraph>
        <Space>
          <Button icon={<DownloadOutlined />} onClick={() => void downloadTemplate()}>
            下载模板
          </Button>
          <Upload
            accept=".xlsx"
            showUploadList={false}
            beforeUpload={(file) => {
              void doImport(file as unknown as File);
              return false;
            }}
          >
            <Button type="primary" icon={<UploadOutlined />} loading={importing}>
              选择 Excel 文件导入
            </Button>
          </Upload>
        </Space>
      </Modal>

      <Modal
        title="导入结果"
        open={importResult != null}
        onCancel={() => setImportResult(null)}
        footer={
          <Button type="primary" onClick={() => setImportResult(null)}>
            知道了
          </Button>
        }
        destroyOnHidden
      >
        {importResult && (
          <>
            <Alert
              type={importResult.errors.length ? 'warning' : 'success'}
              showIcon
              style={{ marginBottom: 12 }}
              message={`新增 ${importResult.created} 个，跳过 ${importResult.skipped} 个（编码已存在），错误 ${importResult.errors.length} 行`}
            />
            {importResult.errors.length > 0 && (
              <Table
                rowKey={(r) => `${r.row}-${r.message}`}
                size="small"
                pagination={false}
                scroll={{ y: 300 }}
                dataSource={importResult.errors}
                columns={[
                  { title: 'Excel 行号', dataIndex: 'row', width: 100 },
                  { title: '错误原因', dataIndex: 'message' },
                ]}
              />
            )}
          </>
        )}
      </Modal>
    </div>
  );
}

// ======================= 新增 / 编辑科目 =======================

interface AccountFormModalProps {
  editor: EditorState;
  bookId: number;
  codeRule: string;
  auxOptions: { value: string; label: string }[];
  labelOf: (code: string) => string;
  currencies: Currency[];
  onCancel: () => void;
  onSaved: () => void;
}

function AccountFormModal({
  editor,
  bookId,
  codeRule,
  auxOptions,
  labelOf,
  currencies,
  onCancel,
  onSaved,
}: AccountFormModalProps) {
  const [form] = Form.useForm<FormValues>();
  const [saving, setSaving] = useState(false);
  const isQuantity = Form.useWatch('isQuantity', form);
  const isForeign = Form.useWatch('isForeign', form);

  const isEdit = editor.mode === 'edit';
  const account = isEdit ? editor.account : null;
  const parent = editor.parent;
  const usage = isEdit ? editor.usage : null;
  const inherit = editor.mode === 'create' && editor.inherit;
  const isTopCreate = editor.mode === 'create' && !parent;

  // 被禁用字段的原因（后端仍会校验）
  const codeLockReason = usage
    ? [
        usage.childCount > 0 ? '有下级科目' : '',
        usage.entryCount > 0 ? '已有凭证' : '',
        usage.hasOpening ? '已录入期初' : '',
      ]
        .filter(Boolean)
        .join('、')
    : '';
  const auxLockReason = inherit
    ? '继承上级科目的辅助核算设置'
    : account && !account.isLeaf
      ? '汇总科目不能设置辅助核算，请在明细科目上设置'
      : usage && (usage.entryCount > 0 || usage.hasOpening)
        ? '科目已有凭证/期初，不能修改辅助核算'
        : '';
  const currencyLockReason = inherit
    ? '继承上级科目的外币核算设置'
    : usage && usage.entryCount > 0 && account?.isForeign
      ? '科目已有凭证，不能更换币别'
      : '';

  const initialValues = useMemo<FormValues>(() => {
    if (account) {
      return {
        code: account.code,
        name: account.name,
        mnemonic: account.mnemonic ?? '',
        category: account.category,
        balanceSide: account.balanceSide,
        auxFlags: balanceAux(account.auxFlags),
        isCash: account.auxFlags.includes(CASH_FLAG),
        isQuantity: !!account.isQuantity,
        unit: account.unit ?? '',
        isForeign: !!account.isForeign,
        currencyCode: account.currencyCode ?? undefined,
      };
    }
    const category = editor.mode === 'create' ? editor.category : 'ASSET';
    const base: FormValues = {
      code: editor.mode === 'create' ? editor.suggestedCode : '',
      name: '',
      mnemonic: '',
      category,
      balanceSide: parent ? parent.balanceSide : defaultSide(category),
      auxFlags: [],
      isCash: parent ? parent.auxFlags.includes(CASH_FLAG) : false,
      isQuantity: false,
      unit: '',
      isForeign: false,
      currencyCode: undefined,
    };
    if (inherit && parent) {
      base.auxFlags = balanceAux(parent.auxFlags);
      base.isQuantity = !!parent.isQuantity;
      base.unit = parent.unit ?? '';
      base.isForeign = !!parent.isForeign;
      base.currencyCode = parent.currencyCode ?? undefined;
    }
    return base;
    // 打开弹窗时计算一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 辅助核算选项：启用中的类别 + 当前已挂但已停用的类别（只读显示）
  const auxChoices = useMemo(() => {
    const opts = auxOptions.map((o) => ({ ...o, disabled: false }));
    for (const code of initialValues.auxFlags) {
      if (!opts.some((o) => o.value === code)) {
        opts.push({ value: code, label: `${labelOf(code)}（已停用）`, disabled: true });
      }
    }
    return opts;
  }, [auxOptions, initialValues.auxFlags, labelOf]);

  const currencyChoices = useMemo(() => {
    const list = currencies
      .filter((c) => !c.isBase && c.isActive !== false)
      .map((c) => ({ value: c.code, label: `${c.code} ${c.name}` }));
    const cur = initialValues.currencyCode;
    if (cur && !list.some((o) => o.value === cur)) list.push({ value: cur, label: cur });
    return list;
  }, [currencies, initialValues.currencyCode]);

  const codeLength = editor.codeLength;
  const prefix = parent?.code ?? '';

  const submit = async () => {
    let v: FormValues;
    try {
      v = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      const common = {
        name: v.name.trim(),
        mnemonic: v.mnemonic?.trim() || null,
        balanceSide: v.balanceSide,
        isCash: !!v.isCash,
      };
      if (editor.mode === 'create') {
        const body: Record<string, unknown> = {
          bookId,
          code: v.code.trim(),
          ...common,
          mnemonic: v.mnemonic?.trim() || undefined,
          auxFlags: v.auxFlags ?? [],
          isQuantity: !!v.isQuantity,
          unit: v.isQuantity ? v.unit?.trim() : undefined,
          isForeign: !!v.isForeign,
          currencyCode: v.isForeign ? v.currencyCode : undefined,
        };
        if (parent) body.parentId = parent.id;
        else body.category = v.category;
        const { data } = await api.post('/accounts', body);
        if (data?.migratedFromParent) {
          message.success(`已将上级科目数据转移到 ${data.code ?? body.code} ${data.name ?? common.name}`);
        } else {
          message.success('科目已新增');
        }
      } else {
        const acc = editor.account;
        const body: Record<string, unknown> = {
          ...common,
          isQuantity: !!v.isQuantity,
          unit: v.isQuantity ? v.unit?.trim() : null,
          isForeign: !!v.isForeign,
        };
        if (!codeLockReason && v.code.trim() !== acc.code) body.code = v.code.trim();
        if (!auxLockReason) body.auxFlags = v.auxFlags ?? [];
        if (!currencyLockReason) body.currencyCode = v.isForeign ? v.currencyCode : null;
        await api.patch(`/accounts/${acc.id}`, body);
        message.success('科目已保存');
      }
      onSaved();
    } catch (e) {
      message.error(errorMessage(e, isEdit ? '保存科目失败' : '新增科目失败'));
    } finally {
      setSaving(false);
    }
  };

  const title = isEdit
    ? `编辑科目：${account!.code} ${account!.name}`
    : parent
      ? '新增下级科目'
      : '新增科目';

  return (
    <Modal
      title={title}
      open
      onCancel={onCancel}
      onOk={() => void submit()}
      confirmLoading={saving}
      okText="保存"
      cancelText="取消"
      width={620}
      destroyOnHidden
    >
      {inherit && parent && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={`上级科目「${parent.code} ${parent.name}」的数据将转移到新科目，辅助核算、数量、外币设置继承上级且不可修改`}
        />
      )}
      {!inherit && editor.mode === 'create' && parent?.isLeaf && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={`新增下级后，「${parent.code} ${parent.name}」将变为汇总科目（仅用于汇总下级，不再直接录入期初/凭证${balanceAux(parent.auxFlags).length ? `，原挂的「${balanceAux(parent.auxFlags).map(labelOf).join('、')}」辅助核算也将清空` : ''}），请在新下级科目上录入。`}
        />
      )}
      {usage && usage.hasData && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={`该科目已有${usageText(usage)}，部分字段不能修改`}
        />
      )}
      <Form<FormValues>
        form={form}
        layout="horizontal"
        labelCol={{ span: 5 }}
        wrapperCol={{ span: 18 }}
        initialValues={initialValues}
        onValuesChange={(changed) => {
          if (isTopCreate && changed.category) {
            form.setFieldsValue({ balanceSide: defaultSide(changed.category as string) });
          }
        }}
      >
        {parent && (
          <Form.Item label="上级科目">
            <Input value={`${parent.code} ${parent.name}`} disabled />
          </Form.Item>
        )}
        <Form.Item
          label="科目编码"
          name="code"
          tooltip={codeLockReason ? `${codeLockReason}，不能修改编码` : undefined}
          extra={
            codeLockReason
              ? `${codeLockReason}，不能修改编码`
              : `编码规则 ${codeRule}，本级共 ${codeLength} 位${prefix ? `（以上级编码 ${prefix} 开头）` : ''}`
          }
          rules={[
            { required: true, whitespace: true, message: '请输入科目编码' },
            {
              validator: (_, value: string) => {
                const s = String(value ?? '').trim();
                if (!s || codeLockReason) return Promise.resolve();
                if (!/^\d+$/.test(s)) return Promise.reject(new Error('科目编码只能是数字'));
                if (prefix && !s.startsWith(prefix)) {
                  return Promise.reject(new Error(`下级科目编码应以 ${prefix} 开头`));
                }
                if (s.length !== codeLength) {
                  return Promise.reject(new Error(`本级科目编码应为 ${codeLength} 位`));
                }
                return Promise.resolve();
              },
            },
          ]}
        >
          <Input
            maxLength={codeLength}
            disabled={!!codeLockReason}
            style={{ fontFamily: MONO }}
            placeholder={`${codeLength} 位数字`}
          />
        </Form.Item>
        <Form.Item
          label="科目名称"
          name="name"
          rules={[{ required: true, whitespace: true, message: '请输入科目名称' }]}
        >
          <Input maxLength={50} placeholder="如：应收账款" />
        </Form.Item>
        <Form.Item label="助记码" name="mnemonic">
          <Input maxLength={20} placeholder="如：YSZK（可用于凭证中快速查找）" />
        </Form.Item>
        <Form.Item
          label="类别"
          name="category"
          extra={!isTopCreate ? '下级科目继承一级科目的类别' : undefined}
          rules={[{ required: true, message: '请选择科目类别' }]}
        >
          <Select
            disabled={!isTopCreate}
            options={CATEGORY_ORDER.map((c) => ({ value: c, label: ACCOUNT_CATEGORY_LABEL[c] }))}
          />
        </Form.Item>
        <Form.Item label="余额方向" name="balanceSide" rules={[{ required: true }]}>
          <Radio.Group>
            <Radio value="debit">借</Radio>
            <Radio value="credit">贷</Radio>
          </Radio.Group>
        </Form.Item>
        <Form.Item
          label="辅助核算"
          name="auxFlags"
          tooltip={auxLockReason || undefined}
          extra={auxLockReason || '勾选后，凭证与期初需按所选维度录入明细'}
        >
          <Checkbox.Group options={auxChoices} disabled={!!auxLockReason} />
        </Form.Item>
        <Form.Item
          label="现金类科目"
          name="isCash"
          valuePropName="checked"
          extra="凭证上需指定现金流量项目"
        >
          <Checkbox>是现金类科目（库存现金、银行存款、其他货币资金等）</Checkbox>
        </Form.Item>
        <Form.Item label="数量核算" style={{ marginBottom: 0 }}>
          <Space align="start" wrap>
            <Form.Item name="isQuantity" valuePropName="checked">
              <Checkbox disabled={inherit}>启用数量核算</Checkbox>
            </Form.Item>
            {isQuantity && (
              <Form.Item
                name="unit"
                rules={[{ required: true, whitespace: true, message: '请填写计量单位' }]}
              >
                <Input placeholder="计量单位，如：吨" maxLength={10} disabled={inherit} style={{ width: 160 }} />
              </Form.Item>
            )}
          </Space>
        </Form.Item>
        <Form.Item label="外币核算" style={{ marginBottom: 0 }}>
          <Space align="start" wrap>
            <Form.Item name="isForeign" valuePropName="checked">
              <Checkbox disabled={inherit}>启用外币核算</Checkbox>
            </Form.Item>
            {isForeign && (
              <Form.Item
                name="currencyCode"
                rules={[{ required: true, message: '请选择币别' }]}
                tooltip={currencyLockReason || undefined}
                extra={
                  currencyLockReason ||
                  (currencyChoices.length === 0 ? '暂无外币，请先在「币别」中新增' : undefined)
                }
              >
                <Select
                  placeholder="选择币别"
                  style={{ width: 200 }}
                  options={currencyChoices}
                  disabled={!!currencyLockReason}
                />
              </Form.Item>
            )}
          </Space>
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ======================= 编码规则 =======================

function CodeRuleModal({
  bookId,
  current,
  onCancel,
  onSaved,
}: {
  bookId: number;
  current: string;
  onCancel: () => void;
  onSaved: (rule: string) => void;
}) {
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);
  const segs = parseCodeRule(value);
  const levelNames = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

  const save = async () => {
    if (!segs) {
      message.error('编码规则格式不正确，应为用「-」分隔的数字，如 4-2-2-2');
      return;
    }
    const rule = segs.join('-');
    setSaving(true);
    try {
      await api.patch(`/books/${bookId}`, { codeRule: rule });
      message.success('编码规则已保存');
      onSaved(rule);
    } catch (e) {
      message.error(errorMessage(e, '保存编码规则失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="科目编码规则"
      open
      onCancel={onCancel}
      onOk={() => void save()}
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      okButtonProps={{ disabled: !segs || value.trim() === current }}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        每段数字表示该级科目编码新增的位数，例如 4-2-2-2 表示一级 4 位、二级 6 位、三级 8 位、四级 10 位。
        已有科目不符合新规则时无法保存。
      </Typography.Paragraph>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Input
          aria-label="编码规则"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/\s/g, ''))}
          placeholder="如 4-2-2-2"
          status={segs ? undefined : 'error'}
          style={{ fontFamily: MONO, width: 220 }}
        />
        {segs ? (
          <Table
            size="small"
            pagination={false}
            rowKey="level"
            dataSource={segs.map((n, i) => {
              const total = codeLengthAt(segs, i + 1);
              return {
                level: i + 1,
                seg: n,
                total,
                sample: '1001' .padEnd(total, '0').slice(0, total - 1) + '1',
              };
            })}
            columns={[
              { title: '级次', dataIndex: 'level', render: (l: number) => `${levelNames[l - 1] ?? l}级` },
              { title: '本级位数', dataIndex: 'seg' },
              { title: '编码总长', dataIndex: 'total' },
              {
                title: '示例',
                dataIndex: 'sample',
                render: (s: string) => <span style={{ fontFamily: MONO }}>{s}</span>,
              },
            ]}
          />
        ) : (
          <Text type="danger">格式不正确：应为用「-」分隔的 1~9 之间的数字，如 4-2-2-2</Text>
        )}
      </Space>
    </Modal>
  );
}
