'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Flame, ShieldCheck, Send, Inbox, LogOut, Lock } from 'lucide-react';
import {
  clearAuthToken,
  fetchCampaigns,
  fetchMailboxes,
  fetchUniboxThreads,
  getAuthToken,
  loginUser,
  registerUser,
  type CampaignItem,
  type MailboxItem,
} from '@/lib/api';
import { WarmupAnalyticsView } from '@/components/WarmupAnalyticsView';
import { MailboxesDnsView } from '@/components/MailboxesDnsView';
import { CampaignBuilderView } from '@/components/CampaignBuilderView';
import { UniboxView, type UniboxLead } from '@/components/UniboxView';

type TabKey = 'warmup' | 'mailboxes' | 'campaigns' | 'unibox';

export default function DashboardPage() {
  const [activeTab, setActiveTab] = useState<TabKey>('warmup');
  const [authed, setAuthed] = useState(false);
  const [isRegister, setIsRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [mailboxes, setMailboxes] = useState<MailboxItem[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [threads, setThreads] = useState<UniboxLead[]>([]);

  const refreshData = useCallback(async () => {
    const [m, c, t] = await Promise.all([
      fetchMailboxes(),
      fetchCampaigns(),
      fetchUniboxThreads(),
    ]);
    setMailboxes(m);
    setCampaigns(c);
    setThreads(t);
  }, []);

  useEffect(() => {
    if (getAuthToken()) {
      setAuthed(true);
      void refreshData();
    }
  }, [refreshData]);

  async function handleAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    try {
      if (isRegister) {
        await registerUser(email, password);
      } else {
        await loginUser(email, password);
      }
      setAuthed(true);
      await refreshData();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    }
  }

  function handleLogout() {
    clearAuthToken();
    setAuthed(false);
    setMailboxes([]);
    setCampaigns([]);
    setThreads([]);
  }

  if (!authed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 p-6">
        <form
          onSubmit={handleAuth}
          className="w-full max-w-sm space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/70 p-6"
        >
          <div className="flex items-center gap-2">
            <Lock className="h-5 w-5 text-emerald-400" />
            <h1 className="text-lg font-bold text-zinc-100">
              {isRegister ? 'Create MailForge Account' : 'Sign in to MailForge'}
            </h1>
          </div>
          {authError && <p className="text-xs text-rose-400">{authError}</p>}
          <input
            type="email"
            required
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100"
          />
          <input
            type="password"
            required
            minLength={8}
            placeholder="Password (min 8 chars)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100"
          />
          <button
            type="submit"
            className="w-full rounded-lg bg-emerald-600 py-2 text-sm font-medium text-white hover:bg-emerald-500"
          >
            {isRegister ? 'Register' : 'Sign In'}
          </button>
          <button
            type="button"
            onClick={() => setIsRegister(!isRegister)}
            className="w-full text-center text-xs text-zinc-400 hover:text-zinc-200"
          >
            {isRegister ? 'Already have an account? Sign in' : 'Need an account? Register'}
          </button>
        </form>
      </div>
    );
  }

  const navItems: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'warmup', label: 'Warmup & Deliverability', icon: <Flame className="h-4 w-4" /> },
    { key: 'mailboxes', label: 'Mailboxes & DNS Health', icon: <ShieldCheck className="h-4 w-4" /> },
    { key: 'campaigns', label: 'Campaigns & Spintax', icon: <Send className="h-4 w-4" /> },
    { key: 'unibox', label: 'Unified Inbox', icon: <Inbox className="h-4 w-4" /> },
  ];

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="flex w-full flex-col justify-between border-b border-zinc-800 bg-zinc-950 p-5 md:w-64 md:border-b-0 md:border-r">
        <div>
          <div className="mb-8 flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/20 font-bold text-emerald-400">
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
        </div>

        <button
          onClick={handleLogout}
          className="mt-6 flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <LogOut className="h-4 w-4" /> Sign Out
        </button>
      </aside>

      <main className="flex-1 p-6 md:p-8">
        <div className="mx-auto max-w-6xl">
          {activeTab === 'warmup' && <WarmupAnalyticsView mailboxes={mailboxes} />}
          {activeTab === 'mailboxes' && (
            <MailboxesDnsView mailboxes={mailboxes} onRefresh={refreshData} />
          )}
          {activeTab === 'campaigns' && (
            <CampaignBuilderView
              mailboxes={mailboxes}
              campaigns={campaigns}
              onRefresh={refreshData}
            />
          )}
          {activeTab === 'unibox' && (
            <UniboxView
              threads={threads}
              mailboxes={mailboxes}
              onRefresh={refreshData}
            />
          )}
        </div>
      </main>
    </div>
  );
}
