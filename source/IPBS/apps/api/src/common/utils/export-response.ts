import { ForbiddenException, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { AuthUser } from '../decorators';
import { toCsv } from './index';
import { Cell, Sheet, toXlsx, XLSX_MIME } from './xlsx';

export const EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const isExportFormat = (v: unknown): v is ExportFormat => EXPORT_FORMATS.includes(v as ExportFormat);

/**
 * One place that turns report rows into a CSV / Excel download. Exports need `reports.export` on top of whatever permission the
 * report itself needs, and the rows handed in are already limited to the caller's owner scope – an export can never show more
 * than the same screen does.
 */
export function exportResponse(user: AuthUser, res: Response, rows: Array<Record<string, unknown>>, name: string, format: ExportFormat, sheet = 'Report', extraSheets: Sheet[] = []) {
  if (!user.permissions.includes('reports.export')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to export reports.' });
  const stamp = new Date().toISOString().slice(0, 10);
  const file = `${name}-${stamp}`;
  if (format === 'xlsx') {
    res.set({ 'Content-Type': XLSX_MIME, 'Content-Disposition': `attachment; filename="${file}.xlsx"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    return new StreamableFile(toXlsx([{ name: sheet, rows: rows as Array<Record<string, Cell>> }, ...extraSheets]));
  }
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${file}.csv"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  return new StreamableFile(Buffer.from(toCsv(rows), 'utf8'));
}
