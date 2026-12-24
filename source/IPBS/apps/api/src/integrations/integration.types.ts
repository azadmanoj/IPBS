import { HttpException, HttpStatus } from '@nestjs/common';
import { IntegrationType } from '@prisma/client';

export { IntegrationType };

/** Types the platform cannot run without: resolving none is an error instead of a silent no-op. */
export const REQUIRED_TYPES: ReadonlySet<IntegrationType> = new Set([IntegrationType.PAYMENT]);

/** Types an owner may bring their own account for (config-free rule: gated by `integrations.manage`). */
export const OWNER_MANAGEABLE_TYPES: ReadonlySet<IntegrationType> = new Set([
  IntegrationType.SMS,
  IntegrationType.EMAIL,
  IntegrationType.WHATSAPP,
]);

export interface HealthResult {
  ok: boolean;
  status: 'OK' | 'NOT_CONFIGURED' | 'FAILED';
  message: string;
  latencyMs?: number;
  /** Names (never values) of missing environment variables. */
  missingEnv?: string[];
}

/** Common contract of every adapter. Credentials come from environment variables only. */
export interface IntegrationAdapter {
  readonly type: IntegrationType;
  /** Matches IntegrationProvider.providerKey. */
  readonly key: string;
  readonly label: string;
  /** Env variables that must be present before the adapter may be enabled. */
  requiredEnv(): string[];
  /** Env variables the adapter may additionally read (reported, never required). */
  optionalEnv?(): string[];
  /** Must be safe to call at any time: never throws, never reveals secrets. */
  healthCheck(): Promise<HealthResult>;
}

export class IntegrationNotConfiguredError extends HttpException {
  constructor(type: IntegrationType) {
    super(
      {
        code: 'INTEGRATION_NOT_CONFIGURED',
        message: `No enabled ${type} provider is configured. Ask an administrator to enable one under Integrations.`,
      },
      HttpStatus.CONFLICT,
    );
  }
}

export const SECRET_KEY_PATTERN = /secret|token|password|api[_-]?key/i;
