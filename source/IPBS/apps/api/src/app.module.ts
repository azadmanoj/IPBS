import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { BookingsModule } from './bookings/bookings.module';
import { BusesModule } from './buses/buses.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';

import { validateEnv, Env } from './config/env';
import { HealthController } from './health/health.controller';
import { NotificationsModule } from './notifications/notifications.module';
import { PaymentsModule } from './payments/payments.module';
import { PermissionsGuard } from './platform/rbac/permissions.guard';
import { FinanceModule } from './finance/finance.module';
import { FleetModule } from './fleet/fleet.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { OfflineBookingsModule } from './offline-bookings/offline-bookings.module';
import { OwnersModule } from './owners/owners.module';
import { UploadsModule } from './common/uploads/upload-policy';
import { PlatformModule } from './platform/platform.module';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { PricingModule } from './pricing/pricing.module';
import { PrismaModule } from './prisma/prisma.module';
import { ReportsModule } from './reports/reports.module';
import { RoutesModule } from './routes/routes.module';
import { SeatsModule } from './seats/seats.module';
import { MaintenanceTasks } from './tasks/maintenance.tasks';
import { TripsModule } from './trips/trips.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '../../.env'],
      validate: validateEnv,
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => [
        {
          ttl: config.get('THROTTLE_TTL_SECONDS', { infer: true }) * 1000,
          limit: config.get('THROTTLE_LIMIT', { infer: true }),
        },
      ],
    }),
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    PrismaModule,
    PlatformModule,
    UploadsModule,
    PricingModule,
    OwnersModule,
    FinanceModule,
    IntegrationsModule,
    FleetModule,
    OfflineBookingsModule,
    NotificationsModule,
    AuthModule,
    UsersModule,
    RoutesModule,
    BusesModule,
    TripsModule,
    SeatsModule,
    PaymentsModule,
    BookingsModule,
    ReportsModule,
    AdminModule,
  ],
  controllers: [HealthController],
  providers: [
    MaintenanceTasks,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
