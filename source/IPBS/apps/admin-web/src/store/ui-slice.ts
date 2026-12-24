import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

const KEY = 'ipbs.admin.sidebarCollapsed';

interface UiState {
  sidebarOpen: boolean;
  /** Desktop only: icons-only sidebar. Remembered between visits. */
  sidebarCollapsed: boolean;
}

const readCollapsed = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

const initialState: UiState = { sidebarOpen: false, sidebarCollapsed: readCollapsed() };

const uiSlice = createSlice({
  name: 'ui',
  initialState,
  reducers: {
    setSidebarOpen(state, action: PayloadAction<boolean>) {
      state.sidebarOpen = action.payload;
    },
    toggleSidebarCollapsed(state) {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      try {
        localStorage.setItem(KEY, state.sidebarCollapsed ? '1' : '0');
      } catch {
        /* storage unavailable – the preference just is not remembered */
      }
    },
  },
});

export const { setSidebarOpen, toggleSidebarCollapsed } = uiSlice.actions;
export default uiSlice.reducer;
