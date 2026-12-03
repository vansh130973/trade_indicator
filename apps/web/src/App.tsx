import { lazy, Suspense, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { io } from 'socket.io-client';
import { Shell } from './components/Shell';
import { SkeletonCard } from './components/SignalBadge';
import { apiFetch } from './lib/api';
import { LoginPage } from './pages/LoginPage';
import { useAppStore, type AuthUser } from './store/useAppStore';

const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const ChartPage = lazy(() => import('./pages/ChartPage').then((m) => ({ default: m.ChartPage })));
const ScannerPage = lazy(() => import('./pages/ScannerPage').then((m) => ({ default: m.ScannerPage })));
const SignalDetailsPage = lazy(() => import('./pages/SignalDetailsPage').then((m) => ({ default: m.SignalDetailsPage })));
const OptionsPage = lazy(() => import('./pages/OptionsPage').then((m) => ({ default: m.OptionsPage })));
const BacktestingPage = lazy(() => import('./pages/BacktestingPage').then((m) => ({ default: m.BacktestingPage })));
const PaperTradingPage = lazy(() => import('./pages/PaperTradingPage').then((m) => ({ default: m.PaperTradingPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

export function App() {
  const qc = useQueryClient();
  const { user, setUser, setMode, setWsConnected } = useAppStore();

  useEffect(() => {
    apiFetch<{ user: AuthUser; mode: 'DEMO' | 'LIVE' }>('/auth/me')
      .then((res) => {
        setUser(res.user);
        setMode(res.mode);
      })
      .catch(() => {
        setUser(null);
      });
  }, [setUser, setMode]);

  useEffect(() => {
    if (!user) return;
    const socket = io({ withCredentials: true });
    socket.on('connect', () => setWsConnected(true));
    socket.on('disconnect', () => setWsConnected(false));
    socket.on('scanner:update', () => {
      void qc.invalidateQueries({ queryKey: ['scanner-list'] });
      void qc.invalidateQueries({ queryKey: ['scanner-overview'] });
    });
    socket.on('signal:new', () => {
      void qc.invalidateQueries({ queryKey: ['signals-history'] });
    });
    socket.on('signal:exit', () => {
      void qc.invalidateQueries({ queryKey: ['signals-history'] });
    });
    socket.on('paper:position-update', () => {
      void qc.invalidateQueries({ queryKey: ['paper-account'] });
      void qc.invalidateQueries({ queryKey: ['paper-positions'] });
      void qc.invalidateQueries({ queryKey: ['paper-trades'] });
    });
    socket.on('notification:new', () => {
      void qc.invalidateQueries({ queryKey: ['notifications-overview'] });
      void qc.invalidateQueries({ queryKey: ['notif-settings'] });
    });
    socket.on('broker:connected', () => {
      void qc.invalidateQueries({ queryKey: ['broker-status-overview'] });
      void qc.invalidateQueries({ queryKey: ['brokers-settings'] });
    });
    socket.on('broker:disconnected', () => {
      void qc.invalidateQueries({ queryKey: ['broker-status-overview'] });
      void qc.invalidateQueries({ queryKey: ['brokers-settings'] });
    });
    return () => {
      socket.disconnect();
    };
  }, [user, setWsConnected, qc]);

  if (!user) {
    return <LoginPage />;
  }

  return (
    <BrowserRouter>
      <Suspense fallback={<SkeletonCard rows={6} />}>
        <Routes>
          <Route element={<Shell />}>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/chart" element={<ChartPage />} />
            <Route path="/scanner" element={<ScannerPage />} />
            <Route path="/signals" element={<SignalDetailsPage />} />
            <Route path="/options" element={<OptionsPage />} />
            <Route path="/backtesting" element={<BacktestingPage />} />
            <Route path="/paper" element={<PaperTradingPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
