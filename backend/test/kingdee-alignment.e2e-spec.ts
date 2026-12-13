import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp, adminToken, auth } from './test-utils';

/**
 * 对齐金蝶精斗云：辅助核算（含自定义）、科目管理、期初余额（年初/本年累计、多维辅助组合）、
 * 凭证辅助组合必填、辅助核算余额表、首期结账锁定期初。
 * 使用独立的年中建账账套（2026-07），不影响其它用例的默认账套。
 */
describe('金蝶对齐：辅助核算 / 科目 / 期初 (e2e)', () => {
  let app: INestApplication;
  let token: string;
  let bookId: number;
  const http = () => request(app.getHttpServer());
  const accounts = async () =>
    (await http().get(`/api/accounts?bookId=${bookId}`).set(auth(token)).expect(200)).body as any[];
  const byCode = async (code: string) => (await accounts()).find((a) => a.code === code);

  beforeAll(async () => {
    app = await createTestApp();
    token = await adminToken(app);
    const res = await http()
      .post('/api/books')
      .set(auth(token))
      .send({ name: `E2E金蝶对齐${Date.now()}`, accountingStandard: 'enterprise', startDate: '2026-07-01' })
      .expect(201);
    bookId = res.body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  let customerA: number;
  let customerB: number;

  it('系统预置 7 个辅助核算类别，可新增自定义类别', async () => {
    const cats = (await http().get(`/api/aux-categories?bookId=${bookId}`).set(auth(token)).expect(200)).body;
    expect(cats.filter((c: any) => c.isSystem).map((c: any) => c.code)).toEqual([
      'customer', 'supplier', 'employee', 'department', 'project', 'inventory', 'bank',
    ]);
    const customer = cats.find((c: any) => c.code === 'customer');
    expect(customer.fields.map((f: any) => f.label)).toContain('纳税人识别号');

    const created = await http()
      .post('/api/aux-categories')
      .set(auth(token))
      .send({ bookId, name: '合同', fields: [{ label: '签约日期' }] })
      .expect(201);
    expect(created.body.code).toBe('custom1');
    // 同名拒绝
    await http().post('/api/aux-categories').set(auth(token)).send({ bookId, name: '合同' }).expect(400);
    // 系统类别不能删除
    await http().delete(`/api/aux-categories/${customer.id}`).set(auth(token)).expect(400);

    const item = await http()
      .post('/api/auxiliary')
      .set(auth(token))
      .send({ bookId, auxType: 'custom1', name: '年度框架合同', extra: { f1: '2026-07-01', bogus: 'x' } })
      .expect(201);
    expect(item.body.code).toBe('001');
    expect(item.body.extra).toEqual({ f1: '2026-07-01' });
    // 有辅助项的自定义类别不能删除
    await http().delete(`/api/aux-categories/${created.body.id}`).set(auth(token)).expect(400);
  });

  it('辅助项编码自动递增、重复编码拒绝、可编辑', async () => {
    const a = await http().post('/api/auxiliary').set(auth(token))
      .send({ bookId, auxType: 'customer', code: 'KH001', name: '客户甲', extra: { taxNo: '9111' } }).expect(201);
    customerA = a.body.id;
    const next = await http().get(`/api/auxiliary/next-code?bookId=${bookId}&auxType=customer`).set(auth(token)).expect(200);
    expect(next.body.code).toBe('KH002');
    const b = await http().post('/api/auxiliary').set(auth(token))
      .send({ bookId, auxType: 'customer', name: '客户乙' }).expect(201);
    expect(b.body.code).toBe('KH002');
    customerB = b.body.id;
    await http().post('/api/auxiliary').set(auth(token))
      .send({ bookId, auxType: 'customer', code: 'KH001', name: '重复' }).expect(400);
    const upd = await http().patch(`/api/auxiliary/${customerB}`).set(auth(token))
      .send({ name: '客户乙（改名）' }).expect(200);
    expect(upd.body.name).toBe('客户乙（改名）');
    // 不存在的类别拒绝
    await http().post('/api/auxiliary').set(auth(token))
      .send({ bookId, auxType: 'nope', name: 'x' }).expect(400);
  });

  it('期初：默认不绑定辅助核算项目；手动启用后按组合录入，组合须完整；允许暂存不平衡', async () => {
    const ar = await byCode('1122');
    const bank = await byCode('1002');
    const other = await byCode('1221');
    expect(ar.auxFlags).toEqual([]);
    expect(bank.auxFlags).toEqual(['cashflow']);
    expect(other.auxFlags).toEqual([]);

    // 按需启用辅助核算项目
    await http().patch(`/api/accounts/${ar.id}`).set(auth(token))
      .send({ auxFlags: ['customer'] }).expect(200);
    await http().patch(`/api/accounts/${other.id}`).set(auth(token))
      .send({ auxFlags: ['employee', 'department'] }).expect(200);

    const init = (await http().get(`/api/accounts/initial-balances?bookId=${bookId}`).set(auth(token)).expect(200)).body;
    expect(init.needYear).toBe(true);
    expect(init.startPeriod).toBe('2026-07');
    expect(init.locked).toBe(false);

    const save = await http().put('/api/accounts/initial-balances').set(auth(token)).send({
      bookId,
      items: [],
      lines: [
        { accountId: ar.id, auxs: [{ auxType: 'customer', auxItemId: customerA }], debit: '300.00', yearDebit: '500.00', yearCredit: '200.00' },
      ],
    }).expect(200);
    expect(save.body.trial.balanced).toBe(false);
    expect(save.body.totalDebit).toBe('300.00');

    // 1221 其他应收款 = 职员 + 部门：缺部门的明细行拒绝
    const emp = await http().post('/api/auxiliary').set(auth(token)).send({ bookId, auxType: 'employee', name: '张三' }).expect(201);
    await http().put('/api/accounts/initial-balances').set(auth(token)).send({
      bookId,
      items: [],
      lines: [{ accountId: other.id, auxs: [{ auxType: 'employee', auxItemId: emp.body.id }], debit: '10.00' }],
    }).expect(400);
  });

  it('科目：新增下级时上级数据（期初/辅助明细）迁移到下级，上级变汇总', async () => {
    const ar = await byCode('1122');
    const next = await http().get(`/api/accounts/next-code?bookId=${bookId}&parentId=${ar.id}`).set(auth(token)).expect(200);
    expect(next.body.code).toBe('112201');
    // 编码长度不符合规则
    await http().post('/api/accounts').set(auth(token))
      .send({ bookId, parentId: ar.id, code: '1122001', name: '错位', balanceSide: 'debit' }).expect(400);

    const child = await http().post('/api/accounts').set(auth(token))
      .send({ bookId, parentId: ar.id, code: '112201', name: '国内客户', balanceSide: 'debit' }).expect(201);
    expect(child.body.migratedFromParent).toBe(true);
    expect(child.body.auxFlags).toEqual(['customer']);

    const init = (await http().get(`/api/accounts/initial-balances?bookId=${bookId}`).set(auth(token)).expect(200)).body;
    const parent = init.accounts.find((a: any) => a.code === '1122');
    const c = init.accounts.find((a: any) => a.code === '112201');
    expect(parent.isLeaf).toBe(false);
    expect(parent.initialDebit).toBe('0.00');
    expect(c.initialDebit).toBe('300.00');
    expect(c.yearDebit).toBe('500.00');
    expect(init.lines.filter((l: any) => l.accountId === c.id)).toHaveLength(1);

    // 有期初的科目不能删除；无数据的下级可以删除
    await http().delete(`/api/accounts/${c.id}`).set(auth(token)).expect(400);
    const spare = await http().post('/api/accounts').set(auth(token))
      .send({ bookId, parentId: ar.id, code: '112202', name: '海外客户', balanceSide: 'debit', auxFlags: ['customer'] }).expect(201);
    expect(spare.body.migratedFromParent).toBe(false);
    await http().delete(`/api/accounts/${spare.body.id}`).set(auth(token)).expect(200);
    // 有期初的科目不能改辅助核算
    await http().patch(`/api/accounts/${c.id}`).set(auth(token)).send({ auxFlags: ['customer', 'project'] }).expect(400);
  });

  it('期初平衡：年初余额 = 期初 - 本年借 + 本年贷，三组借贷都平衡', async () => {
    const capital = await byCode('4001');
    const res = await http().put('/api/accounts/initial-balances').set(auth(token)).send({
      bookId,
      items: [{ accountId: capital.id, initialCredit: '300.00', yearCredit: '300.00' }],
    }).expect(200);
    expect(res.body.trial.opening).toMatchObject({ debit: '300.00', credit: '300.00', balanced: true });
    expect(res.body.trial.year).toMatchObject({ debit: '500.00', credit: '500.00', balanced: true });
    expect(res.body.trial.yearStart.balanced).toBe(true);
    expect(res.body.trial.balanced).toBe(true);
  });

  let voucherId: number;

  it('凭证：辅助科目必须选齐辅助组合；停用的辅助项不能使用', async () => {
    const c = await byCode('112201');
    const income = await byCode('6001');
    const base = {
      bookId,
      period: '2026-07',
      date: '2026-07-15',
      voucherType: '记',
    };
    const noAux = await http().post('/api/vouchers').set(auth(token)).send({
      ...base,
      entries: [
        { summary: '销售', accountId: c.id, direction: 'debit', amount: '100.00' },
        { summary: '销售', accountId: income.id, direction: 'credit', amount: '100.00' },
      ],
    }).expect(400);
    expect(String(noAux.body.message)).toContain('需选择辅助核算');

    const ok = await http().post('/api/vouchers').set(auth(token)).send({
      ...base,
      entries: [
        { summary: '销售', accountId: c.id, direction: 'debit', amount: '100.00', auxs: [{ auxType: 'customer', auxiliaryItemId: customerA }] },
        { summary: '销售', accountId: income.id, direction: 'credit', amount: '100.00' },
      ],
    }).expect(201);
    voucherId = ok.body.id;
    await http().post(`/api/vouchers/${voucherId}/post`).set(auth(token)).expect(201);

    // 被凭证引用的辅助项不能删除，可停用；停用后新凭证不能再用
    await http().delete(`/api/auxiliary/${customerA}`).set(auth(token)).expect(400);
    await http().post('/api/auxiliary/batch').set(auth(token)).send({ ids: [customerA], action: 'disable' }).expect(201);
    await http().post('/api/vouchers').set(auth(token)).send({
      ...base,
      entries: [
        { summary: '销售2', accountId: c.id, direction: 'debit', amount: '50.00', auxs: [{ auxType: 'customer', auxiliaryItemId: customerA }] },
        { summary: '销售2', accountId: income.id, direction: 'credit', amount: '50.00' },
      ],
    }).expect(400);
    await http().post('/api/auxiliary/batch').set(auth(token)).send({ ids: [customerA], action: 'enable' }).expect(201);
  });

  it('辅助核算余额表：期初明细 + 本期发生按客户汇总', async () => {
    const res = await http()
      .get(`/api/ledgers/aux-balance?bookId=${bookId}&period=2026-07&auxType=customer`)
      .set(auth(token))
      .expect(200);
    const row = res.body.rows.find((r: any) => r.auxs[0].auxItemId === customerA);
    expect(row).toMatchObject({
      accountCode: '112201',
      openingDebit: '300.00',
      currentDebit: '100.00',
      finalDebit: '400.00',
    });
    const detail = await http()
      .get(`/api/ledgers/aux-detail?bookId=${bookId}&period=2026-07&auxItemId=${customerA}`)
      .set(auth(token))
      .expect(200);
    expect(detail.body.opening.amount).toBe('300.00');
    expect(detail.body.lines).toHaveLength(1);
    expect(detail.body.closing.amount).toBe('400.00');
  });

  it('首期结账后期初锁定，反结账后可再修改', async () => {
    await http().post(`/api/closing/profit-transfer?bookId=${bookId}&period=2026-07`).set(auth(token)).expect(201);
    await http().post(`/api/closing/close?bookId=${bookId}&period=2026-07`).set(auth(token)).expect(201);
    const init = (await http().get(`/api/accounts/initial-balances?bookId=${bookId}`).set(auth(token)).expect(200)).body;
    expect(init.locked).toBe(true);
    await http().put('/api/accounts/initial-balances').set(auth(token)).send({ bookId, items: [] }).expect(400);
    await http().post(`/api/closing/reopen?bookId=${bookId}&period=2026-07`).set(auth(token)).expect(201);
    await http().put('/api/accounts/initial-balances').set(auth(token)).send({ bookId, items: [] }).expect(200);
  });

  it('币别：新增外币后科目可启用外币核算', async () => {
    await http().post('/api/currencies').set(auth(token)).send({ bookId, code: 'USD', name: '美元', rate: '7.1' }).expect(201);
    const bank = await byCode('1002');
    const child = await http().post('/api/accounts').set(auth(token)).send({
      bookId, parentId: bank.id, code: '100201', name: '美元户', balanceSide: 'debit',
      isForeign: true, currencyCode: 'USD',
    }).expect(201);
    expect(child.body.isForeign).toBe(true);
    expect(child.body.auxFlags).toContain('cashflow'); // 继承上级现金科目标记
    // 外币科目不能选本位币
    await http().patch(`/api/accounts/${child.body.id}`).set(auth(token)).send({ currencyCode: 'CNY' }).expect(400);
  });
});
