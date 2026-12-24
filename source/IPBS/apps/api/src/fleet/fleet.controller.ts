import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { ReasonDto } from '../owners/dto/owners.dto';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { AssignmentsService } from './assignments.service';
import {
  CompleteMaintenanceDto,
  CreateAssignmentDto,
  CreateBusDocumentDto,
  CreateMaintenanceDto,
  FleetAlertsQuery,
  FleetSummaryQuery,
  MaintenanceQuery,
  UpdateBusDocumentDto,
  UpdateMaintenanceDto,
} from './dto/fleet.dto';
import { FleetAlertsService } from './fleet-alerts.service';
import { UPLOAD_HARD_CEILING_BYTES } from '../common/uploads/upload-policy';
import { FleetService, UploadedDocumentFile } from './fleet.service';

// Multer only enforces the fixed server ceiling; the configured limit (platform.upload_max_mb) is applied by UploadPolicyService.
const upload = () => FileInterceptor('file', { limits: { fileSize: UPLOAD_HARD_CEILING_BYTES, files: 1 } });

@ApiTags('Fleet')
@ApiBearerAuth()
@Controller({ path: 'admin', version: '1' })
export class FleetController {
  constructor(
    private readonly fleet: FleetService,
    private readonly alerts: FleetAlertsService,
    private readonly assignments: AssignmentsService,
  ) {}

  // ── Vehicle documents ──
  @RequirePermissions('fleet.view')
  @Get('buses/:busId/documents')
  listDocuments(@Param('busId', ParseUUIDPipe) busId: string, @CurrentUser() user: AuthUser) {
    return this.fleet.listDocuments(busId, user);
  }

  @RequirePermissions('fleet.manage')
  @ApiConsumes('multipart/form-data', 'application/json')
  @UseInterceptors(upload())
  @Post('buses/:busId/documents')
  createDocument(
    @Param('busId', ParseUUIDPipe) busId: string,
    @Body() dto: CreateBusDocumentDto,
    @UploadedFile() file: UploadedDocumentFile | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    return this.fleet.createDocument(busId, dto, file, user);
  }

  @RequirePermissions('buses.approve')
  @HttpCode(200)
  @Post('buses/:busId/documents/:id/verify')
  verifyDocument(@Param('busId', ParseUUIDPipe) busId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.fleet.reviewDocument(busId, id, user, { verify: true });
  }

  @RequirePermissions('buses.approve')
  @HttpCode(200)
  @Post('buses/:busId/documents/:id/reject')
  rejectDocument(@Param('busId', ParseUUIDPipe) busId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.fleet.reviewDocument(busId, id, user, { verify: false, reason: dto.reason });
  }

  @RequirePermissions('fleet.manage')
  @ApiConsumes('multipart/form-data', 'application/json')
  @UseInterceptors(upload())
  @Patch('buses/:busId/documents/:id')
  updateDocument(
    @Param('busId', ParseUUIDPipe) busId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBusDocumentDto,
    @UploadedFile() file: UploadedDocumentFile | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    return this.fleet.updateDocument(busId, id, dto, file, user);
  }

  @RequirePermissions('fleet.manage')
  @Delete('buses/:busId/documents/:id')
  deleteDocument(@Param('busId', ParseUUIDPipe) busId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.fleet.deleteDocument(busId, id, user);
  }

  /** Authenticated, owner-isolated download; files are never served statically. */
  @RequirePermissions('fleet.view')
  @Get('buses/:busId/documents/:id/download')
  async download(
    @Param('busId', ParseUUIDPipe) busId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.fleet.openDocumentFile(busId, id, user);
    res.set({
      'Content-Type': file.mime,
      'Content-Disposition': `attachment; filename="${file.fileName.replace(/"/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(createReadStream(file.path));
  }

  // ── Maintenance ──
  @RequirePermissions('fleet.view')
  @Get('buses/:busId/maintenance')
  listMaintenance(@Param('busId', ParseUUIDPipe) busId: string, @Query() q: MaintenanceQuery, @CurrentUser() user: AuthUser) {
    return this.fleet.listMaintenance(busId, q.status, user);
  }

  @RequirePermissions('fleet.view')
  @Get('buses/:busId/maintenance/:id')
  getMaintenance(@Param('busId', ParseUUIDPipe) busId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.fleet.getMaintenance(busId, id, user);
  }

  @RequirePermissions('fleet.manage')
  @Post('buses/:busId/maintenance')
  createMaintenance(@Param('busId', ParseUUIDPipe) busId: string, @Body() dto: CreateMaintenanceDto, @CurrentUser() user: AuthUser) {
    return this.fleet.createMaintenance(busId, dto, user);
  }

  @RequirePermissions('fleet.manage')
  @Patch('buses/:busId/maintenance/:id')
  updateMaintenance(
    @Param('busId', ParseUUIDPipe) busId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMaintenanceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.fleet.updateMaintenance(busId, id, dto, user);
  }

  @RequirePermissions('fleet.manage')
  @Post('buses/:busId/maintenance/:id/complete')
  completeMaintenance(
    @Param('busId', ParseUUIDPipe) busId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteMaintenanceDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.fleet.completeMaintenance(busId, id, dto, user);
  }

  @RequirePermissions('fleet.manage')
  @Delete('buses/:busId/maintenance/:id')
  deleteMaintenance(@Param('busId', ParseUUIDPipe) busId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.fleet.deleteMaintenance(busId, id, user);
  }

  // ── Alerts & summary ──
  @RequirePermissions('fleet.view')
  @Get('fleet/alerts')
  fleetAlerts(@Query() q: FleetAlertsQuery, @CurrentUser() user: AuthUser) {
    return this.alerts.alerts(user, q);
  }

  @RequirePermissions('fleet.view')
  @Get('fleet/summary')
  summary(@Query() q: FleetSummaryQuery, @CurrentUser() user: AuthUser) {
    return this.alerts.summary(user, q.ownerId);
  }

  // ── Extra crew on trips ──
  @RequirePermissions('staff.view')
  @Get('trips/:tripId/assignments')
  listAssignments(@Param('tripId', ParseUUIDPipe) tripId: string, @CurrentUser() user: AuthUser) {
    return this.assignments.list(tripId, user);
  }

  @RequirePermissions('staff.manage')
  @Post('trips/:tripId/assignments')
  assign(@Param('tripId', ParseUUIDPipe) tripId: string, @Body() dto: CreateAssignmentDto, @CurrentUser() user: AuthUser) {
    return this.assignments.create(tripId, dto, user);
  }

  @RequirePermissions('staff.manage')
  @Delete('trips/:tripId/assignments/:id')
  unassign(@Param('tripId', ParseUUIDPipe) tripId: string, @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.assignments.remove(tripId, id, user);
  }
}
