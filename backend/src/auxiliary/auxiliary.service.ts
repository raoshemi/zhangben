import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuxFieldDef,
  MAX_CUSTOM_FIELDS,
  SYSTEM_AUX_CATEGORIES,
  nextSequentialCode,
} from '../shared/aux-categories';
import {
  BatchAuxiliaryDto,
  CreateAuxCategoryDto,
  CreateAuxiliaryDto,
  CreateCurrencyDto,
  ImportAuxiliaryDto,
  UpdateAuxCategoryDto,
  UpdateAuxiliaryDto,
  UpdateCurrencyDto,
} from './dto';

type Db = PrismaService | Prisma.TransactionClient;

const systemDef = new Map(SYSTEM_AUX_CATEGORIES.map((c) => [c.code, c]));

/** 补齐账套的系统预置辅助核算类别（幂等），新建账套与旧数据都适用 */
export async function ensureSystemAuxCategories(db: Db, bookId: number) {
  const existing = await db.auxCategory.findMany({
    where: { bookId, isSystem: true },
    select: { code: true },
  });
  const have = new Set(existing.map((e) => e.code));
  const missing = SYSTEM_AUX_CATEGORIES.filter((c) => !have.has(c.code));
  if (missing.length > 0) {
    await db.auxCategory.createMany({
      data: missing.map((c) => ({
        bookId,
        code: c.code,
        name: c.name,
        isSystem: true,
        sortOrder: c.sortOrder,
      })),
      skipDuplicates: true,
    });
  }
}

/** 补齐本位币（幂等） */
export async function ensureBaseCurrency(db: Db, bookId: number) {
  const book = await db.accountBook.findUnique({ where: { id: bookId } });
  if (!book) return;
  const base = await db.currency.findFirst({ where: { bookId, isBase: true } });
  if (base) return;
  await db.currency.createMany({
    data: [
      {
        bookId,
        code: book.baseCurrency,
        name: book.baseCurrency === 'CNY' ? '人民币' : book.baseCurrency,
        rate: 1,
        isBase: true,
      },
    ],
    skipDuplicates: true,
  });
}

@Injectable()
export class AuxiliaryService {
  constructor(private readonly prisma: PrismaService) {}

  // ============================================================
  // 类别
  // ============================================================

  /** 类别的有效字段定义：系统类别取内置定义，自定义类别取 fields */
  private fieldsOf(cat: { code: string; isSystem: boolean; fields: Prisma.JsonValue }): AuxFieldDef[] {
    if (cat.isSystem) return systemDef.get(cat.code)?.fields ?? [];
    return Array.isArray(cat.fields) ? (cat.fields as unknown as AuxFieldDef[]) : [];
  }

