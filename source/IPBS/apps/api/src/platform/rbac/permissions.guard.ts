import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ANY_PERMISSION_KEY, PERMISSIONS_KEY, ROLES_KEY } from '../../common/decorators';

/** Enforces `@RequirePermissions(...)`, `@RequireAnyPermission(...)` (and legacy `@Roles(...)`) on every request in the backend. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, targets);
    const roles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, targets);
    const anyOf = this.reflector.getAllAndOverride<string[]>(ANY_PERMISSION_KEY, targets);
    if (!required?.length && !roles?.length && !anyOf?.length) return true;

    const user = ctx.switchToHttp().getRequest().user;
    const deny = () => new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to perform this action.' });
    if (!user) throw deny();
    if (roles?.length && !roles.includes(user.role)) throw deny();
    if (required?.length && !required.every((code) => user.permissions?.includes(code))) throw deny();
    if (anyOf?.length && !anyOf.some((code) => user.permissions?.includes(code))) throw deny();
    return true;
  }
}
