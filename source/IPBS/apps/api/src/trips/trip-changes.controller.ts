import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { OptionalNoteDto, ReasonDto } from '../owners/dto/owners.dto';
import { CreateTripChangeDto, TripChangeQuery } from './dto/trip-change.dto';
import { TripChangesService } from './trip-changes.service';

@ApiTags('Admin – Trips')
@ApiBearerAuth()
@Controller({ version: '1' })
export class TripChangesController {
  constructor(private readonly changes: TripChangesService) {}

  @Post('admin/trips/:id/change-requests')
  @RequirePermissions('trips.manage')
  @ApiOperation({ summary: 'Ask the platform to cancel or reschedule a trip (owner users; never applied directly)' })
  create(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateTripChangeDto) {
    return this.changes.create(u, id, dto);
  }

  @Post('admin/trips/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('trips.approve')
  @ApiOperation({ summary: 'Platform: cancel a trip now – cancels and fully refunds every active booking' })
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.changes.cancelTrip(id, u, dto.reason);
  }

  @Get('admin/trip-change-requests')
  @RequirePermissions('trips.view')
  @ApiOperation({ summary: 'Trip cancellation / reschedule requests (owner users see only their own)' })
  list(@CurrentUser() u: AuthUser, @Query() q: TripChangeQuery) {
    return this.changes.list(u, q);
  }

  @Post('admin/trip-change-requests/:id/approve')
  @HttpCode(200)
  @RequirePermissions('trips.approve')
  @ApiOperation({ summary: 'Approve and apply (cancellation cancels + refunds every active booking). The requester cannot approve' })
  approve(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OptionalNoteDto) {
    return this.changes.decide(u, id, true, dto.note);
  }

  @Post('admin/trip-change-requests/:id/reject')
  @HttpCode(200)
  @RequirePermissions('trips.approve')
  reject(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.changes.decide(u, id, false, dto.reason);
  }
}
