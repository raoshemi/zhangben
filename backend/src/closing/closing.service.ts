import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  computeTrialBalance,
  dec,
  decStr,
  Decimalish,
  netOf,
  recomputeFinal,
} from '../common/ledger.util';
import { computeOpeningTrial } from '../accounts/opening.service';

const zero = () => dec(0);

/** 辅助类型中文名，用于报错提示 */
const AUX_LABEL: Record<string, string> = {
  customer: '客户',
  supplier: '供应商',
  department: '部门',
  employee: '职员',
  project: '项目',
  bank: '银行账户',
  inventory: '存货',
};

const lastDayOfPeriod = (period: string): Date => {
  const [y, m] = period.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1, last));
};

interface AccountLike {
  id: number;
  code: string;
  name: string;
  category: string;
  balanceSide: string;
  initialDebit?: Decimalish;
  initialCredit?: Decimalish;
  auxFlags?: Prisma.JsonValue | null;
}

interface BalanceLike {
  initialDebit?: Decimalish;
  initialCredit?: Decimalish;
  debit?: Decimalish;
  credit?: Decimalish;
}

@Injectable()
export class ClosingService {
  constructor(private readonly prisma: PrismaService) {}

  /** 与 vouchers.applyBalances 一致的科目净额（借为正）：initial + debit - credit */
  private netOfAccount(account: AccountLike, balance?: BalanceLike | null): Prisma.Decimal {
    return netOf(
      balance?.initialDebit ?? account.initialDebit ?? 0,
      balance?.initialCredit ?? account.initialCredit ?? 0,
      balance?.debit ?? 0,
      balance?.credit ?? 0,
    );
  }

  /** 余额型辅助（排除「现金流量」——它是现金科目标记，不是余额维度） */
  private balanceAuxTypes(account: {
    auxFlags?: Prisma.JsonValue | null;
  }): string[] {
    const raw = account.auxFlags;
    if (!Array.isArray(raw)) return [];
    return raw.map((x) => String(x)).filter((x) => x !== 'cashflow');
  }

