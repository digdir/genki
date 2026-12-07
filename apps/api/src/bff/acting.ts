import { AsyncLocalStorage } from 'node:async_hooks';
import type { RecorderSession } from './recorder.js';

export interface ActingClient {
  tenant: string;
  client: string;
}

export const platformApps = ['portal', 'console'] as const;

export type PlatformApp = (typeof platformApps)[number];

const acting = new AsyncLocalStorage<ActingClient>();
const actingApp = new AsyncLocalStorage<PlatformApp>();

/** The hosted Client the BFF is calling the API for, set only in this process and never from a request. */
export const actingClient = () => acting.getStore();

export const actFor = <T>(client: ActingClient, work: () => T): T => acting.run(client, work);

/** The platform app whose session the BFF is calling the API for, set only in this process. */
export const platformAppActing = () => actingApp.getStore();

export const actAsPlatformApp = <T>(app: PlatformApp, work: () => T): T => actingApp.run(app, work);

const signedIn = new AsyncLocalStorage<string>();

/** The name from the verified ID token of the session the BFF is calling the API for, set only in this process. */
export const signedInName = () => signedIn.getStore();

export const actAsSignedIn = <T>(name: string | undefined, work: () => T): T =>
  name ? signedIn.run(name, work) : work();

const invite = new AsyncLocalStorage<string>();

/** The invite code the BFF redeems for the login it is finishing, set only in this process. */
export const redeemingInvite = () => invite.getStore();

export const actRedeemingInvite = <T>(code: string | undefined, work: () => T): T =>
  code ? invite.run(code, work) : work();

const recorder = new AsyncLocalStorage<RecorderSession>();

/** The recorder session the BFF is calling the API for, set only in this process and never from a request. */
export const recorderSessionActing = () => recorder.getStore();

export const actAsRecorder = <T>(session: RecorderSession, work: () => T): T =>
  recorder.run(session, work);
