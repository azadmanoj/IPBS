import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { getSession, type SessionUser } from '@/lib/session';

const slice = createSlice({
  name: 'auth',
  initialState: { user: getSession()?.user ?? null } as { user: SessionUser | null },
  reducers: {
    setUser(state, action: PayloadAction<SessionUser | null>) {
      state.user = action.payload;
    },
  },
});

export const { setUser } = slice.actions;
export default slice.reducer;
