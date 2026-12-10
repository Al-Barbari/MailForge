'use client';

import React, { useEffect, useState } from 'react';
import { Flame, ShieldCheck, Send, Inbox } from 'lucide-react';
import {
  fetchMailboxes,
  fetchUniboxThreads,
  type MailboxItem,
} from '@/lib/api';
import { WarmupAnalyticsView } from '@/components/WarmupAnalyticsView';
import { MailboxesDnsView } from '@/components/MailboxesDnsView';
import { CampaignBuilderView } from '@/components/CampaignBuilderView';
import { UniboxView } from '@/components/UniboxView';

type TabKey = 'warmup' | 'mailboxes' | 'campaigns' | 'unibox';

export default function DashboardPage() {
  const [activeTab, setActiveTab] = useState<TabKey>('warmup');
  const [mailboxes, setMailboxes] = useState<MailboxItem[]>([]);
  const [threads, setThreads] = useState([]);

  useEffect(() => {
    fetchMailboxes().then(setMailboxes).catch(() => {});
    fetchUniboxThreads().then(setThreads).catch(() => {});
  }, []);

  const navItems: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'warmup', label: 'Warmup & Deliverability', icon: <Flame className="h-4 w-4" /> },
    { key: 'mailboxes', label: 'Mailboxes & DNS Health', icon: <ShieldCheck className="h-4 w-4" /> },
    { key: 'campaigns', label: 'Campaigns & Spintax', icon: <Send className="h-4 w-4" /> },
    { key: 'unibox', label: 'Unified Inbox', icon: <Inbox className="h-4 w-4" /> },
  ];

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="w-full border-b border-zinc-800 bg-zinc-950 p-5 md:w-64 md:border-b-0 md:border-r">
        <div className="mb-8 flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400 font-bold">
            M
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-zinc-100">MailForge</div>
            <div className="text-[11px] text-zinc-500">Deliverability Engine</div>
          </div>
        </div>

        <nav className="space-y-1">
          {navItems.map((item) => (
            <button
              key={item.key}
              onClick={() => setActiveTab(item.key)}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors ${
                activeTab === item.key
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      <main className="flex-1 p-6 md:p-8">
        <div className="mx-auto max-w-6xl">
          {activeTab === 'warmup' && <WarmupAnalyticsView mailboxes={mailboxes} />}
          {activeTab === 'mailboxes' && <MailboxesDnsView mailboxes={mailboxes} />}
          {activeTab === 'campaigns' && <CampaignBuilderView />}
          {activeTab === 'unibox' && <UniboxView threads={threads} />}
        </div>
      </main>
    </div>
  );
}
