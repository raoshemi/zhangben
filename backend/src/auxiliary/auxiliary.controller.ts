import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { AuxiliaryService } from './auxiliary.service';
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

@Controller()
export class AuxiliaryController {
  constructor(private readonly service: AuxiliaryService) {}

  // ---------------- 辅助核算类别 ----------------
  @Get('aux-categories')
  listCategories(@Query('bookId', ParseIntPipe) bookId: number) {
    return this.service.listCategories(bookId);
  }

  @Roles('admin')
  @Post('aux-categories')
  createCategory(@Body() dto: CreateAuxCategoryDto) {
    return this.service.createCategory(dto);
  }

  @Roles('admin')
  @Patch('aux-categories/:id')
  updateCategory(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAuxCategoryDto) {
    return this.service.updateCategory(id, dto);
  }

  @Roles('admin')
  @Delete('aux-categories/:id')
  deleteCategory(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteCategory(id);
  }

  // ---------------- 辅助核算项 ----------------
  @Get('auxiliary')
  listItems(
    @Query('bookId', ParseIntPipe) bookId: number,
    @Query('auxType') auxType?: string,
  ) {
    return this.service.listItems(bookId, auxType);
  }

  @Get('auxiliary/next-code')
  nextCode(
    @Query('bookId', ParseIntPipe) bookId: number,
    @Query('auxType') auxType: string,
  ) {
    return this.service.nextCode(bookId, auxType);
  }

  @Roles('admin')
  @Post('auxiliary')
  createItem(@Body() dto: CreateAuxiliaryDto) {
    return this.service.createItem(dto);
  }

  @Roles('admin')
  @Post('auxiliary/import')
  importItems(@Body() dto: ImportAuxiliaryDto) {
    return this.service.importItems(dto);
  }

  @Roles('admin')
  @Post('auxiliary/batch')
  batch(@Body() dto: BatchAuxiliaryDto) {
    return this.service.batch(dto);
  }

  @Roles('admin')
  @Patch('auxiliary/:id')
  updateItem(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAuxiliaryDto) {
    return this.service.updateItem(id, dto);
  }

  @Roles('admin')
  @Delete('auxiliary/:id')
  deleteItem(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteItem(id);
  }

  // ---------------- 币别 ----------------
  @Get('currencies')
  listCurrencies(@Query('bookId', ParseIntPipe) bookId: number) {
    return this.service.listCurrencies(bookId);
  }

  @Roles('admin')
  @Post('currencies')
  createCurrency(@Body() dto: CreateCurrencyDto) {
    return this.service.createCurrency(dto);
  }

  @Roles('admin')
  @Patch('currencies/:id')
  updateCurrency(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateCurrencyDto) {
    return this.service.updateCurrency(id, dto);
  }

  @Roles('admin')
  @Delete('currencies/:id')
  deleteCurrency(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteCurrency(id);
  }
}
