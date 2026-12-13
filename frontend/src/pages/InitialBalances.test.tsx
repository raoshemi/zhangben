import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import InitialBalances from './InitialBalances';
import api from '../api/client';

jest.mock('../api/client', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));

jest.mock('../context/BookContext', () => ({
  useBook: () => ({
    bookId: 1,
    book: { id: 1, name: '测试账套', startPeriod: '2026-07', codeRule: '4-2-2-2' },
    books: [{ id: 1, name: '测试账套' }],
    loading: false,
    status: 'ready',
    reload: jest.fn(),
  }),
}));

jest.mock('../hooks/useRole', () => ({
  useRole: () => ({ role: 'admin', isReadOnly: false, canManageSettings: true }),
}));

describe('InitialBalances 期初余额', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (api.get as jest.Mock).mockImplementation((url: string) => {
      if (url === '/accounts/initial-balances') {
        return Promise.resolve({
          data: {
            startPeriod: '2026-07',
            needYear: true,
            locked: false,
            lockReason: null,
            accounts: [
              {
                id: 1,
                code: '1001',
                name: '库存现金',
                category: 'asset',
                balanceSide: 'debit',
                level: 1,
                parentId: null,
                isLeaf: true,
                isActive: true,
                auxFlags: ['cashflow'],
                initialDebit: '1000.00',
                initialCredit: '0.00',
                yearDebit: '200.00',
                yearCredit: '50.00',
              },
              {
                id: 2,
                code: '1122',
                name: '应收账款',
                category: 'asset',
                balanceSide: 'debit',
                level: 1,
                parentId: null,
                isLeaf: true,
                isActive: true,
                auxFlags: ['customer', 'project'],
                initialDebit: '500.00',
                initialCredit: '0.00',
                yearDebit: '0.00',
                yearCredit: '0.00',
              },
            ],
            lines: [
              {
                id: 10,
                accountId: 2,
                auxs: [
                  { auxType: 'customer', auxItemId: 101 },
                  { auxType: 'project', auxItemId: 201 },
                ],
                debit: '500.00',
                credit: '0.00',
                yearDebit: '0.00',
                yearCredit: '0.00',
              },
            ],
          },
        });
      }
      if (url === '/aux-categories') {
        return Promise.resolve({
          data: [
            { id: 1, code: 'customer', name: '客户', isSystem: true, isActive: true, fields: [] },
            { id: 2, code: 'project', name: '项目', isSystem: true, isActive: true, fields: [] },
          ],
        });
      }
      if (url === '/auxiliary') {
        return Promise.resolve({
          data: [
            { id: 101, auxType: 'customer', code: '001', name: '客户A', isActive: true },
            { id: 201, auxType: 'project', code: 'P01', name: '项目甲', isActive: true },
          ],
        });
      }
      return Promise.resolve({ data: [] });
    });
    (api.put as jest.Mock).mockResolvedValue({ data: { ok: true, trial: { balanced: false } } });
  });

  it('加载年中建账期初与辅助组合，并支持保存不平衡与试算弹窗', async () => {
    render(
      <MemoryRouter>
        <InitialBalances />
      </MemoryRouter>,
    );

    expect(await screen.findByText('库存现金')).toBeInTheDocument();
    expect(screen.getAllByText('本年累计借方').length).toBeGreaterThan(0);
    expect(screen.getAllByText('年初余额').length).toBeGreaterThan(0);
    // 1000 - 200 + 50 = 借 850.00
    expect(screen.getAllByText('借 850.00').length).toBeGreaterThan(0);

    // 试算平衡弹窗
    fireEvent.click(screen.getAllByRole('button', { name: '试算平衡' })[0]);
    expect(await screen.findByText('期初试算平衡')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /关\s*闭/ }));

    // 保存不平衡
    fireEvent.click(screen.getAllByRole('button', { name: /保\s*存/ })[0]);
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith(
        '/accounts/initial-balances',
        expect.objectContaining({
          bookId: 1,
          items: expect.arrayContaining([
            expect.objectContaining({
              accountId: 1,
              initialDebit: '1000.00',
              initialCredit: '0.00',
              yearDebit: '200.00',
              yearCredit: '50.00',
            }),
          ]),
          lines: expect.arrayContaining([
            expect.objectContaining({
              accountId: 2,
              debit: '500.00',
              credit: '0.00',
            }),
          ]),
        }),
      );
    });
  }, 15000);

  it('下级科目紧跟上级科目之后排列，且汇总科目自动汇总下级金额', async () => {
    (api.get as jest.Mock).mockImplementation((url: string) => {
      if (url === '/accounts/initial-balances') {
        return Promise.resolve({
          data: {
            startPeriod: '2026-01',
            needYear: false,
            locked: false,
            lockReason: null,
            accounts: [
              {
                id: 1,
                code: '1002',
                name: '银行存款',
                category: 'asset',
                balanceSide: 'debit',
                level: 1,
                parentId: null,
                isLeaf: false,
                isActive: true,
                auxFlags: ['cashflow'],
                initialDebit: '0.00',
                initialCredit: '0.00',
              },
              {
                id: 2,
                code: '1003',
                name: '其他货币资金',
                category: 'asset',
                balanceSide: 'debit',
                level: 1,
                parentId: null,
                isLeaf: true,
                isActive: true,
                auxFlags: [],
                initialDebit: '0.00',
                initialCredit: '0.00',
              },
              {
                id: 3,
                code: '100201',
                name: '农行',
                category: 'asset',
                balanceSide: 'debit',
                level: 2,
                parentId: 1,
                isLeaf: true,
                isActive: true,
                auxFlags: ['cashflow'],
                initialDebit: '300.00',
                initialCredit: '0.00',
              },
            ],
            lines: [],
          },
        });
      }
      return Promise.resolve({ data: [] });
    });

    const { container } = render(
      <MemoryRouter>
        <InitialBalances />
      </MemoryRouter>,
    );

    expect(await screen.findByText('农行')).toBeInTheDocument();
    expect(screen.getByText('汇总')).toBeInTheDocument();
    expect(screen.getAllByText('300.00').length).toBeGreaterThan(0);
    const keys = Array.from(container.querySelectorAll('tbody tr[data-row-key]')).map((tr) =>
      tr.getAttribute('data-row-key'),
    );
    // 1002 (id=1) -> 100201 农行 (id=3) -> 1003 (id=2)
    expect(keys).toEqual(['1', '3', '2']);
  }, 15000);
});
