import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { IntegrationType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isProduction } from './env';
import { DEFAULT_TEMPLATES } from './templates/default-templates';

interface Seed {
  type: IntegrationType;
  providerKey: string;
  name: string;
  enabled: boolean;
}

/**
 * Idempotent start-up initialisation of integration providers and default notification templates.
 * Existing rows (and any admin edits) are never overwritten.
 */
@Injectable()
export class IntegrationsBootstrap implements OnApplicationBootstrap {
  private readonly logger = new Logger(IntegrationsBootstrap.name);

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap() {
    await this.run();
  }

  async run() {
    await this.seedProviders();
    await this.seedTemplates();
  }

  private seeds(): Seed[] {
    const razorpayFirst = process.env.PAYMENT_MODE === 'razorpay';
    const production = isProduction();
    return [
      { type: 'PAYMENT', providerKey: 'mock', name: 'Mock payments (development)', enabled: !razorpayFirst && !production },
      { type: 'PAYMENT', providerKey: 'razorpay', name: 'Razorpay', enabled: razorpayFirst },
      { type: 'SMS', providerKey: 'console', name: 'Console SMS (logs only)', enabled: true },
      { type: 'EMAIL', providerKey: 'console', name: 'Console e-mail (logs only)', enabled: true },
      { type: 'WHATSAPP', providerKey: 'mock', name: 'Mock WhatsApp', enabled: false },
      { type: 'MAPS', providerKey: 'mock', name: 'Mock maps', enabled: true },
      { type: 'GPS', providerKey: 'mock', name: 'Mock GPS', enabled: false },
      { type: 'ACCOUNTING', providerKey: 'mock', name: 'Mock accounting export', enabled: false },
      { type: 'INVOICE', providerKey: 'internal', name: 'Internal PDF invoice', enabled: true },
      { type: 'ANALYTICS', providerKey: 'mock', name: 'Mock analytics sink', enabled: false },
    ];
  }

  private async seedProviders() {
    for (const s of this.seeds()) {
      // ownerId is NULL for platform providers, which the DB unique index cannot de-duplicate – check explicitly.
      const existing = await this.prisma.integrationProvider.findFirst({ where: { type: s.type, providerKey: s.providerKey, ownerId: null } });
      if (existing) continue;
      await this.prisma.integrationProvider.create({
        data: { type: s.type, providerKey: s.providerKey, name: s.name, isEnabled: s.enabled, isDefault: s.enabled, settings: {} as Prisma.InputJsonValue },
      });
    }
    if (isProduction()) {
      const res = await this.prisma.integrationProvider.updateMany({
        where: { type: 'PAYMENT', providerKey: 'mock', OR: [{ isEnabled: true }, { isDefault: true }] },
        data: { isEnabled: false, isDefault: false },
      });
      if (res.count) this.logger.error('Mock payment provider disabled: it is forbidden in production.');
    }
  }

  private async seedTemplates() {
    for (const tpl of DEFAULT_TEMPLATES) {
      const existing = await this.prisma.notificationTemplate.findFirst({
        where: { code: tpl.code, channel: tpl.channel, locale: tpl.locale, ownerId: null },
        select: { id: true },
      });
      if (!existing) await this.prisma.notificationTemplate.create({ data: { ...tpl, ownerId: null } });
    }
  }
}
