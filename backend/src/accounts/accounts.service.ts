import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Account, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateBookDto,
  CreateAccountDto,
  ImportAccountsDto,
  UpdateBookDto,
  UpdateAccountDto,
} from './dto';
import { enterpriseAccounts, smallAccounts, SeedAccount } from '../shared/account-chart';
import { buildPeriods } from '../shared/periods';
import { CASHFLOW_FLAG, balanceAuxTypesOf } from '../shared/aux-categories';
import {
  codeLengthAt,
  levelOfCode,
  nextChildCode,
  parseCodeRule,
  validateCodeRule,
} from '../shared/code-rule';
import { rebuildBalances } from '../shared/balance-rebuild';
import { dec } from '../common/ledger.util';
import {
  ensureBaseCurrency,
  ensureSystemAuxCategories,
} from '../auxiliary/auxiliary.service';

type Tx = Prisma.TransactionClient;

const CATEGORY_ALIAS: Record<string, string> = {
  资产: 'asset',
  负债: 'liability',
  共同: 'common',
  权益: 'equity',
  所有者权益: 'equity',
  成本: 'cost',
  损益: 'pnl',
};

const label = (a: { code: string; name: string }) => `「${a.code} ${a.name}」`;

@Injectable()
export class AccountsService {
  constructor(private readonly prisma: PrismaService) {}

  // ================================================================
  // 账套
  // ================================================================
  listBooks(includeArchived = false) {
    return this.prisma.accountBook.findMany({
      where: includeArchived ? {} : { isActive: true },
      orderBy: { id: 'asc' },
    });
  }

  async getBook(id: number) {
    const book = await this.prisma.accountBook.findUnique({ where: { id } });
    if (!book) throw new NotFoundException('账套不存在');
    return book;
  }

  /** 归档：置为停用，保留全部历史数据 */
  async archiveBook(id: number) {
    const book = await this.getBook(id);
    if (!book.isActive) return book;
    const activeCount = await this.prisma.accountBook.count({
      where: { isActive: true },
    });
    if (activeCount <= 1) {
      throw new BadRequestException('至少保留一个启用中的账套，不能归档最后一个');
    }
    return this.prisma.accountBook.update({
      where: { id },
      data: { isActive: false },
    });
  }

  /** 重新启用 */
  async restoreBook(id: number) {
    await this.getBook(id);
    return this.prisma.accountBook.update({
      where: { id },
      data: { isActive: true },
    });
  }

  /** 彻底删除账套（仅当账套内没有任何凭证时允许；有凭证请用归档） */
  async deleteBook(id: number) {
    await this.getBook(id);
    const voucherCount = await this.prisma.voucher.count({
      where: { bookId: id },
    });
    if (voucherCount > 0) {
      throw new BadRequestException(
        `该账套已有 ${voucherCount} 张凭证，不能删除；如需停用请改用「归档」`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.accountBalance.deleteMany({ where: { bookId: id } });
      await tx.asset.deleteMany({ where: { bookId: id } });
      await tx.reportTemplate.deleteMany({ where: { bookId: id } });
      await tx.period.deleteMany({ where: { bookId: id } });
      await tx.openingBalanceLine.deleteMany({ where: { bookId: id } });
      await tx.auxiliaryItem.deleteMany({ where: { bookId: id } });
      await tx.auxCategory.deleteMany({ where: { bookId: id } });
      await tx.currency.deleteMany({ where: { bookId: id } });
      await tx.cashFlowItem.deleteMany({ where: { bookId: id } });
      await tx.account.updateMany({ where: { bookId: id }, data: { parentId: null } });
      await tx.account.deleteMany({ where: { bookId: id } });
      await tx.accountBook.delete({ where: { id } });
    });
    return { ok: true };
  }

