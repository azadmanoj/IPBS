import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector, type TypedUseSelectorHook } from 'react-redux';
import { onSessionChange } from '@/lib/session';
import auth, { setUser } from './auth-slice';
import booking, { clearDraft, persistDraft } from './booking-slice';
import ui from './ui-slice';

export const store = configureStore({ reducer: { ui, auth, booking } });

// Keep the in-progress booking across refreshes (per-tab) and reset it on logout.
store.subscribe(() => persistDraft(store.getState().booking));
onSessionChange((session) => {
  store.dispatch(setUser(session?.user ?? null));
  if (!session) store.dispatch(clearDraft());
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
export const useAppDispatch: () => AppDispatch = useDispatch;
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;
