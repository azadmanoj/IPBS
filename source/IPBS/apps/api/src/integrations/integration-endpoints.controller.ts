import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { AccountingExportDto } from './integrations.dto';
import { IntegrationEndpointsService } from './integration-endpoints.service';

@ApiTags('Integrations – GPS')
@ApiBearerAuth()
@Controller({ path: 'admin/integrations/gps', version: '1' })
export class GpsController {
  constructor(private readonly endpoints: IntegrationEndpointsService) {}

  @Get(':busId/location')
  @RequirePermissions('fleet.view')
  location(@Param('busId', ParseUUIDPipe) busId: string, @CurrentUser() user: AuthUser) {
    return this.endpoints.vehicleLocation(busId, user);
  }
}

@ApiTags('Integrations – accounting')
@ApiBearerAuth()
@Controller({ path: 'admin/integrations/accounting', version: '1' })
export class AccountingController {
  constructor(private readonly endpoints: IntegrationEndpointsService) {}

  /** Read-only CSV export of ledger transactions. */
  @Post('export')
  @HttpCode(200)
  @RequirePermissions('finance.view')
  async export(@Body() dto: AccountingExportDto, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const out = await this.endpoints.exportLedger(dto, user);
    res.set({
      'Content-Type': out.contentType,
      'Content-Disposition': `attachment; filename="${out.filename}"`,
      'X-Export-Transactions': String(out.summary.transactions),
      'X-Export-Lines': String(out.summary.lines),
      'X-Export-Total-Debit': out.summary.totalDebit.toFixed(2),
      'X-Export-Total-Credit': out.summary.totalCredit.toFixed(2),
    });
    return new StreamableFile(Buffer.from(out.content, 'utf8'));
  }
}

@ApiTags('Integrations – invoice')
@ApiBearerAuth()
@Controller({ path: 'bookings', version: '1' })
export class InvoiceController {
  constructor(private readonly endpoints: IntegrationEndpointsService) {}

  @Get(':id/invoice')
  async invoice(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const pdf = await this.endpoints.invoiceFor(id, user);
    res.set({ 'Content-Type': pdf.contentType, 'Content-Disposition': `attachment; filename="${pdf.filename}"` });
    return new StreamableFile(pdf.content);
  }
}
