import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Key } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  ExportOutlined,
  MinusCircleOutlined,
  PlusOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import api from '../api/client';
import PageHeader from '../components/PageHeader';
import { useBook } from '../context/BookContext';
import { useBookReady } from '../hooks/useBookReady';
import { useRole } from '../hooks/useRole';
import { useAuxCategories } from '../hooks/useAuxCategories';
import type { AuxCategory, AuxField, AuxItem } from '../hooks/useAuxCategories';
import { errorMessage, toArray } from '../lib/format';
import { exportExcel, readExcel } from '../lib/excel';
import type { ExcelColumn } from '../lib/excel';

const { Text } = Typography;

/** 系统预置类别顺序（与金蝶精斗云一致） */
const SYSTEM_ORDER = ['customer', 'supplier', 'employee', 'department', 'project', 'inventory', 'bank'];
const MAX_CUSTOM_FIELDS = 8;
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const SYSTEM_TIP = '系统预置类别不能修改或删除';
const ACTION_LABEL = { enable: '启用', disable: '停用', delete: '删除' } as const;

type StatusFilter = 'all' | 'active' | 'inactive';
type BatchAction = keyof typeof ACTION_LABEL;

interface BatchResult {
  ok: number[];
  failed: { id: number; message: string }[];
}

interface ImportResult {
  created: number;
  updated: number;
  errors: { row: number; message: string }[];
}

interface ItemFormValues {
  code?: string;
  name: string;
  extra?: Record<string, string | undefined>;
  remark?: string;
}

interface CategoryFormValues {
  name: string;
  fields?: { key?: string; label?: string }[];
}

/** 字段类型 aux:<类别编码> → 引用的类别编码（如职员「所属部门」引用部门） */
function refTypeOf(f: AuxField): string | null {
  return f.type && f.type.startsWith('aux:') ? f.type.slice(4) : null;
}

function isValidationError(e: unknown): boolean {
  return !!e && typeof e === 'object' && 'errorFields' in e;
}

function sortCategories(list: AuxCategory[]): AuxCategory[] {
  const rank = (c: AuxCategory) => {
    if (!c.isSystem) return SYSTEM_ORDER.length + 1;
    const i = SYSTEM_ORDER.indexOf(c.code);
    return i >= 0 ? i : SYSTEM_ORDER.length;
  };
  return [...list].sort(
    (a, b) => rank(a) - rank(b) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id,
  );
}

