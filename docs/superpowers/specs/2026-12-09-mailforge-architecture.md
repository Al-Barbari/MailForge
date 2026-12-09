# MailForge Architecture Specification

## Overview
MailForge is a self-hosted cold email outreach, automated peer-to-peer warmup, and deliverability diagnostics platform.

## Monorepo Structure
- `packages/database`: Prisma schema and typed database client (`@mailforge/database`)
- `packages/shared`: Core domain services (`@mailforge/shared`)
  - `crypto/encryption.ts`: AES-256-GCM authenticated encryption for SMTP/IMAP passwords and OAuth2 tokens
  - `dns/health-checker.ts`: Automated DNS & RBL health validator (MX, SPF + 10-lookup limit, DKIM selectors, DMARC, DNSBLs, 0-100 score + fixes)
  - `mail/connection-manager.ts`: Unified SMTP (Nodemailer) + IMAP (ImapFlow) connection manager with XOAUTH2 token support for Google Workspace & Microsoft 365
- `apps/api`: Fastify REST API (`@mailforge/api`)
- `apps/worker`: BullMQ background workers (`@mailforge/worker`)
- `apps/web`: Next.js App Router dashboard (`@mailforge/web`)

## Security Model
- All mailbox credentials (`smtpPass`, `imapPass`, `oauthAccessToken`, `oauthRefreshToken`) are encrypted at rest using AES-256-GCM with unique random 96-bit IVs and 128-bit authentication tags (`iv:authTag:ciphertext` base64/hex format).
- Master encryption key (`ENCRYPTION_KEY`) is 32-byte hex/base64 provided via environment variable and never stored in the database.
