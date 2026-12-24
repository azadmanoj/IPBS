import { UnprocessableEntityException } from '@nestjs/common';
import type { ConfigScopeName } from '../catalog/config-catalog';

export interface ConfigContext {
  ownerId?: string | null;
  routeId?: string | null;
  busId?: string | null;
  tripId?: string | null;
}

/** Thrown when a required configuration cannot be resolved. Never substituted with a code default. */
export class ConfigurationMissingError extends UnprocessableEntityException {
  constructor(key: string, context: ConfigContext = {}) {
    super({
      code: 'CONFIGURATION_MISSING',
      message: `Required configuration "${key}" is not set. Ask a Super Admin to configure it.`,
      details: { key, context },
    });
  }
}

/** Precedence, most specific first: Trip > Bus > Route > Owner > Global. */
export const SCOPE_PRECEDENCE: ConfigScopeName[] = ['TRIP', 'BUS', 'ROUTE', 'OWNER', 'GLOBAL'];

export function scopeIdFor(scope: ConfigScopeName, ctx: ConfigContext): string | null {
  switch (scope) {
    case 'TRIP': return ctx.tripId ?? null;
    case 'BUS': return ctx.busId ?? null;
    case 'ROUTE': return ctx.routeId ?? null;
    case 'OWNER': return ctx.ownerId ?? null;
    default: return null;
  }
}