export default function Auxiliary() {
  const { bookId } = useBook();
  const { isReadOnly, canManageSettings } = useRole();
  const bookReady = useBookReady();
  const canWrite = !isReadOnly && canManageSettings && bookReady;
  const writeHint = !bookReady
    ? '请先在上方选择账套'
    : isReadOnly || !canManageSettings
      ? '当前角色为只读，仅系统管理员可维护辅助核算'
      : undefined;

  // ---------------- 类别 ----------------
  const {
    categories: rawCategories,
    loading: catLoading,
    error: catError,
    reload: reloadCategories,
  } = useAuxCategories(bookId);
  const categories = useMemo(() => sortCategories(rawCategories), [rawCategories]);
  const [selectedCode, setSelectedCode] = useState<string>();
  const category = useMemo(
    () => categories.find((c) => c.code === selectedCode),
    [categories, selectedCode],
  );

  useEffect(() => {
    if (categories.length === 0) return;
    if (!selectedCode || !categories.some((c) => c.code === selectedCode)) {
      setSelectedCode(categories[0].code);
    }
  }, [categories, selectedCode]);

  const fields = useMemo(() => category?.fields ?? [], [category]);

  // ---------------- 辅助项 ----------------
  const [items, setItems] = useState<AuxItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedRowKeys, setSelectedRowKeys] = useState<Key[]>([]);
  const [batching, setBatching] = useState(false);

  const loadItems = useCallback(async () => {
    if (!bookId || !selectedCode) {
      setItems([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.get('/auxiliary', {
        params: { bookId, auxType: selectedCode },
      });
      setItems(toArray(data) as AuxItem[]);
    } catch (e) {
      setItems([]);
      setError(errorMessage(e, '辅助核算项加载失败'));
    } finally {
      setLoading(false);
    }
  }, [bookId, selectedCode]);

  useEffect(() => {
    setSelectedRowKeys([]);
    void loadItems();
  }, [loadItems]);

  // 引用类字段需要的辅助项（如职员的所属部门 → 部门档案）
  const refTypesKey = useMemo(
    () =>
      Array.from(new Set(fields.map(refTypeOf).filter((t): t is string => !!t)))
        .sort()
        .join(','),
    [fields],
  );
  const [refItems, setRefItems] = useState<Record<string, AuxItem[]>>({});
  const loadRefItems = useCallback(async () => {
    const types = refTypesKey ? refTypesKey.split(',') : [];
    if (!bookId || types.length === 0) {
      setRefItems({});
      return;
    }
    const entries = await Promise.all(
      types.map(async (t) => {
        try {
          const { data } = await api.get('/auxiliary', { params: { bookId, auxType: t } });
          return [t, toArray(data) as AuxItem[]] as const;
        } catch {
          return [t, [] as AuxItem[]] as const;
        }
      }),
    );
    setRefItems(Object.fromEntries(entries));
  }, [bookId, refTypesKey]);

  useEffect(() => {
    void loadRefItems();
  }, [loadRefItems]);

  const refName = useCallback(
    (f: AuxField, v?: string | null) => {
      if (!v) return '';
      const t = refTypeOf(f);
      if (!t) return v;
      const hit = (refItems[t] ?? []).find((i) => String(i.id) === String(v));
      return hit ? hit.name : v;
    },
    [refItems],
  );

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return items.filter((i) => {
      if (statusFilter === 'active' && !i.isActive) return false;
      if (statusFilter === 'inactive' && i.isActive) return false;
      if (!q) return true;
      return i.code.toLowerCase().includes(q) || i.name.toLowerCase().includes(q);
    });
  }, [items, keyword, statusFilter]);

  /** 写操作后：刷新列表 + 左侧数量 */
  const refreshAll = () => {
    void loadItems();
    reloadCategories();
  };

  // ---------------- 新增 / 编辑辅助项 ----------------
  const [itemForm] = Form.useForm<ItemFormValues>();
  const [itemOpen, setItemOpen] = useState(false);
  const [editing, setEditing] = useState<AuxItem | null>(null);
  const [saving, setSaving] = useState(false);

  const fetchNextCode = useCallback(async () => {
    if (!bookId || !selectedCode) return;
    try {
      const { data } = await api.get('/auxiliary/next-code', {
        params: { bookId, auxType: selectedCode },
      });
      const code = (data as { code?: string } | undefined)?.code;
      if (code) itemForm.setFieldValue('code', code);
    } catch {
      /* 取不到建议编码时由用户手填 */
    }
  }, [bookId, selectedCode, itemForm]);

  const openCreate = () => {
    setEditing(null);
    itemForm.resetFields();
    setItemOpen(true);
    void fetchNextCode();
  };

  const openEdit = (r: AuxItem) => {
    setEditing(r);
    itemForm.resetFields();
    itemForm.setFieldsValue({
      code: r.code,
      name: r.name,
      extra: { ...(r.extra ?? {}) },
      remark: r.remark ?? '',
    });
    setItemOpen(true);
  };

  const saveItem = async (andNew: boolean) => {
    let values: ItemFormValues;
    try {
      values = await itemForm.validateFields();
    } catch (e) {
      if (isValidationError(e)) return;
      throw e;
    }
    const extra: Record<string, string> = {};
    for (const f of fields) {
      const v = values.extra?.[f.key];
      if (v != null && String(v).trim()) extra[f.key] = String(v).trim();
    }
    const body = {
      code: values.code?.trim() || undefined,
      name: values.name.trim(),
      extra,
      remark: values.remark?.trim() ?? '',
    };
    setSaving(true);
    try {
      if (editing) {
        await api.patch(`/auxiliary/${editing.id}`, body);
        message.success('已保存');
      } else {
        await api.post('/auxiliary', { bookId, auxType: selectedCode, ...body });
        message.success(`${category?.name ?? '辅助核算项'}「${body.name}」已新增`);
      }
      refreshAll();
      if (andNew && !editing) {
        itemForm.resetFields();
        void fetchNextCode();
      } else {
        setItemOpen(false);
      }
    } catch (e) {
      message.error(errorMessage(e, editing ? '保存失败' : '新增失败'));
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (r: AuxItem) => {
    try {
      await api.patch(`/auxiliary/${r.id}`, { isActive: !r.isActive });
      message.success(r.isActive ? '已停用' : '已启用');
      void loadItems();
    } catch (e) {
      message.error(errorMessage(e, r.isActive ? '停用失败' : '启用失败'));
    }
  };

  const removeItem = async (r: AuxItem) => {
    try {
      await api.delete(`/auxiliary/${r.id}`);
      message.success('已删除');
      refreshAll();
    } catch (e) {
      message.error(errorMessage(e, '删除失败，已被使用的辅助核算项可改为停用'));
    }
  };

  const batch = async (action: BatchAction) => {
    if (selectedRowKeys.length === 0) return;
    setBatching(true);
    try {
      const { data } = await api.post('/auxiliary/batch', {
        ids: selectedRowKeys.map(Number),
        action,
      });
      const res = (data ?? {}) as Partial<BatchResult>;
      const ok = res.ok?.length ?? 0;
      const failed = res.failed ?? [];
      if (failed.length === 0) {
        message.success(`已${ACTION_LABEL[action]} ${ok} 项`);
      } else {
        const byId = new Map(items.map((i) => [i.id, i]));
        Modal.warning({
          title: `批量${ACTION_LABEL[action]}：成功 ${ok} 项，失败 ${failed.length} 项`,
          width: 520,
          okText: '知道了',
          content: (
            <ul style={{ paddingLeft: 20, margin: 0, maxHeight: 300, overflow: 'auto' }}>
              {failed.map((f) => {
                const it = byId.get(f.id);
                return (
                  <li key={f.id}>
                    {it ? `${it.code} ${it.name}` : `#${f.id}`}：{f.message}
                  </li>
                );
              })}
            </ul>
          ),
        });
      }
      setSelectedRowKeys(failed.map((f) => f.id));
      refreshAll();
    } catch (e) {
      message.error(errorMessage(e, `批量${ACTION_LABEL[action]}失败`));
    } finally {
      setBatching(false);
    }
  };

  // ---------------- 类别维护 ----------------
  const [catForm] = Form.useForm<CategoryFormValues>();
  const [catOpen, setCatOpen] = useState(false);
  const [catEditing, setCatEditing] = useState<AuxCategory | null>(null);
  const [catSaving, setCatSaving] = useState(false);
  const catLocked = !canWrite || !category || category.isSystem;
  const catHint = writeHint ?? (category?.isSystem ? SYSTEM_TIP : undefined);

  const openCatCreate = () => {
    setCatEditing(null);
    catForm.resetFields();
    catForm.setFieldsValue({ name: '', fields: [] });
    setCatOpen(true);
  };

  const openCatEdit = () => {
    if (!category || category.isSystem) return;
    setCatEditing(category);
    catForm.resetFields();
    catForm.setFieldsValue({
      name: category.name,
      fields: category.fields.map((f) => ({ key: f.key, label: f.label })),
    });
    setCatOpen(true);
  };

  const saveCategory = async () => {
    let values: CategoryFormValues;
    try {
      values = await catForm.validateFields();
    } catch (e) {
      if (isValidationError(e)) return;
      throw e;
    }
    const name = values.name.trim();
    const fieldRows = (values.fields ?? [])
      .map((f) => ({ key: f.key, label: (f.label ?? '').trim() }))
      .filter((f) => f.label);
    setCatSaving(true);
    try {
      if (catEditing) {
        await api.patch(`/aux-categories/${catEditing.id}`, {
          name,
          fields: fieldRows.map((f) => (f.key ? { key: f.key, label: f.label } : { label: f.label })),
        });
        message.success('类别已保存');
      } else {
        const { data } = await api.post('/aux-categories', {
          bookId,
          name,
          fields: fieldRows.map((f) => ({ label: f.label })),
        });
        message.success(`类别「${name}」已新增`);
        const code = (data as { code?: string } | undefined)?.code;
        if (code) setSelectedCode(code);
      }
      setCatOpen(false);
      reloadCategories();
    } catch (e) {
      message.error(errorMessage(e, '保存类别失败'));
    } finally {
      setCatSaving(false);
    }
  };

  const removeCategory = async () => {
    if (!category || category.isSystem) return;
    try {
      await api.delete(`/aux-categories/${category.id}`);
      message.success(`类别「${category.name}」已删除`);
      setSelectedCode(undefined);
      reloadCategories();
    } catch (e) {
      message.error(errorMessage(e, '删除类别失败'));
    }
  };

  // ---------------- 导入 / 导出 ----------------
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  const doExport = async () => {
    if (!category) return;
    const columns: ExcelColumn<AuxItem>[] = [
      { header: '编码', value: 'code', width: 14 },
      { header: '名称', value: 'name', width: 28 },
      ...fields.map<ExcelColumn<AuxItem>>((f) => ({
        header: f.label,
        value: (r) => refName(f, r.extra?.[f.key]),
        width: 18,
      })),
      { header: '备注', value: (r) => r.remark ?? '', width: 24 },
      { header: '状态', value: (r) => (r.isActive ? '启用' : '停用'), width: 8 },
    ];
    try {
      await exportExcel(`辅助核算-${category.name}`, category.name, columns, filtered);
    } catch (e) {
      message.error(errorMessage(e, '导出失败'));
    }
  };

  const downloadTemplate = async () => {
    if (!category) return;
    const columns: ExcelColumn<Record<string, string>>[] = [
      { header: '编码', value: 'code', width: 14 },
      { header: '名称', value: 'name', width: 28 },
      ...fields.map<ExcelColumn<Record<string, string>>>((f) => ({
        header: f.label,
        value: f.key,
        width: 18,
      })),
      { header: '备注', value: 'remark', width: 24 },
    ];
    try {
      await exportExcel(`${category.name}导入模板`, category.name, columns, []);
    } catch (e) {
      message.error(errorMessage(e, '模板下载失败'));
    }
  };

  const doImport = async (file: File) => {
    if (!category || !bookId) return;
    setImporting(true);
    try {
      const sheet = await readExcel(file);
      if (sheet.length === 0) {
        message.warning('文件中没有数据行（第 1 行应为表头：编码、名称…）');
        return;
      }
      const localErrors: ImportResult['errors'] = [];
      const rows = sheet.map((r, idx) => {
        const extra: Record<string, string> = {};
        for (const f of fields) {
          const raw = (r[f.label] ?? '').trim();
          if (!raw) continue;
          const t = refTypeOf(f);
          if (!t) {
            extra[f.key] = raw;
            continue;
          }
          // 引用字段按名称或编码匹配档案，存 id
          const hit = (refItems[t] ?? []).find((i) => i.name === raw || i.code === raw);
          if (hit) extra[f.key] = String(hit.id);
          else localErrors.push({ row: idx + 2, message: `${f.label}「${raw}」不存在，已忽略该字段` });
        }
        return {
          code: (r['编码'] ?? '').trim() || undefined,
          name: (r['名称'] ?? '').trim(),
          extra,
          remark: r['备注'] != null ? r['备注'].trim() : undefined,
        };
      });
      const { data } = await api.post('/auxiliary/import', {
        bookId,
        auxType: category.code,
        rows,
      });
      const res = (data ?? {}) as Partial<ImportResult>;
      setImportResult({
        created: res.created ?? 0,
        updated: res.updated ?? 0,
        errors: [...localErrors, ...(res.errors ?? [])].sort((a, b) => a.row - b.row),
      });
      refreshAll();
    } catch (e) {
      message.error(errorMessage(e, '导入失败，请确认文件为 .xlsx 格式'));
    } finally {
      setImporting(false);
    }
  };

  // ---------------- 表格列 ----------------
  const columns: ColumnsType<AuxItem> = [
    {
      title: '编码',
      dataIndex: 'code',
      width: 120,
      sorter: (a, b) => a.code.localeCompare(b.code),
      render: (v: string) => <span style={{ fontFamily: MONO }}>{v}</span>,
    },
    { title: '名称', dataIndex: 'name', ellipsis: true },
    ...fields.map<ColumnsType<AuxItem>[number]>((f) => ({
      title: f.label,
      key: `extra.${f.key}`,
      ellipsis: true,
      render: (_: unknown, r: AuxItem) => refName(f, r.extra?.[f.key]),
    })),
    { title: '备注', dataIndex: 'remark', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'isActive',
      width: 80,
      render: (v: boolean) => (v ? <Tag color="green">启用</Tag> : <Tag>停用</Tag>),
    },
    {
      title: '操作',
      key: 'op',
      width: 170,
      render: (_: unknown, r: AuxItem) => (
        <Tooltip title={writeHint}>
          <Space size={0}>
            <Button type="link" size="small" disabled={!canWrite} onClick={() => openEdit(r)}>
              编辑
            </Button>
            <Button
              type="link"
              size="small"
              disabled={!canWrite}
              onClick={() => void toggleActive(r)}
            >
              {r.isActive ? '停用' : '启用'}
            </Button>
            <Popconfirm
              title={`确认删除「${r.name}」？`}
              description="已被凭证或期初引用的不能删除，可改为停用。"
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              disabled={!canWrite}
              onConfirm={() => removeItem(r)}
            >
              <Button type="link" size="small" danger disabled={!canWrite}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        </Tooltip>
      ),
    },
  ];

  return (
    <div style={{ padding: 24 }}>
      <PageHeader
        title="辅助核算"
        description="维护客户、供应商、职员、部门、项目、存货、银行账户及自定义类别档案；科目启用辅助核算后，录凭证时按类别选择"
      />

      {catError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={catError}
          action={
            <Button size="small" onClick={reloadCategories}>
              重试
            </Button>
          }
        />
      )}

      <Row gutter={16} wrap={false}>
        <Col flex="240px">
          <Card
            size="small"
            title="辅助核算类别"
            loading={catLoading && categories.length === 0}
            styles={{ body: { padding: 8 } }}
          >
            <Space size={4} style={{ marginBottom: 8, paddingInline: 4 }} wrap>
              <Tooltip title={writeHint}>
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  disabled={!canWrite}
                  onClick={openCatCreate}
                >
                  新增类别
                </Button>
              </Tooltip>
              <Tooltip title={catHint ?? '编辑类别'}>
                <Button
                  size="small"
                  icon={<EditOutlined />}
                  aria-label="编辑类别"
                  disabled={catLocked}
                  onClick={openCatEdit}
                />
              </Tooltip>
              <Tooltip title={catHint ?? '删除类别'}>
                <span>
                  <Popconfirm
                    title={`确认删除类别「${category?.name ?? ''}」？`}
                    description="类别下有辅助项或已被科目启用时不能删除。"
                    okText="删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    disabled={catLocked}
                    onConfirm={removeCategory}
                  >
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label="删除类别"
                      disabled={catLocked}
                    />
                  </Popconfirm>
                </span>
              </Tooltip>
            </Space>
            {categories.length === 0 && !catLoading ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无辅助核算类别" />
            ) : (
              <div role="listbox" aria-label="辅助核算类别">
                {categories.map((c) => {
                  const active = c.code === selectedCode;
                  return (
                    <div
                      key={c.code}
                      role="option"
                      aria-selected={active}
                      tabIndex={0}
                      onClick={() => setSelectedCode(c.code)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') setSelectedCode(c.code);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        background: active ? '#e6f4ff' : undefined,
                        color: active ? '#1677ff' : undefined,
                        fontWeight: active ? 500 : undefined,
                      }}
                    >
                      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {c.name}
                        {!c.isActive && <Tag style={{ marginInlineStart: 6 }}>停用</Tag>}
                      </span>
                      <Space size={4}>
                        {c.isSystem && (
                          <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                            系统
                          </Tag>
                        )}
                        <Text type="secondary" style={{ fontSize: 12 }} title="档案数量">
                          {c.itemCount ?? 0}
                        </Text>
                      </Space>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </Col>

        <Col flex="auto" style={{ minWidth: 0 }}>
          <Card
            size="small"
            title={category ? category.name : '辅助核算项'}
            extra={
              <Space wrap>
                <Tooltip title={writeHint}>
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    disabled={!canWrite || !category}
                    onClick={openCreate}
                  >
                    新增
                  </Button>
                </Tooltip>
                <Button
                  icon={<DownloadOutlined />}
                  disabled={!category}
                  onClick={() => void downloadTemplate()}
                >
                  下载模板
                </Button>
                <Tooltip title={writeHint}>
                  <span>
                    <Upload
                      accept=".xlsx"
                      showUploadList={false}
                      disabled={!canWrite || !category || importing}
                      beforeUpload={(file) => {
                        void doImport(file as unknown as File);
                        return false;
                      }}
                    >
                      <Button
                        icon={<UploadOutlined />}
                        loading={importing}
                        disabled={!canWrite || !category}
                      >
                        导入
                      </Button>
                    </Upload>
                  </span>
                </Tooltip>
                <Button
                  icon={<ExportOutlined />}
                  disabled={!category || filtered.length === 0}
                  onClick={() => void doExport()}
                >
                  导出
                </Button>
              </Space>
            }
          >
            <Space wrap size={12} style={{ marginBottom: 12 }}>
              <Input.Search
                allowClear
                placeholder="搜索编码 / 名称"
                style={{ width: 220 }}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
              <Segmented<StatusFilter>
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { label: '全部', value: 'all' },
                  { label: '启用', value: 'active' },
                  { label: '停用', value: 'inactive' },
                ]}
              />
              {selectedRowKeys.length > 0 && (
                <Space size={8}>
                  <Text type="secondary">已选 {selectedRowKeys.length} 项</Text>
                  <Button
                    size="small"
                    loading={batching}
                    disabled={!canWrite}
                    onClick={() => void batch('enable')}
                  >
                    批量启用
                  </Button>
                  <Button
                    size="small"
                    loading={batching}
                    disabled={!canWrite}
                    onClick={() => void batch('disable')}
                  >
                    批量停用
                  </Button>
                  <Popconfirm
                    title={`确认删除选中的 ${selectedRowKeys.length} 项？`}
                    description="已被使用的项不会被删除，可改为停用。"
                    okText="删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    disabled={!canWrite}
                    onConfirm={() => batch('delete')}
                  >
                    <Button size="small" danger loading={batching} disabled={!canWrite}>
                      批量删除
                    </Button>
                  </Popconfirm>
                </Space>
              )}
              {writeHint && <Text type="secondary">{writeHint}</Text>}
            </Space>

            {error && (
              <Alert
                type="error"
                showIcon
                style={{ marginBottom: 12 }}
                message={error}
                action={
                  <Button size="small" onClick={() => void loadItems()}>
                    重试
                  </Button>
                }
              />
            )}

            <Table<AuxItem>
              rowKey="id"
              size="small"
              dataSource={filtered}
              columns={columns}
              loading={loading}
              scroll={{ x: 'max-content' }}
              rowSelection={
                canWrite
                  ? { selectedRowKeys, onChange: (keys) => setSelectedRowKeys(keys) }
                  : undefined
              }
              pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (t) => `共 ${t} 条` }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      items.length > 0
                        ? '没有符合条件的辅助核算项'
                        : canWrite
                          ? `还没有${category?.name ?? '辅助核算项'}档案，点击「新增」或「导入」建立`
                          : `当前账套还没有${category?.name ?? '辅助核算项'}档案`
                    }
                  />
                ),
              }}
            />
          </Card>
        </Col>
      </Row>

      {/* 新增 / 编辑辅助项 */}
      <Modal
        title={`${editing ? '编辑' : '新增'}${category?.name ?? '辅助核算项'}`}
        open={itemOpen}
        onCancel={() => setItemOpen(false)}
        forceRender
        footer={[
          <Button key="cancel" onClick={() => setItemOpen(false)}>
            取消
          </Button>,
          ...(editing
            ? []
            : [
                <Button key="saveNew" loading={saving} onClick={() => void saveItem(true)}>
                  保存并新增
                </Button>,
              ]),
          <Button key="save" type="primary" loading={saving} onClick={() => void saveItem(false)}>
            保存
          </Button>,
        ]}
      >
        <Form form={itemForm} layout="vertical" requiredMark>
          <Row gutter={12}>
            <Col span={10}>
              <Form.Item
                name="code"
                label="编码"
                rules={[
                  { required: true, whitespace: true, message: '请填写编码' },
                  { max: 30, message: '编码不超过 30 个字符' },
                ]}
              >
                <Input placeholder="如 001" style={{ fontFamily: MONO }} />
              </Form.Item>
            </Col>
            <Col span={14}>
              <Form.Item
                name="name"
                label="名称"
                rules={[
                  { required: true, whitespace: true, message: '请填写名称' },
                  { max: 100, message: '名称不超过 100 个字符' },
                ]}
              >
                <Input placeholder="请输入名称" />
              </Form.Item>
            </Col>
            {fields.map((f) => {
              const t = refTypeOf(f);
              const current = String(editing?.extra?.[f.key] ?? '');
              return (
                <Col span={12} key={f.key}>
                  <Form.Item name={['extra', f.key]} label={f.label}>
                    {t ? (
                      <Select
                        allowClear
                        showSearch
                        optionFilterProp="label"
                        placeholder={`选择${f.label}`}
                        options={(refItems[t] ?? [])
                          .filter((i) => i.isActive || String(i.id) === current)
                          .map((i) => ({ value: String(i.id), label: `${i.code} ${i.name}` }))}
                      />
                    ) : (
                      <Input maxLength={200} placeholder={`请输入${f.label}`} />
                    )}
                  </Form.Item>
                </Col>
              );
            })}
            <Col span={24}>
              <Form.Item name="remark" label="备注" style={{ marginBottom: 0 }}>
                <Input.TextArea rows={2} maxLength={200} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>

      {/* 新增 / 编辑自定义类别 */}
      <Modal
        title={catEditing ? '编辑辅助核算类别' : '新增辅助核算类别'}
        open={catOpen}
        onOk={() => void saveCategory()}
        confirmLoading={catSaving}
        onCancel={() => setCatOpen(false)}
        okText="保存"
        cancelText="取消"
        forceRender
      >
        <Form form={catForm} layout="vertical" requiredMark>
          <Form.Item
            name="name"
            label="类别名称"
            rules={[
              { required: true, whitespace: true, message: '请填写类别名称' },
              { max: 20, message: '类别名称不超过 20 个字符' },
            ]}
          >
            <Input placeholder="如 渠道、门店" />
          </Form.Item>
          <Form.List name="fields">
            {(rows, { add, remove }) => (
              <>
                <div style={{ marginBottom: 8 }}>
                  <Text>自定义字段</Text>
                  <Text type="secondary">（最多 {MAX_CUSTOM_FIELDS} 个，作为档案的扩展属性）</Text>
                </div>
                {rows.map((row, idx) => (
                  <Space key={row.key} align="baseline" style={{ display: 'flex' }}>
                    <Form.Item name={[row.name, 'key']} hidden>
                      <Input />
                    </Form.Item>
                    <Form.Item
                      name={[row.name, 'label']}
                      rules={[
                        { required: true, whitespace: true, message: '请填写字段名称' },
                        { max: 20, message: '不超过 20 个字符' },
                      ]}
                      style={{ marginBottom: 8 }}
                    >
                      <Input placeholder={`字段 ${idx + 1} 名称`} style={{ width: 300 }} />
                    </Form.Item>
                    <Button
                      type="text"
                      size="small"
                      aria-label="删除字段"
                      icon={<MinusCircleOutlined />}
                      onClick={() => remove(row.name)}
                    />
                  </Space>
                ))}
                <Button
                  type="dashed"
                  icon={<PlusOutlined />}
                  disabled={rows.length >= MAX_CUSTOM_FIELDS}
                  onClick={() => add({ label: '' })}
                  block
                >
                  添加字段
                </Button>
              </>
            )}
          </Form.List>
        </Form>
      </Modal>

      {/* 导入结果 */}
      <Modal
        title="导入结果"
        open={importResult != null}
        onOk={() => setImportResult(null)}
        onCancel={() => setImportResult(null)}
        okText="知道了"
        cancelButtonProps={{ style: { display: 'none' } }}
      >
        {importResult && (
          <>
            <Space size={24} style={{ marginBottom: 12 }}>
              <Text>
                新增 <Text strong>{importResult.created}</Text> 条
              </Text>
              <Text>
                更新 <Text strong>{importResult.updated}</Text> 条
              </Text>
              <Text type={importResult.errors.length ? 'danger' : 'secondary'}>
                错误 {importResult.errors.length} 条
              </Text>
            </Space>
            {importResult.errors.length > 0 && (
              <ul style={{ paddingLeft: 20, margin: 0, maxHeight: 300, overflow: 'auto' }}>
                {importResult.errors.map((er, i) => (
                  <li key={`${er.row}-${i}`}>
                    第 {er.row} 行：{er.message}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Modal>
    </div>
  );
}
