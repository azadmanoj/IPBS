import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AgreementScope } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { agreementVersionInclude, versionView } from './agreement-view';

export interface ResolveInput {
  ownerId?: string | null;
  tripId?: string | null;
  busId?: string | null;
  routeId?: string | null;
  /** Instant to resolve for (e.g. the booking's confirmation time). */
  at?: Date;
}

export interface ResolvedAgreement {
  agreementId: string;
  agreementName: string;
  ownerId: string;
  versionId: string;
  version: number;
  /** The scope level that matched (the most specific level that has an agreement in force). */
  matchedScope: AgreementScope;
  scope: { type: AgreementScope; routeId: string | null; busId: string | null; tripId: string | null };
  at: Date;
  currency: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  settlementTerms: unknown;
  components: ReturnType<typeof versionView>['components'];
}

/** More specific scopes win. The order mirrors the configuration precedence (Trip > Bus > Route > Owner). */
export const SCOPE_SPECIFICITY: Record<AgreementScope, number> = { TRIP: 4, BUS: 3, ROUTE: 2, OWNER: 1 };

/**
 * The single place that answers "which commercial agreement applies to this owner / route / bus / trip at this time?".
 * It never falls back to a default: no agreement → NO_ACTIVE_AGREEMENT, several equally specific agreements →
 * AGREEMENT_AMBIGUOUS. Phase 1B's commission calculator and any financial finalisation must go through this service.
 */
@Injectable()
export class AgreementResolutionService {
  constructor(private readonly prisma: PrismaService) {}

  private async context(input: ResolveInput) {
    let { ownerId, busId, routeId } = input;
    const tripId = input.tripId ?? null;
    if (tripId) {
      const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { ownerId: true, busId: true, routeId: true } });
      if (!trip) throw new NotFoundException('Trip not found');
      if (ownerId && ownerId !== trip.ownerId) throw new BadRequestException({ code: 'CONTEXT_MISMATCH', message: 'The trip does not belong to the given owner.' });
      if (busId && busId !== trip.busId) throw new BadRequestException({ code: 'CONTEXT_MISMATCH', message: 'The trip does not use the given bus.' });
      if (routeId && routeId !== trip.routeId) throw new BadRequestException({ code: 'CONTEXT_MISMATCH', message: 'The trip does not run on the given route.' });
      ownerId = trip.ownerId;
      busId = trip.busId;
      routeId = trip.routeId;
    } else if (busId) {
      const bus = await this.prisma.bus.findUnique({ where: { id: busId }, select: { ownerId: true } });
      if (!bus) throw new NotFoundException('Bus not found');
      if (ownerId && ownerId !== bus.ownerId) throw new BadRequestException({ code: 'CONTEXT_MISMATCH', message: 'The bus does not belong to the given owner.' });
      ownerId = bus.ownerId;
    }
    if (!ownerId) throw new BadRequestException({ code: 'OWNER_REQUIRED', message: 'Provide ownerId, busId or tripId to resolve an agreement.' });
    return { ownerId, tripId, busId: busId ?? null, routeId: routeId ?? null };
  }

  /** Returns the applicable agreement, or `null` when there is none (use `resolveOrThrow` where one is mandatory). */
  async resolve(input: ResolveInput): Promise<ResolvedAgreement | null> {
    const ctx = await this.context(input);
    const at = input.at ?? new Date();
    const scopes: Array<Record<string, unknown>> = [{ scopeType: 'OWNER' }];
    if (ctx.routeId) scopes.push({ scopeType: 'ROUTE', routeId: ctx.routeId });
    if (ctx.busId) scopes.push({ scopeType: 'BUS', busId: ctx.busId });
    if (ctx.tripId) scopes.push({ scopeType: 'TRIP', tripId: ctx.tripId });

    const candidates = await this.prisma.agreementVersion.findMany({
      where: {
        status: 'ACTIVE',
        effectiveFrom: { lte: at },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
        agreement: { ownerId: ctx.ownerId, OR: scopes },
      },
      include: agreementVersionInclude,
    });
    if (!candidates.length) return null;

    const best = Math.max(...candidates.map((c) => SCOPE_SPECIFICITY[c.agreement.scopeType]));
    const top = candidates.filter((c) => SCOPE_SPECIFICITY[c.agreement.scopeType] === best);
    if (top.length > 1) {
      throw new UnprocessableEntityException({
        code: 'AGREEMENT_AMBIGUOUS',
        message: `${top.length} agreements apply equally specifically (${top[0].agreement.scopeType} level) at this time. Resolve the overlap before any financial finalisation.`,
        details: { scope: top[0].agreement.scopeType, candidates: top.map((c) => ({ agreementId: c.agreementId, versionId: c.id, name: c.agreement.title, version: c.version })) },
      });
    }
    const hit = top[0];
    const v = versionView(hit);
    return {
      agreementId: hit.agreementId,
      agreementName: hit.agreement.title,
      ownerId: hit.agreement.ownerId,
      versionId: hit.id,
      version: hit.version,
      matchedScope: hit.agreement.scopeType,
      scope: { type: hit.agreement.scopeType, routeId: hit.agreement.routeId, busId: hit.agreement.busId, tripId: hit.agreement.tripId },
      at,
      currency: hit.currency,
      effectiveFrom: hit.effectiveFrom,
      effectiveTo: hit.effectiveTo,
      settlementTerms: hit.settlementTerms,
      components: v.components,
    };
  }

  async resolveOrThrow(input: ResolveInput): Promise<ResolvedAgreement> {
    const found = await this.resolve(input);
    if (found) return found;
    const ctx = await this.context(input);
    throw new ConflictException({
      code: 'NO_ACTIVE_AGREEMENT',
      message: 'No approved commercial agreement is in force for this owner, scope and date. Financial finalisation is blocked until one is approved.',
      details: { ownerId: ctx.ownerId, routeId: ctx.routeId, busId: ctx.busId, tripId: ctx.tripId, at: (input.at ?? new Date()).toISOString() },
    });
  }
}
