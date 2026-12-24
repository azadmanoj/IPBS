import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { SeatType } from '@/lib/types';

export interface DraftSeat {
  id: string;
  seatNumber: string;
  seatType: SeatType;
  deck: 'LOWER' | 'UPPER';
  price: number;
}

export interface PassengerForm {
  name: string;
  age: string;
  gender: 'MALE' | 'FEMALE' | 'OTHER' | '';
  mobile: string;
  email: string;
}

export interface BookingDraft {
  tripId: string | null;
  seats: DraftSeat[];
  lockExpiresAt: string | null;
  boardingPointId: string;
  droppingPointId: string;
  contact: { name: string; phone: string; email: string };
  passengers: Record<string, PassengerForm>;
  couponCode: string;
  bookingId: string | null;
}

const KEY = 'ipbs.bookingDraft';

export const emptyDraft: BookingDraft = {
  tripId: null,
  seats: [],
  lockExpiresAt: null,
  boardingPointId: '',
  droppingPointId: '',
  contact: { name: '', phone: '', email: '' },
  passengers: {},
  couponCode: '',
  bookingId: null,
};

function load(): BookingDraft {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? { ...emptyDraft, ...JSON.parse(raw) } : emptyDraft;
  } catch {
    return emptyDraft;
  }
}

export const persistDraft = (draft: BookingDraft) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    /* storage unavailable */
  }
};

const slice = createSlice({
  name: 'booking',
  initialState: load(),
  reducers: {
    /** Seats chosen on the seat page. Changing the trip or the seats discards any earlier booking attempt. */
    setSelection(state, action: PayloadAction<{ tripId: string; seats: DraftSeat[]; lockExpiresAt: string | null }>) {
      const sameTrip = state.tripId === action.payload.tripId;
      const sameSeats =
        sameTrip && state.seats.length === action.payload.seats.length && state.seats.every((s) => action.payload.seats.some((n) => n.id === s.id));
      if (!sameSeats) {
        state.bookingId = null;
        state.passengers = {};
        state.couponCode = sameTrip ? state.couponCode : '';
      }
      if (!sameTrip) {
        state.boardingPointId = '';
        state.droppingPointId = '';
      }
      state.tripId = action.payload.tripId;
      state.seats = action.payload.seats;
      state.lockExpiresAt = action.payload.lockExpiresAt;
    },
    setLockExpiry(state, action: PayloadAction<string | null>) {
      state.lockExpiresAt = action.payload;
    },
    saveForm(
      state,
      action: PayloadAction<Pick<BookingDraft, 'boardingPointId' | 'droppingPointId' | 'contact' | 'passengers' | 'couponCode'>>,
    ) {
      Object.assign(state, action.payload);
    },
    setCoupon(state, action: PayloadAction<string>) {
      state.couponCode = action.payload;
    },
    setBookingId(state, action: PayloadAction<string | null>) {
      state.bookingId = action.payload;
    },
    clearDraft() {
      return emptyDraft;
    },
  },
});

export const { setSelection, setLockExpiry, saveForm, setCoupon, setBookingId, clearDraft } = slice.actions;
export default slice.reducer;
