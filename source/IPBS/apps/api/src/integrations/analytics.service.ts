import { Injectable, Logger } from '@nestjs/common';
import { AnalyticsProvider } from './adapters/interfaces';
import { IntegrationRegistry } from './integration.registry';

/** Fire-and-forget analytics: never throws into business flows. */
@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(private readonly registry: IntegrationRegistry) {}

  async track(name: string, properties: Record<string, unknown> = {}, ctx: { ownerId?: string | null; userId?: string | null } = {}) {
    try {
      const provider = await this.registry.get<AnalyticsProvider>('ANALYTICS', ctx.ownerId);
      await provider.track({ name, properties, ownerId: ctx.ownerId, userId: ctx.userId });
    } catch (err) {
      this.logger.warn(`analytics.track(${name}) failed: ${(err as Error).message}`);
    }
  }
}
