'use client';

import React, { useState } from 'react';
import { Inbox, MessageSquareReply, Send } from 'lucide-react';
import {
  sendUniboxReply,
  updateLeadSentiment,
  type MailboxItem,
} from '@/lib/api';

export interface UniboxLead {
  id: string;
  email: string;
  firstName?: string | null;
  company?: string | null;
  status: string;
  sentiment?: string | null;
  emailLogs: Array<{
    id: string;
    mailboxId: string;
    direction: string;
    subject: string;
    bodyText: string;
    createdAt: string;
  }>;
}

const SENTIMENTS = [
  'INTERESTED',
  'NOT_INTERESTED',
  'OUT_OF_OFFICE',
  'UNSUBSCRIBE',
  'NEUTRAL',
] as const;

export function UniboxView({
  threads,
  mailboxes,
  onRefresh,
}: {
  threads: UniboxLead[];
  mailboxes: MailboxItem[];
  onRefresh: () => Promise<void>;
}) {
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);

  async function handleSentimentChange(leadId: string, sentiment: string) {
    await updateLeadSentiment(leadId, sentiment);
    await onRefresh();
  }

  async function handleReply(lead: UniboxLead) {
    const bodyText = replyDrafts[lead.id]?.trim();
    if (!bodyText) return;
    const mailboxId =
      lead.emailLogs[0]?.mailboxId ?? mailboxes[0]?.id;
    if (!mailboxId) return;

    setSendingId(lead.id);
    try {
      const lastSubj = lead.emailLogs[lead.emailLogs.length - 1]?.subject ?? 'Following up';
      await sendUniboxReply(lead.id, {
        mailboxId,
        subject: lastSubj,
        bodyText,
      });
      setReplyDrafts((prev) => ({ ...prev, [lead.id]: '' }));
      await onRefresh();
    } finally {
      setSendingId(null);
    }
  }

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Inbox className="h-5 w-5 text-emerald-400" />
        <h3 className="text-base font-semibold text-zinc-100">
          Unified Inbox (Unibox) — Replies &amp; Sentiment
        </h3>
      </div>

      {threads.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-800 p-8 text-center text-sm text-zinc-400">
          No prospect replies yet. Incoming replies and DSN bounces detected by the IMAP Unibox Watcher will appear here with automatic sequence cancellation.
        </div>
      ) : (
        <div className="space-y-4">
          {threads.map((lead) => (
            <div
              key={lead.id}
              className="rounded-lg border border-zinc-800 bg-zinc-950 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-zinc-100">
                    {lead.firstName ? `${lead.firstName} ` : ''}
                    &lt;{lead.email}&gt;
                  </span>
                  {lead.company && (
                    <span className="ml-2 text-xs text-zinc-400">({lead.company})</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <MessageSquareReply className="h-3.5 w-3.5 text-sky-400" />
                  <select
                    value={lead.sentiment ?? 'NEUTRAL'}
                    onChange={(e) => handleSentimentChange(lead.id, e.target.value)}
                    className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-sky-300"
                  >
                    {SENTIMENTS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5 border-l-2 border-zinc-800 pl-3">
                {lead.emailLogs.slice(-3).map((log) => (
                  <div key={log.id} className="text-xs">
                    <span className="font-semibold text-zinc-400">[{log.direction}]</span>{' '}
                    <span className="text-zinc-200">{log.bodyText}</span>
                  </div>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Write an inline reply..."
                  value={replyDrafts[lead.id] ?? ''}
                  onChange={(e) =>
                    setReplyDrafts((prev) => ({ ...prev, [lead.id]: e.target.value }))
                  }
                  className="flex-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-100"
                />
                <button
                  onClick={() => handleReply(lead)}
                  disabled={sendingId === lead.id}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Send className="h-3 w-3" /> Reply
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
