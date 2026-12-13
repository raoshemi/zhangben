import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { dec, decStr } from '../common/ledger.util';
import { auxKeyOf, balanceAuxTypesOf } from '../shared/aux-categories';
import { periodOf, rebuildBalances } from '../shared/balance-rebuild';
import { InitialBalanceItemDto, OpeningLineDto } from './dto';

type Db = PrismaService | Prisma.TransactionClient;

const CATEGORY_ORDER = ['asset', 'liability', 'common', 'equity', 'cost', 'pnl'];

interface OpeningAccountLike {
  category: string;
  isLeaf: boolean;
  initialDebit: Prisma.Decimal;
  initialCredit: Prisma.Decimal;
  yearDebit: Prisma.Decimal;
  yearCredit: Prisma.Decimal;
}

/** 期初试算平衡（金蝶：期初余额、本年累计发生额、年初余额三组借贷分别相等） */
export function computeOpeningTrial(accounts: OpeningAccountLike[], needYear: boolean) {
  let openingDebit = dec(0);
  let openingCredit = dec(0);
  let yearDebit = dec(0);
  let yearCredit = dec(0);
  let yearStartDebit = dec(0);
  let yearStartCredit = dec(0);
  const byCat = new Map<string, { debit: Prisma.Decimal; credit: Prisma.Decimal }>();
  for (const a of accounts) {
    if (!a.isLeaf) continue;
    const iD = dec(a.initialDebit);
    const iC = dec(a.initialCredit);
    const yD = dec(a.yearDebit);
    const yC = dec(a.yearCredit);
    openingDebit = openingDebit.plus(iD);
    openingCredit = openingCredit.plus(iC);
    yearDebit = yearDebit.plus(yD);
    yearCredit = yearCredit.plus(yC);
    // 年初余额（借为正）= 期初 - 本年借 + 本年贷
    const ys = iD.minus(iC).minus(yD).plus(yC);
    if (ys.gt(0)) yearStartDebit = yearStartDebit.plus(ys);
    else yearStartCredit = yearStartCredit.plus(ys.neg());
    const c = byCat.get(a.category) ?? { debit: dec(0), credit: dec(0) };
    const net = iD.minus(iC);
    if (net.gt(0)) c.debit = c.debit.plus(net);
    else c.credit = c.credit.plus(net.neg());
    byCat.set(a.category, c);
  }
  const openingBalanced = openingDebit.eq(openingCredit);
  const yearBalanced = !needYear || yearDebit.eq(yearCredit);
  const yearStartBalanced = !needYear || yearStartDebit.eq(yearStartCredit);
  return {
    balanced: openingBalanced && yearBalanced && yearStartBalanced,
    needYear,
    opening: {
      debit: decStr(openingDebit),
      credit: decStr(openingCredit),
      diff: decStr(openingDebit.minus(openingCredit).abs()),
      balanced: openingBalanced,
    },
    year: {
      debit: decStr(yearDebit),
      credit: decStr(yearCredit),
      diff: decStr(yearDebit.minus(yearCredit).abs()),
      balanced: yearBalanced,
    },
    yearStart: {
      debit: decStr(yearStartDebit),
      credit: decStr(yearStartCredit),
      diff: decStr(yearStartDebit.minus(yearStartCredit).abs()),
      balanced: yearStartBalanced,
    },
    byCategory: CATEGORY_ORDER.filter((c) => byCat.has(c)).map((c) => ({
      category: c,
      debit: decStr(byCat.get(c)!.debit),
      credit: decStr(byCat.get(c)!.credit),
    })),
  };
}

/** 期初锁定状态：建账首期已结账即锁定（金蝶规则），需反结账后才能修改 */
export async function openingLockOf(db: Db, bookId: number) {
  const book = await db.accountBook.findUnique({ where: { id: bookId } });
  if (!book) throw new NotFoundException('账套不存在');
  const firstPeriod = periodOf(book.startDate);
  const p = await db.period.findUnique({
    where: { bookId_period: { bookId, period: firstPeriod } },
  });
  const locked = p?.status === 'closed';
  return {
    book,
    firstPeriod,
    needYear: book.startDate.getUTCMonth() !== 0,
    locked,
    lockReason: locked
      ? `建账期间 ${firstPeriod} 已结账，期初余额已锁定；如需修改请先反结账到 ${firstPeriod}`
      : null,
  };
}

const parseAmt = (v: string | undefined) => {
  if (v == null || String(v).trim() === '') return dec(0);
  return dec(String(v).replace(/,/g, '').trim());
};

@Injectable()
export class OpeningService {
  constructor(private readonly prisma: PrismaService) {}

