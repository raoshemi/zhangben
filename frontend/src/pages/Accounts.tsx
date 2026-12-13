import { useEffect, useMemo, useState } from 'react';
import type { Key } from 'react';
import { Alert, Button, Card, Checkbox, Empty, Input, Modal, Select, Space, Table, Tag, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { SearchOutlined } from '@ant-design/icons';
import PageHeader from '../components/PageHeader';
import { useAccounts, type Account } from '../hooks/useAccounts';
import { useBook } from '../context/BookContext';
import api from '../api/client';
import {
  ACCOUNT_AUX_OPTIONS,
  ACCOUNT_CATEGORY_COLOR,
  ACCOUNT_CATEGORY_LABEL,
  AUX_TYPE_LABEL,
  errorMessage,
} from '../lib/format';

const { Text } = Typography;

interface AccountNode extends Account {
  children?: AccountNode[];
}

const categoryOptions = Object.entries(ACCOUNT_CATEGORY_LABEL).map(([value, label]) => ({
  value,
  label,
}));

export default function Accounts() {
  const { books, bookId, setBookId, loading: booksLoading } = useBook();
  const [keyword, setKeyword] = useState('');
  const [category, setCategory] = useState<string>();
  const [expandedKeys, setExpandedKeys] = useState<Key[]>([]);

  const { accounts, loading, error, reload } = useAccounts(bookId);
  const [auxTarget, setAuxTarget] = useState<Account | null>(null);
  const [auxValues, setAuxValues] = useState<string[]>([]);
  const [auxSaving, setAuxSaving] = useState(false);

  const openAux = (a: Account) => {
    setAuxTarget(a);
    // 现金流量是「现金科目」标记，不在辅助核算里编辑；保存时保留
    setAuxValues([...(a.auxFlags ?? [])].filter((x) => x !== 'cashflow'));
  };

  const saveAux = async () => {
    if (!auxTarget) return;
    setAuxSaving(true);
    try {
      const keepCash = (auxTarget.auxFlags ?? []).includes('cashflow');
      const flags = keepCash ? ['cashflow', ...auxValues] : auxValues;
      await api.patch(`/accounts/${auxTarget.id}`, { auxFlags: flags });
      message.success('辅助核算设置已保存');
      setAuxTarget(null);
      reload();
    } catch (e) {
      message.error(errorMessage(e, '保存辅助核算失败'));
    } finally {
      setAuxSaving(false);
    }
  };

  // 默认展开所有汇总科目，让「一级 → 明细」的层级关系一眼可见
  useEffect(() => {
    setExpandedKeys(accounts.filter((a) => !a.isLeaf).map((a) => a.id));
  }, [accounts]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return accounts.filter((a) => {
      const hitKeyword =
        !q || a.code.toLowerCase().includes(q) || a.name.toLowerCase().includes(q);
      const hitCategory = !category || a.category === category;
      return hitKeyword && hitCategory;
    });
  }, [accounts, keyword, category]);

  const treeData = useMemo<AccountNode[]>(() => {
    // 搜索/筛选时退化为平铺列表：避免父级被过滤掉导致子级"消失"
    if (keyword.trim() || category) return filtered.map((a) => ({ ...a, children: undefined }));
    const map = new Map<number, AccountNode>();
    accounts.forEach((a) => map.set(a.id, { ...a, children: undefined }));
    const roots: AccountNode[] = [];
    accounts.forEach((a) => {
      const node = map.get(a.id)!;
      const parent = a.parentId != null ? map.get(a.parentId) : undefined;
      if (parent) {
        parent.children = parent.children ? [...parent.children, node] : [node];
      } else {
        roots.push(node);
      }
    });
    return roots;
  }, [accounts, filtered, keyword, category]);

  const stats = useMemo(() => {
    const leaves = accounts.filter((a) => a.isLeaf);
    const withAux = accounts.filter((a) => a.auxFlags.length > 0);
    return { total: accounts.length, leaves: leaves.length, withAux: withAux.length };
  }, [accounts]);

  const columns: ColumnsType<AccountNode> = [
    {
      title: '科目编码',
      dataIndex: 'code',
      width: 160,
      render: (v: string) => (
        <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{v}</span>
      ),
    },
    {
      title: '科目名称',
      dataIndex: 'name',
      render: (v: string, r) => (
        <Space size={6}>
          <span style={{ fontWeight: r.isLeaf ? 400 : 600 }}>{v}</span>
          {!r.isLeaf && <Tag style={{ marginInlineEnd: 0 }}>汇总</Tag>}
        </Space>
      ),
    },
    {
      title: '类别',
      dataIndex: 'category',
      width: 90,
      render: (v: string) => (
        <Tag color={ACCOUNT_CATEGORY_COLOR[v]}>{ACCOUNT_CATEGORY_LABEL[v] ?? v}</Tag>
      ),
    },
    {
      title: '余额方向',
      dataIndex: 'balanceSide',
      width: 90,
      render: (v: string) => (v === 'debit' ? '借' : '贷'),
    },
    {
      title: '辅助核算',
      dataIndex: 'auxFlags',
      width: 280,
      render: (flags: string[], r: Account) => {
        const all = flags ?? [];
        const isCash = all.includes('cashflow');
        const balanceAux = all.filter((x) => x !== 'cashflow');
        return (
          <Space size={4} wrap>
            {isCash && (
              <Tag color="green" style={{ marginInlineEnd: 0 }}>
                现金科目
              </Tag>
            )}
            {balanceAux.map((x) => (
              <Tag key={x} color="blue" style={{ marginInlineEnd: 0 }}>
                {AUX_TYPE_LABEL[x] ?? x}
              </Tag>
            ))}
            {!isCash && balanceAux.length === 0 && (
              <Text type="secondary">—</Text>
            )}
            {r.isLeaf && (
              <Button size="small" type="link" onClick={() => openAux(r)}>
                设置
              </Button>
            )}
          </Space>
        );
      },
    },
    {
      title: '级次',
      dataIndex: 'level',
      width: 70,
      align: 'center',
    },
  ];

  return (
    <div style={{ padding: 24 }}>
      <PageHeader
        title="会计科目"
        description={
          accounts.length
            ? `共 ${stats.total} 个科目（明细 ${stats.leaves} 个，启用辅助核算 ${stats.withAux} 个）· 仅明细科目可用于凭证分录`
            : '科目表由账套初始化生成，按级次树形展示'
        }
      />


      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap size={12}>
          
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索科目编码 / 名称"
            style={{ width: 240 }}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <Select
            allowClear
            placeholder="科目类别"
            style={{ width: 140 }}
            value={category}
            onChange={setCategory}
            options={categoryOptions}
          />
          {(keyword || category) && (
            <Button
              onClick={() => {
                setKeyword('');
                setCategory(undefined);
              }}
            >
              清空筛选
            </Button>
          )}
        </Space>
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
          scroll={{ y: 'calc(100vh - 320px)' }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  books.length === 0
                    ? '暂无科目'
                    : keyword || category
                      ? '没有匹配的科目，试试清空筛选条件'
                      : '该账套暂无科目'
                }
              />
            ),
          }}
        />
      </Card>
      <Modal
        title={`设置辅助核算：${auxTarget ? `${auxTarget.code} ${auxTarget.name}` : ''}`}
        open={auxTarget != null}
        onCancel={() => setAuxTarget(null)}
        onOk={() => void saveAux()}
        confirmLoading={auxSaving}
        okText="保存"
        cancelText="取消"
        destroyOnHidden
      >
        <div style={{ marginBottom: 12, color: '#8c8c8c' }}>
          勾选后，该科目在凭证分录与期初余额中可按对应维度录入明细。
          {(auxTarget?.auxFlags ?? []).includes('cashflow') && (
            <div style={{ marginTop: 4, color: '#389e0d' }}>
              该科目同时是「现金科目」，现金流量在凭证分录上分配，不在此处设置。
            </div>
          )}
        </div>
        <Checkbox.Group
          options={ACCOUNT_AUX_OPTIONS}
          value={auxValues}
          onChange={(v) => setAuxValues(v as string[])}
        />
      </Modal>
    </div>
  );
}
