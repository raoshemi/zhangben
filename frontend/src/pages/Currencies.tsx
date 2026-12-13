import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import api from '../api/client';
import PageHeader from '../components/PageHeader';
import { useBook } from '../context/BookContext';
import { useBookReady } from '../hooks/useBookReady';
import { useRole } from '../hooks/useRole';
import { errorMessage, toArray } from '../lib/format';

interface CurrencyRow {
  id: number;
  code: string;
  name: string;
  rate: string;
  isBase: boolean;
  isActive: boolean;
}

interface FormValues {
  code: string;
  name: string;
  rate: string;
}

export default function Currencies() {
  const { bookId } = useBook();
  const bookReady = useBookReady();
  const { isReadOnly, canManageSettings } = useRole();
  const canEdit = !isReadOnly && canManageSettings;

  const [rows, setRows] = useState<CurrencyRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<CurrencyRow | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm<FormValues>();

  const load = useCallback(async () => {
    if (!bookId) {
      setRows([]);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get('/currencies', { params: { bookId } });
      setRows(toArray(res.data) as CurrencyRow[]);
      setError(undefined);
    } catch (e) {
      setError(errorMessage(e, '加载币别列表失败'));
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({ code: '', name: '', rate: '1.0000' });
    setModalOpen(true);
  };

  const openEdit = (row: CurrencyRow) => {
    setEditing(row);
    form.setFieldsValue({ code: row.code, name: row.name, rate: row.rate });
    setModalOpen(true);
  };

  const submit = async () => {
    if (!bookId) return;
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      if (editing) {
        await api.patch(`/currencies/${editing.id}`, {
          name: values.name.trim(),
          rate: editing.isBase ? undefined : values.rate.trim(),
        });
        message.success('币别已更新');
      } else {
        await api.post('/currencies', {
          bookId,
          code: values.code.trim().toUpperCase(),
          name: values.name.trim(),
          rate: values.rate.trim(),
        });
        message.success('币别已新增');
      }
      setModalOpen(false);
      await load();
    } catch (e) {
      message.error(errorMessage(e, '保存币别失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const toggleActive = async (row: CurrencyRow) => {
    try {
      await api.patch(`/currencies/${row.id}`, { isActive: !row.isActive });
      message.success(row.isActive ? '已停用' : '已启用');
      await load();
    } catch (e) {
      message.error(errorMessage(e, '更新状态失败'));
    }
  };

  const remove = async (row: CurrencyRow) => {
    try {
      await api.delete(`/currencies/${row.id}`);
      message.success('已删除');
      await load();
    } catch (e) {
      message.error(errorMessage(e, '删除币别失败'));
    }
  };

  const columns: ColumnsType<CurrencyRow> = [
    {
      title: '币别编码',
      dataIndex: 'code',
      width: 140,
      render: (code: string, row) => (
        <Space size={6}>
          <Typography.Text strong>{code}</Typography.Text>
          {row.isBase && <Tag color="green">本位币</Tag>}
        </Space>
      ),
    },
    { title: '币别名称', dataIndex: 'name', width: 160 },
    { title: '记账汇率', dataIndex: 'rate', align: 'right', width: 140 },
    {
      title: '状态',
      dataIndex: 'isActive',
      width: 100,
      render: (active: boolean) => (
        <Tag color={active ? 'blue' : 'default'}>{active ? '启用' : '停用'}</Tag>
      ),
    },
    {
      title: '操作',
      width: 200,
      render: (_, row) =>
        canEdit ? (
          <Space size={8}>
            <Button type="link" size="small" onClick={() => openEdit(row)}>
              编辑
            </Button>
            {!row.isBase && (
              <>
                <Button type="link" size="small" onClick={() => void toggleActive(row)}>
                  {row.isActive ? '停用' : '启用'}
                </Button>
                <Popconfirm
                  title={`确认删除币别「${row.code} ${row.name}」？`}
                  onConfirm={() => void remove(row)}
                >
                  <Button type="link" size="small" danger>
                    删除
                  </Button>
                </Popconfirm>
              </>
            )}
          </Space>
        ) : (
          <Typography.Text type="secondary">只读</Typography.Text>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="币别设置"
        description="管理外币币别与记账汇率，供外币核算科目与凭证录入口径使用"
        extra={
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} disabled={!bookReady}>
              刷新
            </Button>
            {canEdit && (
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={openCreate}
                disabled={!bookReady}
              >
                新增币别
              </Button>
            )}
          </Space>
        }
      />

      {error && (
        <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />
      )}

      <Card>
        <Table<CurrencyRow>
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          pagination={false}
          locale={{ emptyText: bookReady ? '暂无币别数据' : '请先在右上角选择或新建账套' }}
        />
      </Card>

      <Modal
        title={editing ? `编辑币别：${editing.code}` : '新增币别'}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={() => void submit()}
        confirmLoading={submitting}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            label="币别编码（3位大写字母）"
            name="code"
            rules={[
              { required: true, message: '请输入3位币别编码' },
              { pattern: /^[A-Za-z]{3}$/, message: '币别编码须为3位英文字母，如 USD' },
            ]}
          >
            <Input
              maxLength={3}
              disabled={!!editing}
              placeholder="例如 USD / EUR / HKD"
              style={{ textTransform: 'uppercase' }}
            />
          </Form.Item>
          <Form.Item
            label="币别名称"
            name="name"
            rules={[{ required: true, message: '请输入币别名称' }]}
          >
            <Input placeholder="例如 美元" />
          </Form.Item>
          <Form.Item
            label="记账汇率（1 外币 = ? 本位币）"
            name="rate"
            rules={[
              { required: true, message: '请输入记账汇率' },
              {
                validator: (_, val: string) => {
                  const n = Number(val);
                  if (!val || !Number.isFinite(n) || n <= 0) {
                    return Promise.reject(new Error('汇率必须大于 0'));
                  }
                  return Promise.resolve();
                },
              },
            ]}
          >
            <Input disabled={!!editing?.isBase} placeholder="例如 7.1000" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
