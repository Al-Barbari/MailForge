export type OAuthProvider = 'GOOGLE_OAUTH' | 'MICROSOFT_OAUTH';

export interface OAuthClientConfig {
  googleClientId?: string;
  googleClientSecret?: string;
  microsoftClientId?: string;
  microsoftClientSecret?: string;
  microsoftTenantId?: string;
}

export interface RefreshedOAuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: Date;
}

/**
 * Builds an RFC-compliant XOAUTH2 base64-encoded SASL string for SMTP/IMAP.
 */
export function buildXOAuth2Token(userEmail: string, accessToken: string): string {
  const sasl = `user=${userEmail}\x01auth=Bearer ${accessToken}\x01\x01`;
  return Buffer.from(sasl, 'utf8').toString('base64');
}

/**
 * Refreshes an OAuth2 access token using the provider's token endpoint.
 */
export async function refreshOAuth2Token(
  provider: OAuthProvider,
  refreshToken: string,
  config: OAuthClientConfig = {},
  fetchImpl: typeof fetch = fetch,
): Promise<RefreshedOAuthToken> {
  const isGoogle = provider === 'GOOGLE_OAUTH';
  const tenantId = config.microsoftTenantId ?? process.env.MICROSOFT_TENANT_ID ?? 'common';

  const tokenUrl = isGoogle
    ? 'https://oauth2.googleapis.com/token'
    : `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;

  const clientId = isGoogle
    ? (config.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '')
    : (config.microsoftClientId ?? process.env.MICROSOFT_CLIENT_ID ?? '');

  const clientSecret = isGoogle
    ? (config.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '')
    : (config.microsoftClientSecret ?? process.env.MICROSOFT_CLIENT_SECRET ?? '');

  if (!clientId || !clientSecret) {
    throw new Error(`Missing OAuth2 client credentials for provider ${provider}.`);
  }

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  if (!isGoogle) {
    params.set(
      'scope',
      'https://outlook.office.com/SMTP.Send https://outlook.office.com/IMAP.AccessAsUser.All offline_access',
    );
  }

  const response = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`OAuth2 token refresh failed (${response.status}): ${errorBody}`);
  }

  const data = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };

  const expiresInSec = data.expires_in ?? 3600;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date(Date.now() + expiresInSec * 1000),
  };
}
