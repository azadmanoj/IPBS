import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { getSession, type SessionUser } from '@/lib/session';

interface AuthState {
  user: SessionUser | null;
}

const authSlice = createSlice({
  name: 'auth',
  initialState: { user: getSession()?.user ?? null } as AuthState,
  reducers: {
    setUser(state, action: PayloadAction<SessionUser | null>) {
      state.user = action.payload;
    },
  },
});

export const { setUser } = authSlice.actions;
export default authSlice.reducer;
