import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'postgres',
  'redis',
  'api',
  'worker',
  'web',
  'metadata.google.internal',
]);

export function isBlockedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // IPv6 ULA
  if (normalized.startsWith('fe80:')) return true; // IPv6 link-local

  const ipv4Match = normalized.match(/^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (!ipv4Match) return false;

  const octets = ipv4Match[1].split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) {
    return true;
  }

  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT

  return false;
}

export async function validateExternalMailHost(
  rawHost: string,
  resolveHost: (host: string) => Promise<string[]> = async (h) => {
    const results = await lookup(h, { all: true });
    return results.map((r) => r.address);
  },
): Promise<void> {
  const host = rawHost.trim().toLowerCase();
  if (!host) {
    throw new Error('Mail host cannot be empty.');
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked internal mail host: ${host}`);
  }

  if (isIP(host) !== 0) {
    if (isBlockedIp(host)) {
      throw new Error(`Blocked private/loopback mail IP: ${host}`);
    }
    return;
  }

  const ips = await resolveHost(host);
  if (ips.length === 0) {
    throw new Error(`Unable to resolve mail host: ${host}`);
  }
  for (const ip of ips) {
    if (isBlockedIp(ip)) {
      throw new Error(`Mail host ${host} resolves to blocked private IP: ${ip}`);
    }
  }
}