  async createBook(dto: CreateBookDto) {
    const startDate = new Date(dto.startDate);
    // 账套在建立时不设固定结束时间：未指定则给 20 年期间，
    // 真正停止使用由「归档」动作决定（isActive=false）。
    const endDate = dto.endDate
      ? new Date(dto.endDate)
      : new Date(startDate.getFullYear() + 20, 11, 31);
    const book = await this.prisma.accountBook.create({
      data: {
        name: dto.name,
        accountingStandard: dto.accountingStandard,
        baseCurrency: dto.baseCurrency ?? 'CNY',
        startDate,
        endDate,
      },
    });
    const chart =
      dto.accountingStandard === 'small' ? smallAccounts : enterpriseAccounts;
    await this.importChart(book.id, chart);
    await this.prisma.period.createMany({
      data: buildPeriods(book.id, book.startDate, book.endDate),
    });
    await ensureSystemAuxCategories(this.prisma, book.id);
    await ensureBaseCurrency(this.prisma, book.id);
    return book;
  }

  async updateBook(id: number, dto: UpdateBookDto) {
    await this.getBook(id);
    const data: Prisma.AccountBookUpdateInput = {};
    if (dto.name != null) data.name = dto.name;
    if (dto.isActive != null) data.isActive = dto.isActive;
    if (dto.codeRule != null) {
      const rule = dto.codeRule.replace(/\s/g, '');
      const err = validateCodeRule(rule);
      if (err) throw new BadRequestException(err);
      // 已有科目必须都符合新规则（编码长度与级次对应）
      const segs = parseCodeRule(rule);
      const accounts = await this.prisma.account.findMany({ where: { bookId: id } });
      const bad = accounts.filter((a) => levelOfCode(segs, a.code) !== a.level);
      if (bad.length > 0) {
        throw new BadRequestException(
          `已有科目不符合新规则：${bad
            .slice(0, 3)
            .map((a) => a.code)
            .join('、')}${bad.length > 3 ? ' 等' : ''}`,
        );
      }
      data.codeRule = rule;
    }
    return this.prisma.accountBook.update({ where: { id }, data });
  }

  // ================================================================
  // 科目
  // ================================================================
  listAccounts(bookId: number) {
    return this.prisma.account.findMany({
      where: { bookId },
      orderBy: { code: 'asc' },
    });
  }

  private async getAccount(id: number) {
    const account = await this.prisma.account.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('科目不存在');
    return account;
  }

  /** 科目的使用情况：用于删除/修改/新增下级前的判断与提示 */
  async usage(id: number, db: PrismaService | Tx = this.prisma) {
    const account = await db.account.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('科目不存在');
    const [entryCount, childCount, lineCount, assetCount] = await Promise.all([
      db.voucherEntry.count({ where: { accountId: id } }),
      db.account.count({ where: { parentId: id } }),
      db.openingBalanceLine.count({ where: { accountId: id } }),
      db.asset.count({
        where: {
          OR: [{ depreciationAccountId: id }, { accumulatedDepreciationAccountId: id }],
        },
      }),
    ]);
    const hasOpening =
      lineCount > 0 ||
      !dec(account.initialDebit).isZero() ||
      !dec(account.initialCredit).isZero() ||
      !dec(account.yearDebit).isZero() ||
      !dec(account.yearCredit).isZero() ||
      !dec(account.initialQty).isZero() ||
      !dec(account.initialOrig).isZero();
    return {
      accountId: id,
      entryCount,
      childCount,
      hasOpening,
      assetCount,
      /** 是否有业务数据（新增下级时需迁移到下级） */
      hasData: entryCount > 0 || hasOpening || assetCount > 0,
    };
  }

  /** 新增科目时的建议编码：下级 = 上级编码 + 本级流水号 */
  async nextCode(bookId: number, parentId?: number) {
    const book = await this.getBook(bookId);
    const rule = parseCodeRule(book.codeRule);
    if (!parentId) {
      return { code: '', level: 1, codeLength: rule[0], codeRule: book.codeRule };
    }
    const parent = await this.getAccount(parentId);
    if (parent.bookId !== bookId) throw new BadRequestException('上级科目不属于该账套');
    if (parent.level >= rule.length) {
      throw new BadRequestException(`编码规则 ${book.codeRule} 最多 ${rule.length} 级，不能再新增下级`);
    }
    const siblings = await this.prisma.account.findMany({
      where: { bookId, parentId },
      select: { code: true },
    });
    const code = nextChildCode(rule, parent.code, parent.level, siblings.map((s) => s.code));
    return {
      code: code ?? '',
      level: parent.level + 1,
      codeLength: codeLengthAt(rule, parent.level + 1),
      codeRule: book.codeRule,
    };
  }

