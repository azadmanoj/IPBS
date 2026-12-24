import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Env } from '../config/env';
import { AuthUser } from '../common/decorators';
import { PrismaService } from '../prisma/prisma.service';
import { loadPrincipal } from './principal';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get('JWT_ACCESS_SECRET', { infer: true }),
    });
  }

  /** Permissions and tenancy are loaded fresh on every request so role/permission changes apply immediately. */
  async validate(payload: { sub: string }): Promise<AuthUser> {
    const { name: _n, ownerName: _o, ...user } = await loadPrincipal(this.prisma, payload.sub);
    return user;
  }
}
