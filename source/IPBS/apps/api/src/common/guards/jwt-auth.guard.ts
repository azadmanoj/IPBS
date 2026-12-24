import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../decorators';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  private isPublic(ctx: ExecutionContext): boolean {
    return !!this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()]);
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.isPublic(ctx)) {
      try {
        await super.canActivate(ctx);
      } catch {
        /* public route: anonymous access is fine */
      }
      return true;
    }
    return (await super.canActivate(ctx)) as boolean;
  }

  handleRequest<T>(err: unknown, user: T, _info: unknown, ctx: ExecutionContext): T {
    if (err || !user) {
      if (this.isPublic(ctx)) return null as T;
      throw err instanceof Error ? err : new UnauthorizedException('Please sign in to continue.');
    }
    return user;
  }
}
