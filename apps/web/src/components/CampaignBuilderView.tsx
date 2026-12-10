'use client';

import React, { useState } from 'react';
import { Sparkles, ShieldAlert, CheckCircle2, RefreshCw, Rocket, Upload } from 'lucide-react';
import {
  createCampaign,
  importCampaignLeads,
  launchCampaign,
  lintCampaignCopy,
  type CampaignItem,
  type LintResponse,
  type MailboxItem,
} from '@/lib/api';

export function CampaignBuilderView({
  mailboxes,
  campaigns,
  onRefresh,
}: {
  mailboxes: MailboxItem[];
  campaigns: CampaignItem[];
  onRefresh: () => Promise<void>;
}) {
  const [name, setName] = useState('Q1 Outbound Sequence');
  const [selectedMailboxes, setSelectedMailboxes] = useState<string[]>([]);
  const [subject, setSubject] = useState('{Quick question|Thoughts} about {{company}}');
  const [body, setBody] = useState(
    '{Hi|Hello|Hey} {{firstName}},\n\n{Noticed|Saw} {{company}} is expanding outbound this quarter. {Worth a quick 10-min chat?|Open to a brief intro?}\n\nBest,\nAlex',
  );
  const [plainTextOnly, setPlainTextOnly] = useState(true);
  const [csvText, setCsvText] = useState(
    'email,first_name,company\nalex@example.com,Alex,Acme Corp',
  );
  const [result, setResult] = useState<LintResponse | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function runPreviewAndLint() {
    setLoading(true);
    try {
      const res = await lintCampaignCopy({
        subject,
        body,
        hasUnsubscribeHeader: true,
        plainTextOnly,
        sampleVariables: { firstName: 'Jordan', company: 'Acme Labs' },
      });
      setResult(res);
    } finally {
      setLoading(false);
    }
  }

  async function handleCreateCampaign() {
    setStatusMsg(null);
    const ids =
      selectedMailboxes.length > 0
        ? selectedMailboxes
        : mailboxes.slice(0, 1).map((m) => m.id);
    if (ids.length === 0) {
      setStatusMsg('Connect at least one mailbox first.');
      return;
    }
    try {
      const created = await createCampaign({
        name,
        plainTextOnly,
        mailboxIds: ids,
        steps: [
          {
            stepOrder: 1,
            delayDays: 0,
            subjectTemplate: subject,
            bodyTemplate: body,
            isReplyThread: false,
          },
        ],
      });
      setStatusMsg(`Created campaign "${created.name}" (${created.id})`);
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to create campaign');
    }
  }

  async function handleImportAndLaunch(campaignId: string) {
    setStatusMsg(null);
    try {
      const imp = await importCampaignLeads(campaignId, csvText);
      const launched = await launchCampaign(campaignId);
      setStatusMsg(
        `Imported ${imp.inserted} leads (${imp.rejectedCount} rejected). Launched with ${launched.enqueued} jittered jobs!`,
      );
      await onRefresh();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Action failed');
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-zinc-100">
              Campaign &amp; Nested Spintax Builder
            </h3>
            <label className="flex items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={plainTextOnly}
                onChange={(e) => setPlainTextOnly(e.target.checked)}
                className="rounded border-zinc-700 bg-zinc-950"
              />
              Plain-Text First Mode
            </label>
          </div>

          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Campaign Name"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100"
          />

          {mailboxes.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {mailboxes.map((m) => {
                const checked = selectedMailboxes.includes(m.id);
                return (
                  <label
                    key={m.id}
                    className="flex items-center gap-1.5 rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedMailboxes(
                          checked
                            ? selectedMailboxes.filter((id) => id !== m.id)
                            : [...selectedMailboxes, m.id],
                        )
                      }
                    />
                    {m.email}
                  </label>
                );
              })}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-zinc-400">Subject Template</label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">
              Body Template (nested Spintax &amp; &#123;&#123;variables&#125;&#125;)
            </label>
            <textarea
              rows={6}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3.5 font-mono text-xs text-zinc-100"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={runPreviewAndLint}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
            >
              {loading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Spin Preview &amp; Lint
            </button>
            <button
              onClick={handleCreateCampaign}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500"
            >
              Save Campaign
            </button>
          </div>
          {statusMsg && <p className="text-xs text-sky-300">{statusMsg}</p>}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
          <h3 className="text-base font-semibold text-zinc-100">
            Spintax Variation &amp; Pre-Send Spam Linter
          </h3>

          {!result ? (
            <p className="text-sm text-zinc-400">
              Click &ldquo;Spin Preview &amp; Lint&rdquo; to generate a unique variation and inspect deliverability warnings.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 p-4">
                <div className="flex items-center gap-2">
                  {result.lint.passed ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  ) : (
                    <ShieldAlert className="h-5 w-5 text-rose-400" />
                  )}
                  <span className="text-sm font-semibold text-zinc-100">
                    Spam Linter Score: {result.lint.score}/100
                  </span>
                </div>
                <span className="font-mono text-[11px] text-zinc-500">
                  SHA-256: {result.preview.contentHash.slice(0, 12)}...
                </span>
              </div>

              <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-4 space-y-2">
                <div className="text-xs font-semibold text-zinc-400">
                  Rendered Subject: <span className="text-zinc-100">{result.preview.subject}</span>
                </div>
                <pre className="whitespace-pre-wrap font-sans text-sm text-zinc-200">
                  {result.preview.body}
                </pre>
              </div>

              {result.lint.warnings.map((w, i) => (
                <div
                  key={i}
                  className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200"
                >
                  <strong>[{w.code}]</strong> {w.message}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
        <h3 className="text-base font-semibold text-zinc-100">
          CSV Lead Hygiene &amp; Campaign Launcher
        </h3>
        <textarea
          rows={3}
          value={csvText}
          onChange={(e) => setCsvText(e.target.value)}
          className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs text-zinc-100"
        />
        {campaigns.length === 0 ? (
          <p className="text-xs text-zinc-400">No campaigns saved yet.</p>
        ) : (
          <div className="space-y-2">
            {campaigns.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm"
              >
                <div>
                  <span className="font-semibold text-zinc-100">{c.name}</span>
                  <span className="ml-2 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
                    {c.status}
                  </span>
                  <span className="ml-2 text-xs text-zinc-500">
                    {c._count?.leads ?? 0} leads
                  </span>
                </div>
                <button
                  onClick={() => handleImportAndLaunch(c.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <Rocket className="h-3.5 w-3.5" />
                  Import CSV &amp; Launch
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
