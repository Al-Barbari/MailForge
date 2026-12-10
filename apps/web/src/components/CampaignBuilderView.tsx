'use client';

import React, { useState } from 'react';
import { Sparkles, ShieldAlert, CheckCircle2, RefreshCw } from 'lucide-react';
import { lintCampaignCopy, type LintResponse } from '@/lib/api';

export function CampaignBuilderView() {
  const [subject, setSubject] = useState(
    '{Quick question|Thoughts} about {{company}}',
  );
  const [body, setBody] = useState(
    '{Hi|Hello|Hey} {{firstName}},\n\n{Noticed|Saw} {{company}} is expanding outbound this quarter. {Worth a quick 10-min chat?|Open to a brief intro?}\n\nBest,\nAlex',
  );
  const [plainTextOnly, setPlainTextOnly] = useState(true);
  const [result, setResult] = useState<LintResponse | null>(null);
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

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-zinc-100">
            Sequence Step &amp; Nested Spintax Editor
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
            Body Template (supports nested Spintax &amp; &#123;&#123;variables&#125;&#125;)
          </label>
          <textarea
            rows={8}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3.5 font-mono text-xs text-zinc-100"
          />
        </div>

        <button
          onClick={runPreviewAndLint}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          Spin Preview &amp; Run Spam Linter
        </button>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
        <h3 className="text-base font-semibold text-zinc-100">
          Spintax Variation &amp; Pre-Send Spam Linter
        </h3>

        {!result ? (
          <p className="text-sm text-zinc-400">
            Click &ldquo;Spin Preview &amp; Run Spam Linter&rdquo; to generate a unique cryptographic variation and inspect deliverability warnings.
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

            {result.lint.warnings.length > 0 && (
              <div className="space-y-2">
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
        )}
      </div>
    </div>
  );
}
