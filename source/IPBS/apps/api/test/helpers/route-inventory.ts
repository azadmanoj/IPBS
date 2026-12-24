import { INestApplication, RequestMethod } from '@nestjs/common';
import { DiscoveryService, Reflector } from '@nestjs/core';
import { ANY_PERMISSION_KEY, IS_PUBLIC_KEY, PERMISSIONS_KEY, ROLES_KEY } from '../../src/common/decorators';

export interface RouteInfo {
  method: string;
  /** Full path relative to /api/v1, with `:param` placeholders. */
  path: string;
  controller: string;
  handler: string;
  public: boolean;
  /** Any permission / role requirement (class or handler level). */
  guarded: boolean;
  permissions: string[];
}

const METHODS: Record<number, string> = {
  [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.PATCH]: 'PATCH', [RequestMethod.DELETE]: 'DELETE',
};

const clean = (p: string | string[] | undefined) => (Array.isArray(p) ? p[0] : p ?? '').replace(/^\/+|\/+$/g, '');

/** Every HTTP route of the running application with its authentication / authorisation metadata. */
export function routeInventory(app: INestApplication): RouteInfo[] {
  const discovery = app.get(DiscoveryService);
  const reflector = app.get(Reflector);
  const out: RouteInfo[] = [];
  for (const wrapper of discovery.getControllers()) {
    const cls = wrapper.metatype as (new (...a: never[]) => unknown) | null;
    if (!cls) continue;
    const base = clean(Reflect.getMetadata('path', cls));
    const proto = cls.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const fn = proto[name];
      if (name === 'constructor' || typeof fn !== 'function') continue;
      const method = Reflect.getMetadata('method', fn as object) as number | undefined;
      if (method === undefined) continue;
      const sub = clean(Reflect.getMetadata('path', fn as object));
      const targets = [fn as unknown as Function, cls as unknown as Function]; // eslint-disable-line @typescript-eslint/no-unsafe-function-type
      const perms = [
        ...(reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets) ?? []),
        ...(reflector.getAllAndOverride<string[]>(ANY_PERMISSION_KEY, targets) ?? []),
      ];
      const roles = reflector.getAllAndOverride<string[]>(ROLES_KEY, targets) ?? [];
      out.push({
        method: METHODS[method] ?? String(method),
        path: [base, sub].filter(Boolean).join('/'),
        controller: cls.name,
        handler: name,
        public: !!reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets),
        guarded: perms.length > 0 || roles.length > 0,
        permissions: perms,
      });
    }
  }
  return out;
}
