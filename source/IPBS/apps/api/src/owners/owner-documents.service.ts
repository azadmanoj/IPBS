import { basename } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BusOwner } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CreateOwnerDocumentDto } from './dto/owners.dto';
import { DocumentStorageService } from './document-storage.service';
import { assertCanEdit, assertCanRead, assertPlatform } from './owner-access';
import { documentView } from './owner-view';

export interface UploadedFileInput {
  buffer: Buffer;
  size: number;
  originalname: string;
  mimetype: string;
}

/** KYC / registration documents of an owner. Files live in private storage and are only served through authenticated, isolated, audited downloads. */
@Injectable()
export class OwnerDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentStorageService,
    private readonly audit: AuditService,
    private readonly engine: ConfigEngine,
  ) {}

  private async owner(id: string): Promise<BusOwner> {
    const o = await this.prisma.busOwner.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Owner not found');
    return o;
  }

  async list(user: AuthUser, ownerId: string) {
    assertCanRead(user, ownerId);
    await this.owner(ownerId);
    const rows = await this.prisma.ownerDocument.findMany({ where: { ownerId }, orderBy: { createdAt: 'desc' } });
    return rows.map(documentView);
  }

  async upload(user: AuthUser, ownerId: string, dto: CreateOwnerDocumentDto, file: UploadedFileInput | undefined) {
    const owner = await this.owner(ownerId);
    assertCanEdit(user, owner);
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the document in the "file" field.' });
    const allowed = await this.engine.get('registration.document_types');
    if (!allowed.includes(dto.type)) {
      throw new BadRequestException({ code: 'UNSUPPORTED_DOCUMENT_TYPE', message: `Document type must be one of: ${allowed.join(', ')}.`, details: { allowed } });
    }
    const expiresOn = dto.expiresOn ? new Date(`${dto.expiresOn}T00:00:00.000Z`) : null;
    if (expiresOn && Number.isNaN(expiresOn.getTime())) throw new BadRequestException({ code: 'INVALID_DATE', message: 'expiresOn is not a valid calendar date.' });

    // Size, type and content checks come from the central upload policy (platform.upload_*).
    const stored = await this.storage.save(`owner-documents/${ownerId}`, { buffer: file.buffer, size: file.size, mimetype: file.mimetype });
    const fileName = basename(file.originalname).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'document';
    try {
      const doc = await this.prisma.$transaction(async (tx) => {
        const d = await tx.ownerDocument.create({
          data: { ownerId, type: dto.type, fileName, mimeType: stored.mimeType, sizeBytes: file.size, storagePath: stored.storagePath, uploadedByUserId: user.id, expiresOn },
        });
        await this.audit.log({ actor: user, action: 'OWNER_DOCUMENT_UPLOADED', entityType: 'OwnerDocument', entityId: d.id, ownerId, after: documentView(d) }, tx);
        return d;
      });
      return documentView(doc);
    } catch (e) {
      await this.storage.remove(stored.storagePath);
      throw e;
    }
  }

  /** Streams the file. Platform users need `owners.documents.view`; owner users only reach their own owner's files. */
  async openForDownload(user: AuthUser, ownerId: string, docId: string) {
    assertCanRead(user, ownerId);
    if (!user.ownerId && !user.permissions.includes('owners.documents.view')) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to view owner documents.' });
    }
    const doc = await this.prisma.ownerDocument.findFirst({ where: { id: docId, ownerId } });
    if (!doc) throw new NotFoundException('Document not found');
    if (!(await this.storage.exists(doc.storagePath))) throw new NotFoundException('The stored file is missing.');
    await this.audit.log({ actor: user, action: 'OWNER_DOCUMENT_DOWNLOADED', entityType: 'OwnerDocument', entityId: doc.id, ownerId, after: { type: doc.type, fileName: doc.fileName } });
    return { stream: this.storage.open(doc.storagePath), fileName: doc.fileName, mime: doc.mimeType };
  }

  async decide(user: AuthUser, ownerId: string, docId: string, approve: boolean, reason?: string) {
    assertPlatform(user);
    await this.owner(ownerId);
    const doc = await this.prisma.ownerDocument.findFirst({ where: { id: docId, ownerId } });
    if (!doc) throw new NotFoundException('Document not found');
    if (!approve && !reason?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'A reason is required to reject a document.' });
    const updated = await this.prisma.$transaction(async (tx) => {
      const d = await tx.ownerDocument.update({
        where: { id: docId },
        data: approve
          ? { status: 'VERIFIED', verifiedByUserId: user.id, verifiedAt: new Date(), rejectionReason: null }
          : { status: 'REJECTED', verifiedByUserId: user.id, verifiedAt: new Date(), rejectionReason: reason },
      });
      await this.audit.log({
        actor: user, action: approve ? 'OWNER_DOCUMENT_VERIFIED' : 'OWNER_DOCUMENT_REJECTED', entityType: 'OwnerDocument', entityId: docId, ownerId,
        before: { status: doc.status }, after: { status: d.status, type: d.type }, reason: reason ?? null,
      }, tx);
      return d;
    });
    return documentView(updated);
  }

  async remove(user: AuthUser, ownerId: string, docId: string) {
    const owner = await this.owner(ownerId);
    assertCanEdit(user, owner);
    const doc = await this.prisma.ownerDocument.findFirst({ where: { id: docId, ownerId } });
    if (!doc) throw new NotFoundException('Document not found');
    if (user.ownerId && doc.status === 'VERIFIED') {
      throw new ConflictException({ code: 'DOCUMENT_VERIFIED', message: 'A verified document can only be removed by a platform administrator.' });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.ownerDocument.delete({ where: { id: docId } });
      await this.audit.log({ actor: user, action: 'OWNER_DOCUMENT_REMOVED', entityType: 'OwnerDocument', entityId: docId, ownerId, before: documentView(doc) }, tx);
    });
    await this.storage.remove(doc.storagePath);
    return { deleted: true };
  }
}
