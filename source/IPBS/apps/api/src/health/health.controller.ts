import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/decorators';
import { PrismaService } from '../prisma/prisma.service';

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/**
 * Probes for the load balancer / orchestrator. They never reveal versions, hostnames or error details.
 *  - `/health/live`  the process is up (no dependencies) – restart it when this fails
 *  - `/health/ready` it can serve traffic: database reachable and initialised – take it out of rotation when this fails
 *  - `/health`       kept for compatibility (liveness + database)
 */
@ApiTags('Health')
@Public()
@SkipThrottle()
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'Liveness and database connectivity check' })
  async check() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', service: 'ipbs-api', time: new Date().toISOString() };
  }

  @Get('live')
  @ApiOperation({ summary: 'Liveness probe (no dependencies)' })
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe: database reachable and platform configuration initialised' })
  async ready() {
    try {
      const [{ n }] = await withTimeout(this.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM "PlatformConfiguration"`, 3000);
      if (!n) throw new Error('configuration not initialised');
    } catch {
      throw new ServiceUnavailableException({ code: 'NOT_READY', message: 'The service is not ready to accept traffic.' });
    }
    return { status: 'ready' };
  }
}
