import { ArrowRight, Armchair, BedDouble, Snowflake, Star, Wifi, Zap } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge, Card } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { busTypeLabel, dayDiff, formatDuration, formatINR, formatTime } from '@/lib/format';
import type { TripSummary } from '@/lib/types';

export function TripCard({ trip, search }: { trip: TripSummary; search: string }) {
  const nextDay = dayDiff(trip.departureTime, trip.arrivalTime);
  const soldOut = trip.availableSeats === 0;
  const low = !soldOut && trip.availableSeats <= 6;
  const Icon = trip.bus.busType === 'SEATER' ? Armchair : BedDouble;

  return (
    <Card className="overflow-hidden transition-shadow hover:shadow-lg">
      <div className="grid gap-5 p-5 md:grid-cols-[1.3fr_2fr_auto] md:items-center">
        <div>
          <h3 className="text-lg font-bold">{trip.bus.name}</h3>
          <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
            <Icon className="h-4 w-4" /> {busTypeLabel(trip.bus.busType, trip.bus.isAc)}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {trip.bus.isAc && <Badge tone="brand"><Snowflake className="h-3 w-3" /> AC</Badge>}
            {trip.bus.amenities.some((a) => /charg/i.test(a)) && <Badge><Zap className="h-3 w-3" /> Charging</Badge>}
            {trip.bus.amenities.some((a) => /track/i.test(a)) && <Badge><Wifi className="h-3 w-3" /> Live tracking</Badge>}
            <Badge tone="warning"><Star className="h-3 w-3" /> IPBS Assured</Badge>
          </div>
        </div>

        <div className="flex items-center gap-3 sm:gap-6">
          <div>
            <p className="text-2xl font-extrabold text-brand">{formatTime(trip.departureTime)}</p>
            <p className="text-sm text-muted">{trip.route.source}</p>
          </div>
          <div className="flex min-w-0 flex-1 flex-col items-center text-xs text-muted">
            <span>{formatDuration(trip.durationMinutes)}</span>
            <div className="relative my-1 h-px w-full bg-line">
              <ArrowRight className="absolute -right-1 -top-2 h-4 w-4 text-accent" />
            </div>
            <span>{trip.route.distanceKm} km</span>
          </div>
          <div className="text-right">
            <p className="text-2xl font-extrabold text-brand">
              {formatTime(trip.arrivalTime)}
              {nextDay > 0 && <sup className="ml-1 text-xs font-semibold text-accent">+{nextDay}d</sup>}
            </p>
            <p className="text-sm text-muted">{trip.route.destination}</p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 md:flex-col md:items-end">
          <div className="md:text-right">
            <p className="text-xs text-muted">Starting from</p>
            <p className="text-2xl font-extrabold">{formatINR(trip.fromPrice)}</p>
            <p className={`text-sm font-semibold ${soldOut ? 'text-danger' : low ? 'text-amber-700' : 'text-success'}`}>
              {soldOut ? 'Sold out' : `${trip.availableSeats} seats left`}
            </p>
          </div>
          {soldOut ? (
            <Button disabled>Sold out</Button>
          ) : (
            <Button asChild variant="accent">
              <Link to={`/bus/${trip.id}/seats${search}`}>View Seats</Link>
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
