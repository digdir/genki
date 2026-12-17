import type { ApiContext } from '../api';

export type LoginMode = 'organisation' | 'invited' | 'anyone-with-id' | 'open';

export const loginModes: readonly LoginMode[] = [
  'organisation',
  'invited',
  'anyone-with-id',
  'open',
];

export const guestModes: readonly LoginMode[] = ['invited', 'anyone-with-id'];

export const loginModeNotOfferedType = 'urn:genai:problem:login-mode-not-offered';
export const serviceNotForGuestsType = 'urn:genai:problem:service-not-for-guests';
export const appHasNoGuestsType = 'urn:genai:problem:app-has-no-guests';

export interface GuestLimit {
  questionsPerDay?: number;
  krPerDay?: number;
  keptDocuments?: number;
  keptMegabytes?: number;
}

export interface AppGuest {
  id: string;
  name: string | null;
  addedAt: string;
  endsAt: string | null;
  assurance?: string;
}

export interface AppInvite {
  id: string;
  name: string | null;
  reason: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  guestEndsAt: string | null;
  usedAt: string | null;
}

export interface AppGuestsView {
  mode: LoginMode;
  guestLimit: GuestLimit | null;
  guests: AppGuest[];
  invites: AppInvite[];
}

export interface LoginChange {
  mode: LoginMode;
  guestLimit?: GuestLimit;
}

export interface NewInvite {
  name?: string;
  expiresInDays?: number;
  guestEndsAt?: string;
  hostname?: string;
}

export const appLoginApi = ({ get, request, tenantPath }: ApiContext) => {
  const client = (tenant: string, id: string) =>
    `${tenantPath(tenant)}/clients/${encodeURIComponent(id)}`;
  return {
    guests: (tenant: string, id: string, signal?: AbortSignal) =>
      get<AppGuestsView>(`${client(tenant, id)}/guests`, signal),
    setLogin: (tenant: string, id: string, change: LoginChange, reason: string) =>
      request<{ mode: LoginMode; guestLimit: GuestLimit | null }>(
        'PUT',
        `${client(tenant, id)}/login`,
        change,
        { 'change-reason': reason },
      ),
    invite: (tenant: string, id: string, input: NewInvite, reason: string) =>
      request<{ invite: AppInvite; url: string }>('POST', `${client(tenant, id)}/invites`, input, {
        'change-reason': reason,
      }),
    revokeInvite: (tenant: string, id: string, invite: string, reason: string) =>
      request<{ id: string }>(
        'DELETE',
        `${client(tenant, id)}/invites/${encodeURIComponent(invite)}`,
        {},
        { 'change-reason': reason },
      ),
    setGuestEnd: (
      tenant: string,
      id: string,
      guest: string,
      endsAt: string | null,
      reason: string,
    ) =>
      request<AppGuest>(
        'PUT',
        `${client(tenant, id)}/guests/${encodeURIComponent(guest)}`,
        { endsAt },
        { 'change-reason': reason },
      ),
    removeGuest: (tenant: string, id: string, guest: string, reason: string) =>
      request<{ id: string }>(
        'DELETE',
        `${client(tenant, id)}/guests/${encodeURIComponent(guest)}`,
        {},
        { 'change-reason': reason },
      ),
  };
};
