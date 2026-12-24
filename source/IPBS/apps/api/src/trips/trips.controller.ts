import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, Public, RequirePermissions } from '../common/decorators';
import { AdminTripsQuery, CreateTripDto, SearchTripsQuery, UpdateTripDto } from './dto/trips.dto';
import { TripsService } from './trips.service';

@ApiTags('Trips')
@Controller({ version: '1' })
export class TripsController {
  constructor(private readonly trips: TripsService) {}

  @Public()
  @Get('trips/search')
  search(@Query() q: SearchTripsQuery) {
    return this.trips.search(q);
  }

  @Public()
  @Get('trips/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.trips.getPublic(id);
  }

  @ApiBearerAuth()
  @RequirePermissions('trips.view')
  @Get('admin/trips')
  adminList(@Query() q: AdminTripsQuery, @CurrentUser() user: AuthUser) {
    return this.trips.adminList(q, user);
  }

  @ApiBearerAuth()
  @RequirePermissions('trips.view')
  @Get('admin/trips/:id')
  adminGet(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.trips.adminGet(id, user);
  }

  @ApiBearerAuth()
  @RequirePermissions('trips.manage')
  @Post('admin/trips')
  create(@Body() dto: CreateTripDto, @CurrentUser() user: AuthUser) {
    return this.trips.create(dto, user);
  }

  @ApiBearerAuth()
  @RequirePermissions('trips.manage')
  @Patch('admin/trips/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTripDto, @CurrentUser() user: AuthUser) {
    return this.trips.update(id, dto, user);
  }
}
