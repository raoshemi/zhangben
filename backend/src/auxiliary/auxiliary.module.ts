import { Module } from '@nestjs/common';
import { AuxiliaryController } from './auxiliary.controller';
import { AuxiliaryService } from './auxiliary.service';

@Module({
  controllers: [AuxiliaryController],
  providers: [AuxiliaryService],
  exports: [AuxiliaryService],
})
export class AuxiliaryModule {}
