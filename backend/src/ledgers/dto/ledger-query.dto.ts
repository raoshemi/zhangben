import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export class LedgerQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bookId: number;

  /** 结束期间（余额类账簿按此时点；流水类账簿用 [startPeriod, period]） */
  @Matches(PERIOD_PATTERN, { message: 'period 必须为 YYYY-MM 格式' })
  period: string;

  /** 起始期间（可选，不传则等于 period） */
  @IsOptional()
  @Matches(PERIOD_PATTERN, { message: 'startPeriod 必须为 YYYY-MM 格式' })
  startPeriod?: string;
}

export class DetailQueryDto extends LedgerQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  accountId: number;
}

export class JournalQueryDto extends LedgerQueryDto {
  @IsIn(['cash', 'bank'])
  type: 'cash' | 'bank';
}

/** 辅助核算余额表 / 明细账查询 */
export class AuxLedgerQueryDto extends LedgerQueryDto {
  /** 科目（可为汇总科目，包含其下明细） */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  accountId?: number;

  /** 按某一辅助类别汇总（不传则按完整辅助组合） */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  auxType?: string;

  /** 只看某个辅助项 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  auxItemId?: number;
}
