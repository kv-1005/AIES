import type { UserProfile } from './domain.js';

export interface AuthTokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresInSeconds: number;
}

export interface AuthResponse {
  user: UserProfile;
  tokens: AuthTokenPair;
}

export interface OAuthTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface OAuthErrorResponse {
  error:
    | 'invalid_request'
    | 'invalid_client'
    | 'invalid_grant'
    | 'unauthorized_client'
    | 'unsupported_grant_type'
    | 'unsupported_response_type'
    | 'invalid_scope'
    | 'access_denied'
    | 'server_error';
  error_description: string;
}

export interface AlexaAccountLinkRecord {
  id: string;
  userId: string;
  alexaUserId: string;
  oauthTokenFamilyId: string | null;
  status: 'linked' | 'revoked';
  locale: string | null;
  linkedAt: string;
  unlinkedAt: string | null;
  lastSeenAt: string;
}
