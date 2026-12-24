import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import type { ApiErrorBody } from '@ipbs/shared-types';

const STATUS_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  410: 'GONE',
  422: 'UNPROCESSABLE_ENTITY',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'TOO_MANY_REQUESTS',
};

/** Client errors raised by the HTTP layer itself (body-parser: oversized body, malformed JSON, bad charset) carry a 4xx `status`. */
function httpLayerStatus(e: unknown): number | null {
  const status = (e as { status?: unknown; statusCode?: unknown } | null)?.status ?? (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 && typeof (e as { type?: unknown }).type === 'string' ? status : null;
}

/** Converts every thrown error into the standard `ApiErrorBody` envelope. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'Something went wrong. Please try again later.';
    let details: unknown;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const body = exception.getResponse();
      code = STATUS_CODES[statusCode] ?? 'ERROR';
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object') {
        const obj = body as Record<string, unknown>;
        if (typeof obj.code === 'string') code = obj.code;
        if (Array.isArray(obj.message)) {
          message = 'Validation failed';
          details = obj.message;
          code = statusCode === 400 ? 'VALIDATION_ERROR' : code;
        } else if (typeof obj.message === 'string') {
          message = obj.message;
        }
        if (obj.details !== undefined) details = obj.details;
      }
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        statusCode = HttpStatus.CONFLICT;
        code = 'DUPLICATE_RECORD';
        message = 'A record with the same unique value already exists.';
      } else if (exception.code === 'P2025') {
        statusCode = HttpStatus.NOT_FOUND;
        code = 'NOT_FOUND';
        message = 'The requested record was not found.';
      } else if (exception.code === 'P2034') {
        statusCode = HttpStatus.CONFLICT;
        code = 'CONCURRENT_UPDATE';
        message = 'The request conflicted with another update. Please retry.';
      } else {
        this.logger.error(`Prisma error ${exception.code}: ${exception.message}`);
      }
    } else if (httpLayerStatus(exception) !== null) {
      statusCode = httpLayerStatus(exception)!;
      code = STATUS_CODES[statusCode] ?? 'BAD_REQUEST';
      message = statusCode === 413 ? 'The request body is too large.' : 'The request could not be read.';
    } else {
      this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
    }

    const body: ApiErrorBody = {
      success: false,
      error: { statusCode, code, message, ...(details !== undefined ? { details } : {}) },
      path: req.url,
      timestamp: new Date().toISOString(),
    };
    res.status(statusCode).json(body);
  }
}
