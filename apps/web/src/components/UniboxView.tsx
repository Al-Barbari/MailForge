'use client';

import React from 'react';
import { Inbox, MessageSquareReply } from 'lucide-react';

interface UniboxLead {
  id: string;
  email: string;
  firstName?: string | null;
  company?: string | null;
  status: string;
  sentiment?: string | null;
  emailLogs: Array<{
    id: string;
    direction: string;
    subject: string;
    bodyText: string;
    createdAt: string;
  }>;
}

export function UniboxView({ threads }: { threads: UniboxLead[] }) {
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
        <div className="space-y-3">
          {threads.map((lead) => (
            <div
              key={lead.id}
              className="rounded-lg border border-zinc-800 bg-zinc-950 p-4 space-y-2"
            >
              <div className="flex items-center justify-between">
                <div>
                  <span className="font-semibold text-zinc-100">
                    {lead.firstName ? `${lead.firstName} ` : ''}
                    &lt;{lead.email}&gt;
                  </span>
                  {lead.company && (
                    <span className="ml-2 text-xs text-zinc-400">({lead.company})</span>
                  )}
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-medium text-sky-400">
                  <MessageSquareReply className="h-3 w-3" />
                  {lead.sentiment ?? lead.status}
                </span>
              </div>
              {lead.emailLogs[lead.emailLogs.length - 1] && (
                <p className="text-xs text-zinc-300">
                  {lead.emailLogs[lead.emailLogs.length - 1].bodyText}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
