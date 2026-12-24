import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationChannel, Prisma } from '@prisma/client';
import { EmailProvider, SmsProvider, WhatsAppProvider } from '../integrations/adapters/interfaces';
import { IntegrationRegistry } from '../integrations/integration.registry';
import { RenderedMessage, TemplateResolver } from '../integrations/templates/template.resolver';
import { Env } from '../config/env';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';

export interface DispatchInput {
  /** Template code, e.g. "booking_confirmed". */
  code: string;
  /** Owner whose templates, channel configuration and provider accounts apply (null = platform). */
  ownerId?: string | null;
  /** Recipient user for IN_APP (null = admin-visible notification, undefined = no in-app delivery). */
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
  vars: Record<string, unknown>;
  locale?: string | null;
  /** Restrict to these channels (still limited to `notification.enabled_channels`). */
  channels?: NotificationChannel[];
  exclude?: NotificationChannel[];
  /** Stored with the in-app notification. */
  data?: Record<string, unknown>;
  /** Makes the dispatch at-most-once: the first caller claims the key, later callers send nothing. */
  dedupeKey?: string;
}

export interface DispatchResult {
  sent: NotificationChannel[];
  skipped: Array<{ channel: NotificationChannel; reason: string }>;
  duplicate: boolean;
}

/**
 * In-app notifications are stored in the DB. E-mail / SMS / WhatsApp go through the provider adapters resolved by the
 * integration registry (console adapters by default); message text comes from notification templates.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly registry: IntegrationRegistry,
    private readonly templates: TemplateResolver,
    private readonly engine: ConfigEngine,
  ) {}

  async notify(userId: string | null, title: string, body: string, data?: Prisma.InputJsonValue) {
    const notification = await this.prisma.notification.create({
      data: { userId, title, body, data, channel: NotificationChannel.IN_APP, sentAt: new Date() },
    });
    if (userId && this.config.get('FCM_ENABLED', { infer: true })) {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { fcmToken: true } });
      if (user?.fcmToken) this.logger.log(`[FCM stub] push to ${user.fcmToken.slice(0, 8)}…: ${title}`);
    }
    return notification;
  }

  /** Sends through the active EMAIL provider. Never throws into business flows. */
  async sendEmail(to: string, subject: string, body: string, opts: { ownerId?: string | null; html?: string } = {}): Promise<boolean> {
    try {
      const { adapter, isFallback, provider } = await this.registry.resolve<EmailProvider>('EMAIL', opts.ownerId);
      if (isFallback) return false;
      const res = await adapter.send({ to, subject, text: body, html: opts.html, ownerId: opts.ownerId, settings: provider?.settings as Record<string, unknown> | null });
      return !!res?.accepted;
    } catch (err) {
      this.logger.warn(`E-mail to ${to} failed: ${(err as Error).message}`);
      return false;
    }
  }

  /** Sends through the active SMS provider (OTP_PROVIDER=console ⇒ console adapter). Never throws. */
  async sendSms(to: string, body: string, opts: { ownerId?: string | null } = {}): Promise<boolean> {
    try {
      const { adapter, isFallback, provider } = await this.registry.resolve<SmsProvider>('SMS', opts.ownerId);
      if (isFallback) return false;
      const res = await adapter.send({ to, body, ownerId: opts.ownerId, settings: provider?.settings as Record<string, unknown> | null });
      return !!res?.accepted;
    } catch (err) {
      this.logger.warn(`SMS to ${to} failed: ${(err as Error).message}`);
      return false;
    }
  }

  async sendWhatsApp(to: string, body: string, opts: { ownerId?: string | null; templateCode?: string } = {}): Promise<boolean> {
    try {
      const { adapter, isFallback, provider } = await this.registry.resolve<WhatsAppProvider>('WHATSAPP', opts.ownerId);
      if (isFallback) return false;
      const res = await adapter.send({ to, body, templateCode: opts.templateCode, ownerId: opts.ownerId, settings: provider?.settings as Record<string, unknown> | null });
      return !!res?.accepted;
    } catch (err) {
      this.logger.warn(`WhatsApp to ${to} failed: ${(err as Error).message}`);
      return false;
    }
  }

  async enabledChannels(ownerId?: string | null): Promise<NotificationChannel[]> {
    return (await this.engine.get('notification.enabled_channels', ownerId ? { ownerId } : {})) as NotificationChannel[];
  }

  /** Renders the template per channel (owner override → platform, locale fallback) and delivers on every allowed channel. */
  async dispatch(input: DispatchInput): Promise<DispatchResult> {
    const result: DispatchResult = { sent: [], skipped: [], duplicate: false };
    const enabled = await this.enabledChannels(input.ownerId);
    const wanted = enabled.filter((c) => (!input.channels || input.channels.includes(c)) && !input.exclude?.includes(c));

    const rendered = new Map<NotificationChannel, RenderedMessage>();
    for (const channel of wanted) {
      const msg = await this.templates.render(input.code, channel, input.vars, { ownerId: input.ownerId, locale: input.locale });
      if (msg) rendered.set(channel, msg);
      else result.skipped.push({ channel, reason: 'NO_TEMPLATE' });
    }

    let inAppDone = false;
    if (input.dedupeKey && rendered.size > 0) {
      const claimed = await this.claim(input, rendered.get('IN_APP'));
      if (!claimed) return { ...result, duplicate: true };
      inAppDone = claimed === 'IN_APP';
      if (inAppDone) result.sent.push('IN_APP');
    }

    for (const [channel, msg] of rendered) {
      if (channel === 'IN_APP' && inAppDone) continue;
      try {
        const reason = await this.deliver(channel, msg, input);
        if (reason) result.skipped.push({ channel, reason });
        else result.sent.push(channel);
      } catch (err) {
        this.logger.warn(`${channel} delivery of "${input.code}" failed: ${(err as Error).message}`);
        result.skipped.push({ channel, reason: 'DELIVERY_FAILED' });
      }
    }
    return result;
  }

  /** Returns a skip reason, or null when delivered. */
  private async deliver(channel: NotificationChannel, msg: RenderedMessage, input: DispatchInput): Promise<string | null> {
    switch (channel) {
      case 'IN_APP':
        if (input.userId === undefined) return 'NO_RECIPIENT';
        await this.notify(input.userId, msg.subject, msg.text, (input.data ?? {}) as Prisma.InputJsonValue);
        return null;
      case 'EMAIL':
        if (!input.email) return 'NO_RECIPIENT';
        return (await this.sendEmail(input.email, msg.subject, msg.text, { ownerId: input.ownerId, html: msg.html })) ? null : 'NO_PROVIDER';
      case 'SMS':
        if (!input.phone) return 'NO_RECIPIENT';
        return (await this.sendSms(input.phone, msg.text, { ownerId: input.ownerId })) ? null : 'NO_PROVIDER';
      default:
        return 'UNSUPPORTED_CHANNEL';
    }
  }

  /**
   * Atomically records that `dedupeKey` was dispatched. The in-app notification itself is the record when it is
   * available, otherwise a PUSH-channel marker row. Returns what was written, or null if already claimed.
   */
  private async claim(input: DispatchInput, inApp?: RenderedMessage): Promise<'IN_APP' | 'MARKER' | null> {
    const marker = input.dedupeKey!;
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${marker})) IS NULL AS locked`;
      const exists = await tx.notification.findFirst({ where: { data: { path: ['marker'], equals: marker } }, select: { id: true } });
      if (exists) return null;
      const data = { ...(input.data ?? {}), template: input.code, marker } as Prisma.InputJsonValue;
      if (inApp && input.userId !== undefined) {
        await tx.notification.create({ data: { userId: input.userId, title: inApp.subject, body: inApp.text, data, channel: 'IN_APP', sentAt: new Date() } });
        return 'IN_APP' as const;
      }
      await tx.notification.create({ data: { userId: input.userId ?? null, title: `${input.code} (delivery record)`, body: marker, data, channel: 'PUSH', sentAt: new Date() } });
      return 'MARKER' as const;
    });
  }

  listMine(userId: string) {
    return this.prisma.notification.findMany({
      where: { userId, channel: NotificationChannel.IN_APP },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async markAllRead(userId: string) {
    const res = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: res.count };
  }
}
