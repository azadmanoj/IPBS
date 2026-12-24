import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../common/decorators';
import { CreateProviderDto, IntegrationListQuery, ReasonDto, UpdateSettingsDto } from './integrations.dto';
import { IntegrationsAdminService } from './integrations-admin.service';

@ApiTags('Integrations')
@ApiBearerAuth()
@Controller({ path: 'admin/integrations', version: '1' })
export class IntegrationsController {
  constructor(private readonly admin: IntegrationsAdminService) {}

  @Get()
  @RequirePermissions('integrations.view')
  list(@Query() q: IntegrationListQuery, @CurrentUser() user: AuthUser) {
    return this.admin.list(q, user);
  }

  /** Which environment variables are present (booleans only – values are never exposed). */
  @Get('health')
  @RequirePermissions('integrations.view')
  health(@CurrentUser() user: AuthUser) {
    return this.admin.health(user);
  }

  @Post()
  @RequirePermissions('integrations.manage')
  create(@Body() dto: CreateProviderDto, @CurrentUser() user: AuthUser) {
    return this.admin.create(dto, user);
  }

  @Post(':id/enable')
  @HttpCode(200)
  @RequirePermissions('integrations.manage')
  enable(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.admin.enable(id, dto.reason, user);
  }

  @Post(':id/disable')
  @HttpCode(200)
  @RequirePermissions('integrations.manage')
  disable(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.admin.disable(id, dto.reason, user);
  }

  @Post(':id/default')
  @HttpCode(200)
  @RequirePermissions('integrations.manage')
  setDefault(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.admin.setDefault(id, dto.reason, user);
  }

  @Patch(':id/settings')
  @RequirePermissions('integrations.manage')
  settings(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSettingsDto, @CurrentUser() user: AuthUser) {
    return this.admin.updateSettings(id, dto.settings, dto.reason, user);
  }

  @Post(':id/test')
  @HttpCode(200)
  @RequirePermissions('integrations.manage')
  test(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.admin.test(id, user);
  }

  @Delete(':id')
  @RequirePermissions('integrations.manage')
  remove(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) {
    return this.admin.remove(id, dto.reason, user);
  }
}
