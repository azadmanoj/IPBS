import {
  Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, RequireAnyPermission, RequirePermissions } from '../common/decorators';
import { UPLOAD_HARD_CEILING_BYTES } from '../common/uploads/upload-limits';
import {
  ActivityQuery, AddBankAccountDto, ChangeRequestQuery, ContactDto, CreateOwnerDocumentDto, CreateOwnerDto, OptionalNoteDto, OwnerGetQuery, OwnerListQuery,
  ReasonDto, UpdateContactDto, UpdateOwnerDto,
} from './dto/owners.dto';
import { OwnerDocumentsService, UploadedFileInput } from './owner-documents.service';
import { OwnerSensitiveService } from './owner-sensitive.service';
import { OwnersService } from './owners.service';

// Multer only enforces the fixed server ceiling; the configured limit (platform.upload_max_mb) is applied by UploadPolicyService.
const upload = () => FileInterceptor('file', { limits: { fileSize: UPLOAD_HARD_CEILING_BYTES, files: 1 } });

const VIEW = ['owners.view', 'owners.self.edit'] as const;
const EDIT = ['owners.edit', 'owners.self.edit'] as const;

@ApiTags('Owners')
@ApiBearerAuth()
@Controller({ path: 'admin/owners', version: '1' })
export class OwnersController {
  constructor(
    private readonly owners: OwnersService,
    private readonly sensitive: OwnerSensitiveService,
    private readonly documents: OwnerDocumentsService,
  ) {}

  // ── Registration, profile, lifecycle ──

  @Post()
  @RequirePermissions('owners.create')
  @ApiOperation({ summary: 'Register an owner (created as DRAFT)' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateOwnerDto) {
    return this.owners.create(user, dto);
  }

  @Get()
  @RequirePermissions('owners.view')
  @ApiOperation({ summary: 'List owners (paginated; filters: q, status, type, verificationStatus, city, state, createdFrom/To)' })
  list(@CurrentUser() user: AuthUser, @Query() q: OwnerListQuery) {
    return this.owners.list(user, q);
  }

  @Get(':id')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Owner details. PAN/GSTIN and bank numbers are masked; ?revealTaxIds=true needs owners.kyc.view and is audited' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: OwnerGetQuery) {
    return this.owners.get(user, id, q);
  }

