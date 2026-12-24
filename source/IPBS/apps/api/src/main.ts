import 'reflect-metadata';
import { ConsoleLogger, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp, setupSwagger } from './app.setup';
import { Env } from './config/env';

async function bootstrap() {
  // Structured (JSON) logs in production so a log shipper can index them; read before the config module is available.
  const json = (process.env.LOG_FORMAT ?? (process.env.NODE_ENV === 'production' ? 'json' : 'pretty')) === 'json';
  const app = await NestFactory.create(AppModule, { rawBody: true, logger: new ConsoleLogger({ json, colors: !json }) });
  configureApp(app);
  const docs = setupSwagger(app);
  app.enableShutdownHooks();

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const port = Number(process.env.PORT) || config.get('API_PORT', { infer: true });
  await app.listen(port);
  const prefix = config.get('API_GLOBAL_PREFIX', { infer: true });
  new Logger('Bootstrap').log(`IPBS API listening on http://localhost:${port}/${prefix}/v1${docs ? ` (docs: /${prefix}/docs)` : ''}`);
}

void bootstrap();
