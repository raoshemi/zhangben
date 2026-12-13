import { Controller, Get, Query } from '@nestjs/common';
import { LedgersService } from './ledgers.service';
import {
  AuxLedgerQueryDto,
  DetailQueryDto,
  JournalQueryDto,
  LedgerQueryDto,
} from './dto/ledger-query.dto';

@Controller('ledgers')
export class LedgersController {
  constructor(private readonly ledgers: LedgersService) {}

  @Get('books')
  books() {
    return this.ledgers.books();
  }

  @Get('general')
  general(@Query() q: LedgerQueryDto) {
    return this.ledgers.general(q.bookId, q.period);
  }

  @Get('detail')
  detail(@Query() q: DetailQueryDto) {
    return this.ledgers.detail(q.bookId, q.period, q.accountId, q.startPeriod);
  }

  @Get('journal')
  journal(@Query() q: JournalQueryDto) {
    return this.ledgers.journal(q.bookId, q.period, q.type, q.startPeriod);
  }

  @Get('account-balance')
  accountBalance(@Query() q: LedgerQueryDto) {
    return this.ledgers.accountBalance(q.bookId, q.period);
  }

  @Get('trial-balance')
  trialBalance(@Query() q: LedgerQueryDto) {
    return this.ledgers.trialBalance(q.bookId, q.period);
  }

  /** 辅助核算余额表：按「科目 + 辅助组合」（或某一辅助类别）汇总期初/本期/期末 */
  @Get('aux-balance')
  auxBalance(@Query() q: AuxLedgerQueryDto) {
    return this.ledgers.auxBalance(q);
  }

  /** 辅助核算明细账：指定科目 + 辅助项的逐笔序时 */
  @Get('aux-detail')
  auxDetail(@Query() q: AuxLedgerQueryDto) {
    return this.ledgers.auxDetail(q);
  }
}