  /** 校验辅助核算类别是否存在且启用；返回规范化后的 auxFlags（含现金标记） */
  private async normalizeFlags(
    db: PrismaService | Tx,
    bookId: number,
    auxFlags: string[] | undefined,
    isCash: boolean,
  ): Promise<string[]> {
    const types = [...new Set((auxFlags ?? []).filter((x) => x && x !== CASHFLOW_FLAG))];
    if (types.length > 0) {
      await ensureSystemAuxCategories(db, bookId);
      const cats = await db.auxCategory.findMany({ where: { bookId, code: { in: types } } });
      const byCode = new Map(cats.map((c) => [c.code, c]));
      for (const t of types) {
        const c = byCode.get(t);
        if (!c) throw new BadRequestException(`辅助核算类别「${t}」不存在`);
        if (!c.isActive) throw new BadRequestException(`辅助核算类别「${c.name}」已停用`);
      }
      // 按类别排序保存，展示稳定
      const order = new Map(cats.map((c) => [c.code, c.sortOrder * 10000 + c.id]));
      types.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    }
    return isCash ? [CASHFLOW_FLAG, ...types] : types;
  }

  private async assertCurrency(db: PrismaService | Tx, bookId: number, code?: string | null) {
    if (!code) throw new BadRequestException('启用外币核算时请选择币别');
    await ensureBaseCurrency(db, bookId);
    const cur = await db.currency.findUnique({ where: { bookId_code: { bookId, code } } });
    if (!cur) throw new BadRequestException(`币别 ${code} 不存在，请先在「币别」中新增`);
    if (cur.isBase) throw new BadRequestException('外币核算不能选择本位币');
  }

