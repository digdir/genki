import {
  appHasNoGuestsType,
  guestModes,
  loginModeNotOfferedType,
  loginModes,
  serviceNotForGuestsType,
  type AppGuestsView,
  type GuestLimit,
  type LoginMode,
} from '../api/app-login';
import type { MockHandler } from '../mock';

export interface AppLoginMockOptions {
  apps?: Record<string, AppGuestsView>;
  notForGuests?: boolean;
  hostname?: string;
}

export const exampleGuestApps = (): Record<string, AppGuestsView> => ({
  'horing-assistent': {
    mode: 'anyone-with-id',
    guestLimit: { questionsPerDay: 20 },
    guests: [],
    invites: [],
  },
  'rapportassistenten-host': {
    mode: 'invited',
    guestLimit: { questionsPerDay: 50, krPerDay: 20 },
    guests: [
      {
        id: 'guest-siri',
        name: 'Siri Holm',
        addedAt: '2026-11-20T10:00:00Z',
        endsAt: '2026-12-31T23:59:59.000Z',
      },
      { id: 'guest-anon', name: null, addedAt: '2026-11-27T08:30:00Z', endsAt: null },
    ],
    invites: [
      {
        id: 'invite-konsulent',
        name: 'Ola Konsulent',
        reason: 'Gjennomgang av høringsutkastet',
        createdBy: 'employee:ansattporten:kari',
        createdAt: '2026-12-02T09:00:00Z',
        expiresAt: '2026-12-09T09:00:00Z',
        guestEndsAt: null,
        usedAt: null,
      },
    ],
  },
});

const invalid = (path: string, message: string) => ({
  type: 'urn:genai:problem:invalid-request',
  title: 'Invalid request',
  status: 400,
  errors: [{ path, message }],
});

const problem = (type: string, title: string, status: number) => ({ type, title, status });

const validLimit = (limit: GuestLimit | undefined) => {
  if (!limit || (limit.questionsPerDay === undefined && limit.krPerDay === undefined)) return false;
  const q = limit.questionsPerDay;
  const kr = limit.krPerDay;
  const whole = (n: number | undefined, max: number) =>
    n === undefined || (Number.isInteger(n) && n >= 1 && n <= max);
  return (
    whole(q, 1000) &&
    (kr === undefined || (kr > 0 && kr <= 10000)) &&
    whole(limit.keptDocuments, 500) &&
    whole(limit.keptMegabytes, 2000)
  );
};

const endOfDay = (date: string) => `${date}T23:59:59.000Z`;

export const appLoginMock = (options: AppLoginMockOptions = {}): MockHandler => {
  const apps = structuredClone(options.apps ?? {});
  const appOf = (id: string): AppGuestsView =>
    (apps[id] ??= { mode: 'organisation', guestLimit: null, guests: [], invites: [] });
  let made = 0;
  return (req) => {
    const match = /^\/tenants\/[^/]+\/clients\/([^/]+)\/(guests|login|invites)(?:\/([^/]+))?$/.exec(
      req.path,
    );
    if (!match) return undefined;
    const id = decodeURIComponent(match[1] ?? '');
    const area = match[2];
    const item = match[3] ? decodeURIComponent(match[3]) : undefined;
    const app = appOf(id);
    if (area === 'guests' && !item && req.method === 'GET') return req.json(app);
    if (req.method === 'GET') return undefined;
    if (!req.reason || req.reason.trim().length < 10) return req.reasonMissing();

    if (area === 'login' && req.method === 'PUT') {
      const body = req.body<{ mode?: LoginMode; guestLimit?: GuestLimit }>();
      const mode = body.mode;
      if (!mode || !loginModes.includes(mode)) return req.json(invalid('mode', 'unknown'), 400);
      if (mode === 'open')
        return req.json(problem(loginModeNotOfferedType, 'Not offered', 400), 400);
      if (guestModes.includes(mode) && options.notForGuests)
        return req.json(problem(serviceNotForGuestsType, 'Not for guests', 400), 400);
      if (guestModes.includes(mode) && !validLimit(body.guestLimit))
        return req.json(invalid('spec.login.guestLimit', 'set at least one limit'), 400);
      app.mode = mode;
      app.guestLimit = guestModes.includes(mode) ? (body.guestLimit ?? null) : null;
      return req.json({ mode: app.mode, guestLimit: app.guestLimit });
    }

    if (area === 'invites' && !item && req.method === 'POST') {
      if (!guestModes.includes(app.mode))
        return req.json(problem(appHasNoGuestsType, 'The app lets no guests in', 409), 409);
      const body = req.body<{ name?: string; expiresInDays?: number; guestEndsAt?: string }>();
      if (
        body.name !== undefined &&
        (typeof body.name !== 'string' || body.name.trim().length > 100)
      )
        return req.json(invalid('name', 'at most 100 characters'), 400);
      const days = body.expiresInDays ?? 7;
      if (!Number.isInteger(days) || days < 1 || days > 30)
        return req.json(invalid('expiresInDays', 'a whole number of days from 1 to 30'), 400);
      made += 1;
      const createdAt = new Date();
      const invite = {
        id: `invite-${made}`,
        name: body.name?.trim() || null,
        reason: req.reason,
        createdBy: 'employee:ansattporten:kari',
        createdAt: createdAt.toISOString(),
        expiresAt: new Date(createdAt.getTime() + days * 86_400_000).toISOString(),
        guestEndsAt: body.guestEndsAt ? endOfDay(body.guestEndsAt) : null,
        usedAt: null,
      };
      app.invites = [...app.invites, invite];
      const code = `mock-${made}-${Math.random().toString(36).slice(2, 10)}`;
      const host = options.hostname ?? `${id}.apps.genki.digdir.cloud`;
      return req.json({ invite, url: `https://${host}/auth/login?invite=${code}` }, 201);
    }

    if (area === 'invites' && item && req.method === 'DELETE') {
      if (!app.invites.some((i) => i.id === item)) return req.notFound();
      app.invites = app.invites.filter((i) => i.id !== item);
      return req.json({ id: item });
    }

    const guest = item ? app.guests.find((g) => g.id === item) : undefined;
    if (area === 'guests' && item && !guest) return req.notFound();
    if (guest && req.method === 'PUT') {
      const { endsAt } = req.body<{ endsAt?: string | null }>();
      if (endsAt !== null && (typeof endsAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(endsAt)))
        return req.json(invalid('endsAt', 'a date after today, as YYYY-MM-DD, or null'), 400);
      guest.endsAt = endsAt === null ? null : endOfDay(endsAt);
      return req.json(guest);
    }
    if (guest && req.method === 'DELETE') {
      app.guests = app.guests.filter((g) => g !== guest);
      return req.json({ id: guest.id });
    }
    return undefined;
  };
};