  /** 期末损益结转：损益类科目余额转「本年利润」，生成一张 source=closing 的已记账凭证 */
  async profitTransfer(bookId: number, period: string, userId: number) {
    return this.prisma.$transaction(async (tx) => {
      const periodRow = await tx.period.findUnique({
        where: { bookId_period: { bookId, period } },
      });
      if (!periodRow) throw new NotFoundException('会计期间不存在');
      if (periodRow.status === 'closed')
        throw new BadRequestException('期间已结账，禁止操作');

      const existing = await tx.voucher.findFirst({
        where: { bookId, period, source: 'closing' },
      });
      if (existing) throw new BadRequestException('本期已执行损益结转');

      const book = await tx.accountBook.findUnique({ where: { id: bookId } });
      if (!book) throw new NotFoundException('账套不存在');

      const profitAccount = await tx.account.findFirst({
        where: { bookId, code: { in: ['4103', '3103'] } },
      });
      if (!profitAccount) throw new BadRequestException('未找到「本年利润」科目');
      const profitAuxTypes = this.balanceAuxTypes(profitAccount);

      const pnlAccounts = await tx.account.findMany({
        where: { bookId, category: 'pnl' },
      });
      const accountMap = new Map<number, AccountLike>(
        pnlAccounts.map((a) => [a.id, a as AccountLike]),
      );
      const pnlIds = pnlAccounts.map((a) => a.id);

      const auxDefs = await tx.auxiliaryItem.findMany({ where: { bookId } });
      const auxTypeById = new Map(auxDefs.map((a) => [a.id, a.auxType]));

      const balances = await tx.accountBalance.findMany({
        where: { bookId, period, accountId: { in: pnlIds } },
      });
      const balMap = new Map(balances.map((b) => [b.accountId, b]));

      // 按「科目 + 辅助组合」归集本期发生额（来源：已记账凭证分录，而非科目级余额）
      type Bucket = {
        accountId: number;
        auxItemIds: number[];
        net: Prisma.Decimal;
      };
      const buckets = new Map<string, Bucket>();
      const addBucket = (
        accountId: number,
        auxItemIds: number[],
        delta: Prisma.Decimal,
      ) => {
        const sorted = [...auxItemIds].sort((x, y) => x - y);
        const key = `${accountId}|${sorted.join(',')}`;
        const b = buckets.get(key) ?? { accountId, auxItemIds: sorted, net: zero() };
        b.net = b.net.plus(delta);
        buckets.set(key, b);
      };

      const pnlEntries = await tx.voucherEntry.findMany({
        where: {
          accountId: { in: pnlIds },
          voucher: { bookId, period, status: 'posted' },
        },
        include: { auxs: true },
      });
      for (const e of pnlEntries) {
        addBucket(
          e.accountId,
          e.auxs.map((a) => a.auxiliaryItemId),
          e.direction === 'debit' ? e.amount : e.amount.neg(),
        );
      }

      // 期初只在建账首期计入：有辅助的按期初辅助明细，其余按科目期初余额
      const firstPeriod = `${book.startDate.getUTCFullYear()}-${String(
        book.startDate.getUTCMonth() + 1,
      ).padStart(2, '0')}`;
      if (period === firstPeriod) {
        const openingLines = await tx.openingBalanceLine.findMany({
          where: { bookId, accountId: { in: pnlIds } },
          include: { auxs: true },
        });
        const auxSum = new Map<number, Prisma.Decimal>();
        for (const o of openingLines) {
          const net = dec(o.debit).minus(dec(o.credit));
          addBucket(
            o.accountId,
            o.auxs.map((x) => x.auxItemId),
            net,
          );
          auxSum.set(o.accountId, (auxSum.get(o.accountId) ?? zero()).plus(net));
        }
        for (const a of pnlAccounts) {
          const total = dec(a.initialDebit).minus(dec(a.initialCredit));
          const rest = total.minus(auxSum.get(a.id) ?? zero());
          if (!rest.isZero()) addBucket(a.id, [], rest);
        }
      }

      // 辅助维度一致性：本年利润挂了辅助，则所有有余额的损益分录必须挂相同辅助
      if (profitAuxTypes.length > 0) {
        for (const b of buckets.values()) {
          if (b.net.isZero()) continue;
          const account = accountMap.get(b.accountId)!;
          const flags = this.balanceAuxTypes(account);
          for (const t of profitAuxTypes) {
            if (!flags.includes(t)) {
              throw new BadRequestException(
                `「${account.code} ${account.name}」未开启「${AUX_LABEL[t] ?? t}」辅助核算，` +
                  `与「本年利润」不一致，无法按辅助维度结转`,
              );
            }
          }
        }
      }

      // 收入（贷方余额）与费用（借方余额）归集（保留辅助组合）
      const incomeLines: {
        accountId: number;
        auxItemIds: number[];
        amount: Prisma.Decimal;
      }[] = [];
      const expenseLines: {
        accountId: number;
        auxItemIds: number[];
        amount: Prisma.Decimal;
      }[] = [];
      let totalIncome = zero();
      let totalExpense = zero();

      for (const b of buckets.values()) {
        if (b.net.isZero()) continue;
        const a = accountMap.get(b.accountId)!;
        if (a.balanceSide === 'credit') {
          if (b.net.lt(0)) {
            const amt = b.net.neg();
            incomeLines.push({
              accountId: b.accountId,
              auxItemIds: b.auxItemIds,
              amount: amt,
            });
            totalIncome = totalIncome.plus(amt);
          }
        } else if (b.net.gt(0)) {
          expenseLines.push({
            accountId: b.accountId,
            auxItemIds: b.auxItemIds,
            amount: b.net,
          });
          totalExpense = totalExpense.plus(b.net);
        }
      }

      if (incomeLines.length === 0 && expenseLines.length === 0) {
        throw new BadRequestException('本期无损益余额需结转');
      }

      const netProfit = totalIncome.minus(totalExpense);

      // 辅助组合净额（收入 - 费用），用于按维度分别结转到本年利润
      const comboNet = new Map<
        string,
        { auxItemIds: number[]; net: Prisma.Decimal }
      >();
      const bumpCombo = (auxItemIds: number[], delta: Prisma.Decimal) => {
        const sorted = [...auxItemIds].sort((x, y) => x - y);
        const key = sorted.join(',');
        const c = comboNet.get(key) ?? { auxItemIds: sorted, net: zero() };
        c.net = c.net.plus(delta);
        comboNet.set(key, c);
      };
      for (const l of incomeLines) bumpCombo(l.auxItemIds, l.amount);
      for (const l of expenseLines) bumpCombo(l.auxItemIds, l.amount.neg());

      // 凭证分录：借收入、贷费用、本年利润取净额，均携带辅助维度
      let lineNo = 1;
      const entryCreate: Prisma.VoucherEntryCreateWithoutVoucherInput[] = [];
      const pushEntry = (
        accountId: number,
        direction: 'debit' | 'credit',
        amount: Prisma.Decimal,
        auxItemIds: number[],
      ) => {
        entryCreate.push({
          lineNo: lineNo++,
          summary: '期末结转损益',
          account: { connect: { id: accountId } },
          direction,
          amount,
          ...(auxItemIds.length
            ? {
                auxs: {
                  create: auxItemIds.map((id) => ({
                    auxType: auxTypeById.get(id) ?? '',
                    auxiliaryItemId: id,
                  })),
                },
              }
            : {}),
        });
      };
      for (const l of incomeLines) {
        pushEntry(l.accountId, 'debit', l.amount, l.auxItemIds);
      }
      for (const l of expenseLines) {
        pushEntry(l.accountId, 'credit', l.amount, l.auxItemIds);
      }
      if (profitAuxTypes.length > 0) {
        // 本年利润按辅助维度分别结转（与金蝶「按核算项目结转」一致）
        for (const c of comboNet.values()) {
          if (c.net.isZero()) continue;
          pushEntry(
            profitAccount.id,
            c.net.gt(0) ? 'credit' : 'debit',
            c.net.abs(),
            c.auxItemIds,
          );
        }
      } else if (!netProfit.isZero()) {
        pushEntry(
          profitAccount.id,
          netProfit.gt(0) ? 'credit' : 'debit',
          netProfit.abs(),
          [],
        );
      }

      const last = await tx.voucher.findFirst({
        where: { bookId, period, voucherType: '转' },
        orderBy: { voucherNo: 'desc' },
      });
      const voucherNo = (last?.voucherNo ?? 0) + 1;

      const voucher = await tx.voucher.create({
        data: {
          bookId,
          period,
          date: lastDayOfPeriod(period),
          voucherType: '转',
          voucherNo,
          status: 'posted',
          source: 'closing',
          creatorId: userId,
          posterId: userId,
          postedAt: new Date(),
          entries: { create: entryCreate },
        },
        include: { entries: true },
      });

      // 更新 AccountBalance（科目级合计）：损益科目归零、本年利润入账
      const affected = new Map<
        number,
        { extraDebit: Prisma.Decimal; extraCredit: Prisma.Decimal }
      >();
      const bumpAffected = (
        accountId: number,
        extraDebit: Prisma.Decimal,
        extraCredit: Prisma.Decimal,
      ) => {
        const e = affected.get(accountId) ?? {
          extraDebit: zero(),
          extraCredit: zero(),
        };
        e.extraDebit = e.extraDebit.plus(extraDebit);
        e.extraCredit = e.extraCredit.plus(extraCredit);
        affected.set(accountId, e);
      };
      for (const l of incomeLines) bumpAffected(l.accountId, l.amount, zero());
      for (const l of expenseLines) bumpAffected(l.accountId, zero(), l.amount);
      if (profitAuxTypes.length > 0) {
        for (const c of comboNet.values()) {
          if (c.net.isZero()) continue;
          if (c.net.gt(0)) bumpAffected(profitAccount.id, zero(), c.net);
          else bumpAffected(profitAccount.id, c.net.neg(), zero());
        }
      } else if (netProfit.lt(0)) {
        bumpAffected(profitAccount.id, netProfit.neg(), zero());
      } else if (netProfit.gt(0)) {
        bumpAffected(profitAccount.id, zero(), netProfit);
      }

      const profitBalance = await tx.accountBalance.findUnique({
        where: {
          bookId_period_accountId: {
            bookId,
            period,
            accountId: profitAccount.id,
          },
        },
      });

      for (const [accountId, patch] of affected) {
        const account =
          accountId === profitAccount.id
            ? (profitAccount as AccountLike)
            : accountMap.get(accountId);
        const base =
          accountId === profitAccount.id ? profitBalance : balMap.get(accountId);
        const initD = dec(base?.initialDebit ?? account?.initialDebit ?? 0);
        const initC = dec(base?.initialCredit ?? account?.initialCredit ?? 0);
        const debit = dec(base?.debit ?? 0).plus(patch.extraDebit);
        const credit = dec(base?.credit ?? 0).plus(patch.extraCredit);
        const final = recomputeFinal(initD, initC, debit, credit);
        await tx.accountBalance.upsert({
          where: { bookId_period_accountId: { bookId, period, accountId } },
          create: {
            bookId,
            period,
            accountId,
            initialDebit: initD,
            initialCredit: initC,
            debit,
            credit,
            finalDebit: final.finalDebit,
            finalCredit: final.finalCredit,
          },
          update: {
            debit,
            credit,
            finalDebit: final.finalDebit,
            finalCredit: final.finalCredit,
          },
        });
      }

      return {
        voucher: {
          id: voucher.id,
          voucherType: voucher.voucherType,
          voucherNo: voucher.voucherNo,
          source: voucher.source,
          status: voucher.status,
        },
        totalIncome: decStr(totalIncome),
        totalExpense: decStr(totalExpense),
        netProfit: decStr(netProfit),
        entryCount: voucher.entries.length,
      };
    });
  }

