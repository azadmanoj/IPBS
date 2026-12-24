import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { AdminCancelDto } from '../bookings/dto/bookings.dto';
import { BookingsService } from '../bookings/bookings.service';
import { AdminService } from './admin.service';
import { DashboardOverviewService } from './dashboard-overview.service';
import { OverviewQuery } from './dto/overview.dto';
import { AdminBookingsQuery } from './dto/admin.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller({ path: 'admin', version: '1' })
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly bookings: BookingsService,
    private readonly overview: DashboardOverviewService,
  ) {}

  @Get('dashboard')
  @RequirePermissions('dashboard.view')
  dashboard(@CurrentUser() user: AuthUser) {
    return this.admin.dashboard(user);
  }

  @Get('dashboard/overview')
  @RequirePermissions('dashboard.view')
  @ApiOperation({ summary: 'Dashboard metrics for a date range, with the definition and date basis of every metric. Owner users are confined to their own owner; finance figures need finance.view' })
  dashboardOverview(@CurrentUser() user: AuthUser, @Query() q: OverviewQuery) {
    return this.overview.overview(user, q);
  }

  @Get('bookings')
  @RequirePermissions('bookings.view')
  list(@Query() q: AdminBookingsQuery, @CurrentUser() user: AuthUser) {
    return this.admin.listBookings(q, user);
  }

  @Get('bookings/:id')
  @RequirePermissions('bookings.view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.admin.getBooking(id, user);
  }

  @Post('bookings/:id/cancel')
  @RequirePermissions('bookings.manage')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminCancelDto, @CurrentUser() user: AuthUser) {
    return this.bookings.cancelByAdmin(id, user, dto.reason, dto.refundPercent);
  }
}
