import { Prisma } from '@prisma/client';
import { dec, recomputeFinal } from '../common/ledger.util';

type Tx = Prisma.TransactionClient;

export const periodOf = (d: Date): string =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * 按「科目期初 + 已记账凭证」重建账套的科目余额快照（AccountBalance）。
 *
 * 用于期初余额修改、上级科目数据迁移到新下级等会改变快照口径的操作。
 * 口径与记账时 vouchers.applyBalances 保持一致：
 * - 每个有已记账分录的「期间 + 明细科目」一行，期初取科目建账期初，发生额为当期分录合计；
 * - 建账首期额外为所有有期初的明细科目建行，使账簿/试算能看到期初。
 */
export async function rebuildBalances(tx: Tx, bookId: number): Promise<void> {
  const book = await tx.accountBook.findUnique({ where: { id: bookId } });
  if (!book) return;
  const firstPeriod = periodOf(book.startDate);

  const accounts = await tx.account.findMany({
    where: { bookId, isLeaf: true },
    select: { id: true, initialDebit: true, initialCredit: true },
  });
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const entries = await tx.voucherEntry.findMany({
    where: { voucher: { bookId, status: 'posted' } },
    select: {
      accountId: true,
      direction: true,
      amount: true,
      voucher: { select: { period: true } },
    },
  });

  // "period|accountId" -> {debit, credit}
  const activity = new Map<string, { period: string; accountId: number; debit: Prisma.Decimal; credit: Prisma.Decimal }>();
  const bump = (period: string, accountId: number) => {
    const k = `${period}|${accountId}`;
    let cur = activity.get(k);
    if (!cur) {
      cur = { period, accountId, debit: dec(0), credit: dec(0) };
      activity.set(k, cur);
    }
    return cur;
  };
  for (const e of entries) {
    const cur = bump(e.voucher.period, e.accountId);
    if (e.direction === 'debit') cur.debit = cur.debit.plus(e.amount);
    else cur.credit = cur.credit.plus(e.amount);
  }
  for (const a of accounts) {
    if (!dec(a.initialDebit).isZero() || !dec(a.initialCredit).isZero()) {
      bump(firstPeriod, a.id);
    }
  }

  const rows: Prisma.AccountBalanceCreateManyInput[] = [];
  for (const act of activity.values()) {
    const a = accMap.get(act.accountId);
    const initD = dec(a?.initialDebit ?? 0);
    const initC = dec(a?.initialCredit ?? 0);
    const fin = recomputeFinal(initD, initC, act.debit, act.credit);
    rows.push({
      bookId,
      period: act.period,
      accountId: act.accountId,
      initialDebit: initD,
      initialCredit: initC,
      debit: act.debit,
      credit: act.credit,
      finalDebit: fin.finalDebit,
      finalCredit: fin.finalCredit,
    });
  }

  await tx.accountBalance.deleteMany({ where: { bookId } });
  if (rows.length > 0) {
    await tx.accountBalance.createMany({ data: rows });
  }
}
