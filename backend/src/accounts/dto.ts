import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const AMOUNT = /^\d+(\.\d{1,2})?$/;
const SIGNED_AMOUNT = /^-?\d+(\.\d{1,2})?$/;
const SIGNED_QTY = /^-?\d+(\.\d{1,4})?$/;

export class CreateBookDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsIn(['enterprise', 'small'])
  accountingStandard: string;

  @IsOptional()
  @IsString()
  baseCurrency?: string;

  @IsString()
  startDate: string;

  /** 账套不设固定结束时间：不填则由后端按开始时间 +20 年生成期间，归档时才停止使用 */
  @IsOptional()
  @IsString()
  endDate?: string;
}

export class UpdateBookDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** 科目编码规则，如 4-2-2-2 */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  codeRule?: string;
}

export class CreateAccountDto {
  @Type(() => Number)
  @IsInt()
  bookId: number;

  @IsString()
  @IsNotEmpty()
  @Matches(/^\d+$/, { message: '科目编码只能是数字' })
  code: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  /** 一级科目必填；下级科目继承上级类别 */
  @IsOptional()
  @IsIn(['asset', 'liability', 'common', 'equity', 'cost', 'pnl'])
  category?: string;

  @IsIn(['debit', 'credit'])
  balanceSide: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  parentId?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  auxFlags?: string[];

  /** 现金类科目（凭证上需指定现金流量项目） */
  @IsOptional()
  @IsBoolean()
  isCash?: boolean;

  @IsOptional()
  @IsBoolean()
  isQuantity?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  unit?: string;

  @IsOptional()
  @IsBoolean()
  isForeign?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currencyCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  mnemonic?: string;
}

export class UpdateAccountDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: '科目编码只能是数字' })
  code?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsIn(['debit', 'credit'])
  balanceSide?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  auxFlags?: string[];

  @IsOptional()
  @IsBoolean()
  isCash?: boolean;

  @IsOptional()
  @IsBoolean()
  isQuantity?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  unit?: string;

  @IsOptional()
  @IsBoolean()
  isForeign?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currencyCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  mnemonic?: string;
}

export class ImportAccountRowDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  balanceSide?: string;

  /** 辅助核算类别名称或编码，如 ["客户","项目"] */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  auxNames?: string[];

  @IsOptional()
  @IsString()
  unit?: string;

  @IsOptional()
  @IsString()
  currencyCode?: string;

  @IsOptional()
  @IsString()
  mnemonic?: string;
}

export class ImportAccountsDto {
  @Type(() => Number)
  @IsInt()
  bookId: number;

  @IsArray()
  @ArrayMaxSize(3000)
  @ValidateNested({ each: true })
  @Type(() => ImportAccountRowDto)
  rows: ImportAccountRowDto[];
}

// ---------------- 期初余额 ----------------

/**
 * 科目级期初（非辅助科目直接录；辅助科目由明细行汇总，传了也会被校验一致）。
 * 金额按借/贷分列，均为非负；数量与原币按科目余额方向记，可为负。
 */
export class InitialBalanceItemDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  accountId: number;

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '期初借方格式不正确' })
  initialDebit?: string;

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '期初贷方格式不正确' })
  initialCredit?: string;

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '本年累计借方格式不正确' })
  yearDebit?: string;

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '本年累计贷方格式不正确' })
  yearCredit?: string;

  @IsOptional()
  @IsString()
  @Matches(SIGNED_QTY, { message: '期初数量格式不正确（最多 4 位小数）' })
  initialQty?: string;

  @IsOptional()
  @IsString()
  @Matches(SIGNED_AMOUNT, { message: '期初原币格式不正确' })
  initialOrig?: string;
}

export class OpeningAuxDto {
  @IsString()
  @IsNotEmpty()
  auxType: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  auxItemId: number;
}

/** 辅助核算期初明细行：一行 = 一个辅助组合（如 部门A + 项目B） */
export class OpeningLineDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  accountId: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningAuxDto)
  auxs: OpeningAuxDto[];

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '期初借方格式不正确' })
  debit?: string;

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '期初贷方格式不正确' })
  credit?: string;

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '本年累计借方格式不正确' })
  yearDebit?: string;

  @IsOptional()
  @IsString()
  @Matches(AMOUNT, { message: '本年累计贷方格式不正确' })
  yearCredit?: string;

  @IsOptional()
  @IsString()
  @Matches(SIGNED_QTY, { message: '期初数量格式不正确（最多 4 位小数）' })
  qty?: string;

  @IsOptional()
  @IsString()
  @Matches(SIGNED_AMOUNT, { message: '期初原币格式不正确' })
  origAmount?: string;
}

export class SaveInitialBalancesDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bookId: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InitialBalanceItemDto)
  items: InitialBalanceItemDto[];

  /** 辅助明细行：整体替换（不传 = 保持不变） */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningLineDto)
  lines?: OpeningLineDto[];
}
