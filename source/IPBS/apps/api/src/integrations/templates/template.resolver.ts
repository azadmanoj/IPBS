import { Injectable, Logger } from '@nestjs/common';
import { NotificationChannel, NotificationTemplate } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ConfigEngine } from '../../platform/config/config.engine';
import { TemplateRenderer } from './template.renderer';

export interface RenderedMessage {
  template: NotificationTemplate;
  subject: string;
  text: string;
  /** Escaped HTML rendering (e-mail only). */
  html?: string;
  missing: string[];
}

/** Finds the template for a code/channel (owner override → platform; requested locale → language → default language) and renders it. */
@Injectable()
export class TemplateResolver {
  private readonly logger = new Logger(TemplateResolver.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly renderer: TemplateRenderer,
  ) {}

  /** Default language: the language part of `platform.locale` (e.g. "en-IN" → "en"). */
  async defaultLanguage(ownerId?: string | null): Promise<string> {
    try {
      const locale = await this.engine.get('platform.locale', ownerId ? { ownerId } : {});
      return String(locale).split(/[-_]/)[0].toLowerCase();
    } catch {
      return 'en';
    }
  }

  async localeChain(locale: string | undefined | null, ownerId?: string | null): Promise<string[]> {
    const chain: string[] = [];
    if (locale) {
      chain.push(locale);
      const lang = locale.split(/[-_]/)[0].toLowerCase();
      if (lang !== locale) chain.push(lang);
    }
    chain.push(await this.defaultLanguage(ownerId));
    return [...new Set(chain)];
  }

  async resolve(code: string, channel: NotificationChannel, opts: { ownerId?: string | null; locale?: string | null } = {}): Promise<NotificationTemplate | null> {
    const chain = await this.localeChain(opts.locale, opts.ownerId);
    const owners: Array<string | null> = opts.ownerId ? [opts.ownerId, null] : [null];
    const rows = await this.prisma.notificationTemplate.findMany({
      where: { code, channel, isActive: true, locale: { in: chain }, OR: owners.map((ownerId) => ({ ownerId })) },
    });
    for (const locale of chain) {
      for (const owner of owners) {
        const hit = rows.find((r) => r.locale === locale && r.ownerId === owner);
        if (hit) return hit;
      }
    }
    return null;
  }

  /** null (with a warning) when no template exists anywhere in the fallback chain – the caller skips the channel. */
  async render(
    code: string,
    channel: NotificationChannel,
    vars: Record<string, unknown>,
    opts: { ownerId?: string | null; locale?: string | null } = {},
  ): Promise<RenderedMessage | null> {
    const template = await this.resolve(code, channel, opts);
    if (!template) {
      this.logger.warn(`No active "${code}" template for channel ${channel} (owner=${opts.ownerId ?? 'platform'}, locale=${opts.locale ?? 'default'}) – channel skipped.`);
      return null;
    }
    const subject = this.renderer.render(template.subject ?? '', vars, { singleLine: true });
    const body = this.renderer.render(template.body, vars);
    const missing = new Set([...subject.missing, ...body.missing]);
    let html: string | undefined;
    if (channel === 'EMAIL') {
      html = this.renderer.renderHtml(template.body, vars).text;
    }
    if (missing.size) this.logger.warn(`Template "${code}"/${channel} has unknown placeholders: ${[...missing].join(', ')}`);
    return { template, subject: subject.text, text: body.text, html, missing: [...missing] };
  }
}
