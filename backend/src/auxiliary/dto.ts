import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

// ---------------- 辅助核算类别 ----------------
export class AuxFieldDto {
  @IsOptional()
  @IsString()
  @MaxLength(30)
  key?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  label: string;
}

export class CreateAuxCategoryDto {
  @Type(() => Number)
  @IsInt()
  bookId: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  name: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => AuxFieldDto)
  fields?: AuxFieldDto[];
}

export class UpdateAuxCategoryDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  name?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => AuxFieldDto)
  fields?: AuxFieldDto[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

// ---------------- 辅助核算项 ----------------
export class CreateAuxiliaryDto {
  @Type(() => Number)
  @IsInt()
  bookId: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  auxType: string;

  /** 不填则按同类别最后一个编码自动递增 */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsObject()
  extra?: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string;
}

export class UpdateAuxiliaryDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  code?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsObject()
  extra?: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ImportAuxRowDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  code?: string;

  @IsString()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsObject()
  extra?: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string;
}

export class ImportAuxiliaryDto {
  @Type(() => Number)
  @IsInt()
  bookId: number;

  @IsString()
  @IsNotEmpty()
  auxType: string;

  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => ImportAuxRowDto)
  rows: ImportAuxRowDto[];
}

export class BatchAuxiliaryDto {
  @IsArray()
  @ArrayMaxSize(1000)
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  ids: number[];

  @IsIn(['enable', 'disable', 'delete'])
  action: 'enable' | 'disable' | 'delete';
}

// ---------------- 币别 ----------------
export class CreateCurrencyDto {
  @Type(() => Number)
  @IsInt()
  bookId: number;

  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: '币别代码为 3 位大写字母，如 USD' })
  code: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  name: string;

  @IsString()
  @Matches(/^\d+(\.\d{1,6})?$/, { message: '汇率为正数，最多 6 位小数' })
  rate: string;
}

export class UpdateCurrencyDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  name?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,6})?$/, { message: '汇率为正数，最多 6 位小数' })
  rate?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
