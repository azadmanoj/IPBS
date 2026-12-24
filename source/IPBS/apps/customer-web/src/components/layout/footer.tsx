import { Mail, MapPin, Phone } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Logo } from '@/components/brand/logo';
import { usePublicConfig } from '@/lib/runtime-config';

export function Footer() {
  const cfg = usePublicConfig();
  return (
    <footer className="mt-20 bg-brand-700 text-white/80">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-4 lg:px-8">
        <div className="md:col-span-1">
          <Logo light />
          <p className="mt-4 text-sm text-white/70">Indore to Pune, Comfortably Connected. Premium overnight and day coaches on India's busiest Madhya Pradesh–Maharashtra corridor.</p>
        </div>
        <div>
          <h3 className="mb-3 text-sm font-bold uppercase tracking-wider !text-white">Travel</h3>
          <ul className="space-y-2 text-sm">
            <li><Link className="hover:text-accent" to="/">Book a bus</Link></li>
            <li><Link className="hover:text-accent" to="/my-bookings">My bookings</Link></li>
            <li><Link className="hover:text-accent" to="/contact">Help & support</Link></li>
          </ul>
        </div>
        <div>
          <h3 className="mb-3 text-sm font-bold uppercase tracking-wider !text-white">Policies</h3>
          <ul className="space-y-2 text-sm">
            <li><Link className="hover:text-accent" to="/policies/cancellation">Cancellation & refunds</Link></li>
            <li><Link className="hover:text-accent" to="/policies/terms">Terms of service</Link></li>
            <li><Link className="hover:text-accent" to="/policies/privacy">Privacy policy</Link></li>
          </ul>
        </div>
        <div>
          <h3 className="mb-3 text-sm font-bold uppercase tracking-wider !text-white">Contact</h3>
          <ul className="space-y-3 text-sm">
            <li className="flex gap-2"><Phone className="mt-0.5 h-4 w-4 shrink-0 text-accent" /> {cfg?.['business.support_phone'] ?? '—'}</li>
            <li className="flex gap-2"><Mail className="mt-0.5 h-4 w-4 shrink-0 text-accent" /> {cfg?.['business.support_email'] ?? '—'}</li>
            <li className="flex gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" /> Vijay Nagar, Indore, Madhya Pradesh</li>
          </ul>
        </div>
      </div>
      <div className="border-t border-white/10 py-5 text-center text-xs text-white/60">
        © {new Date().getFullYear()} IPBS – Indore Pune Bus Service. Demo build: contact details, reviews and payments are for local testing only.
      </div>
    </footer>
  );
}
