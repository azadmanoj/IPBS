import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser, RequirePermissions } from '../../common/decorators';
import { NotificationTemplatesService } from './notification-templates.service';
import { CreateTemplateDto, DeleteTemplateDto, PreviewTemplateDto, TemplateListQuery, UpdateTemplateDto } from './templates.dto';

@ApiTags('Notification templates')
@ApiBearerAuth()
@RequirePermissions('notifications.manage')
@Controller({ path: 'admin/notification-templates', version: '1' })
export class NotificationTemplatesController {
  constructor(private readonly templates: NotificationTemplatesService) {}

  @Get()
  list(@Query() q: TemplateListQuery, @CurrentUser() user: AuthUser) {
    return this.templates.list(q, user);
  }

  @Get('variables')
  variables() {
    return this.templates.variables();
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body() dto: PreviewTemplateDto) {
    return this.templates.preview(dto);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.templates.get(id, user);
  }

  @Post()
  create(@Body() dto: CreateTemplateDto, @CurrentUser() user: AuthUser) {
    return this.templates.create(dto, user);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTemplateDto, @CurrentUser() user: AuthUser) {
    return this.templates.update(id, dto, user);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeleteTemplateDto, @CurrentUser() user: AuthUser) {
    return this.templates.remove(id, user, dto.reason);
  }
}
