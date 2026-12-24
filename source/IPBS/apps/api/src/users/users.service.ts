import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { loadPrincipal } from '../auth/principal';
import { Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { ChangePasswordDto, UpdateProfileDto } from './dto/users.dto';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async getProfile(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('User not found');
    // Effective role, tenant and permissions (clients drive their menus from these).
    const principal = await loadPrincipal(this.prisma, id);
    return {
      id: user.id, name: user.name, email: user.email, phone: user.phone,
      role: principal.role, scope: principal.scope, ownerId: principal.ownerId, ownerName: principal.ownerName, permissions: principal.permissions,
    };
  }

  async updateProfile(id: string, dto: UpdateProfileDto) {
    if (dto.phone) {
      const taken = await this.prisma.user.findFirst({ where: { phone: dto.phone, NOT: { id } } });
      if (taken) throw new ConflictException('This mobile number is already in use.');
    }
    await this.prisma.user.update({ where: { id }, data: { name: dto.name?.trim(), phone: dto.phone } });
    return this.getProfile(id);
  }

  async changePassword(id: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id } });
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new BadRequestException({ code: 'WRONG_PASSWORD', message: 'Current password is incorrect.' });
    }
    await this.prisma.user.update({
      where: { id },
      data: { passwordHash: await bcrypt.hash(dto.newPassword, this.config.get('BCRYPT_ROUNDS', { infer: true })) },
    });
    return { message: 'Password changed.' };
  }
}