  /**
   * 新增科目（金蝶规则）：
   * - 编码必须符合编码规则：一级为规则首段长度；下级 = 上级编码 + 本级段长度；
   * - 下级继承上级的类别；上级原为明细科目且已有数据（凭证/期初/固定资产引用）时，
   *   这些数据整体迁移到新增的下级科目，下级同时继承上级的辅助核算/数量/外币设置；
   * - 上级变为汇总科目，不再直接录凭证。
   */
  async createAccount(dto: CreateAccountDto) {
    const book = await this.getBook(dto.bookId);
    const rule = parseCodeRule(book.codeRule);
    const code = dto.code.trim();
    const exists = await this.prisma.account.findUnique({
      where: { bookId_code: { bookId: dto.bookId, code } },
    });
    if (exists) throw new BadRequestException(`科目编码 ${code} 已存在`);

    let parent: Account | null = null;
    let level = 1;
    let category = dto.category;
    if (dto.parentId) {
      parent = await this.getAccount(dto.parentId);
      if (parent.bookId !== dto.bookId) throw new BadRequestException('上级科目不属于该账套');
      if (parent.level >= rule.length) {
        throw new BadRequestException(`编码规则 ${book.codeRule} 最多 ${rule.length} 级`);
      }
      level = parent.level + 1;
      const len = codeLengthAt(rule, level);
      if (!code.startsWith(parent.code) || code.length !== len) {
        throw new BadRequestException(
          `下级科目编码应以上级编码 ${parent.code} 开头、共 ${len} 位（编码规则 ${book.codeRule}）`,
        );
      }
      category = parent.category;
    } else {
      if (code.length !== rule[0]) {
        throw new BadRequestException(`一级科目编码应为 ${rule[0]} 位（编码规则 ${book.codeRule}）`);
      }
      if (!category) throw new BadRequestException('请选择科目类别');
    }

    return this.prisma.$transaction(
      async (tx) => {
        const parentUsage = parent && parent.isLeaf ? await this.usage(parent.id, tx) : null;
        const migrate = !!parentUsage?.hasData;
        const parentIsCash = !!parent && (Array.isArray(parent.auxFlags) ? parent.auxFlags : []).includes(CASHFLOW_FLAG);
        const isCash = dto.isCash ?? (dto.auxFlags?.includes(CASHFLOW_FLAG) || parentIsCash);

        // 迁移数据时必须继承上级的核算设置，保证历史分录的辅助/数量/外币口径不变
        const auxFlags = migrate
          ? await this.normalizeFlags(tx, dto.bookId, balanceAuxTypesOf(parent!.auxFlags), isCash)
          : await this.normalizeFlags(tx, dto.bookId, dto.auxFlags, isCash);
        const isQuantity = migrate ? parent!.isQuantity : (dto.isQuantity ?? false);
        const unit = migrate ? parent!.unit : dto.unit?.trim() || null;
        const isForeign = migrate ? parent!.isForeign : (dto.isForeign ?? false);
        const currencyCode = migrate ? parent!.currencyCode : isForeign ? dto.currencyCode : null;
        if (!migrate && isForeign) await this.assertCurrency(tx, dto.bookId, currencyCode);
        if (isQuantity && !unit && !migrate) {
          throw new BadRequestException('启用数量核算时请填写计量单位');
        }

        const child = await tx.account.create({
          data: {
            bookId: dto.bookId,
            code,
            name: dto.name.trim(),
            category: category!,
            balanceSide: dto.balanceSide,
            parentId: parent?.id ?? null,
            level,
            isLeaf: true,
            auxFlags,
            isQuantity,
            unit,
            isForeign,
            currencyCode,
            mnemonic: dto.mnemonic?.trim() || null,
            ...(migrate
              ? {
                  initialDebit: parent!.initialDebit,
                  initialCredit: parent!.initialCredit,
                  yearDebit: parent!.yearDebit,
                  yearCredit: parent!.yearCredit,
                  initialQty: parent!.initialQty,
                  initialOrig: parent!.initialOrig,
                }
              : {}),
          },
        });

        if (parent && parent.isLeaf) {
          if (migrate) {
            await tx.voucherEntry.updateMany({
              where: { accountId: parent.id },
              data: { accountId: child.id },
            });
            await tx.openingBalanceLine.updateMany({
              where: { accountId: parent.id },
              data: { accountId: child.id },
            });
            await tx.asset.updateMany({
              where: { depreciationAccountId: parent.id },
              data: { depreciationAccountId: child.id },
            });
            await tx.asset.updateMany({
              where: { accumulatedDepreciationAccountId: parent.id },
              data: { accumulatedDepreciationAccountId: child.id },
            });
          }
          // 上级变为汇总科目：清空期初与余额型辅助（汇总科目由下级滚动汇总）
          await tx.account.update({
            where: { id: parent.id },
            data: {
              isLeaf: false,
              auxFlags: parentIsCash ? [CASHFLOW_FLAG] : [],
              initialDebit: 0,
              initialCredit: 0,
              yearDebit: 0,
              yearCredit: 0,
              initialQty: 0,
              initialOrig: 0,
            },
          });
          if (migrate) await rebuildBalances(tx, dto.bookId);
        }
        return { ...child, migratedFromParent: migrate };
      },
      { timeout: 60_000 },
    );
  }