  async get(bookId: number) {
    const lock = await openingLockOf(this.prisma, bookId);
    const [accounts, lines] = await Promise.all([
      this.prisma.account.findMany({ where: { bookId }, orderBy: { code: 'asc' } }),
      this.prisma.openingBalanceLine.findMany({
        where: { bookId },
        include: { auxs: true },
        orderBy: [{ accountId: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      startPeriod: lock.firstPeriod,
      needYear: lock.needYear,
      locked: lock.locked,
      lockReason: lock.lockReason,
      accounts: accounts.map((a) => ({
        id: a.id,
        code: a.code,
        name: a.name,
        category: a.category,
        balanceSide: a.balanceSide,
        level: a.level,
        parentId: a.parentId,
        isLeaf: a.isLeaf,
        isActive: a.isActive,
        auxFlags: Array.isArray(a.auxFlags) ? a.auxFlags : [],
        isQuantity: a.isQuantity,
        unit: a.unit,
        isForeign: a.isForeign,
        currencyCode: a.currencyCode,
        initialDebit: decStr(a.initialDebit),
        initialCredit: decStr(a.initialCredit),
        yearDebit: decStr(a.yearDebit),
        yearCredit: decStr(a.yearCredit),
        initialQty: a.initialQty.toFixed(4),
        initialOrig: decStr(a.initialOrig),
      })),
      lines: lines.map((l) => ({
        id: l.id,
        accountId: l.accountId,
        auxs: l.auxs.map((x) => ({ auxType: x.auxType, auxItemId: x.auxItemId })),
        debit: decStr(l.debit),
        credit: decStr(l.credit),
        yearDebit: decStr(l.yearDebit),
        yearCredit: decStr(l.yearCredit),
        qty: l.qty.toFixed(4),
        origAmount: decStr(l.origAmount),
      })),
      trial: computeOpeningTrial(accounts, lock.needYear),
    };
  }

  async trial(bookId: number) {
    const lock = await openingLockOf(this.prisma, bookId);
    const accounts = await this.prisma.account.findMany({ where: { bookId } });
    return computeOpeningTrial(accounts, lock.needYear);
  }

  /**
   * 保存期初（整体）：
   * 1) 只能录明细科目；挂辅助核算的科目按「辅助组合」明细行录入，科目级 = 明细合计；
   * 2) 每个明细行必须覆盖科目启用的全部辅助类别（各选一个辅助项），同一组合不能重复；
   * 3) 允许暂存不平衡的期初（与金蝶一致），由试算平衡提示，首期结账时强制平衡；
   * 4) 建账首期已结账则锁定；保存后按新期初重建各期余额快照。
   */
  async save(bookId: number, items: InitialBalanceItemDto[], lines?: OpeningLineDto[]) {
    const lock = await openingLockOf(this.prisma, bookId);
    if (lock.locked) throw new BadRequestException(lock.lockReason);
    if (!lock.book.isActive) throw new BadRequestException('账套已归档，不能修改期初');

    const accounts = await this.prisma.account.findMany({ where: { bookId } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const label = (a: { code: string; name: string }) => `「${a.code} ${a.name}」`;

    // ---------- 科目级 ----------
    type Vals = {
      initialDebit: Prisma.Decimal;
      initialCredit: Prisma.Decimal;
      yearDebit: Prisma.Decimal;
      yearCredit: Prisma.Decimal;
      initialQty: Prisma.Decimal;
      initialOrig: Prisma.Decimal;
    };
    const updates = new Map<number, Vals>();
    for (const it of items) {
      const a = byId.get(it.accountId);
      if (!a) throw new BadRequestException(`科目 ${it.accountId} 不属于当前账套`);
      if (!a.isLeaf) {
        throw new BadRequestException(`${label(a)}不是明细科目，只能录明细科目的期初余额`);
      }
      if (balanceAuxTypesOf(a.auxFlags).length > 0) continue; // 辅助科目由明细行汇总
      updates.set(a.id, {
        initialDebit: parseAmt(it.initialDebit),
        initialCredit: parseAmt(it.initialCredit),
        yearDebit: lock.needYear ? parseAmt(it.yearDebit) : dec(0),
        yearCredit: lock.needYear ? parseAmt(it.yearCredit) : dec(0),
        initialQty: a.isQuantity ? parseAmt(it.initialQty) : dec(0),
        initialOrig: a.isForeign ? parseAmt(it.initialOrig) : dec(0),
      });
    }

    // ---------- 辅助明细行 ----------
    type LineRow = Vals & { accountId: number; auxKey: string; auxs: { auxType: string; auxItemId: number }[] };
    let lineRows: LineRow[] | null = null;
    if (lines) {
      const auxIds = [...new Set(lines.flatMap((l) => l.auxs.map((x) => x.auxItemId)))];
      const auxItems = auxIds.length
        ? await this.prisma.auxiliaryItem.findMany({ where: { id: { in: auxIds }, bookId } })
        : [];
      const auxMap = new Map(auxItems.map((x) => [x.id, x]));
      const seen = new Set<string>();
      lineRows = [];
      for (const l of lines) {
        const a = byId.get(l.accountId);
        if (!a || !a.isLeaf) {
          throw new BadRequestException(`科目 ${l.accountId} 不是本账套的明细科目`);
        }
        const types = balanceAuxTypesOf(a.auxFlags);
        if (types.length === 0) {
          throw new BadRequestException(`${label(a)}未启用辅助核算，不能录辅助明细`);
        }
        const given = new Map<string, number>();
        for (const x of l.auxs) {
          if (given.has(x.auxType)) {
            throw new BadRequestException(`${label(a)}的明细行中同一辅助类别出现多次`);
          }
          given.set(x.auxType, x.auxItemId);
        }
        for (const t of types) {
          if (!given.has(t)) {
            throw new BadRequestException(`${label(a)}的明细行缺少辅助核算「${t}」，请补全`);
          }
        }
        for (const [t, itemId] of given) {
          if (!types.includes(t)) {
            throw new BadRequestException(`${label(a)}未启用辅助核算「${t}」`);
          }
          const item = auxMap.get(itemId);
          if (!item || item.auxType !== t) {
            throw new BadRequestException(`辅助核算项 ${itemId} 不属于「${t}」`);
          }
        }
        const auxs = types.map((t) => ({ auxType: t, auxItemId: given.get(t)! }));
        const auxKey = auxKeyOf(auxs);
        const dupKey = `${a.id}#${auxKey}`;
        if (seen.has(dupKey)) {
          const names = auxs.map((x) => auxMap.get(x.auxItemId)?.name ?? x.auxItemId).join(' / ');
          throw new BadRequestException(`${label(a)}的辅助组合「${names}」重复`);
        }
        seen.add(dupKey);
        const row: LineRow = {
          accountId: a.id,
          auxKey,
          auxs,
          initialDebit: parseAmt(l.debit),
          initialCredit: parseAmt(l.credit),
          yearDebit: lock.needYear ? parseAmt(l.yearDebit) : dec(0),
          yearCredit: lock.needYear ? parseAmt(l.yearCredit) : dec(0),
          initialQty: a.isQuantity ? parseAmt(l.qty) : dec(0),
          initialOrig: a.isForeign ? parseAmt(l.origAmount) : dec(0),
        };
        const allZero =
          row.initialDebit.isZero() &&
          row.initialCredit.isZero() &&
          row.yearDebit.isZero() &&
          row.yearCredit.isZero() &&
          row.initialQty.isZero() &&
          row.initialOrig.isZero();
        if (!allZero) lineRows.push(row);
      }

      // 辅助科目：科目级 = 明细行合计（无明细行则归零）
      for (const a of accounts) {
        if (!a.isLeaf || balanceAuxTypesOf(a.auxFlags).length === 0) continue;
        const sum: Vals = {
          initialDebit: dec(0),
          initialCredit: dec(0),
          yearDebit: dec(0),
          yearCredit: dec(0),
          initialQty: dec(0),
          initialOrig: dec(0),
        };
        for (const r of lineRows) {
          if (r.accountId !== a.id) continue;
          sum.initialDebit = sum.initialDebit.plus(r.initialDebit);
          sum.initialCredit = sum.initialCredit.plus(r.initialCredit);
          sum.yearDebit = sum.yearDebit.plus(r.yearDebit);
          sum.yearCredit = sum.yearCredit.plus(r.yearCredit);
          sum.initialQty = sum.initialQty.plus(r.initialQty);
          sum.initialOrig = sum.initialOrig.plus(r.initialOrig);
        }
        updates.set(a.id, sum);
      }
    }

    await this.prisma.$transaction(
      async (tx) => {
        for (const [accountId, v] of updates) {
          const a = byId.get(accountId)!;
          const same =
            dec(a.initialDebit).eq(v.initialDebit) &&
            dec(a.initialCredit).eq(v.initialCredit) &&
            dec(a.yearDebit).eq(v.yearDebit) &&
            dec(a.yearCredit).eq(v.yearCredit) &&
            dec(a.initialQty).eq(v.initialQty) &&
            dec(a.initialOrig).eq(v.initialOrig);
          if (same) continue;
          await tx.account.update({ where: { id: accountId }, data: v });
        }
        if (lineRows) {
          await tx.openingBalanceLine.deleteMany({ where: { bookId } });
          for (const r of lineRows) {
            await tx.openingBalanceLine.create({
              data: {
                bookId,
                accountId: r.accountId,
                auxKey: r.auxKey,
                debit: r.initialDebit,
                credit: r.initialCredit,
                yearDebit: r.yearDebit,
                yearCredit: r.yearCredit,
                qty: r.initialQty,
                origAmount: r.initialOrig,
                auxs: { create: r.auxs },
              },
            });
          }
        }
        await rebuildBalances(tx, bookId);
      },
      { timeout: 60_000 },
    );

    const fresh = await this.prisma.account.findMany({ where: { bookId } });
    const trial = computeOpeningTrial(fresh, lock.needYear);
    return {
      ok: true,
      totalDebit: trial.opening.debit,
      totalCredit: trial.opening.credit,
      lineCount: lineRows?.length ?? undefined,
      trial,
    };
  }
}
