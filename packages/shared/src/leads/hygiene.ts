import { resolveMx } from 'node:dns/promises';

export interface RawLeadRow {
  email: string;
  firstName?: string;
  lastName?: string;
  company?: string;
  timezone?: string;
  customFields?: Record<string, string>;
}

export interface CsvColumnMapping {
  email: string;
  firstName?: string;
  lastName?: string;
  company?: string;
  timezone?: string;
  [customKey: string]: string | undefined;
}

export type LeadRejectionReason =
  | 'SYNTAX'
  | 'DISPOSABLE'
  | 'ROLE_BASED'
  | 'SUPPRESSED'
  | 'DUPLICATE'
  | 'NO_MX';

export interface RejectedLead {
  row: RawLeadRow;
  reason: LeadRejectionReason;
}

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  '10minutemail.com',
  'tempmail.com',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'throwawaymail.com',
  'getnada.com',
  'dispostable.com',
]);

const ROLE_PREFIXES = new Set([
  'info',
  'admin',
  'administrator',
  'support',
  'noreply',
  'no-reply',
  'sales',
  'contact',
  'billing',
  'postmaster',
  'webmaster',
  'abuse',
  'help',
]);

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

export function isValidEmailSyntax(email: string): boolean {
  return EMAIL_REGEX.test(email.trim());
}

export function isDisposableDomain(domain: string): boolean {
  return DISPOSABLE_DOMAINS.has(domain.trim().toLowerCase());
}

export function isRoleBasedAddress(email: string): boolean {
  const localPart = email.trim().toLowerCase().split('@')[0] ?? '';
  return ROLE_PREFIXES.has(localPart);
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseCsvLeads(
  csvText: string,
  mapping: CsvColumnMapping,
): RawLeadRow[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]);
  const headerIndex = new Map<string, number>();
  headers.forEach((h, idx) => headerIndex.set(h, idx));

  const standardKeys = new Set(['email', 'firstName', 'lastName', 'company', 'timezone']);
  const rows: RawLeadRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    const getCol = (colName?: string) => {
      if (!colName) return undefined;
      const idx = headerIndex.get(colName);
      return idx !== undefined ? cols[idx] : undefined;
    };

    const email = (getCol(mapping.email) ?? '').trim().toLowerCase();
    const customFields: Record<string, string> = {};
    for (const [key, colName] of Object.entries(mapping)) {
      if (!standardKeys.has(key) && colName) {
        const val = getCol(colName);
        if (val !== undefined && val !== '') {
          customFields[key] = val;
        }
      }
    }

    rows.push({
      email,
      firstName: getCol(mapping.firstName),
      lastName: getCol(mapping.lastName),
      company: getCol(mapping.company),
      timezone: getCol(mapping.timezone),
      customFields: Object.keys(customFields).length > 0 ? customFields : undefined,
    });
  }

  return rows;
}

export async function defaultMxCheck(domain: string): Promise<boolean> {
  try {
    const records = await resolveMx(domain);
    return records.length > 0;
  } catch {
    return false;
  }
}

export async function validateLeadBatch(
  rows: RawLeadRow[],
  suppressionSet: Set<string>,
  options: {
    skipRoleBased?: boolean;
    verifyMx?: boolean;
    checkMx?: (domain: string) => Promise<boolean>;
  } = {},
): Promise<{ valid: RawLeadRow[]; rejected: RejectedLead[] }> {
  const { skipRoleBased = true, verifyMx = true, checkMx = defaultMxCheck } = options;
  const seenEmails = new Set<string>();
  const mxCache = new Map<string, boolean>();
  const valid: RawLeadRow[] = [];
  const rejected: RejectedLead[] = [];

  for (const raw of rows) {
    const email = raw.email.trim().toLowerCase();
    const normalizedRow: RawLeadRow = { ...raw, email };

    if (!isValidEmailSyntax(email)) {
      rejected.push({ row: normalizedRow, reason: 'SYNTAX' });
      continue;
    }

    if (seenEmails.has(email)) {
      rejected.push({ row: normalizedRow, reason: 'DUPLICATE' });
      continue;
    }
    seenEmails.add(email);

    if (suppressionSet.has(email)) {
      rejected.push({ row: normalizedRow, reason: 'SUPPRESSED' });
      continue;
    }

    const domain = email.split('@')[1];
    if (isDisposableDomain(domain)) {
      rejected.push({ row: normalizedRow, reason: 'DISPOSABLE' });
      continue;
    }

    if (skipRoleBased && isRoleBasedAddress(email)) {
      rejected.push({ row: normalizedRow, reason: 'ROLE_BASED' });
      continue;
    }

    if (verifyMx) {
      let hasMx = mxCache.get(domain);
      if (hasMx === undefined) {
        hasMx = await checkMx(domain);
        mxCache.set(domain, hasMx);
      }
      if (!hasMx) {
        rejected.push({ row: normalizedRow, reason: 'NO_MX' });
        continue;
      }
    }

    valid.push(normalizedRow);
  }

  return { valid, rejected };
}
