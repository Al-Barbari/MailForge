'use client';

import React, { useState } from 'react';
import {
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Loader2,
  Search,
  Plus,
  Flame,
  PlugZap,
} from 'lucide-react';
import {
  checkDomainDns,
  createMailbox,
  toggleMailboxWarmup,
  verifyMailbox,
  type DnsReport,
  type MailboxItem,
} from '@/lib/api';

export function MailboxesDnsView({
  mailboxes,
  onRefresh,
}: {
  mailboxes: MailboxItem[];
  onRefresh: () => Promise<void>;
}) {
  const [domain, setDomain] = useState('example.com');
  const [sendingIp, setSendingIp] = useState('');
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<DnsReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({
    email: '',
    displayName: '',
    smtpHost: '',
    smtpPort: 587,
    smtpUser: '',
    smtpPass: '',
    imapHost: '',
    imapPort: 993,
    imapUser: '',
    imapPass: '',
    warmupEnabled: true,
  });
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  async function handleCheck(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await checkDomainDns(domain, sendingIp || undefined);
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'DNS lookup failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleAddMailbox(e: React.FormEvent) {
    e.preventDefault();
    setActionMsg(null);
    try {
      await createMailbox({
        ...form,
        smtpSecure: form.smtpPort === 465,
        imapSecure: form.imapPort === 993,
      });
      setShowAdd(false);
      setActionMsg(`Connected ${form.email}`);
      await onRefresh();
    } catch (err) {
      setActionMsg(err instanceof Error ? err.message : 'Failed to connect mailbox');
    }
  }

  async function handleVerify(id: string) {
    setActionMsg('Verifying SMTP/IMAP...');
    const res = await verifyMailbox(id);
    setActionMsg(
      `SMTP: ${res.smtp?.ok ? 'OK' : res.smtp?.error ?? 'Failed'} | IMAP: ${
        res.imap?.ok ? 'OK' : res.imap?.error ?? 'Failed'
      }`,
    );
  }

  async function handleToggleWarmup(m: MailboxItem) {
    await toggleMailboxWarmup(m.id, !m.warmupEnabled);
    await onRefresh();
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-sky-400" />
          <h3 className="text-base font-semibold text-zinc-100">
            Domain &amp; DNS Deliverability Health Validator
          </h3>
        </div>

        <form onSubmit={handleCheck} className="flex flex-wrap gap-3">
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="outreach-domain.com"
            className="min-w-[220px] flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 focus:border-sky-500 focus:outline-none"
          />
          <input
            type="text"
            value={sendingIp}
            onChange={(e) => setSendingIp(e.target.value)}
            placeholder="Optional Sending IP (for RBL check)"
            className="w-64 rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            Run DNS Audit
          </button>
        </form>

        {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}

        {report && (
          <div className="mt-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-800 bg-zinc-950 p-4">
              <div>
                <div className="text-xs text-zinc-400">Deliverability Readiness Score</div>
                <div className="text-3xl font-bold text-zinc-100">{report.score} / 100</div>
              </div>
              <div className="flex flex-wrap gap-2">
                <RecordBadge label="MX" ok={report.mx.valid} />
                <RecordBadge
                  label={`SPF (${report.spf.lookupCount}/10)`}
                  ok={report.spf.valid && report.spf.withinLimit}
                />
                <RecordBadge label="DKIM" ok={report.dkim.valid} />
                <RecordBadge label={`DMARC (${report.dmarc.policy ?? 'none'})`} ok={report.dmarc.valid} />
                <RecordBadge label="RBL Clean" ok={report.rbl.clean} />
              </div>
            </div>

            {report.fixInstructions.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Actionable Fix Instructions
                </h4>
                {report.fixInstructions.map((fix, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs"
                  >
                    <div className="font-semibold text-amber-300">
                      [{fix.category}] {fix.title}
                    </div>
                    <div className="mt-1 text-zinc-300">{fix.recommendation}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-zinc-100">Connected Sender Mailboxes</h3>
          <button
            onClick={() => setShowAdd(!showAdd)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Connect Mailbox
          </button>
        </div>

        {actionMsg && (
          <div className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-sky-300">
            {actionMsg}
          </div>
        )}

        {showAdd && (
          <form
            onSubmit={handleAddMailbox}
            className="grid grid-cols-1 gap-3 rounded-lg border border-zinc-800 bg-zinc-950 p-4 sm:grid-cols-2"
          >
            <input
              required
              placeholder="Email (alex@domain.com)"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value, smtpUser: e.target.value, imapUser: e.target.value })}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100"
            />
            <input
              placeholder="Display Name"
              value={form.displayName}
              onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100"
            />
            <input
              required
              placeholder="SMTP Host (smtp.gmail.com)"
              value={form.smtpHost}
              onChange={(e) => setForm({ ...form, smtpHost: e.target.value })}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100"
            />
            <input
              required
              type="password"
              placeholder="SMTP App Password"
              value={form.smtpPass}
              onChange={(e) => setForm({ ...form, smtpPass: e.target.value })}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100"
            />
            <input
              required
              placeholder="IMAP Host (imap.gmail.com)"
              value={form.imapHost}
              onChange={(e) => setForm({ ...form, imapHost: e.target.value })}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100"
            />
            <input
              required
              type="password"
              placeholder="IMAP App Password"
              value={form.imapPass}
              onChange={(e) => setForm({ ...form, imapPass: e.target.value })}
              className="rounded border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100"
            />
            <div className="sm:col-span-2 flex items-center justify-between">
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={form.warmupEnabled}
                  onChange={(e) => setForm({ ...form, warmupEnabled: e.target.checked })}
                />
                Enable Automated Warmup
              </label>
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                Save Encrypted Mailbox
              </button>
            </div>
          </form>
        )}

        {mailboxes.length === 0 ? (
          <p className="text-sm text-zinc-400">
            No mailboxes connected yet. Click &ldquo;Connect Mailbox&rdquo; above to add an SMTP/IMAP account.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-400">
                <tr>
                  <th className="py-2 pr-4">Email</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Sent Today</th>
                  <th className="py-2 pr-4">Warmup</th>
                  <th className="py-2 pr-4">DNS Score</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {mailboxes.map((m) => (
                  <tr key={m.id}>
                    <td className="py-3 pr-4 font-medium text-zinc-100">{m.email}</td>
                    <td className="py-3 pr-4">
                      <span className="rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs text-emerald-400">
                        {m.status}
                      </span>
                    </td>
                    <td className="py-3 pr-4 text-zinc-300">
                      {m.sentTodayCount} / {m.dailySendLimit}
                    </td>
                    <td className="py-3 pr-4 text-zinc-300">
                      {m.warmupEnabled ? `${m.warmupSentToday}/${m.warmupCurrentLimit}` : 'Off'}
                    </td>
                    <td className="py-3 pr-4 font-semibold text-sky-400">{m.dnsHealthScore}/100</td>
                    <td className="py-3 flex gap-2">
                      <button
                        onClick={() => handleVerify(m.id)}
                        className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                      >
                        <PlugZap className="h-3 w-3" /> Verify
                      </button>
                      <button
                        onClick={() => handleToggleWarmup(m)}
                        className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 text-xs text-amber-300 hover:bg-zinc-800"
                      >
                        <Flame className="h-3 w-3" /> {m.warmupEnabled ? 'Pause Warmup' : 'Start Warmup'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function RecordBadge({ label, ok }: { label: string; ok: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
        ok ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'
      }`}
    >
      {ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
      {label}
    </span>
  );
}
