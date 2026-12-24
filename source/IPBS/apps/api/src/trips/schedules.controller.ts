import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { CancelScheduleDto, CreateScheduleDto, DuplicateTripDto, GenerateScheduleDto, ListSchedulesQuery } from './dto/schedules.dto';
import { SchedulesService } from './schedules.service';

@ApiTags('Admin – Trip schedules')
@ApiBearerAuth()
@Controller({ version: '1' })
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get('admin/trip-schedules')
  @RequirePermissions('trips.view')
  list(@CurrentUser() u: AuthUser, @Query() q: ListSchedulesQuery) {
    return this.schedules.list(u, q);
  }

  @Get('admin/trip-schedules/:id')
  @RequirePermissions('trips.view')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedules.get(u, id);
  }

  @Post('admin/trip-schedules')
  @RequirePermissions('trips.manage')
  @ApiOperation({ summary: 'Create a one-time / daily / weekly / custom schedule and generate its trips (dryRun reports every date first)' })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateScheduleDto) {
    return this.schedules.create(u, dto);
  }

  @Post('admin/trip-schedules/:id/generate')
  @HttpCode(200)
  @RequirePermissions('trips.manage')
  generate(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: GenerateScheduleDto) {
    return this.schedules.generate(u, id, dto);
  }

  @Post('admin/trip-schedules/:id/pause')
  @HttpCode(200)
  @RequirePermissions('trips.manage')
  pause(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedules.pause(u, id);
  }

  @Post('admin/trip-schedules/:id/resume')
  @HttpCode(200)
  @RequirePermissions('trips.manage')
  resume(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.schedules.resume(u, id);
  }

  @Post('admin/trip-schedules/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('trips.manage')
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelScheduleDto) {
    return this.schedules.cancel(u, id, dto);
  }

  @Post('admin/trips/:id/duplicate')
  @HttpCode(200)
  @RequirePermissions('trips.manage')
  @ApiOperation({ summary: 'Copy a trip onto other dates at the same local time (dryRun reports every date first)' })
  duplicate(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DuplicateTripDto) {
    return this.schedules.duplicate(u, id, dto);
  }
}
