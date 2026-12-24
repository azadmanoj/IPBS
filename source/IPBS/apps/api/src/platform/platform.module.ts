import { Global, Module } from '@nestjs/common';
import { BusinessClock } from '../common/business-clock';
import { AuditModule } from './audit/audit.module';
import { PlatformBootstrap } from './bootstrap/platform.bootstrap';
import { ConfigEngine } from './config/config.engine';
import { ConfigController, PublicConfigController, RbacController } from './platform.controller';
import { RbacService } from './rbac/rbac.service';

@Global()
@Module({
  imports: [AuditModule],
  controllers: [ConfigController, PublicConfigController, RbacController],
  providers: [ConfigEngine, RbacService, PlatformBootstrap, BusinessClock],
  exports: [ConfigEngine, RbacService, PlatformBootstrap, BusinessClock],
})
export class PlatformModule {}
