import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { canSeePassengers, seesAllBookings } from '../common/pii';
import { AuthUser, CurrentUser, Public, RequirePermissions } from '../common/decorators';
import { BlockSeatsDto, ReserveSeatsDto, SeatIdsDto, UnlockSeatsDto } from './dto';
import { SeatsService } from './seats.service';

@ApiTags('Seats')
@Controller({ version: '1' })
export class SeatsController {
  constructor(private readonly seats: SeatsService) {}

  @Public()
  @Get('trips/:tripId/seats')
  map(@Param('tripId', ParseUUIDPipe) tripId: string, @CurrentUser() user: AuthUser | null) {
    return this.seats.getSeatMap(tripId, user?.id);
  }

  @ApiBearerAuth()
  @Post('trips/:tripId/seats/lock')
  lock(@Param('tripId', ParseUUIDPipe) tripId: string, @CurrentUser() user: AuthUser, @Body() dto: SeatIdsDto) {
    return this.seats.lockSeats(user.id, tripId, dto.seatIds);
  }

  @ApiBearerAuth()
  @Post('trips/:tripId/seats/unlock')
  unlock(@Param('tripId', ParseUUIDPipe) tripId: string, @CurrentUser() user: AuthUser, @Body() dto: UnlockSeatsDto) {
    return this.seats.unlockSeats(user.id, tripId, dto.seatIds);
  }

  @ApiBearerAuth()
  @RequirePermissions('seats.view')
  @Get('admin/trips/:tripId/seats')
  async adminMap(@Param('tripId', ParseUUIDPipe) tripId: string, @CurrentUser() user: AuthUser) {
    await this.seats.assertTripAccess(tripId, user);
    return this.seats.getSeatMap(tripId, undefined, true, canSeePassengers(user) && seesAllBookings(user));
  }

  @ApiBearerAuth()
  @RequirePermissions('seats.manage')
  @Post('admin/trips/:tripId/seats/block')
  async block(@Param('tripId', ParseUUIDPipe) tripId: string, @Body() dto: BlockSeatsDto, @CurrentUser() user: AuthUser) {
    await this.seats.assertTripAccess(tripId, user);
    return this.seats.blockSeats(tripId, dto.seatIds, dto.reason);
  }

  @ApiBearerAuth()
  @RequirePermissions('seats.manage')
  @Post('admin/trips/:tripId/seats/release')
  async release(@Param('tripId', ParseUUIDPipe) tripId: string, @Body() dto: SeatIdsDto, @CurrentUser() user: AuthUser) {
    await this.seats.assertTripAccess(tripId, user);
    return this.seats.releaseBlockedSeats(tripId, dto.seatIds);
  }

  @ApiBearerAuth()
  @RequirePermissions('seats.manage')
  @Post('admin/trips/:tripId/seats/reserve')
  async reserve(@Param('tripId', ParseUUIDPipe) tripId: string, @Body() dto: ReserveSeatsDto, @CurrentUser() user: AuthUser) {
    await this.seats.assertTripAccess(tripId, user);
    return this.seats.reserveSeats(user, tripId, dto.seatIds, dto.reservedFor, dto.until);
  }

  @ApiBearerAuth()
  @RequirePermissions('seats.manage')
  @Post('admin/trips/:tripId/seats/unreserve')
  async unreserve(@Param('tripId', ParseUUIDPipe) tripId: string, @Body() dto: SeatIdsDto, @CurrentUser() user: AuthUser) {
    await this.seats.assertTripAccess(tripId, user);
    return this.seats.releaseReservedSeats(user, tripId, dto.seatIds);
  }
}