  /** 结账：校验已结转 + 试算平衡后锁定期间 */
  async close(bookId: number, period: string, userId: number) {
    const periodRow = await this.prisma.period.findUnique({
      where: { bookId_period: { bookId, period } },
    });
    if (!periodRow) throw new NotFoundException('会计期间不存在');
    if (periodRow.status === 'closed')
      throw new BadRequestException('期间已结账');

    // 建账首期结账前，期初余额必须试算平衡（金蝶：期初不平不允许结账）
    const book = await this.prisma.accountBook.findUnique({ where: { id: bookId } });
    if (book?.startDate) {
      const firstPeriod = `${book.startDate.getUTCFullYear()}-${String(
        book.startDate.getUTCMonth() + 1,
      ).padStart(2, '0')}`;
      if (period === firstPeriod) {
        const leaves = await this.prisma.account.findMany({
          where: { bookId, isLeaf: true },
        });
        const trial = computeOpeningTrial(
          leaves.map((a) => ({
            category: a.category,
            isLeaf: true,
            initialDebit: dec(a.initialDebit),
            initialCredit: dec(a.initialCredit),
            yearDebit: dec(a.yearDebit ?? 0),
            yearCredit: dec(a.yearCredit ?? 0),
          })),
          book.startDate.getUTCMonth() !== 0,
        );
        if (!trial.balanced) {
          throw new BadRequestException(
            '期初余额试算不平衡，请先到「期初余额」调整后再结账',
          );
        }
      }
    }
    const pnlAccounts = await this.prisma.account.findMany({
      where: { bookId, category: 'pnl' },
    });
    const pnlBalances = await this.prisma.accountBalance.findMany({
      where: { bookId, period, accountId: { in: pnlAccounts.map((a) => a.id) } },
    });
    const balMap = new Map(pnlBalances.map((b) => [b.accountId, b]));
    for (const a of pnlAccounts) {
      const net = this.netOfAccount(a as AccountLike, balMap.get(a.id));
      if (!net.isZero())
        throw new BadRequestException(
          `损益科目 ${a.code} ${a.name} 尚未结转，请先执行损益结转`,
        );
    }

    const leafAccounts = await this.prisma.account.findMany({
      where: { bookId, isLeaf: true },
      select: { id: true },
    });
    const allBalances = await this.prisma.accountBalance.findMany({
      where: { bookId, period, accountId: { in: leafAccounts.map((a) => a.id) } },
    });
    const trialBalance = computeTrialBalance(allBalances);
    if (!trialBalance.balanced)
      throw new BadRequestException('试算不平衡，无法结账');

    await this.prisma.period.update({
      where: { bookId_period: { bookId, period } },
      data: { status: 'closed', closedById: userId, closedAt: new Date() },
    });

    return { bookId, period, status: 'closed', trialBalance };
  }

  /** 反结账：仅当后续无已结账期间 */
  async reopen(bookId: number, period: string) {
    const periodRow = await this.prisma.period.findUnique({
      where: { bookId_period: { bookId, period } },
    });
    if (!periodRow) throw new NotFoundException('会计期间不存在');
    if (periodRow.status !== 'closed')
      throw new BadRequestException('期间未结账，无需反结账');

    const laterClosed = await this.prisma.period.findFirst({
      where: { bookId, period: { gt: period }, status: 'closed' },
    });
    if (laterClosed)
      throw new BadRequestException('存在已结账的后续期间，禁止反结账');

    await this.prisma.period.update({
      where: { bookId_period: { bookId, period } },
      data: { status: 'open', closedById: null, closedAt: null },
    });

    return { bookId, period, status: 'open' };
  }

  /** 期间列表（含结账状态，供前端） */
  async periods(bookId: number) {
    const periods = await this.prisma.period.findMany({
      where: { bookId },
      orderBy: { period: 'asc' },
    });
    return {
      rows: periods.map((p) => ({
        bookId: p.bookId,
        period: p.period,
        status: p.status,
        isYearEnd: p.isYearEnd,
        closedAt: p.closedAt,
      })),
    };
  }
}
