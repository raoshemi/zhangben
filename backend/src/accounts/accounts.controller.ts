import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { AccountsService } from './accounts.service';
import { OpeningService } from './opening.service';
import {
  CreateBookDto,
  CreateAccountDto,
  ImportAccountsDto,
  SaveInitialBalancesDto,
  UpdateBookDto,
  UpdateAccountDto,
} from './dto';
import { Roles } from '../auth/roles.decorator';

@Controller()
export class AccountsController {
  constructor(
    private readonly service: AccountsService,
    private readonly opening: OpeningService,
  ) {}

  // 账套
  @Get('books')
  listBooks(@Query('includeArchived') includeArchived?: string) {
    return this.service.listBooks(includeArchived === 'true');
  }

  @Get('books/:id')
  getBook(@Param('id', ParseIntPipe) id: number) {
    return this.service.getBook(id);
  }

  @Roles('admin')
  @Post('books')
  createBook(@Body() dto: CreateBookDto) {
    return this.service.createBook(dto);
  }

  @Roles('admin')
  @Patch('books/:id')
  updateBook(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateBookDto) {
    return this.service.updateBook(id, dto);
  }

  /** 归档账套：归档后不再出现在启用列表，不能再录入凭证，但历史数据保留可查 */
  @Roles('admin')
  @Post('books/:id/archive')
  archiveBook(@Param('id', ParseIntPipe) id: number) {
    return this.service.archiveBook(id);
  }

  /** 重新启用已归档账套 */
  @Roles('admin')
  @Post('books/:id/restore')
  restoreBook(@Param('id', ParseIntPipe) id: number) {
    return this.service.restoreBook(id);
  }

  /** 彻底删除账套（有凭证时禁止，需改用归档） */
  @Roles('admin')
  @Delete('books/:id')
  deleteBook(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteBook(id);
  }

  // 科目
  @Get('accounts')
  listAccounts(@Query('bookId', ParseIntPipe) bookId: number) {
    return this.service.listAccounts(bookId);
  }

  /** 新增科目建议编码（下级 = 上级编码 + 流水号） */
  @Get('accounts/next-code')
  nextCode(
    @Query('bookId', ParseIntPipe) bookId: number,
    @Query('parentId') parentId?: string,
  ) {
    return this.service.nextCode(bookId, parentId ? Number(parentId) : undefined);
  }

  // ---------------- 期初余额 ----------------
  /** 期初余额（含科目、辅助明细行、锁定状态、试算平衡） */
  @Get('accounts/initial-balances')
  getInitialBalances(@Query('bookId', ParseIntPipe) bookId: number) {
    return this.opening.get(bookId);
  }

  /** 期初试算平衡 */
  @Get('accounts/initial-balances/trial')
  trialInitialBalances(@Query('bookId', ParseIntPipe) bookId: number) {
    return this.opening.trial(bookId);
  }

  /** 保存期初余额（整体）：辅助科目按组合明细行录入，首期结账后锁定 */
  @Roles('admin', 'bookkeeper')
  @Put('accounts/initial-balances')
  saveInitialBalances(@Body() dto: SaveInitialBalancesDto) {
    return this.opening.save(dto.bookId, dto.items, dto.lines);
  }

  @Roles('admin')
  @Post('accounts/import')
  importAccounts(@Body() dto: ImportAccountsDto) {
    return this.service.importAccounts(dto);
  }

  @Get('accounts/:id/usage')
  usage(@Param('id', ParseIntPipe) id: number) {
    return this.service.usage(id);
  }

  @Roles('admin')
  @Post('accounts')
  createAccount(@Body() dto: CreateAccountDto) {
    return this.service.createAccount(dto);
  }

  @Roles('admin')
  @Patch('accounts/:id')
  updateAccount(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAccountDto,
  ) {
    return this.service.updateAccount(id, dto);
  }

  @Roles('admin')
  @Delete('accounts/:id')
  deleteAccount(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteAccount(id);
  }
}
