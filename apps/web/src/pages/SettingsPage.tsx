import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, ShieldCheck } from 'lucide-react';
import { Card } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';

export function SettingsPage() {
  const qc = useQueryClient();
  const [apiKey, setApiKey] = useState('');
  const [clientCode, setClientCode] = useState('');
  const [mpin, setMpin] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailAddress, setEmailAddress] = useState('');
  const [telegramEnabled, setTelegramEnabled] = useState(false);
  const [telegramChatId, setTelegramChatId] = useState('');
  const [minScore, setMinScore] = useState(70);
  const [cooldownMinutes, setCooldownMinutes] = useState(15);

  const brokersQuery = useQuery({
    queryKey: ['brokers-settings'],
    queryFn: () =>
      apiFetch<{
        brokers: Array<{ id: string; provider: string; label: string; connected: boolean; readOnly: boolean }>;
        registry: Array<{ provider: string; phase: number; status: string; notes: string }>;
      }>('/brokers'),
  });

  const notifQuery = useQuery({
    queryKey: ['notif-settings'],
    queryFn: () =>
      apiFetch<{
        settings: {
          inAppEnabled: boolean;
          emailEnabled: boolean;
          emailAddress: string | null;
          telegramEnabled: boolean;
          telegramChatId: string | null;
          fcmEnabled: boolean;
          minScore: number;
          cooldownMinutes: number;
        };
        channelAvailability: {
          IN_APP: boolean;
          EMAIL: boolean;
          TELEGRAM: boolean;
          FCM: boolean;
        };
      }>('/notifications'),
  });

  useEffect(() => {
    const s = notifQuery.data?.settings;
    if (!s) return;
    setEmailEnabled(s.emailEnabled);
    setEmailAddress(s.emailAddress ?? '');
    setTelegramEnabled(s.telegramEnabled);
    setTelegramChatId(s.telegramChatId ?? '');
    setMinScore(s.minScore);
    setCooldownMinutes(s.cooldownMinutes);
  }, [notifQuery.data]);

  const connectBroker = useMutation({
    mutationFn: () =>
      apiFetch('/brokers/connect', {
        method: 'POST',
        body: JSON.stringify({
          provider: 'ANGEL_ONE',
          label: 'Angel One SmartAPI (Read-Only)',
          apiKey,
          clientCode,
          mpin,
          totpSecret,
        }),
      }),
    onSuccess: () => {
      setStatusMsg({ kind: 'ok', text: 'Angel One connected in read-only market data mode.' });
      setApiKey('');
      setMpin('');
      setTotpSecret('');
      void qc.invalidateQueries({ queryKey: ['brokers-settings'] });
    },
    onError: (err) => setStatusMsg({ kind: 'err', text: (err as Error).message }),
  });

  const saveNotifSettings = useMutation({
    mutationFn: () =>
      apiFetch('/notifications/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          emailEnabled,
          emailAddress: emailAddress || null,
          telegramEnabled,
          telegramChatId: telegramChatId || null,
          minScore,
          cooldownMinutes,
        }),
      }),
    onSuccess: () => {
      setStatusMsg({ kind: 'ok', text: 'Notification preferences saved to database.' });
      void qc.invalidateQueries({ queryKey: ['notif-settings'] });
    },
    onError: (err) => setStatusMsg({ kind: 'err', text: (err as Error).message }),
  });

  const testNotif = useMutation({
    mutationFn: (channel: 'IN_APP' | 'EMAIL' | 'TELEGRAM' | 'FCM') =>
      apiFetch<{ result: { status: string; error?: string } }>('/notifications/test', {
        method: 'POST',
        body: JSON.stringify({ channel }),
      }),
    onSuccess: (_data, channel) => {
      setStatusMsg({ kind: 'ok', text: `${channel} test notification verified and delivered.` });
      void qc.invalidateQueries({ queryKey: ['notif-settings'] });
    },
    onError: (err, channel) => {
      setStatusMsg({ kind: 'err', text: `${channel} delivery failed: ${(err as Error).message}` });
      void qc.invalidateQueries({ queryKey: ['notif-settings'] });
    },
  });

  const onSubmitBroker = (e: FormEvent) => {
    e.preventDefault();
    connectBroker.mutate();
  };

  const avail = notifQuery.data?.channelAvailability;

  return (
    <div className="space-y-4">
      {statusMsg && (
        <div
          className={`rounded-lg border px-4 py-2 text-xs ${
            statusMsg.kind === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Angel One SmartAPI (Read-Only Market Data)">
          <form onSubmit={onSubmitBroker} className="space-y-3 text-xs">
            <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 p-2.5 text-emerald-300">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              Credentials are AES-256-GCM encrypted server-side. Order placement is permanently disabled.
            </div>
            <input required value={clientCode} onChange={(e) => setClientCode(e.target.value)} placeholder="Client Code" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950" />
            <input required value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="SmartAPI Key" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950" />
            <input required type="password" value={mpin} onChange={(e) => setMpin(e.target.value)} placeholder="MPIN" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950" />
            <input required type="password" value={totpSecret} onChange={(e) => setTotpSecret(e.target.value)} placeholder="TOTP Base32 Secret" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-950" />
            <button type="submit" disabled={connectBroker.isPending} className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500">
              {connectBroker.isPending ? 'Connecting...' : 'Connect Angel One (Read-Only)'}
            </button>
          </form>
        </Card>

        <Card title="Notifications & Delivery Verification">
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={emailEnabled} onChange={(e) => setEmailEnabled(e.target.checked)} />
                Email ({avail?.EMAIL ? 'SMTP Configured' : 'SMTP Unconfigured'})
              </label>
              <input
                type="email"
                value={emailAddress}
                onChange={(e) => setEmailAddress(e.target.value)}
                placeholder="Recipient email"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 dark:border-slate-700 dark:bg-slate-950"
              />
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={telegramEnabled} onChange={(e) => setTelegramEnabled(e.target.checked)} />
                Telegram ({avail?.TELEGRAM ? 'Bot Configured' : 'Token Missing'})
              </label>
              <input
                type="text"
                value={telegramChatId}
                onChange={(e) => setTelegramChatId(e.target.value)}
                placeholder="Telegram Chat ID"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 dark:border-slate-700 dark:bg-slate-950"
              />
              <label className="flex items-center justify-between gap-2">
                <span>Min Score</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={minScore}
                  onChange={(e) => setMinScore(Number(e.target.value) || 0)}
                  className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                <span>Cooldown (m)</span>
                <input
                  type="number"
                  min={0}
                  max={1440}
                  value={cooldownMinutes}
                  onChange={(e) => setCooldownMinutes(Number(e.target.value) || 0)}
                  className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => saveNotifSettings.mutate()}
                className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500"
              >
                Save Preferences
              </button>
              <button
                type="button"
                onClick={() => testNotif.mutate('IN_APP')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <Bell className="h-3.5 w-3.5" />
                Test In-App
              </button>
              <button
                type="button"
                onClick={() => testNotif.mutate('EMAIL')}
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                Test Email
              </button>
              <button
                type="button"
                onClick={() => testNotif.mutate('TELEGRAM')}
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                Test Telegram
              </button>
            </div>
          </div>
        </Card>
      </div>

      <Card title="Supported Platform Integration Registry">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                <th className="py-2 pr-3">Platform</th>
                <th className="py-2 pr-3">Phase</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {(brokersQuery.data?.registry ?? []).map((item) => (
                <tr key={item.provider}>
                  <td className="py-2 pr-3 font-semibold">{item.provider}</td>
                  <td className="py-2 pr-3">Phase {item.phase}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] ${
                        item.status === 'IMPLEMENTED_READ_ONLY'
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-slate-500/15 text-slate-400'
                      }`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td className="py-2 text-slate-400">{item.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
