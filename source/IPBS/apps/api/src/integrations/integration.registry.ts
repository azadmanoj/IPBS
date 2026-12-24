import { Inject, Injectable, Logger } from '@nestjs/common';
import { IntegrationProvider } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AnyAdapter, PaymentGateway } from './adapters/interfaces';
import { isProduction, livePaymentsEnabled, missingEnv } from './env';
import { IntegrationAdapter, IntegrationNotConfiguredError, IntegrationType, REQUIRED_TYPES } from './integration.types';

export const INTEGRATION_ADAPTERS = Symbol('INTEGRATION_ADAPTERS');

export interface Resolved<T> {
  adapter: T;
  /** null when nothing is enabled and the no-op fallback is used. */
  provider: IntegrationProvider | null;
  isFallback: boolean;
}

/** Mock payments must never be selectable in production. */
export const isForbiddenInProduction = (type: IntegrationType, providerKey: string): boolean =>
  isProduction() && type === IntegrationType.PAYMENT && providerKey === 'mock';

/** A live-mode gateway stays unusable until live payments are explicitly enabled. */
export const isLiveBlocked = (type: IntegrationType, adapter: unknown): boolean =>
  type === IntegrationType.PAYMENT && (adapter as Partial<PaymentGateway>)?.mode?.() === 'live' && !livePaymentsEnabled();

/** Logs a warning for every call and resolves to null, so optional integrations can never break a business flow. */
function noopAdapter<T>(type: IntegrationType, logger: Logger): T {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        if (prop === 'type') return type;
        if (prop === 'key') return 'noop';
        return async () => {
          logger.warn(`No enabled ${type} provider – ${String(prop)}() skipped (no-op).`);
          return null;
        };
      },
    },
  ) as T;
}

@Injectable()
export class IntegrationRegistry {
  private readonly logger = new Logger(IntegrationRegistry.name);
  private readonly byKey = new Map<string, AnyAdapter>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(INTEGRATION_ADAPTERS) adapters: AnyAdapter[],
  ) {
    for (const a of adapters) this.byKey.set(`${a.type}:${a.key}`, a);
  }

  adapterFor(type: IntegrationType, providerKey: string): AnyAdapter | undefined {
    return this.byKey.get(`${type}:${providerKey}`);
  }

  adapters(): AnyAdapter[] {
    return [...this.byKey.values()];
  }

  keysFor(type: IntegrationType): string[] {
    return this.adapters().filter((a) => a.type === type).map((a) => a.key);
  }

  /**
   * Enabled provider flagged isDefault: the owner's own first (when `ownerId` is given), then the platform's.
   * Nothing usable → INTEGRATION_NOT_CONFIGURED for required types, otherwise a logging no-op adapter.
   */
  async resolve<T extends IntegrationAdapter = AnyAdapter>(type: IntegrationType, ownerId?: string | null): Promise<Resolved<T>> {
    const scopes: Array<string | null> = ownerId ? [ownerId, null] : [null];
    for (const scope of scopes) {
      const rows = await this.prisma.integrationProvider.findMany({
        where: { type, ownerId: scope, isEnabled: true, isDefault: true },
        orderBy: { updatedAt: 'desc' },
      });
      for (const row of rows) {
        const adapter = this.adapterFor(type, row.providerKey);
        if (!adapter) {
          this.logger.warn(`Provider ${type}/${row.providerKey} has no adapter in code – ignored.`);
          continue;
        }
        if (isForbiddenInProduction(type, row.providerKey)) {
          this.logger.error('Mock payments are forbidden in production – provider ignored.');
          continue;
        }
        if (isLiveBlocked(type, adapter)) {
          this.logger.error(`Provider ${type}/${row.providerKey} uses live keys but PAYMENTS_LIVE_ENABLED is not set – provider ignored.`);
          continue;
        }
        const missing = missingEnv(adapter.requiredEnv());
        if (missing.length) {
          this.logger.warn(`Provider ${type}/${row.providerKey} is missing environment variables: ${missing.join(', ')}`);
          continue;
        }
        return { adapter: adapter as unknown as T, provider: row, isFallback: false };
      }
    }
    if (REQUIRED_TYPES.has(type)) throw new IntegrationNotConfiguredError(type);
    this.logger.warn(`No enabled ${type} provider – falling back to no-op.`);
    return { adapter: noopAdapter<T>(type, this.logger), provider: null, isFallback: true };
  }

  async get<T extends IntegrationAdapter = AnyAdapter>(type: IntegrationType, ownerId?: string | null): Promise<T> {
    return (await this.resolve<T>(type, ownerId)).adapter;
  }

  /** Like `resolve` but for endpoints that explicitly depend on the integration: no silent no-op. */
  async require<T extends IntegrationAdapter = AnyAdapter>(type: IntegrationType, ownerId?: string | null): Promise<Resolved<T>> {
    const resolved = await this.resolve<T>(type, ownerId);
    if (resolved.isFallback) throw new IntegrationNotConfiguredError(type);
    return resolved;
  }

  async isProviderEnabled(type: IntegrationType, providerKey: string): Promise<boolean> {
    return (await this.prisma.integrationProvider.count({ where: { type, providerKey, ownerId: null, isEnabled: true } })) > 0;
  }

  /** The platform's active payment gateway. */
  paymentGateway(): Promise<PaymentGateway> {
    return this.get<PaymentGateway>(IntegrationType.PAYMENT);
  }

  /** Gateway that created an existing payment (it may differ from the currently active one). */
  paymentGatewayByKey(key: string): PaymentGateway {
    const adapter = this.adapterFor(IntegrationType.PAYMENT, key) as PaymentGateway | undefined;
    // Missing credentials must never degrade into "verify with an empty secret".
    if (!adapter || isForbiddenInProduction(IntegrationType.PAYMENT, key) || isLiveBlocked(IntegrationType.PAYMENT, adapter) || missingEnv(adapter.requiredEnv()).length) {
      throw new IntegrationNotConfiguredError(IntegrationType.PAYMENT);
    }
    return adapter;
  }
}
