import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { NotificationChannel, NotificationTemplate, Prisma } from '@prisma/client';
import { AuthUser } from '../../common/decorators';
import { paginate } from '../../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../../common/owner-scope';
import { AuditService } from '../../platform/audit/audit.module';
import { PrismaService } from '../../prisma/prisma.service';
import { TEMPLATE_VARIABLES } from './default-templates';
import { CreateTemplateDto, PreviewTemplateDto, TemplateListQuery, UpdateTemplateDto } from './templates.dto';
import { TemplateRenderer } from './template.renderer';

const view = (t: NotificationTemplate, user: AuthUser) => ({
  ...t,
  isPlatformTemplate: t.ownerId === null,
  readOnly: !!user.ownerId && t.ownerId !== user.ownerId,
});

@Injectable()
export class NotificationTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly renderer: TemplateRenderer,
  ) {}

  variables() {
    return TEMPLATE_VARIABLES;
  }

  private validateShape(channel: NotificationChannel, subject: string | null | undefined, body: string) {
    if ((channel === 'EMAIL' || channel === 'IN_APP' || channel === 'PUSH') && !subject?.trim()) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: `A subject (title) is required for ${channel} templates.` });
    }
    if (channel === 'SMS' && body.length > 640) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', message: 'SMS templates are limited to 640 characters.' });
    }
  }

  async list(q: TemplateListQuery, user: AuthUser) {
    const requestedOwner = ownerFilter(user, q.ownerId);
    const where: Prisma.NotificationTemplateWhereInput = {
      ...(q.code ? { code: q.code } : {}),
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.locale ? { locale: q.locale } : {}),
      ...(q.isActive === undefined ? {} : { isActive: q.isActive }),
      // Owner users see the platform defaults (read-only) plus their own overrides.
      ...(user.ownerId ? { OR: [{ ownerId: user.ownerId }, { ownerId: null }] } : q.ownerId ? { ownerId: requestedOwner } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [items, total] = await Promise.all([
      this.prisma.notificationTemplate.findMany({ where, orderBy: [{ code: 'asc' }, { channel: 'asc' }, { locale: 'asc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.notificationTemplate.count({ where }),
    ]);
    return paginate(items.map((t) => view(t, user)), total, page, pageSize);
  }

  private async load(id: string, user: AuthUser) {
    const t = await this.prisma.notificationTemplate.findUnique({ where: { id } });
    // Another owner's template is indistinguishable from a missing one.
    if (!t || (user.ownerId && t.ownerId !== null && t.ownerId !== user.ownerId)) throw new NotFoundException('Template not found');
    return t;
  }

  async get(id: string, user: AuthUser) {
    return view(await this.load(id, user), user);
  }

  async create(dto: CreateTemplateDto, user: AuthUser) {
    const ownerId = user.ownerId ?? dto.ownerId ?? null;
    if (user.ownerId && dto.ownerId && dto.ownerId !== user.ownerId) assertOwnerAccess(user, dto.ownerId);
    this.validateShape(dto.channel, dto.subject, dto.body);
    if (ownerId) {
      const owner = await this.prisma.busOwner.findUnique({ where: { id: ownerId }, select: { id: true } });
      if (!owner) throw new NotFoundException('Owner not found');
    }
    const clash = await this.prisma.notificationTemplate.findFirst({ where: { code: dto.code, channel: dto.channel, locale: dto.locale, ownerId } });
    if (clash) throw new ConflictException({ code: 'DUPLICATE_RECORD', message: 'A template with the same code, channel, locale and owner already exists.' });
    const created = await this.prisma.notificationTemplate.create({
      data: { code: dto.code, channel: dto.channel, locale: dto.locale, subject: dto.subject ?? null, body: dto.body, isActive: dto.isActive ?? true, ownerId },
    });
    await this.audit.log({ actor: user, action: 'NOTIFICATION_TEMPLATE_CREATED', entityType: 'NotificationTemplate', entityId: created.id, ownerId, after: created, reason: dto.reason });
    return view(created, user);
  }

  async update(id: string, dto: UpdateTemplateDto, user: AuthUser) {
    const before = await this.load(id, user);
    assertOwnerAccess(user, before.ownerId);
    const subject = dto.subject ?? before.subject;
    const body = dto.body ?? before.body;
    this.validateShape(before.channel, subject, body);
    const updated = await this.prisma.notificationTemplate.update({
      where: { id },
      data: { subject, body, ...(dto.isActive === undefined ? {} : { isActive: dto.isActive }) },
    });
    await this.audit.log({ actor: user, action: 'NOTIFICATION_TEMPLATE_UPDATED', entityType: 'NotificationTemplate', entityId: id, ownerId: before.ownerId, before, after: updated, reason: dto.reason });
    return view(updated, user);
  }

  async remove(id: string, user: AuthUser, reason?: string) {
    const before = await this.load(id, user);
    assertOwnerAccess(user, before.ownerId);
    await this.prisma.notificationTemplate.delete({ where: { id } });
    await this.audit.log({ actor: user, action: 'NOTIFICATION_TEMPLATE_DELETED', entityType: 'NotificationTemplate', entityId: id, ownerId: before.ownerId, before, reason });
    return { deleted: true };
  }

  preview(dto: PreviewTemplateDto) {
    const vars = dto.variables ?? {};
    const subject = this.renderer.render(dto.subject ?? '', vars, { singleLine: true });
    const body = this.renderer.render(dto.body, vars);
    const html = dto.channel === 'EMAIL' ? this.renderer.renderHtml(dto.body, vars).text : undefined;
    return { subject: subject.text, body: body.text, html, missing: [...new Set([...subject.missing, ...body.missing])] };
  }
}
