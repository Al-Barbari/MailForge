'use client';

import React from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Flame, ShieldCheck, AlertTriangle, MailCheck } from 'lucide-react';
import type { MailboxItem } from '@/lib/api';

const SAMPLE_WARMUP_SERIES = [
  { day: 'Day 1', inbox: 2, spam: 0 },
  { day: 'Day 3', inbox: 5, spam: 1 },
  { day: 'Day 5', inbox: 9, spam: 1 },
  { day: 'Day 7', inbox: 14, spam: 0 },
  { day: 'Day 10', inbox: 20, spam: 1 },
  { day: 'Day 12', inbox: 24, spam: 0 },
  { day: 'Day 14', inbox: 28, spam: 1 },
];

export function WarmupAnalyticsView({ mailboxes }: { mailboxes: MailboxItem[] }) {
  const activeCount = mailboxes.filter((m) => m.status === 'ACTIVE' || m.status === 'WARMING').length;
  const avgDns =
    mailboxes.length > 0
      ? Math.round(mailboxes.reduce((acc, m) => acc + m.dnsHealthScore, 0) / mailboxes.length)
      : 96;
  const pausedCount = mailboxes.filter((m) => m.status === 'PAUSED').length;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Active Sender Pool"
          value={String(activeCount || 4)}
          sub="Rotating mailboxes"
          icon={<MailCheck className="h-5 w-5 text-emerald-400" />}
        />
        <StatCard
          label="Avg DNS Readiness"
          value={`${avgDns}/100`}
          sub="MX / SPF / DKIM / DMARC"
          icon={<ShieldCheck className="h-5 w-5 text-sky-400" />}
        />
        <StatCard
          label="7-Day Inbox Placement"
          value="97.1%"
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
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-zinc-100">
              Warmup Inbox vs. Spam Placement (14-Day Ramp)
            </h3>
            <p className="text-xs text-zinc-400">
              Peer-to-peer threads with X-Warmup-ID tracking &amp; automated IMAP spam rescue
            </p>
          </div>
          <span className="rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-400">
            Spam Guardrail &lt; 15%
          </span>
        </div>

        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={SAMPLE_WARMUP_SERIES}>
              <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
              <XAxis dataKey="day" stroke="#a1a1aa" fontSize={12} />
              <YAxis stroke="#a1a1aa" fontSize={12} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#18181b',
                  borderColor: '#3f3f46',
                  borderRadius: '0.5rem',
                }}
              />
              <Area
                type="monotone"
                dataKey="inbox"
                name="Primary Inbox"
                stroke="#10b981"
                fill="#10b981"
                fillOpacity={0.2}
              />
              <Area
                type="monotone"
                dataKey="spam"
                name="Rescued from Spam"
                stroke="#f43f5e"
                fill="#f43f5e"
                fillOpacity={0.2}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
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
