import type { Principal } from '@genai/contracts';
import { serviceEntraScope } from '@genai/identity';

export const recorderSessionIssuer = 'urn:genai:demo-recorder';

export interface RecorderSession {
  tenant: string;
  /** The hosted Client's registration id. */
  client: string;
  service: string;
  demo: string;
  recording: string;
}

/** What a recorder session on a hosted hostname may do: use that one service, as a service login in lockdown. */
export const recorderSessionPrincipal = (
  session: RecorderSession,
  resource: string,
): Principal => ({
  kind: 'employee',
  issuer: recorderSessionIssuer,
  subject: `demo:${session.demo}`,
  name: 'Demo',
  tenant: session.tenant,
  authorizedFor: [{ org: session.tenant, resource, actions: ['use-services'] }],
  scopes: [serviceEntraScope],
  confinedTo: { tenant: session.tenant, service: session.service, client: session.client },
});

export const isRecorderSession = (principal: Principal) =>
  principal.issuer === recorderSessionIssuer;
