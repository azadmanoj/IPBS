import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;
const QUIET = /^\/[^/]+\/v1\/health(\/|$)/;

/**
 * Gives every request an id (`x-request-id`, an incoming well-formed id is kept so a load balancer can correlate) and writes one
 * access-log line per finished request: method, path **without the query string** (tokens and PII can live there), status, duration.
 * Health probes are not logged.
 */
export function requestContext() {
  const logger = new Logger('HTTP');
  return (req: Request & { id?: string }, res: Response, next: NextFunction) => {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : randomUUID();
    req.id = id;
    res.setHeader('x-request-id', id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const path = req.originalUrl.split('?')[0];
      if (QUIET.test(path)) return;
      const ms = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
      const line = `${req.method} ${path} ${res.statusCode} ${ms}ms requestId=${id}`;
      if (res.statusCode >= 500) logger.error(line);
      else if (res.statusCode >= 400) logger.warn(line);
      else logger.log(line);
    });
    next();
  };
}