  /**
   * 修改科目（金蝶规则）：
   * - 编码：无下级、无凭证、无期初时可改，且须符合编码规则；
   * - 辅助核算：已有凭证或期初的科目不能修改（需先清理数据）；
   * - 外币币别：已有凭证时不能修改；
   * - 停用：有余额不能停用；停用上级会连同下级一起停用，启用下级会连同上级一起启用。
   */
  async updateAccount(id: number, dto: UpdateAccountDto) {
    const account = await this.getAccount(id);
    const book = await this.getBook(account.bookId);
    const usage = await this.usage(id);
    const data: Prisma.AccountUpdateInput = {};

    if (dto.code != null && dto.code.trim() !== account.code) {
      const code = dto.code.trim();
      if (usage.childCount > 0 || usage.entryCount > 0 || usage.hasOpening) {
        throw new BadRequestException(`${label(account)}已有下级科目或业务数据，不能修改编码`);
      }
      const rule = parseCodeRule(book.codeRule);
      const len = codeLengthAt(rule, account.level);
      if (code.length !== len) {
        throw new BadRequestException(`该级科目编码应为 ${len} 位（编码规则 ${book.codeRule}）`);
      }
      if (account.parentId) {
        const parent = await this.getAccount(account.parentId);
        if (!code.startsWith(parent.code)) {
          throw new BadRequestException(`下级科目编码应以上级编码 ${parent.code} 开头`);
        }
      }
      const dup = await this.prisma.account.findUnique({
        where: { bookId_code: { bookId: account.bookId, code } },
      });
      if (dup) throw new BadRequestException(`科目编码 ${code} 已存在`);
      data.code = code;
    }
    if (dto.name != null) data.name = dto.name.trim();
    if (dto.mnemonic !== undefined) data.mnemonic = dto.mnemonic?.trim() || null;
    if (dto.balanceSide != null) data.balanceSide = dto.balanceSide;

    const curFlags = Array.isArray(account.auxFlags) ? (account.auxFlags as string[]) : [];
    const curCash = curFlags.includes(CASHFLOW_FLAG);
    const curTypes = balanceAuxTypesOf(curFlags);
    const wantCash = dto.isCash ?? (dto.auxFlags ? dto.auxFlags.includes(CASHFLOW_FLAG) || curCash : curCash);
    const wantTypes = dto.auxFlags ? dto.auxFlags.filter((x) => x !== CASHFLOW_FLAG) : curTypes;
    const typesChanged =
      wantTypes.length !== curTypes.length || wantTypes.some((t) => !curTypes.includes(t));
    if (typesChanged) {
      if (!account.isLeaf) {
        throw new BadRequestException('只有明细科目可以设置辅助核算');
      }
      if (usage.entryCount > 0) {
        throw new BadRequestException(
          `${label(account)}已有 ${usage.entryCount} 条凭证分录，不能修改辅助核算`,
        );
      }
      if (usage.hasOpening) {
        throw new BadRequestException(`${label(account)}已录入期初余额，请先清空期初后再修改辅助核算`);
      }
    }
    if (typesChanged || wantCash !== curCash) {
      data.auxFlags = await this.normalizeFlags(this.prisma, account.bookId, wantTypes, wantCash);
    }

    if (dto.isQuantity != null || dto.unit !== undefined) {
      const isQuantity = dto.isQuantity ?? account.isQuantity;
      const unit = dto.unit !== undefined ? dto.unit?.trim() || null : account.unit;
      if (isQuantity && !unit) throw new BadRequestException('启用数量核算时请填写计量单位');
      data.isQuantity = isQuantity;
      data.unit = isQuantity ? unit : null;
    }
    if (dto.isForeign != null || dto.currencyCode !== undefined) {
      const isForeign = dto.isForeign ?? account.isForeign;
      const currencyCode = isForeign ? (dto.currencyCode ?? account.currencyCode) : null;
      if (isForeign) await this.assertCurrency(this.prisma, account.bookId, currencyCode);
      if ((currencyCode ?? null) !== (account.currencyCode ?? null) && usage.entryCount > 0) {
        throw new BadRequestException(`${label(account)}已有凭证分录，不能修改外币核算币别`);
      }
      data.isForeign = isForeign;
      data.currencyCode = currencyCode;
    }

    if (dto.isActive != null && dto.isActive !== account.isActive) {
      if (!dto.isActive) {
        const ids = await this.descendantIds(account.bookId, id);
        const openingNonZero = await this.prisma.account.count({
          where: {
            id: { in: ids },
            OR: [{ initialDebit: { not: 0 } }, { initialCredit: { not: 0 } }],
          },
        });
        const latestHasBalance =
          (await this.latestBalanceNonZero(account.bookId, ids)) ||
          (openingNonZero > 0 &&
            (await this.prisma.accountBalance.count({
              where: { bookId: account.bookId, accountId: { in: ids } },
            })) === 0);
        if (latestHasBalance) {
          throw new BadRequestException(`${label(account)}（或其下级）尚有余额，不能停用`);
        }
        await this.prisma.account.updateMany({
          where: { id: { in: ids } },
          data: { isActive: false },
        });
      } else {
        const ancestors = await this.ancestorIds(id);
        await this.prisma.account.updateMany({
          where: { id: { in: [id, ...ancestors] } },
          data: { isActive: true },
        });
      }
      data.isActive = dto.isActive;
    }

    return this.prisma.account.update({ where: { id }, data });
  }

