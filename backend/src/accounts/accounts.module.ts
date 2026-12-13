import { Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { OpeningService } from './opening.service';

@Module({
  controllers: [AccountsController],
  providers: [AccountsService, OpeningService],
  exports: [AccountsService, OpeningService],
})
export class AccountsModule {}
