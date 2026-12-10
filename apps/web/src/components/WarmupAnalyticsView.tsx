'use client';

import React, { useEffect, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Flame, ShieldCheck, AlertTriangle, MailCheck } from 'lucide-react';
import {
  fetchMailboxWarmupAnalytics,
  type MailboxItem,
  type WarmupAnalyticsResponse,
} from '@/lib/api';

export function WarmupAnalyticsView({ mailboxes }: { mailboxes: MailboxItem[] }) {
  const [selectedMailboxId, setSelectedMailboxId] = useState<string>('');
  const [analytics, setAnalytics] = useState<WarmupAnalyticsResponse | null>(null);

  useEffect(() => {
    if (!selectedMailboxId && mailboxes.length > 0) {
      setSelectedMailboxId(mailboxes[0].id);
    }
  }, [mailboxes, selectedMailboxId]);

  useEffect(() => {
    if (!selectedMailboxId) {
      setAnalytics(null);
      return;
    }
    fetchMailboxWarmupAnalytics(selectedMailboxId)
      .then(setAnalytics)
      .catch(() => setAnalytics(null));
  }, [selectedMailboxId]);

  const activeCount = mailboxes.filter(
    (m) => m.status === 'ACTIVE' || m.status === 'WARMING',
  ).length;
  const avgDns =
    mailboxes.length > 0
      ? Math.round(
          mailboxes.reduce((acc, m) => acc + m.dnsHealthScore, 0) / mailboxes.length,
        )
      : 0;
  const pausedCount = mailboxes.filter((m) => m.status === 'PAUSED').length;
  const inboxPlacement = analytics
    ? `${analytics.windows.last7Days.inboxRatePct}%`
    : '—';

  const chartData = analytics
    ? [
        {
          window: '7 Days',
          inbox: analytics.windows.last7Days.inboxCount,
          spam: analytics.windows.last7Days.spamCount,
        },
        {
          window: '14 Days',
          inbox: analytics.windows.last14Days.inboxCount,
          spam: analytics.windows.last14Days.spamCount,
        },
        {
          window: '30 Days',
          inbox: analytics.windows.last30Days.inboxCount,
          spam: analytics.windows.last30Days.spamCount,
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Active Sender Pool"
          value={String(activeCount)}
          sub="Rotating mailboxes"
          icon={<MailCheck className="h-5 w-5 text-emerald-400" />}
        />
        <StatCard
          label="Avg DNS Readiness"
          value={mailboxes.length > 0 ? `${avgDns}/100` : '—'}
          sub="MX / SPF / DKIM / DMARC"
          icon={<ShieldCheck className="h-5 w-5 text-sky-400" />}
        />
        <StatCard
          label="7-Day Inbox Placement"
          value={inboxPlacement}
          sub="Auto-rescue enabled"
          icon={<Flame className="h-5 w-5 text-amber-400" />}
        />
        <StatCard
          label="Auto-Paused Guardrails"
          value={String(pausedCount)}
          sub=">15% spam or >3% bounce"
          icon={<AlertTriangle className="h-5 w-5 text-rose-400" />}
        />
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-zinc-100">
              Warmup Inbox vs. Spam Placement (7 / 14 / 30 Days)
            </h3>
            <p className="text-xs text-zinc-400">
              Live telemetry from X-Warmup-ID IMAP polling &amp; automated spam rescue
            </p>
          </div>
          {mailboxes.length > 0 && (
            <select
              value={selectedMailboxId}
              onChange={(e) => setSelectedMailboxId(e.target.value)}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100"
            >
              {mailboxes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.email}
                </option>
              ))}
            </select>
          )}
        </div>

        {chartData.length === 0 ? (
          <div className="flex h-64 items-center justify-center rounded-lg border border-dashed border-zinc-800 text-sm text-zinc-500">
            Connect a mailbox and enable warmup to view live 7/14/30-day placement metrics.
          </div>
        ) : (
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                <XAxis dataKey="window" stroke="#a1a1aa" fontSize={12} />
                <YAxis stroke="#a1a1aa" fontSize={12} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#18181b',
                    borderColor: '#3f3f46',
                    borderRadius: '0.5rem',
                  }}
                />
                <Bar dataKey="inbox" name="Primary Inbox" fill="#10b981" radius={[4, 4, 0, 0]} />
                <Bar dataKey="spam" name="Rescued from Spam" fill="#f43f5e" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: string;
  sub: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
          {label}
        </span>
        {icon}
      </div>
      <div className="mt-2 text-2xl font-bold text-zinc-100">{value}</div>
      <div className="mt-1 text-xs text-zinc-500">{sub}</div>
    </div>
  );
}
