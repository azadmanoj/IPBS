import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { OptionalNoteDto, ReasonDto } from '../owners/dto/owners.dto';
import { BusesService } from './buses.service';
import { CreateBusDto, CreateSeatLayoutDto, CreateStaffDto, UpdateBusDto, UpdateStaffDto } from './dto/buses.dto';

@ApiTags('Admin – Fleet')
@ApiBearerAuth()
@Controller({ path: 'admin', version: '1' })
export class BusesController {
  constructor(private readonly buses: BusesService) {}

  @Get('buses') @RequirePermissions('buses.view')
  list(@CurrentUser() u: AuthUser, @Query('ownerId') ownerId?: string) {
    return this.buses.list(u, ownerId);
  }
  @Get('buses/:id') @RequirePermissions('buses.view')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.buses.get(id, u);
  }
  @Post('buses') @RequirePermissions('buses.manage')
  create(@Body() dto: CreateBusDto, @CurrentUser() u: AuthUser) {
    return this.buses.create(dto, u);
  }
  @Patch('buses/:id') @RequirePermissions('buses.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBusDto, @CurrentUser() u: AuthUser) {
    return this.buses.update(id, dto, u);
  }
  @Post('buses/:id/approve') @HttpCode(200) @RequirePermissions('buses.approve')
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: OptionalNoteDto, @CurrentUser() u: AuthUser) {
    return this.buses.approve(id, u, dto.note);
  }
  @Post('buses/:id/reject') @HttpCode(200) @RequirePermissions('buses.approve')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() u: AuthUser) {
    return this.buses.reject(id, u, dto.reason);
  }
  @Post('buses/:id/resubmit') @HttpCode(200) @RequirePermissions('buses.manage')
  resubmit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.buses.resubmit(id, u);
  }
  @Delete('buses/:id') @RequirePermissions('buses.manage')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.buses.remove(id, u);
  }

  @Get('seat-layouts') @RequirePermissions('layouts.view')
  layouts(@CurrentUser() u: AuthUser) {
    return this.buses.listLayouts(u);
  }
  @Get('seat-layouts/:id') @RequirePermissions('layouts.view')
  layout(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.buses.getLayout(id, u);
  }
  @Post('seat-layouts') @RequirePermissions('layouts.manage')
  createLayout(@Body() dto: CreateSeatLayoutDto, @CurrentUser() u: AuthUser) {
    return this.buses.createLayout(dto, u);
  }

  @Get('drivers') @RequirePermissions('staff.view')
  drivers(@CurrentUser() u: AuthUser, @Query('ownerId') ownerId?: string) {
    return this.buses.listDrivers(u, ownerId);
  }
  @Post('drivers') @RequirePermissions('staff.manage')
  createDriver(@Body() dto: CreateStaffDto, @CurrentUser() u: AuthUser) {
    return this.buses.createDriver(dto, u);
  }
  @Patch('drivers/:id') @RequirePermissions('staff.manage')
  updateDriver(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffDto, @CurrentUser() u: AuthUser) {
    return this.buses.updateDriver(id, dto, u);
  }

  @Get('conductors') @RequirePermissions('staff.view')
  conductors(@CurrentUser() u: AuthUser, @Query('ownerId') ownerId?: string) {
    return this.buses.listConductors(u, ownerId);
  }
  @Post('conductors') @RequirePermissions('staff.manage')
  createConductor(@Body() dto: CreateStaffDto, @CurrentUser() u: AuthUser) {
    return this.buses.createConductor(dto, u);
  }
  @Patch('conductors/:id') @RequirePermissions('staff.manage')
  updateConductor(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffDto, @CurrentUser() u: AuthUser) {
    return this.buses.updateConductor(id, dto, u);
  }
}