  @Patch(':id')
  @RequireAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Update the profile. Legal name/type/PAN/GSTIN of an approved owner are staged as a change request (202)' })
  async update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOwnerDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.owners.update(user, id, dto);
    if ('pendingChange' in result) res.status(202);
    return result;
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequireAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Submit a DRAFT/REJECTED owner for approval (completeness is checked against configuration)' })
  submit(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.owners.submit(user, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('owners.approve')
  @ApiOperation({ summary: 'Approve onboarding (platform only; the submitter cannot approve)' })
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OptionalNoteDto) {
    return this.owners.approve(user, id, dto.note);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('owners.approve')
  @ApiOperation({ summary: 'Reject onboarding with a reason' })
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.owners.reject(user, id, dto.reason);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermissions('owners.suspend')
  @ApiOperation({ summary: 'Suspend an ACTIVE owner (staff are signed out, sales stop)' })
  suspend(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.owners.suspend(user, id, dto.reason);
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequirePermissions('owners.suspend')
  @ApiOperation({ summary: 'Deactivate an owner (INACTIVE)' })
  deactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.owners.deactivate(user, id, dto.reason);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermissions('owners.suspend')
  @ApiOperation({ summary: 'Reactivate a SUSPENDED or INACTIVE owner' })
  reactivate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.owners.reactivate(user, id, dto.reason);
  }

  @Get(':id/history')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Status / approval history' })
  history(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.owners.statusHistory(user, id);
  }

  @Get(':id/activity')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Audit trail of everything done to or by this owner (paginated)' })
  activity(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: ActivityQuery) {
    return this.owners.activity(user, id, q);
  }

  // ── Contacts ──

  @Post(':id/contacts')
  @RequireAnyPermission(...EDIT)
  addContact(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ContactDto) {
    return this.owners.addContact(user, id, dto);
  }

  @Patch(':id/contacts/:contactId')
  @RequireAnyPermission(...EDIT)
  updateContact(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('contactId', ParseUUIDPipe) contactId: string, @Body() dto: UpdateContactDto) {
    return this.owners.updateContact(user, id, contactId, dto);
  }

  @Delete(':id/contacts/:contactId')
  @RequireAnyPermission(...EDIT)
  removeContact(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('contactId', ParseUUIDPipe) contactId: string) {
    return this.owners.removeContact(user, id, contactId);
  }

  // ── Bank accounts ──

  @Get(':id/bank-accounts')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Bank accounts (account numbers always masked)' })
  banks(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sensitive.listBankAccounts(user, id);
  }

  @Post(':id/bank-accounts')
  @RequireAnyPermission(...EDIT)
  @ApiOperation({ summary: 'Add a bank account – applied at once before approval, otherwise staged as a change request (202)' })
  async addBank(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddBankAccountDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.sensitive.addBankAccount(user, id, dto);
    if (result.status === 'PENDING_APPROVAL') res.status(202);
    return result;
  }

  @Post(':id/bank-accounts/:bankId/verify')
  @HttpCode(200)
  @RequirePermissions('owners.verify')
  verifyBank(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('bankId', ParseUUIDPipe) bankId: string, @Body() dto: OptionalNoteDto) {
    return this.sensitive.decideBankVerification(user, id, bankId, true, dto.note);
  }

  @Post(':id/bank-accounts/:bankId/reject')
  @HttpCode(200)
  @RequirePermissions('owners.verify')
  rejectBank(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('bankId', ParseUUIDPipe) bankId: string, @Body() dto: ReasonDto) {
    return this.sensitive.decideBankVerification(user, id, bankId, false, dto.reason);
  }

  @Post(':id/bank-accounts/:bankId/deactivate')
  @HttpCode(200)
  @RequirePermissions('owners.edit')
  deactivateBank(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('bankId', ParseUUIDPipe) bankId: string, @Body() dto: ReasonDto) {
    return this.sensitive.deactivateBank(user, id, bankId, dto.reason);
  }

  @Get(':id/bank-accounts/:bankId/reveal')
  @RequirePermissions('owners.bank.view')
  @ApiOperation({ summary: 'Full account number (platform only, audited)' })
  async revealBank(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('bankId', ParseUUIDPipe) bankId: string, @Res({ passthrough: true }) res: Response) {
    res.set('Cache-Control', 'private, no-store');
    return this.sensitive.revealBank(user, id, bankId);
  }

  // ── Documents ──

  @Get(':id/documents')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Document metadata (no file access)' })
  documentsList(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.documents.list(user, id);
  }

  @Post(':id/documents')
  @RequireAnyPermission(...EDIT)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a document (fields: type, expiresOn?, file). Size/type limits come from platform.upload_* configuration' })
  @UseInterceptors(upload())
  documentUpload(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateOwnerDocumentDto, @UploadedFile() file: UploadedFileInput | undefined) {
    return this.documents.upload(user, id, dto, file);
  }

  @Get(':id/documents/:docId/download')
  @RequireAnyPermission('owners.documents.view', 'owners.self.edit')
  @ApiOperation({ summary: 'Download a document (authenticated, owner-isolated, audited)' })
  async documentDownload(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.documents.openForDownload(user, id, docId);
    res.set({
      'Content-Type': file.mime,
      'Content-Disposition': `attachment; filename="${file.fileName.replace(/"/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(file.stream);
  }

  @Post(':id/documents/:docId/verify')
  @HttpCode(200)
  @RequirePermissions('owners.verify')
  documentVerify(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string) {
    return this.documents.decide(user, id, docId, true);
  }

  @Post(':id/documents/:docId/reject')
  @HttpCode(200)
  @RequirePermissions('owners.verify')
  documentReject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Body() dto: ReasonDto) {
    return this.documents.decide(user, id, docId, false, dto.reason);
  }

  @Delete(':id/documents/:docId')
  @RequireAnyPermission(...EDIT)
  documentRemove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string) {
    return this.documents.remove(user, id, docId);
  }

  // ── Sensitive change requests of one owner ──

  @Get(':id/change-requests')
  @RequireAnyPermission(...VIEW)
  @ApiOperation({ summary: 'Pending / decided sensitive changes (masked summaries only)' })
  changes(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: ChangeRequestQuery) {
    return this.sensitive.listChanges(user, q, id);
  }
}

@ApiTags('Owners')
@ApiBearerAuth()
@Controller({ path: 'admin/owner-change-requests', version: '1' })
export class OwnerChangeRequestsController {
  constructor(private readonly sensitive: OwnerSensitiveService) {}

  @Get()
  @RequireAnyPermission('owners.view', 'owners.approve')
  @ApiOperation({ summary: 'Approval queue of sensitive owner changes' })
  list(@CurrentUser() user: AuthUser, @Query() q: ChangeRequestQuery) {
    return this.sensitive.listChanges(user, q);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('owners.approve')
  @ApiOperation({ summary: 'Approve and apply a change (the requester cannot approve their own request)' })
  approve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: OptionalNoteDto) {
    return this.sensitive.decideChange(user, id, true, dto.note);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('owners.approve')
  reject(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.sensitive.decideChange(user, id, false, dto.reason);
  }
}
