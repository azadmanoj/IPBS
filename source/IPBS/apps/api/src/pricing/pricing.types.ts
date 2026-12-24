export interface PricingSeatInput {
  seatId: string;
  seatNumber: string;
  seatType: 'SEATER' | 'SLEEPER_SINGLE' | 'SLEEPER_DOUBLE';
  deck: 'LOWER' | 'UPPER';
  category: string | null;
  /** Price snapshotted on the TripSeat (from the trip's base fares). */
  basePrice: number;
}

export interface PricingTripInput {
  id: string;
  ownerId: string;
  busId: string;
  routeId: string;
  departureTime: Date;
  busType: 'SEATER' | 'SLEEPER' | 'SEATER_SLEEPER';
  isAc: boolean;
}

export interface PricingContext {
  trip: PricingTripInput;
  seats: PricingSeatInput[];
  boardingPointId?: string | null;
  droppingPointId?: string | null;
  /** Evaluation instant (booking time). */
  at: Date;
  /** 0-100 share of sellable seats already booked/locked on the trip (demand signal). */
  occupancyPercent: number;
  /** Business timezone (from configuration) used for weekday/holiday/hour conditions. */
  timezone: string;
}

export interface AppliedAdjustment {
  ruleId: string;
  ruleName: string;
  actionType: string;
  /** Signed change applied to this seat's price. */
  amount: number;
}

export interface PricedSeat {
  seatId: string;
  seatNumber: string;
  basePrice: number;
  finalPrice: number;
  adjustments: AppliedAdjustment[];
}

export interface PricingEngineResult {
  seats: PricedSeat[];
  rulesApplied: Array<{ ruleId: string; ruleName: string; priority: number; matchedSeatIds: string[] }>;
}
