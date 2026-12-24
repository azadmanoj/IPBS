import { Global, Module } from '@nestjs/common';
import { AgreementResolutionService } from './agreement-resolution.service';
import { AgreementsController } from './agreements.controller';
import { AgreementsScheduler } from './agreements.scheduler';
import { AgreementsService } from './agreements.service';
import { AgreementCommissionCalculator } from './commission.calculator';
import { CommissionCalculator } from './commission.contract';
import { DataCryptoService } from './data-crypto.service';
import { DocumentStorageService } from './document-storage.service';
import { OwnerDocumentsService } from './owner-documents.service';
import { OwnerSensitiveService } from './owner-sensitive.service';
import { OwnerChangeRequestsController, OwnersController } from './owners.controller';
import { OwnersService } from './owners.service';

@Global()
@Module({
  controllers: [OwnersController, OwnerChangeRequestsController, AgreementsController],
  providers: [
    { provide: CommissionCalculator, useClass: AgreementCommissionCalculator },
    DataCryptoService,
    DocumentStorageService,
    OwnersService,
    OwnerSensitiveService,
    OwnerDocumentsService,
    AgreementsService,
    AgreementResolutionService,
    AgreementsScheduler,
  ],
  exports: [CommissionCalculator, AgreementResolutionService, AgreementsService, DataCryptoService, DocumentStorageService],
})
export class OwnersModule {}