  /** 每个科目在其最后一个快照期间的期末余额是否非零 */
  private async latestBalanceNonZero(bookId: number, ids: number[]) {
    const rows = await this.prisma.accountBalance.findMany({
      where: { bookId, accountId: { in: ids } },
      orderBy: { period: 'desc' },
    });
    const seen = new Set<number>();
    for (const r of rows) {
      if (seen.has(r.accountId)) continue;
      seen.add(r.accountId);
      if (!dec(r.finalDebit).isZero() || !dec(r.finalCredit).isZero()) return true;
    }
    return false;
  }

  private async descendantIds(bookId: number, id: number): Promise<number[]> {
    const all = await this.prisma.account.findMany({
      where: { bookId },
      select: { id: true, parentId: true },
    });
    const children = new Map<number, number[]>();
    for (const a of all) {
      if (a.parentId == null) continue;
      children.set(a.parentId, [...(children.get(a.parentId) ?? []), a.id]);
    }
    const out: number[] = [];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      out.push(cur);
      stack.push(...(children.get(cur) ?? []));
    }
    return out;
  }

  private async ancestorIds(id: number): Promise<number[]> {
    const out: number[] = [];
    let cur = await this.prisma.account.findUnique({ where: { id }, select: { parentId: true } });
    while (cur?.parentId) {
      out.push(cur.parentId);
      cur = await this.prisma.account.findUnique({
        where: { id: cur.parentId },
        select: { parentId: true },
      });
    }
    return out;
  }

  /** 删除科目：有下级、凭证、期初或固定资产引用时禁止；删除最后一个下级后上级恢复为明细科目 */
  async deleteAccount(id: number) {
    const account = await this.getAccount(id);
    const usage = await this.usage(id);
    if (usage.childCount > 0) throw new BadRequestException('该科目有下级科目，请先删除下级');
    if (usage.entryCount > 0) throw new BadRequestException('该科目已有凭证分录，不可删除');
    if (usage.hasOpening) throw new BadRequestException('该科目已录入期初余额，请先清空期初');
    if (usage.assetCount > 0) throw new BadRequestException('该科目被固定资产卡片引用，不可删除');
    await this.prisma.$transaction(async (tx) => {
      await tx.accountBalance.deleteMany({ where: { accountId: id } });
      await tx.account.delete({ where: { id } });
      if (account.parentId) {
        const left = await tx.account.count({ where: { parentId: account.parentId } });
        if (left === 0) {
          await tx.account.update({ where: { id: account.parentId }, data: { isLeaf: true } });
        }
      }
    });
    return { ok: true };
  }

  /**
   * Excel 导入科目：按编码规则推断级次与上级；已存在的编码跳过；
   * 上级为已有数据的明细科目时不自动迁移（请在页面上新增下级）。
   */
  async importAccounts(dto: ImportAccountsDto) {
    const book = await this.getBook(dto.bookId);
    const rule = parseCodeRule(book.codeRule);
    await ensureSystemAuxCategories(this.prisma, dto.bookId);
    const cats = await this.prisma.auxCategory.findMany({ where: { bookId: dto.bookId } });
    const catByKey = new Map<string, string>();
    for (const c of cats) {
      catByKey.set(c.code, c.code);
      catByKey.set(c.name, c.code);
    }
    const existing = await this.prisma.account.findMany({ where: { bookId: dto.bookId } });
    const byCode = new Map(existing.map((a) => [a.code, a]));
    const rows = dto.rows
      .map((r, i) => ({ ...r, code: String(r.code ?? '').trim(), rowNo: i + 2 }))
      .sort((a, b) => a.code.length - b.code.length || a.code.localeCompare(b.code));

    let created = 0;
    let skipped = 0;
    const errors: { row: number; message: string }[] = [];
    for (const r of rows) {
      try {
        if (!/^\d+$/.test(r.code)) throw new Error('科目编码只能是数字');
        if (!r.name?.trim()) throw new Error('科目名称为空');
        if (byCode.has(r.code)) {
          skipped += 1;
          continue;
        }
        const level = levelOfCode(rule, r.code);
        if (!level) throw new Error(`编码长度不符合编码规则 ${book.codeRule}`);
        let parent: Account | undefined;
        if (level > 1) {
          parent = byCode.get(r.code.slice(0, codeLengthAt(rule, level - 1)));
          if (!parent) throw new Error('找不到上级科目，请先导入上级');
          if (parent.isLeaf) {
            const u = await this.usage(parent.id);
            if (u.hasData) throw new Error(`上级科目 ${parent.code} 已有数据，请在页面上新增下级`);
          }
        }
        const rawCat = (r.category ?? '').trim();
        const category = parent?.category ?? CATEGORY_ALIAS[rawCat] ?? rawCat;
        if (!['asset', 'liability', 'common', 'equity', 'cost', 'pnl'].includes(category)) {
          throw new Error('一级科目需填写类别（资产/负债/共同/权益/成本/损益）');
        }
        const side = (r.balanceSide ?? '').trim();
        const balanceSide =
          side === '借' || side === 'debit'
            ? 'debit'
            : side === '贷' || side === 'credit'
              ? 'credit'
              : (parent?.balanceSide ??
                (['asset', 'cost'].includes(category) ? 'debit' : 'credit'));
        const auxFlags: string[] = [];
        for (const n of r.auxNames ?? []) {
          const key = n.trim();
          if (!key) continue;
          const code = catByKey.get(key);
          if (!code) throw new Error(`辅助核算「${key}」不存在`);
          auxFlags.push(code);
        }
        const unit = r.unit?.trim() || undefined;
        const currencyCode = r.currencyCode?.trim().toUpperCase() || undefined;
        const acc = await this.createAccount({
          bookId: dto.bookId,
          code: r.code,
          name: r.name.trim(),
          category,
          balanceSide,
          parentId: parent?.id,
          auxFlags,
          isQuantity: !!unit,
          unit,
          isForeign: !!currencyCode,
          currencyCode,
          mnemonic: r.mnemonic?.trim() || undefined,
        });
        byCode.set(acc.code, acc);
        if (parent) byCode.set(parent.code, { ...parent, isLeaf: false });
        created += 1;
      } catch (e) {
        errors.push({ row: r.rowNo, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return { created, skipped, errors };
  }

  // ---------------- 导入科目表 ----------------
  private async importChart(
    bookId: number,
    accounts: SeedAccount[],
    parentId: number | null = null,
    level = 1,
  ) {
    for (const a of accounts) {
      const hasChildren = !!a.children && a.children.length > 0;
      const account = await this.prisma.account.create({
        data: {
          bookId,
          code: a.code,
          name: a.name,
          category: a.category,
          balanceSide: a.side,
          level,
          parentId,
          isLeaf: !hasChildren,
          auxFlags: a.aux ?? [],
        },
      });
      if (hasChildren) {
        await this.importChart(bookId, a.children!, account.id, level + 1);
      }
    }
  }
}
