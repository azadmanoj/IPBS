import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import { CouponsService } from './coupons.service';
import { CreateCouponDto, ListCouponsQuery, UpdateCouponDto } from './coupons.dto';
import { HolidaysService } from './holidays.service';
import { PricingPreviewService } from './pricing-preview.service';
import { PricingRulesService } from './pricing-rules.service';
import {
  CreateHolidayDto, CreatePricingRuleDto, ListHolidaysQuery, ListPricingRulesQuery, PreviewPricingDto, RuleReasonDto, UpdateHolidayDto, UpdatePricingRuleDto,
} from './pricing.dto';

/**
 * Reads need `pricing.view`. Writes need `pricing.manage` (platform) or `pricing.owner.manage` (owner users); the service
 * re-checks which of the two applies to the caller, the owner-rule switch, scope and ownership. Approval needs `pricing.approve`.
 */
@ApiTags('Pricing rules')
@ApiBearerAuth()
@Controller({ path: 'admin/pricing-rules', version: '1' })
export class PricingRulesController {
  constructor(
    private readonly rules: PricingRulesService,
    private readonly preview: PricingPreviewService,
  ) {}

  @Get()
  @RequirePermissions('pricing.view')
  list(@CurrentUser() user: AuthUser, @Query() q: ListPricingRulesQuery) {
    return this.rules.list(user, q);
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions('pricing.view')
  simulate(@CurrentUser() user: AuthUser, @Body() dto: PreviewPricingDto) {
    return this.preview.preview(user, dto);
  }

  /** Conflicts inside the live rule set (every pair the caller may see). */
  @Get('conflicts')
  @RequirePermissions('pricing.view')
  allConflicts(@CurrentUser() user: AuthUser) {
    return this.rules.conflicts(user);
  }

  @Get(':id/conflicts')
  @RequirePermissions('pricing.view')
  ruleConflicts(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.conflicts(user, id);
  }

  @Get(':id/versions')
  @RequirePermissions('pricing.view')
  versions(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.versions(user, id);
  }

  @Get(':id')
  @RequirePermissions('pricing.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.get(user, id);
  }

  @Post()
  @RequireAnyPermission('pricing.manage', 'pricing.owner.manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreatePricingRuleDto) {
    return this.rules.create(user, dto);
  }

  @Patch(':id')
  @RequireAnyPermission('pricing.manage', 'pricing.owner.manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePricingRuleDto) {
    return this.rules.update(user, id, dto);
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequireAnyPermission('pricing.manage', 'pricing.owner.manage')
  activate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RuleReasonDto) {
    return this.rules.activate(user, id, dto.reason);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequireAnyPermission('pricing.manage', 'pricing.owner.manage')
  deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RuleReasonDto) {
    return this.rules.deactivate(user, id, dto.reason);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('pricing.approve')
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RuleReasonDto) {
    return this.rules.decide(user, id, true, dto.reason);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('pricing.approve')
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RuleReasonDto) {
    return this.rules.decide(user, id, false, dto.reason);
  }

  @Delete(':id')
  @RequireAnyPermission('pricing.manage', 'pricing.owner.manage')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RuleReasonDto) {
    return this.rules.remove(user, id, dto.reason);
  }
}

@ApiTags('Pricing rules')
@ApiBearerAuth()
@Controller({ path: 'admin/holidays', version: '1' })
@RequirePermissions('pricing.manage')
export class HolidaysController {
  constructor(private readonly holidays: HolidaysService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: ListHolidaysQuery) {
    return this.holidays.list(user, q);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.holidays.get(user, id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateHolidayDto) {
    return this.holidays.create(user, dto);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateHolidayDto) {
    return this.holidays.update(user, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RuleReasonDto) {
    return this.holidays.remove(user, id, dto.reason);
  }
}

@ApiTags('Pricing rules')
@ApiBearerAuth()
@Controller({ path: 'admin/coupons', version: '1' })
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Get()
  @RequirePermissions('pricing.view')
  list(@CurrentUser() user: AuthUser, @Query() q: ListCouponsQuery) {
    return this.coupons.list(user, q);
  }

  @Get(':id')
  @RequirePermissions('pricing.view')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.coupons.get(user, id);
  }

  @Post()
  @RequireAnyPermission('pricing.manage', 'pricing.owner.manage')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateCouponDto) {
    return this.coupons.create(user, dto);
  }

  @Patch(':id')
  @RequireAnyPermission('pricing.manage', 'pricing.owner.manage')
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCouponDto) {
    return this.coupons.update(user, id, dto);
  }
}
