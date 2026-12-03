import { create } from 'zustand';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: 'ADMIN' | 'USER';
}

interface AppState {
  theme: 'dark' | 'light';
  user: AuthUser | null;
  mode: 'DEMO' | 'LIVE';
  selectedSymbol: string;
  selectedTimeframe: string;
  wsConnected: boolean;
  toggleTheme: () => void;
  setUser: (user: AuthUser | null) => void;
  setMode: (mode: 'DEMO' | 'LIVE') => void;
  setSelectedSymbol: (symbol: string) => void;
  setSelectedTimeframe: (tf: string) => void;
  setWsConnected: (connected: boolean) => void;
}

export const useAppStore = create<AppState>((set) => ({
  theme: 'dark',
  user: null,
  mode: 'DEMO',
  selectedSymbol: 'RELIANCE-EQ',
  selectedTimeframe: 'M5',
  wsConnected: false,
  toggleTheme: () =>
    set((s) => {
      const next = s.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.classList.toggle('dark', next === 'dark');
      return { theme: next };
    }),
  setUser: (user) => set({ user }),
  setMode: (mode) => set({ mode }),
  setSelectedSymbol: (selectedSymbol) => set({ selectedSymbol }),
  setSelectedTimeframe: (selectedTimeframe) => set({ selectedTimeframe }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
}));
