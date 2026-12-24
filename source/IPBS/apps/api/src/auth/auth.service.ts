import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { OtpPurpose, Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Env } from '../config/env';
import { SHA256 } from '../common/utils';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConfigEngine } from '../platform/config/config.engine';
import { loadPrincipal } from './principal';
import {
  ForgotPasswordDto,
  LoginDto,
  OtpRequestDto,
  OtpVerifyDto,
  RegisterDto,
  ResetPasswordDto,
} from './dto/auth.dto';

type UserWithRole = Prisma.UserGetPayload<{ include: { role: true } }>;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Env, true>,
    private readonly notifications: NotificationsService,
    private readonly engine: ConfigEngine,
  ) {}

  private get isProd() {
    return this.config.get('NODE_ENV', { infer: true }) === 'production';
  }

  /** A valid bcrypt hash of a random value, compared against when the account does not exist. */
  private static readonly DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 10);

  static toPublicUser(user: UserWithRole) {
    return { id: user.id, name: user.name, email: user.email, phone: user.phone, role: user.role.name };
  }

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ email }, ...(dto.phone ? [{ phone: dto.phone }] : [])] },
    });
    if (existing) {
      throw new ConflictException({
        code: 'ACCOUNT_EXISTS',
        message: 'An account with this email or mobile number already exists.',
      });
    }
    const role = await this.prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } });
    const user = await this.prisma.user.create({
      data: {
        name: dto.name.trim(),
        email,
        phone: dto.phone,
        passwordHash: await bcrypt.hash(dto.password, this.config.get('BCRYPT_ROUNDS', { infer: true })),
        roleId: role.id,
      },
      include: { role: true },
    });
    await this.notifications.notify(user.id, 'Welcome to IPBS', 'Your account is ready. Happy travelling!');
    return this.issueSession(user);
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
      include: { role: true },
    });
    // Same error – and the same amount of hashing work – for an unknown user and a wrong password (no account enumeration by timing).
    const valid = (await bcrypt.compare(dto.password, user?.passwordHash ?? AuthService.DUMMY_HASH)) && !!user && user.isActive;
    if (!user || !valid) {
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Incorrect email or password.' });
    }
    return this.issueSession(user);
  }

  async refresh(refreshToken: string) {
    let payload: { sub: string };
    try {
      payload = await this.jwt.verifyAsync(refreshToken, {
        secret: this.config.get('JWT_REFRESH_SECRET', { infer: true }),
      });
    } catch {
      throw new UnauthorizedException({ code: 'INVALID_REFRESH_TOKEN', message: 'Session expired. Please sign in again.' });
    }
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash: SHA256(refreshToken) } });
    if (!stored || stored.expiresAt < new Date()) {
      throw new UnauthorizedException({ code: 'INVALID_REFRESH_TOKEN', message: 'Session expired. Please sign in again.' });
    }
    if (stored.revokedAt) {
      // A rotated token was replayed: assume theft and revoke every session.
      await this.prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException({ code: 'INVALID_REFRESH_TOKEN', message: 'Session expired. Please sign in again.' });
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub }, include: { role: true } });
    if (!user || !user.isActive) throw new UnauthorizedException('Account is not active.');
    // Revoke atomically: when two requests rotate the same token at once only one wins; the other is treated as a replay.
    const claimed = await this.prisma.refreshToken.updateMany({ where: { id: stored.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!claimed.count) {
      await this.prisma.refreshToken.updateMany({ where: { userId: stored.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException({ code: 'INVALID_REFRESH_TOKEN', message: 'Session expired. Please sign in again.' });
    }
    return this.issueSession(user);
  }

  async logout(refreshToken: string) {
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash: SHA256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { loggedOut: true };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const generic = { message: 'If an account exists for this email, a reset link has been sent.' };
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } });
    if (!user) return generic;
    const token = randomBytes(32).toString('hex');
    const ttlMinutes = await this.engine.get('security.password_reset_ttl_minutes');
    await this.prisma.passwordResetToken.create({ data: { userId: user.id, tokenHash: SHA256(token), expiresAt: new Date(Date.now() + ttlMinutes * 60_000) } });
    const link = `${this.config.get('WEB_BASE_URL', { infer: true })}/reset-password?token=${token}`;
    this.notifications.sendEmail(user.email, 'Reset your IPBS password', `Use this link within ${ttlMinutes} minutes: ${link}`);
    // Local development only: expose the token so the flow can be tested without an email provider.
    return this.isProd ? generic : { ...generic, devResetToken: token };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const record = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash: SHA256(dto.token) } });
    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException({ code: 'INVALID_RESET_TOKEN', message: 'This reset link is invalid or has expired.' });
    }
    const passwordHash = await bcrypt.hash(dto.password, this.config.get('BCRYPT_ROUNDS', { infer: true }));
    await this.prisma.$transaction(async (tx) => {
      // The token is single-use even under concurrent requests: only the request that marks it used changes the password.
      const used = await tx.passwordResetToken.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
      if (!used.count) throw new BadRequestException({ code: 'INVALID_RESET_TOKEN', message: 'This reset link is invalid or has expired.' });
      await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
      await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
    return { message: 'Password updated. You can now sign in.' };
  }

  /** OTP login – architecture-ready; delivery goes through the console SMS stub until a provider is wired in. */
  async requestOtp(dto: OtpRequestDto) {
    const user = await this.prisma.user.findUnique({ where: { phone: dto.phone } });
    const recent = await this.prisma.otpCode.count({
      where: { target: dto.phone, createdAt: { gt: new Date(Date.now() - 60_000) } },
    });
    if (recent >= 1) {
      throw new HttpException(
        { code: 'OTP_RATE_LIMIT', message: 'Please wait a minute before requesting another OTP.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    if (user) {
      const ttlMinutes = await this.engine.get('security.otp_ttl_minutes');
      await this.prisma.otpCode.create({
        data: { userId: user.id, target: dto.phone, purpose: OtpPurpose.LOGIN, codeHash: SHA256(`${dto.phone}:${code}`), expiresAt: new Date(Date.now() + ttlMinutes * 60_000) },
      });
      this.notifications.sendSms(dto.phone, `Your IPBS OTP is ${code}. Valid for ${ttlMinutes} minutes.`);
    }
    const generic = { message: 'If this number is registered, an OTP has been sent.' };
    return user && !this.isProd ? { ...generic, devOtp: code } : generic;
  }

  async verifyOtp(dto: OtpVerifyDto) {
    const otp = await this.prisma.otpCode.findFirst({
      where: { target: dto.phone, purpose: OtpPurpose.LOGIN, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    const invalid = new UnauthorizedException({ code: 'INVALID_OTP', message: 'Invalid or expired OTP.' });
    if (!otp || otp.attempts >= (await this.engine.get('security.otp_max_attempts'))) throw invalid;
    if (otp.codeHash !== SHA256(`${dto.phone}:${dto.code}`)) {
      await this.prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      throw invalid;
    }
    // One-time even under concurrent verification of the same code.
    const consumed = await this.prisma.otpCode.updateMany({ where: { id: otp.id, consumedAt: null }, data: { consumedAt: new Date() } });
    if (!consumed.count) throw invalid;
    const user = await this.prisma.user.findUnique({ where: { id: otp.userId! }, include: { role: true } });
    if (!user || !user.isActive) throw invalid;
    return this.issueSession(user);
  }

  private async issueSession(user: UserWithRole) {
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, email: user.email, role: user.role.name },
      {
        secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
        expiresIn: (await this.engine.get('security.access_token_minutes')) * 60,
      },
    );
    const refreshToken = await this.jwt.signAsync(
      { sub: user.id, jti: randomUUID() },
      {
        secret: this.config.get('JWT_REFRESH_SECRET', { infer: true }),
        expiresIn: (await this.engine.get('security.refresh_token_days')) * 86_400,
      },
    );
    const { exp } = this.jwt.decode(refreshToken) as { exp: number };
    await this.prisma.refreshToken.create({
      data: { userId: user.id, tokenHash: SHA256(refreshToken), expiresAt: new Date(exp * 1000) },
    });
    const principal = await loadPrincipal(this.prisma, user.id).catch(() => null);
    return {
      user: {
        ...AuthService.toPublicUser(user),
        // Effective role/permissions (owner staff act with their owner-scoped role); the admin UI drives its menus from these.
        role: principal?.role ?? user.role.name,
        scope: principal?.scope ?? 'PLATFORM',
        ownerId: principal?.ownerId ?? null,
        ownerName: principal?.ownerName ?? null,
        permissions: principal?.permissions ?? [],
      },
      accessToken,
      refreshToken,
    };
  }
}
