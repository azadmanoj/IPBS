import { Body, Controller, Delete, Get, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public, RequirePermissions } from '../common/decorators';
import { CreateCityDto, CreateRouteDto, PointDto, UpdatePointDto, UpdateRouteDto } from './dto/routes.dto';
import { RoutesService } from './routes.service';

enum PointKind {
  boarding = 'boarding',
  dropping = 'dropping',
}

@ApiTags('Routes')
@Controller({ version: '1' })
export class RoutesController {
  constructor(private readonly routes: RoutesService) {}

  @Public()
  @Get('cities')
  cities() {
    return this.routes.listCities(true);
  }

  @Public()
  @Get('routes')
  list() {
    return this.routes.listRoutes(true);
  }

  // ───── Admin ─────
  @ApiBearerAuth()
  @RequirePermissions('routes.view')
  @Get('admin/cities')
  adminCities() {
    return this.routes.listCities(false);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.manage')
  @Post('admin/cities')
  createCity(@Body() dto: CreateCityDto) {
    return this.routes.createCity(dto);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.view')
  @Get('admin/routes')
  adminList() {
    return this.routes.listRoutes(false);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.view')
  @Get('admin/routes/:id')
  adminGet(@Param('id', ParseUUIDPipe) id: string) {
    return this.routes.getRoute(id, true);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.manage')
  @Post('admin/routes')
  create(@Body() dto: CreateRouteDto) {
    return this.routes.createRoute(dto);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.manage')
  @Patch('admin/routes/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRouteDto) {
    return this.routes.updateRoute(id, dto);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.manage')
  @Post('admin/routes/:id/:kind-points')
  addPoint(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('kind', new ParseEnumPipe(PointKind)) kind: PointKind,
    @Body() dto: PointDto,
  ) {
    return this.routes.addPoint(id, kind, dto);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.manage')
  @Patch('admin/:kind-points/:pointId')
  updatePoint(
    @Param('kind', new ParseEnumPipe(PointKind)) kind: PointKind,
    @Param('pointId', ParseUUIDPipe) pointId: string,
    @Body() dto: UpdatePointDto,
  ) {
    return this.routes.updatePoint(kind, pointId, dto);
  }

  @ApiBearerAuth()
  @RequirePermissions('routes.manage')
  @Delete('admin/:kind-points/:pointId')
  removePoint(
    @Param('kind', new ParseEnumPipe(PointKind)) kind: PointKind,
    @Param('pointId', ParseUUIDPipe) pointId: string,
  ) {
    return this.routes.removePoint(kind, pointId);
  }
}
