import type { GuardedRequest } from './exchange-rates.js';

/** A fake data.stortinget.no that answers in its own JSON shapes, for the sync's and the tool's tests. */

export interface FakeQuestion {
  id: number;
  number: number;
  title: string;
  question?: string;
  reasons?: string;
  answer?: string;
  minister: { id: string; title: string };
  asker: { id: string; first: string; last: string; party: string };
  dated: string;
  answered: string | null;
}

export interface FakeVote {
  topic: string;
  adopted: boolean;
  result: string;
  at: string;
  for: number;
  against: number;
  absent: number;
}

export interface FakeCase {
  id: number;
  title: string;
  shortTitle?: string;
  reference?: string;
  committee?: { id: string; name: string };
  updated: string;
  done?: boolean;
  innstilling?: string;
  decisionSummary?: string;
  publications?: { title: string; url: string }[];
  votes?: FakeVote[];
}

export interface FakeSession {
  cases: FakeCase[];
  questions: FakeQuestion[];
}

const date = (iso: string | null) => (iso ? `/Date(${Date.parse(iso)}+0100)/` : null);

const person = (p: FakeQuestion['asker']) => ({
  versjon: '1.6',
  id: p.id,
  fornavn: p.first,
  etternavn: p.last,
  // Stortinget sends a birth date; the sync must not keep it.
  foedselsdato: '/Date(654904800000+0200)/',
  parti: { id: p.party, navn: p.party },
});

const listedQuestion = (session: string, q: FakeQuestion) => ({
  versjon: '1.6',
  id: q.id,
  legacy_id: q.id - 1431,
  sporsmal_nummer: q.number,
  sesjon_id: session,
  tittel: q.title,
  type: 5,
  status: 1,
  sporsmal_til_minister_id: q.minister.id,
  sporsmal_til_minister_tittel: q.minister.title,
  sporsmal_fra: person(q.asker),
  datert_dato: date(q.dated),
  besvart_dato: date(q.answered),
});

const detailedQuestion = (session: string, q: FakeQuestion) => ({
  ...listedQuestion(session, q),
  sporsmal: q.question ?? q.title,
  begrunnelse: q.reasons ?? null,
  svar: q.answer ?? null,
  besvart_av_minister_id: q.answered ? q.minister.id : null,
  besvart_av_minister_tittel: q.answered ? q.minister.title : null,
  besvart_pa_vegne_av_minister_tittel: null,
});

const listedCase = (c: FakeCase) => ({
  versjon: '1.6',
  id: c.id,
  tittel: c.title,
  korttittel: c.shortTitle ?? c.title,
  henvisning: c.reference ?? null,
  komite: c.committee ? { id: c.committee.id, navn: c.committee.name } : null,
  sist_oppdatert_dato: date(c.updated),
  status: 1,
  type: 2,
});

const detailedCase = (session: string, c: FakeCase) => ({
  ...listedCase(c),
  sak_sesjon: session,
  ferdigbehandlet: c.done ?? true,
  innstillingstekst: c.innstilling ?? null,
  kortvedtak: c.decisionSummary ?? null,
  vedtakstekst: null,
  emne_liste: [{ id: 155, navn: 'Statsforvaltning' }],
  publikasjon_referanse_liste: (c.publications ?? []).map((p) => ({
    lenke_tekst: p.title,
    lenke_url: p.url,
    type: 6,
  })),
  saksgang: {
    saksgang_steg_liste: [
      {
        navn: 'Komitebehandling',
        saksgang_hendelse_liste: [
          { id: 'KOMITE', dato: '01.01.0001 00:00:00' },
          { id: 'AVGITT', dato: '13.01.2026 00:00:00' },
        ],
      },
    ],
  },
  saksordfoerer_liste: [],
});

const votesOf = (c: FakeCase) => ({
  versjon: '1.6',
  sak_id: c.id,
  sak_votering_liste: (c.votes ?? []).map((v, i) => ({
    votering_id: c.id * 10 + i,
    votering_tema: v.topic,
    vedtatt: v.adopted,
    votering_resultat_type_tekst: v.result,
    votering_tid: date(v.at),
    antall_for: v.for,
    antall_mot: v.against,
    antall_ikke_tilstede: v.absent,
  })),
});

