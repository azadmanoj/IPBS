import {
  Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PaginationQuery } from '../common/dto/pagination';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { UPLOAD_HARD_CEILING_BYTES } from '../common/uploads/upload-limits';
import { AgreementsService } from './agreements.service';
import {
  AgreementListQuery, CreateAgreementDocumentDto, CreateAgreementDto, CreateVersionDto, ResolveAgreementQuery, TerminateAgreementDto, UpdateVersionDto,
} from './dto/agreements.dto';
import { OptionalNoteDto, ReasonDto } from './dto/owners.dto';
import { UploadedFileInput } from './owner-documents.service';

// Multer only enforces the fixed server ceiling; the configured limit (platform.upload_max_mb) is applied by UploadPolicyService.
const upload = () => FileInterceptor('file', { limits: { fileSize: UPLOAD_HARD_CEILING_BYTES, files: 1 } });

@ApiTags('Agreements')
@ApiBearerAuth()
@Controller({ path: 'admin/agreements', version: '1' })
export class AgreementsController {
  constructor(private readonly agreements: AgreementsService) {}

  @Get('meta')
  @RequirePermissions('agreements.view')
  @ApiOperation({ summary: 'Component types, calculation bases (with exact meaning), refund treatments, scopes and the resolution rule' })
  meta() {
    return this.agreements.meta();
  }

  @Get('resolve')
  @RequirePermissions('agreements.view')
  @ApiOperation({ summary: 'Which agreement applies to an owner / route / bus / trip at a given time? 409 NO_ACTIVE_AGREEMENT or 422 AGREEMENT_AMBIGUOUS when it cannot be decided' })
  resolve(@CurrentUser() user: AuthUser, @Query() q: ResolveAgreementQuery) {
    return this.agreements.resolveFor(user, q);
  }

  @Post()
  @RequirePermissions('agreements.create')
  @ApiOperation({ summary: 'Create an agreement (DRAFT) with its first version' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateAgreementDto) {
    return this.agreements.create(user, dto);
  }

  @Get()
  @RequirePermissions('agreements.view')
  @ApiOperation({ summary: 'List agreements (paginated; filters: ownerId, status, scopeType, q, effectiveOn)' })
  list(@CurrentUser() user: AuthUser, @Query() q: AgreementListQuery) {
    return this.agreements.list(user, q);
  }

  @Get(':id')
  @RequirePermissions('agreements.view')
  @ApiOperation({ summary: 'Agreement with its complete version history and documents' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.agreements.get(user, id);
  }

  // ── Versions ──

  @Get(':id/activity')
  @RequirePermissions('agreements.view')
  @ApiOperation({ summary: 'Audit trail of the agreement, its versions and documents (paginated)' })
  activity(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: PaginationQuery) {
    return this.agreements.activity(user, id, q);
  }

  @Post(':id/versions')
  @RequirePermissions('agreements.create')
  @ApiOperation({ summary: 'Add a new version (the only way to change the terms of an approved agreement)' })
  createVersion(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateVersionDto) {
    return this.agreements.createVersion(user, id, dto);
  }

  @Patch(':id/versions/:version')
  @RequirePermissions('agreements.create')
  @ApiOperation({ summary: 'Edit a DRAFT (or rejected) version. Submitted / approved versions are immutable' })
  updateVersion(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number, @Body() dto: UpdateVersionDto) {
    return this.agreements.updateVersion(user, id, version, dto);
  }

  @Post(':id/versions/:version/submit')
  @HttpCode(200)
  @RequirePermissions('agreements.create')
  submit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.agreements.submitVersion(user, id, version);
  }

  @Post(':id/versions/:version/accept')
  @HttpCode(200)
  @RequirePermissions('agreements.accept')
  @ApiOperation({ summary: 'Owner acceptance of the proposed terms' })
  accept(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number) {
    return this.agreements.acceptVersion(user, id, version);
  }

  @Post(':id/versions/:version/approve')
  @HttpCode(200)
  @RequirePermissions('agreements.approve')
  @ApiOperation({ summary: 'Approve a submitted version (platform only; author/submitter cannot approve; conflicts are detected)' })
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number, @Body() dto: OptionalNoteDto) {
    return this.agreements.approveVersion(user, id, version, dto.note);
  }

  @Post(':id/versions/:version/reject')
  @HttpCode(200)
  @RequirePermissions('agreements.approve')
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number, @Body() dto: ReasonDto) {
    return this.agreements.rejectVersion(user, id, version, dto.reason);
  }

  @Post(':id/terminate')
  @HttpCode(200)
  @RequirePermissions('agreements.terminate')
  @ApiOperation({ summary: 'Terminate an ACTIVE agreement (reason mandatory; history is kept)' })
  terminate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TerminateAgreementDto) {
    return this.agreements.terminate(user, id, dto);
  }

  // ── Supporting documents ──

  @Get(':id/documents')
  @RequirePermissions('agreements.view')
  documents(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.agreements.listDocuments(user, id);
  }

  @Post(':id/documents')
  @RequirePermissions('agreements.create')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Attach a supporting document (fields: type, versionId?, file). Limits come from platform.upload_* configuration' })
  @UseInterceptors(upload())
  uploadDocument(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateAgreementDocumentDto, @UploadedFile() file: UploadedFileInput | undefined) {
    return this.agreements.uploadDocument(user, id, dto, file);
  }

  @Get(':id/documents/:docId/download')
  @RequirePermissions('agreements.view')
  @ApiOperation({ summary: 'Download a document (authenticated, owner-isolated, audited)' })
  async download(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.agreements.openDocument(user, id, docId);
    res.set({
      'Content-Type': file.mime,
      'Content-Disposition': `attachment; filename="${file.fileName.replace(/"/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(file.stream);
  }
}
