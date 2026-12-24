import { Global, Module } from '@nestjs/common';
import { BookingsModule } from '../bookings/bookings.module';
import { CouponsService } from './coupons.service';
import { HolidaysService } from './holidays.service';
import { PricingEngine } from './pricing-engine.service';
import { PricingPreviewService } from './pricing-preview.service';
import { PricingRulesService } from './pricing-rules.service';
import { CouponsController, HolidaysController, PricingRulesController } from './pricing.controller';

@Global()
@Module({
  imports: [BookingsModule],
  controllers: [PricingRulesController, HolidaysController, CouponsController],
  providers: [PricingEngine, PricingRulesService, PricingPreviewService, HolidaysService, CouponsService],
  exports: [PricingEngine],
})
export class PricingModule {}
