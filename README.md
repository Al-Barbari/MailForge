# MailForge

Self-hosted, open-source-style **Cold Outreach, Email Warmup, and Deliverability Management System**.

## Architecture
- **API (`apps/api`)**: Fastify + TypeScript + Zod
- **Workers (`apps/worker`)**: BullMQ + Redis (Warmup, Jittered Campaign Sending, IMAP Watcher)
- **Database (`packages/database`)**: PostgreSQL + Prisma ORM
- **Shared Core (`packages/shared`)**: AES-256-GCM Credential Vault, DNS Health Validator, SMTP/IMAP Connection Manager (with OAuth2 XOAUTH2)
- **Dashboard (`apps/web`)**: Next.js (App Router), Tailwind CSS, Recharts

## Phases
1. **Phase 1**: Project scaffolding, Docker Compose, `.env.example`, PostgreSQL & Prisma schema
2. **Phase 2**: AES-256-GCM Encryption, DNS Health Validator, SMTP/IMAP Connection Manager & API
3. **Phase 3**: Peer-to-Peer Email Warmup Worker (Ramp-up, IMAP Spam Rescue, Auto-Reply Threading)
4. **Phase 4**: Anti-Spam Campaign Sequencer (Spintax, Inbox Rotation, Jitter Queue, Bounce/Reply Unibox Listener)
5. **Phase 5**: Next.js Deliverability & Outreach Dashboard
