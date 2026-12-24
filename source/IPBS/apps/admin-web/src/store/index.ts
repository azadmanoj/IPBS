import { configureStore } from '@reduxjs/toolkit';
import { useDispatch, useSelector, type TypedUseSelectorHook } from 'react-redux';
import { onSessionChange } from '@/lib/session';
import auth, { setUser } from './auth-slice';
import ui from './ui-slice';

export const store = configureStore({ reducer: { ui, auth } });

onSessionChange((session) => store.dispatch(setUser(session?.user ?? null)));

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
export const useAppDispatch: () => AppDispatch = useDispatch;
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;
