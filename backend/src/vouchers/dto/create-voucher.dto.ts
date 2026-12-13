import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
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

export const VOUCHER_TYPES = ['记', '收', '付', '转'] as const;

export const AUX_TYPES = [
  'customer',
  'supplier',
  'department',
  'employee',
  'project',
  'bank',
  'inventory',
] as const;

export class VoucherEntryAuxDto {
  // 辅助核算类别编码：系统预置（AUX_TYPES）或自定义类别（custom1…）
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  auxType: string;

  @Type(() => Number)
  @IsInt()
  auxiliaryItemId: number;
}

export class VoucherEntryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  summary: string;

  @Type(() => Number)
  @IsInt()
  accountId: number;

  @IsIn(['debit', 'credit'])
  direction: 'debit' | 'credit';

  // 金额以字符串传输，存储/运算使用 Prisma.Decimal，禁止浮点
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, { message: '金额必须为非负数字，最多两位小数' })
  amount: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  cashflowItemId?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VoucherEntryAuxDto)
  auxs?: VoucherEntryAuxDto[];

  /** 数量核算：数量（最多 4 位小数）与单价 */
  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,4})?$/, { message: '数量必须为非负数字，最多 4 位小数' })
  quantity?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,6})?$/, { message: '单价必须为非负数字，最多 6 位小数' })
  unitPrice?: string;

  /** 外币核算：币别、汇率、原币金额（本位币金额 = 原币 × 汇率） */
  @IsOptional()
  @IsString()
  @MaxLength(3)
  currencyCode?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,6})?$/, { message: '汇率必须为正数，最多 6 位小数' })
  exchangeRate?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, { message: '原币金额必须为非负数字，最多两位小数' })
  originalAmount?: string;
}

export class CreateVoucherDto {
  @Type(() => Number)
  @IsInt()
  bookId: number;

  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: '会计期间格式必须为 YYYY-MM' })
  period: string;

  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: '日期格式必须为 YYYY-MM-DD' })
  date: string;

  @IsIn(VOUCHER_TYPES)
  voucherType: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  voucherNo?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  attachmentCount?: number;

  @IsArray()
  @ArrayMinSize(2, { message: '凭证至少需要两行分录' })
  @ValidateNested({ each: true })
  @Type(() => VoucherEntryDto)
  entries: VoucherEntryDto[];
}
