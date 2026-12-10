import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'MailForge — Cold Outreach, Warmup & Deliverability',
  description:
    'Self-hosted Cold Outreach, Automated Peer-to-Peer Email Warmup, and Deliverability Management System.',
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        {children}
      </body>
    </html>
  );
}
