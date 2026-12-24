import { Body, Controller, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { BoardingService } from './boarding.service';
import { BookingModificationsService } from './booking-modifications.service';
import {
  CreateOfflineBookingDto,
  ManifestQuery,
  RecordBalancePaymentDto,
  UpdateContactDto,
  UpdatePassengersDto,
  VerifyTicketBodyDto,
} from './dto/offline-bookings.dto';
import { OfflineBookingsService } from './offline-bookings.service';

@ApiTags('Offline bookings')
@ApiBearerAuth()
@Controller({ version: '1' })
export class OfflineBookingsController {
  constructor(
    private readonly offline: OfflineBookingsService,
    private readonly modifications: BookingModificationsService,
    private readonly boarding: BoardingService,
  ) {}

  @RequirePermissions('bookings.create')
  @Post('admin/bookings')
  create(@Body() dto: CreateOfflineBookingDto, @CurrentUser() user: AuthUser) {
    return this.offline.create(user, dto);
  }

  @RequirePermissions('bookings.verify')
  @HttpCode(200)
  @Post('admin/bookings/verify-ticket')
  verifyTicket(@Body() dto: VerifyTicketBodyDto, @CurrentUser() user: AuthUser) {
    return this.boarding.verify(user, dto.pnr);
  }

  @RequirePermissions('bookings.view')
  @Get('admin/bookings/:id/payments')
  payments(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.offline.listPayments(id, user);
  }

  @RequirePermissions('bookings.create')
  @Post('admin/bookings/:id/payments')
  recordPayment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RecordBalancePaymentDto, @CurrentUser() user: AuthUser) {
    return this.offline.recordPayment(user, id, dto);
  }

  @RequirePermissions('bookings.manage')
  @Patch('admin/bookings/:id/passengers')
  staffPassengers(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePassengersDto, @CurrentUser() user: AuthUser) {
    return this.modifications.updatePassengers(id, user, dto, 'staff');
  }

  @RequirePermissions('bookings.manage')
  @Patch('admin/bookings/:id/contact')
  staffContact(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateContactDto, @CurrentUser() user: AuthUser) {
    return this.modifications.updateContact(id, user, dto, 'staff');
  }

  /** Customer self-service: only the booking's own user. */
  @Patch('bookings/:id/passengers')
  myPassengers(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePassengersDto, @CurrentUser() user: AuthUser) {
    return this.modifications.updatePassengers(id, user, dto, 'customer');
  }

  @RequirePermissions('bookings.view')
  @Get('admin/trips/:tripId/manifest')
  async manifest(
    @Param('tripId', ParseUUIDPipe) tripId: string,
    @Query() q: ManifestQuery,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (q.format !== 'csv') return this.boarding.manifest(user, tripId);
    if (!user.permissions.includes('reports.export')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to export reports.' });
    }
    const csv = await this.boarding.manifestCsv(user, tripId);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="manifest-${tripId}.csv"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(Buffer.from(csv, 'utf8'));
  }
}
