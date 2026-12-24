import { Body, Controller, HttpCode, Logger, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { Public } from '../common/decorators';
import { ConfigEngine } from '../platform/config/config.engine';
import { NotificationsService } from './notifications.service';

export class ContactDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsEmail() email: string;
  @IsString() @MinLength(10) @MaxLength(1000) message: string;
}

@ApiTags('Contact')
@Public()
@Controller({ path: 'contact', version: '1' })
export class ContactController {
  private readonly logger = new Logger(ContactController.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly engine: ConfigEngine,
  ) {}

  /** Stored as an admin-visible notification (userId = null) and e-mailed to the support address via the EMAIL provider. */
  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async submit(@Body() dto: ContactDto) {
    await this.notifications.notify(null, `Contact enquiry from ${dto.name}`, dto.message, { email: dto.email });
    try {
      const [brand, supportEmail] = await Promise.all([this.engine.get('business.display_name'), this.engine.get('business.support_email')]);
      await this.notifications.dispatch({
        code: 'contact_enquiry',
        channels: ['EMAIL'],
        email: supportEmail,
        vars: { brand, name: dto.name, email: dto.email, message: dto.message },
      });
    } catch (err) {
      this.logger.warn(`Contact enquiry e-mail failed: ${(err as Error).message}`);
    }
    return { message: 'Thanks! Our team will get back to you shortly.' };
  }
}