  async listCategories(bookId: number) {
    await this.assertBook(bookId);
    await ensureSystemAuxCategories(this.prisma, bookId);
    const [cats, counts] = await Promise.all([
      this.prisma.auxCategory.findMany({
        where: { bookId },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.auxiliaryItem.groupBy({
        by: ['auxType'],
        where: { bookId },
        _count: { _all: true },
      }),
    ]);
    const countMap = new Map(counts.map((c) => [c.auxType, c._count._all]));
    return cats.map((c) => ({
      id: c.id,
      bookId: c.bookId,
      code: c.code,
      name: c.name,
      isSystem: c.isSystem,
      isActive: c.isActive,
      sortOrder: c.sortOrder,
      fields: this.fieldsOf(c),
      itemCount: countMap.get(c.code) ?? 0,
    }));
  }

  private normalizeFields(fields: { key?: string; label: string }[] | undefined): AuxFieldDef[] {
    const list = (fields ?? []).filter((f) => f.label && f.label.trim());
    if (list.length > MAX_CUSTOM_FIELDS) {
      throw new BadRequestException(`自定义字段最多 ${MAX_CUSTOM_FIELDS} 个`);
    }
    const labels = new Set<string>();
    const used = new Set<string>();
    return list.map((f, i) => {
      const label = f.label.trim();
      if (labels.has(label)) throw new BadRequestException(`字段名「${label}」重复`);
      labels.add(label);
      let key = f.key && /^f\d+$/.test(f.key) ? f.key : '';
      if (!key || used.has(key)) {
        let n = i + 1;
        while (used.has(`f${n}`)) n += 1;
        key = `f${n}`;
      }
      used.add(key);
      return { key, label, type: 'text' as const };
    });
  }

  async createCategory(dto: CreateAuxCategoryDto) {
    await this.assertBook(dto.bookId);
    await ensureSystemAuxCategories(this.prisma, dto.bookId);
    const name = dto.name.trim();
    const all = await this.prisma.auxCategory.findMany({ where: { bookId: dto.bookId } });
    if (all.some((c) => c.name === name)) {
      throw new BadRequestException(`辅助核算类别「${name}」已存在`);
    }
    // 自定义类别编码：custom1、custom2 ……（不随名称变化，保证引用稳定）
    let n = 1;
    const codes = new Set(all.map((c) => c.code));
    while (codes.has(`custom${n}`)) n += 1;
    const maxSort = all.reduce((m, c) => Math.max(m, c.sortOrder), 0);
    return this.prisma.auxCategory.create({
      data: {
        bookId: dto.bookId,
        code: `custom${n}`,
        name,
        isSystem: false,
        fields: this.normalizeFields(dto.fields) as unknown as Prisma.InputJsonValue,
        sortOrder: Math.max(maxSort, 100) + 1,
      },
    });
  }

  async updateCategory(id: number, dto: UpdateAuxCategoryDto) {
    const cat = await this.prisma.auxCategory.findUnique({ where: { id } });
    if (!cat) throw new NotFoundException('辅助核算类别不存在');
    if (cat.isSystem) {
      throw new BadRequestException('系统预置类别不能修改');
    }
    const data: Prisma.AuxCategoryUpdateInput = {};
    if (dto.name != null) {
      const name = dto.name.trim();
      const dup = await this.prisma.auxCategory.findFirst({
        where: { bookId: cat.bookId, name, id: { not: id } },
      });
      if (dup) throw new BadRequestException(`辅助核算类别「${name}」已存在`);
      data.name = name;
    }
    if (dto.fields) {
      data.fields = this.normalizeFields(dto.fields) as unknown as Prisma.InputJsonValue;
    }
    if (dto.isActive != null) {
      if (!dto.isActive) {
        const used = await this.accountsUsingCategory(cat.bookId, cat.code);
        if (used.length > 0) {
          throw new BadRequestException(
            `已有科目启用该辅助核算（${used.slice(0, 3).join('、')}${used.length > 3 ? ' 等' : ''}），不能停用`,
          );
        }
      }
      data.isActive = dto.isActive;
    }
    return this.prisma.auxCategory.update({ where: { id }, data });
  }

  async deleteCategory(id: number) {
    const cat = await this.prisma.auxCategory.findUnique({ where: { id } });
    if (!cat) throw new NotFoundException('辅助核算类别不存在');
    if (cat.isSystem) throw new BadRequestException('系统预置类别不能删除');
    const itemCount = await this.prisma.auxiliaryItem.count({
      where: { bookId: cat.bookId, auxType: cat.code },
    });
    if (itemCount > 0) {
      throw new BadRequestException(`该类别下还有 ${itemCount} 个辅助核算项，请先删除`);
    }
    const used = await this.accountsUsingCategory(cat.bookId, cat.code);
    if (used.length > 0) {
      throw new BadRequestException(
        `已有科目启用该辅助核算（${used.slice(0, 3).join('、')}${used.length > 3 ? ' 等' : ''}），不能删除`,
      );
    }
    await this.prisma.auxCategory.delete({ where: { id } });
    return { ok: true };
  }

  private async accountsUsingCategory(bookId: number, code: string) {
    const accounts = await this.prisma.account.findMany({
      where: { bookId, auxFlags: { array_contains: [code] } },
      select: { code: true, name: true },
      orderBy: { code: 'asc' },
    });
    return accounts.map((a) => `${a.code} ${a.name}`);
  }

  private async getCategory(bookId: number, code: string) {
    await ensureSystemAuxCategories(this.prisma, bookId);
    const cat = await this.prisma.auxCategory.findUnique({
      where: { bookId_code: { bookId, code } },
    });
    if (!cat) throw new BadRequestException(`辅助核算类别「${code}」不存在`);
    return cat;
  }

  // ============================================================
  // 辅助核算项
  // ============================================================

  listItems(bookId: number, auxType?: string) {
    return this.prisma.auxiliaryItem.findMany({
      where: { bookId, ...(auxType ? { auxType } : {}) },
      orderBy: [{ auxType: 'asc' }, { code: 'asc' }],
    });
  }

  async nextCode(bookId: number, auxType: string) {
    const items = await this.prisma.auxiliaryItem.findMany({
      where: { bookId, auxType },
      select: { code: true },
    });
    return { code: nextSequentialCode(items.map((i) => i.code)) };
  }

  /** 只保留类别定义过的扩展字段，值裁剪为字符串 */
  private cleanExtra(fields: AuxFieldDef[], extra?: Record<string, unknown>) {
    if (!extra) return undefined;
    const out: Record<string, string> = {};
    for (const f of fields) {
      const v = extra[f.key];
      if (v == null) continue;
      const s = String(v).trim().slice(0, 200);
      if (s) out[f.key] = s;
    }
    return out;
  }

  async createItem(dto: CreateAuxiliaryDto) {
    await this.assertBook(dto.bookId);
    const cat = await this.getCategory(dto.bookId, dto.auxType);
    if (!cat.isActive) throw new BadRequestException(`辅助核算类别「${cat.name}」已停用`);
    const code = dto.code?.trim() || (await this.nextCode(dto.bookId, dto.auxType)).code;
    await this.assertCodeFree(dto.bookId, dto.auxType, code);
    return this.prisma.auxiliaryItem.create({
      data: {
        bookId: dto.bookId,
        auxType: dto.auxType,
        code,
        name: dto.name.trim(),
        extra: this.cleanExtra(this.fieldsOf(cat), dto.extra) ?? undefined,
        remark: dto.remark?.trim() || null,
      },
    });
  }

  async updateItem(id: number, dto: UpdateAuxiliaryDto) {
    const item = await this.prisma.auxiliaryItem.findUnique({ where: { id } });
    if (!item) throw new NotFoundException('辅助核算项不存在');
    const cat = await this.getCategory(item.bookId, item.auxType);
    const data: Prisma.AuxiliaryItemUpdateInput = {};
    if (dto.code != null && dto.code.trim() !== item.code) {
      const code = dto.code.trim();
      await this.assertCodeFree(item.bookId, item.auxType, code, id);
      data.code = code;
    }
    if (dto.name != null) data.name = dto.name.trim();
    if (dto.extra) {
      data.extra = (this.cleanExtra(this.fieldsOf(cat), dto.extra) ?? {}) as Prisma.InputJsonValue;
    }
    if (dto.remark !== undefined) data.remark = dto.remark?.trim() || null;
    if (dto.isActive != null) data.isActive = dto.isActive;
    return this.prisma.auxiliaryItem.update({ where: { id }, data });
  }

  private async assertCodeFree(bookId: number, auxType: string, code: string, selfId?: number) {
    const dup = await this.prisma.auxiliaryItem.findUnique({
      where: { bookId_auxType_code: { bookId, auxType, code } },
    });
    if (dup && dup.id !== selfId) {
      throw new BadRequestException(`编码「${code}」已被「${dup.name}」使用`);
    }
  }

  /** 被凭证或期初引用的辅助项不能删除（金蝶规则），可改为停用 */
  private async usageOf(id: number) {
    const [entryCount, openingCount] = await Promise.all([
      this.prisma.voucherEntryAux.count({ where: { auxiliaryItemId: id } }),
      this.prisma.openingBalanceLineAux.count({ where: { auxItemId: id } }),
    ]);
    return { entryCount, openingCount };
  }

  async deleteItem(id: number) {
    const item = await this.prisma.auxiliaryItem.findUnique({ where: { id } });
    if (!item) throw new NotFoundException('辅助核算项不存在');
    const { entryCount, openingCount } = await this.usageOf(id);
    if (entryCount > 0 || openingCount > 0) {
      const parts = [
        entryCount > 0 ? `${entryCount} 条凭证分录` : '',
        openingCount > 0 ? '期初余额' : '',
      ].filter(Boolean);
      throw new BadRequestException(
        `「${item.code} ${item.name}」已被${parts.join('和')}使用，不能删除，可改为停用`,
      );
    }
    await this.prisma.auxiliaryItem.delete({ where: { id } });
    return { ok: true };
  }

  async batch(dto: BatchAuxiliaryDto) {
    const ok: number[] = [];
    const failed: { id: number; message: string }[] = [];
    for (const id of dto.ids) {
      try {
        if (dto.action === 'delete') await this.deleteItem(id);
        else await this.updateItem(id, { isActive: dto.action === 'enable' });
        ok.push(id);
      } catch (e) {
        failed.push({ id, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return { ok, failed };
  }

  /** Excel 导入：编码已存在则更新名称/扩展字段，否则新增；编码为空自动编号 */
  async importItems(dto: ImportAuxiliaryDto) {
    await this.assertBook(dto.bookId);
    const cat = await this.getCategory(dto.bookId, dto.auxType);
    const fields = this.fieldsOf(cat);
    const existing = await this.prisma.auxiliaryItem.findMany({
      where: { bookId: dto.bookId, auxType: dto.auxType },
    });
    const byCode = new Map(existing.map((e) => [e.code, e]));
    const codes = existing.map((e) => e.code);
    const seen = new Set<string>();
    let created = 0;
    let updated = 0;
    const errors: { row: number; message: string }[] = [];

    await this.prisma.$transaction(async (tx) => {
      for (let i = 0; i < dto.rows.length; i += 1) {
        const r = dto.rows[i];
        const rowNo = i + 2; // Excel 第 1 行是表头
        const name = (r.name ?? '').trim();
        if (!name) {
          errors.push({ row: rowNo, message: '名称为空' });
          continue;
        }
        let code = (r.code ?? '').trim();
        if (!code) {
          code = nextSequentialCode(codes);
        }
        if (seen.has(code)) {
          errors.push({ row: rowNo, message: `编码「${code}」在文件中重复` });
          continue;
        }
        seen.add(code);
        const extra = this.cleanExtra(fields, r.extra);
        const hit = byCode.get(code);
        if (hit) {
          await tx.auxiliaryItem.update({
            where: { id: hit.id },
            data: {
              name,
              ...(extra ? { extra: { ...((hit.extra as object) ?? {}), ...extra } } : {}),
              ...(r.remark != null ? { remark: r.remark.trim() || null } : {}),
            },
          });
          updated += 1;
        } else {
          await tx.auxiliaryItem.create({
            data: {
              bookId: dto.bookId,
              auxType: dto.auxType,
              code,
              name,
              extra: extra ?? undefined,
              remark: r.remark?.trim() || null,
            },
          });
          codes.push(code);
          created += 1;
        }
      }
    });
    return { created, updated, errors };
  }

  // ============================================================
  // 币别
  // ============================================================

  async listCurrencies(bookId: number) {
    await this.assertBook(bookId);
    await ensureBaseCurrency(this.prisma, bookId);
    return this.prisma.currency.findMany({
      where: { bookId },
      orderBy: [{ isBase: 'desc' }, { code: 'asc' }],
    });
  }

  async createCurrency(dto: CreateCurrencyDto) {
    await this.assertBook(dto.bookId);
    await ensureBaseCurrency(this.prisma, dto.bookId);
    const dup = await this.prisma.currency.findUnique({
      where: { bookId_code: { bookId: dto.bookId, code: dto.code } },
    });
    if (dup) throw new BadRequestException(`币别 ${dto.code} 已存在`);
    if (new Prisma.Decimal(dto.rate).lte(0)) throw new BadRequestException('汇率必须大于 0');
    return this.prisma.currency.create({
      data: { bookId: dto.bookId, code: dto.code, name: dto.name.trim(), rate: dto.rate },
    });
  }

  async updateCurrency(id: number, dto: UpdateCurrencyDto) {
    const cur = await this.prisma.currency.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('币别不存在');
    if (cur.isBase && (dto.rate != null || dto.isActive === false)) {
      throw new BadRequestException('本位币汇率固定为 1，且不能停用');
    }
    if (dto.rate != null && new Prisma.Decimal(dto.rate).lte(0)) {
      throw new BadRequestException('汇率必须大于 0');
    }
    return this.prisma.currency.update({
      where: { id },
      data: {
        ...(dto.name != null ? { name: dto.name.trim() } : {}),
        ...(dto.rate != null ? { rate: dto.rate } : {}),
        ...(dto.isActive != null ? { isActive: dto.isActive } : {}),
      },
    });
  }

  async deleteCurrency(id: number) {
    const cur = await this.prisma.currency.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException('币别不存在');
    if (cur.isBase) throw new BadRequestException('本位币不能删除');
    const [accounts, entries] = await Promise.all([
      this.prisma.account.count({ where: { bookId: cur.bookId, currencyCode: cur.code } }),
      this.prisma.voucherEntry.count({
        where: { currencyCode: cur.code, voucher: { bookId: cur.bookId } },
      }),
    ]);
    if (accounts > 0 || entries > 0) {
      throw new BadRequestException('该币别已被科目或凭证使用，不能删除，可改为停用');
    }
    await this.prisma.currency.delete({ where: { id } });
    return { ok: true };
  }

  private async assertBook(bookId: number) {
    const book = await this.prisma.accountBook.findUnique({ where: { id: bookId } });
    if (!book) throw new NotFoundException('账套不存在');
    return book;
  }
}
