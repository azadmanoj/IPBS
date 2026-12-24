import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Env } from './config/env';
import { requestContext } from './common/middleware/request-context';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';

/** Shared bootstrap so the real server and e2e tests behave identically. */
export function configureApp(app: INestApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  app.setGlobalPrefix(config.get('API_GLOBAL_PREFIX', { infer: true }));
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  const hops = config.get('TRUST_PROXY_HOPS', { infer: true });
  // Behind a load balancer every client would otherwise share the proxy's address (and its rate-limit bucket).
  if (hops > 0) (app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void }).set('trust proxy', hops);
  // Explicit body limits bound what any caller can make the validators chew on (the raw body is kept for webhook signatures).
  (app as NestExpressApplication).useBodyParser('json', { limit: '100kb' });
  (app as NestExpressApplication).useBodyParser('urlencoded', { limit: '100kb', extended: true });
  app.use(requestContext());
  app.use(helmet());
  app.enableCors({
    origin: config.get('CORS_ORIGINS', { infer: true }),
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new ResponseInterceptor());
}

/** Interactive API docs are on by default in development and off in production unless `SWAGGER_ENABLED=true`. Returns whether they were mounted. */
export function setupSwagger(app: INestApplication): boolean {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const enabled = config.get('SWAGGER_ENABLED', { infer: true }) ?? config.get('NODE_ENV', { infer: true }) !== 'production';
  if (!enabled) return false;
  const prefix = config.get('API_GLOBAL_PREFIX', { infer: true });
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('IPBS API')
      .setDescription('Indore Pune Bus Service – booking platform REST API')
      .setVersion('1.0')
      .addBearerAuth()
      .build(),
  );
  SwaggerModule.setup(`${prefix}/docs`, app, document);
  return true;
}
