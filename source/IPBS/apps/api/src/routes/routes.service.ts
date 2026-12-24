import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCityDto, CreateRouteDto, PointDto, UpdatePointDto, UpdateRouteDto } from './dto/routes.dto';

const routeInclude = {
  sourceCity: true,
  destinationCity: true,
  boardingPoints: { where: { isActive: true }, orderBy: { offsetMinutes: 'asc' } },
  droppingPoints: { where: { isActive: true }, orderBy: { offsetMinutes: 'desc' } },
} satisfies Prisma.RouteInclude;

type RouteWithRelations = Prisma.RouteGetPayload<{ include: typeof routeInclude }>;

@Injectable()
export class RoutesService {
  constructor(private readonly prisma: PrismaService) {}

  private toDto(r: RouteWithRelations) {
    return {
      id: r.id,
      source: { id: r.sourceCity.id, name: r.sourceCity.name },
      destination: { id: r.destinationCity.id, name: r.destinationCity.name },
      distanceKm: r.distanceKm,
      durationMinutes: r.durationMinutes,
      isActive: r.isActive,
      boardingPoints: r.boardingPoints.map(this.pointDto),
      droppingPoints: r.droppingPoints.map(this.pointDto),
    };
  }

  private pointDto = (p: {
    id: string;
    name: string;
    address: string;
    landmark: string | null;
    offsetMinutes: number;
    isActive: boolean;
    latitude: Prisma.Decimal | null;
    longitude: Prisma.Decimal | null;
  }) => ({
    id: p.id,
    name: p.name,
    address: p.address,
    landmark: p.landmark,
    offsetMinutes: p.offsetMinutes,
    isActive: p.isActive,
    latitude: p.latitude?.toNumber() ?? null,
    longitude: p.longitude?.toNumber() ?? null,
  });

  listCities(onlyActive = true) {
    return this.prisma.city.findMany({
      where: onlyActive ? { isActive: true } : {},
      orderBy: { name: 'asc' },
      select: { id: true, name: true, state: true, isActive: true },
    });
  }

  async createCity(dto: CreateCityDto) {
    const exists = await this.prisma.city.findUnique({ where: { name: dto.name.trim() } });
    if (exists) throw new ConflictException('City already exists.');
    return this.prisma.city.create({ data: { name: dto.name.trim(), state: dto.state.trim() } });
  }

  async listRoutes(onlyActive = true) {
    const routes = await this.prisma.route.findMany({
      where: onlyActive ? { isActive: true } : {},
      include: onlyActive
        ? routeInclude
        : {
            ...routeInclude,
            boardingPoints: { orderBy: { offsetMinutes: 'asc' } },
            droppingPoints: { orderBy: { offsetMinutes: 'desc' } },
          },
      orderBy: [{ sourceCity: { name: 'asc' } }],
    });
    return routes.map((r) => this.toDto(r as RouteWithRelations));
  }

  async getRoute(id: string, includeInactive = false) {
    const route = await this.prisma.route.findUnique({
      where: { id },
      include: includeInactive
        ? {
            ...routeInclude,
            boardingPoints: { orderBy: { offsetMinutes: 'asc' } },
            droppingPoints: { orderBy: { offsetMinutes: 'desc' } },
          }
        : routeInclude,
    });
    if (!route) throw new NotFoundException('Route not found');
    return this.toDto(route as RouteWithRelations);
  }

  async createRoute(dto: CreateRouteDto) {
    if (dto.sourceCityId === dto.destinationCityId) {
      throw new BadRequestException('Source and destination must be different cities.');
    }
    const cities = await this.prisma.city.count({ where: { id: { in: [dto.sourceCityId, dto.destinationCityId] } } });
    if (cities !== 2) throw new BadRequestException('Unknown source or destination city.');
    const exists = await this.prisma.route.findUnique({
      where: { sourceCityId_destinationCityId: { sourceCityId: dto.sourceCityId, destinationCityId: dto.destinationCityId } },
    });
    if (exists) throw new ConflictException('A route between these cities already exists.');
    const route = await this.prisma.route.create({ data: dto });
    return this.getRoute(route.id, true);
  }

  async updateRoute(id: string, dto: UpdateRouteDto) {
    await this.getRoute(id, true);
    await this.prisma.route.update({ where: { id }, data: dto });
    return this.getRoute(id, true);
  }

  async addPoint(routeId: string, kind: 'boarding' | 'dropping', dto: PointDto) {
    await this.getRoute(routeId, true);
    const data = { ...dto, routeId };
    if (kind === 'boarding') await this.prisma.boardingPoint.create({ data });
    else await this.prisma.droppingPoint.create({ data });
    return this.getRoute(routeId, true);
  }

  async updatePoint(kind: 'boarding' | 'dropping', id: string, dto: UpdatePointDto) {
    const delegate: any = kind === 'boarding' ? this.prisma.boardingPoint : this.prisma.droppingPoint;
    const point = await delegate.findUnique({ where: { id } });
    if (!point) throw new NotFoundException('Point not found');
    await delegate.update({ where: { id }, data: dto });
    return this.getRoute(point.routeId, true);
  }

  /** Points referenced by bookings are deactivated instead of deleted. */
  async removePoint(kind: 'boarding' | 'dropping', id: string) {
    const delegate: any = kind === 'boarding' ? this.prisma.boardingPoint : this.prisma.droppingPoint;
    const point = await delegate.findUnique({ where: { id } });
    if (!point) throw new NotFoundException('Point not found');
    const used = await this.prisma.booking.count({
      where: kind === 'boarding' ? { boardingPointId: id } : { droppingPointId: id },
    });
    if (used > 0) await delegate.update({ where: { id }, data: { isActive: false } });
    else await delegate.delete({ where: { id } });
    return this.getRoute(point.routeId, true);
  }
}