export interface FakeStortinget {
  current: string;
  sessions: Record<string, FakeSession>;
}

/**
 * The guard the sync reads through. `answer` can override any URL's answer, such as a 429 or a
 * changed layout; `asked` lists every URL in the order asked.
 */
export const stortingetGuard = (
  data: FakeStortinget,
  answer: (url: string) => { status: number; body?: string } | undefined = () => undefined,
) => {
  const asked: string[] = [];
  const hosts: string[] = [];
  const guard: GuardedRequest = {
    request: async (allow, url) => {
      asked.push(url);
      hosts.push(...allow.map((a) => a.host));
      const override = answer(url);
      if (override) return { status: override.status, body: override.body ?? '' };
      const u = new URL(url);
      const json = (value: unknown) => ({ status: 200, body: JSON.stringify(value) });
      if (u.hostname !== 'data.stortinget.no' || u.searchParams.get('format') !== 'json')
        return { status: 404, body: '' };
      const path = u.pathname.replace(/^\/eksport\//, '');
      const session = (id: string | null) => (id ? data.sessions[id] : undefined);
      if (path === 'sesjoner')
        return json({
          innevaerende_sesjon: { id: data.current },
          sesjoner_liste: Object.keys(data.sessions).map((id) => ({ id })),
        });
      if (path === 'saker') {
        const id = u.searchParams.get('sesjonid');
        return json({
          sesjon_id: id,
          saker_liste: (session(id)?.cases ?? []).map(listedCase),
        });
      }
      if (path === 'skriftligesporsmal') {
        const id = u.searchParams.get('sesjonid') ?? '';
        return json({
          sesjon_id: id,
          sporsmal_liste: (session(id)?.questions ?? []).map((q) => listedQuestion(id, q)),
        });
      }
      const find = <T extends { id: number }>(pick: (s: FakeSession) => T[], id: number) => {
        for (const [name, s] of Object.entries(data.sessions)) {
          const hit = pick(s).find((x) => x.id === id);
          if (hit) return { name, hit };
        }
        return undefined;
      };
      if (path === 'sak' || path === 'voteringer') {
        const found = find((s) => s.cases, Number(u.searchParams.get('sakid')));
        if (!found) return { status: 404, body: '' };
        return json(path === 'sak' ? detailedCase(found.name, found.hit) : votesOf(found.hit));
      }
      if (path === 'enkeltsporsmal') {
        // The old id redirects to another question, and the redirect drops format=json.
        if (u.searchParams.has('sporsmalid'))
          return { status: 301, body: '<html><body>Object moved</body></html>' };
        const found = find((s) => s.questions, Number(u.searchParams.get('NSporsmalId')));
        if (!found) return { status: 404, body: '' };
        return json(detailedQuestion(found.name, found.hit));
      }
      return { status: 404, body: '' };
    },
  };
  return { guard, asked, hosts };
};

export const dfd = { id: 'DFD', title: 'digitaliserings- og forvaltningsministeren' };
export const fin = { id: 'FIN', title: 'finansministeren' };
export const kontroll = { id: 'KONTROLL', name: 'Kontroll- og konstitusjonskomiteen' };
export const familie = { id: 'FAMKULT', name: 'Familie- og kulturkomiteen' };

export const q1779: FakeQuestion = {
  id: 104211,
  number: 1779,
  title:
    'Hvordan vil ministeren sørge for at målet om økt og hurtigere bruk av KI i offentlig sektor ikke medfører flere grove feil?',
  reasons: 'Forrige torsdag kom det fram at en kommune brukte kunstig intelligens i en utredning.',
  answer:
    'Regjeringen har satt et mål om at 80 prosent av offentlige virksomheter skal ta i bruk kunstig intelligens (KI).<br/>Kunstig intelligens fritar ikke fra ansvar.',
  minister: dfd,
  asker: { id: 'TOBLUN', first: 'Tobias Drevland', last: 'Lund', party: 'R' },
  dated: '2025-03-28T11:13:20Z',
  answered: '2025-04-22T13:39:25Z',
};

export const q1501: FakeQuestion = {
  id: 103900,
  number: 1501,
  title: 'Hva gjør ministeren med fellesløsningene?',
  answer: 'Digitaliseringen av offentlig sektor går fram.',
  minister: dfd,
  asker: { id: 'SHB', first: 'Sivert', last: 'Bjørnstad', party: 'FrP' },
  dated: '2025-02-10T09:00:00Z',
  answered: '2025-02-20T09:00:00Z',
};

export const q3234: FakeQuestion = {
  id: 108815,
  number: 3234,
  title: 'Om selvfinansieringsgraden på jobbskattefradraget.',
  minister: fin,
  asker: { id: 'SHB', first: 'Sivert', last: 'Bjørnstad', party: 'FrP' },
  dated: '2025-09-30T12:21:27Z',
  answered: '2025-10-09T07:51:49Z',
};

export const q12: FakeQuestion = {
  id: 109001,
  number: 12,
  title: 'Om KI i skolen.',
  minister: { id: 'KD', title: 'kunnskapsministeren' },
  asker: { id: 'TOBLUN', first: 'Tobias Drevland', last: 'Lund', party: 'R' },
  dated: '2025-10-10T12:00:00Z',
  answered: '2025-10-20T12:00:00Z',
};

export const c103874: FakeCase = {
  id: 103874,
  title:
    'Riksrevisjonens undersøking av arbeidet til styresmaktene med samanhengande digitale tenester',
  reference: 'Dokument 3:14 (2024-2025), Innst. 81 S (2025-2026)',
  committee: kontroll,
  updated: '2026-01-12T23:00:00Z',
  innstilling:
    'Innstilling fra kontroll- og konstitusjonskomiteen om Riksrevisjonens undersøking av arbeidet til styresmaktene med samanhengande digitale tenester',
  decisionSummary:
    'Komiteen viser til at målene med digitaliseringsstrategien er at offentlige tjenester skal oppleves sammenhengende.',
  publications: [
    {
      title: 'Innst. 81 S (2025-2026)',
      url: '//www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2025-2026/inns-202526-081s/',
    },
  ],
  votes: [
    {
      topic: 'Innstillingens tilråding',
      adopted: true,
      result: 'Enstemmig vedtatt',
      at: '2026-02-03T11:07:15Z',
      for: -1,
      against: -1,
      absent: -1,
    },
  ],
};

export const c100032: FakeCase = {
  id: 100032,
  title: 'Grunnlovsforslag om endring i §§ 25 og 26',
  reference: 'Dokument 12:33 (2023-2024), Innst. 468 S (2025-2026)',
  committee: kontroll,
  updated: '2026-06-15T22:00:00Z',
  decisionSummary: 'Forslaget ble ikke vedtatt.',
  votes: [
    {
      topic: 'Grunnlovsforslaget',
      adopted: false,
      result: 'Ikke vedtatt',
      at: '2026-06-16T10:00:00Z',
      for: 12,
      against: 157,
      absent: 0,
    },
  ],
};

export const c104000: FakeCase = {
  id: 104000,
  title: 'Statsbudsjettet 2025 for kultur',
  committee: familie,
  updated: '2024-12-10T10:00:00Z',
};

/** Two stored sessions as on 5 Dec 2026: 2025-2026 is the previous, 2026-2027 the current. */
export const twoSessions = (): FakeStortinget => ({
  current: '2026-2027',
  sessions: {
    '2024-2025': { cases: [c103874, c104000], questions: [q1779, q1501, q3234] },
    '2025-2026': {
      cases: [{ ...c103874, updated: '2026-02-03T23:00:00Z' }, c100032],
      questions: [q12],
    },
    '2026-2027': { cases: [], questions: [] },
  },
});

/** One session of the fake, to change between reads. */
export const sessionOf = (data: FakeStortinget, id: string): FakeSession => {
  const session = data.sessions[id];
  if (!session) throw new Error(`the fake has no session ${id}`);
  return session;
};

/** A fake sleep that moves a fake clock, so the pace and the waits after a 429 can be measured. */
export const fakeTime = (start = '2026-12-05T02:10:00Z') => {
  let at = Date.parse(start);
  const waits: number[] = [];
  return {
    now: () => new Date(at),
    sleep: async (ms: number) => {
      waits.push(ms);
      at += ms;
    },
    waits,
  };
};
