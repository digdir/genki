import { accountsMonthUrl, accountsYearUrl } from './state-accounts.js';
import { appropriationsUrl } from './state-accounts-rows.js';
import { zipOf } from './state-register.test-utils.js';
import type { GuardedRequest } from './exchange-rates.js';

/** Small copies of DFØ's files, with every column the real ones have, for the numbers tool's tests. */

const accountsHeader = [
  'År',
  'Periode',
  'Konto_no',
  'Konto',
  'Programområde_id',
  'Programområde',
  'Programkategori_id',
  'Programkategori',
  'Fagdepartement_id',
  'Fagdepartement',
  'Kapittel_id',
  'Kapittel',
  'Post_id',
  'Post',
  'Post_type',
  'Kontoklasse_id',
  'Kontoklasse',
  'Kontogruppe_id',
  'Kontogruppe',
  'Artskonto_id',
  'Artskonto',
  'Fagdepartement_Virksomhet_id',
  'Fagdepartement_Virksomhet',
  'Virksomhet_id',
  'Virksomhet',
  'Regnskapsfører_id',
  'Regnskapsfører',
  'Beløp',
];

export interface FixtureRow {
  period: string;
  agency: readonly [string, string];
  agencyMinistry: readonly [string, string];
  budgetMinistry?: readonly [string, string];
  chapter?: readonly [string, string];
  post?: readonly [string, string];
  account: readonly [string, string];
  group: readonly [string, string];
  accountClass: readonly [string, string];
  amount: string;
}

const quoted = (fields: string[]) => fields.map((f) => `"${f}"`).join(';');

export const accountsLine = (r: FixtureRow) =>
  quoted([
    r.period.slice(0, 4),
    r.period,
    r.post?.[0] ?? '810203',
    r.post?.[1] ?? 'Kapitalkonto',
    '01',
    'Digitalisering og forvaltning',
    '0140',
    'Forvaltningsutvikling',
    r.budgetMinistry?.[0] ?? '',
    r.budgetMinistry?.[1] ?? '',
    r.chapter?.[0] ?? ' ',
    r.chapter?.[1] ?? '',
    r.post?.[0] ?? ' ',
    r.post?.[1] ?? '',
    r.chapter ? 'Utgifter til drift' : '',
    r.accountClass[0],
    r.accountClass[1],
    r.group[0],
    r.group[1],
    r.account[0],
    r.account[1],
    r.agencyMinistry[0],
    r.agencyMinistry[1],
    r.agency[0],
    r.agency[1],
    r.agency[0],
    r.agency[1],
    r.amount,
  ]);

export const accountsFile = (rows: FixtureRow[], header = accountsHeader) =>
  [quoted(header), ...rows.map(accountsLine)].join('\r\n') + '\r\n';

export const dfd = ['15', 'Digitaliserings- og forvaltningsdepartementet'] as const;
export const kdd = ['13', 'Kommunal- og distriktsdepartementet'] as const;
export const aid = ['09', 'Arbeids- og inkluderingsdepartementet'] as const;
export const bfd = ['11', 'Barne- og familiedepartementet'] as const;
export const kd = ['02', 'Kunnskapsdepartementet'] as const;
export const digdir = ['991825827', 'Digitaliseringsdirektoratet'] as const;
export const nav = ['889640782', 'Arbeids- og velferdsetaten'] as const;
export const lanekassen = ['960885406', 'Statens lånekasse for utdanning'] as const;
export const ch1540 = ['1540', 'Digitaliseringsdirektoratet'] as const;
export const ch4540 = ['4540', 'Digitaliseringsdirektoratet'] as const;
export const ch2530 = ['2530', 'Foreldrepenger'] as const;
export const p154001 = ['154001', 'Driftsutgifter'] as const;
export const p154023 = ['154023', 'Utvikling og forvaltning av nasjonale fellesløsninger'] as const;
export const p454003 = ['454003', 'Diverse inntekter'] as const;
export const p253070 = ['253070', 'Foreldrepenger ved fødsel'] as const;
const g67 = ['67', 'Kjøp av konsulenttjenester og andre fremmede tjenester'] as const;
const g50 = ['50', 'Lønn fast ansatte'] as const;
const g31 = ['31', 'Salgsinntekt'] as const;
const g23 = ['23', 'Kortsiktige lån, obligasjonslån og gjeld til finansinstitusjoner'] as const;
const c6 = ['6', 'Annen driftskostnad'] as const;
const c5 = ['5', 'Lønnskostnad'] as const;
const c3 = ['3', 'Salgs- og driftsinntekt'] as const;
const c2 = ['2', 'Statens kapital og gjeld'] as const;
export const a670 = ['670', 'Konsulenttjenester innen økonomi, revisjon og juss'] as const;
export const a671 = [
  '671',
  'Konsulenttjenester til utvikling av programvare, IKT-løsninger mv.',
] as const;
export const a674 = ['674', 'Innleie av vikarer'] as const;
const a501 = ['501', 'Lønn fast ansatte, fortsettelse'] as const;
const a310 = ['310', 'Salgsinntekt, avgiftspliktig'] as const;
const a238 = ['238', 'Andre forpliktelser (kapitalregnskapet)'] as const;

const digdirRow = (
  period: string,
  post: readonly [string, string],
  account: readonly [string, string],
  amount: string,
): FixtureRow => ({
  period,
  agency: digdir,
  agencyMinistry: dfd,
  budgetMinistry: dfd,
  chapter: post[0].startsWith('4540') ? ch4540 : ch1540,
  post,
  account,
  group: account[0] === '310' ? g31 : account[0] === '501' ? g50 : g67,
  accountClass: account[0] === '310' ? c3 : account[0] === '501' ? c5 : c6,
  amount,
});

/** NAV books on BFD's chapter 2530 though it belongs to AID: budget and agency ministries differ. */
const navRow = (period: string, amount: string): FixtureRow => ({
  period,
  agency: nav,
  agencyMinistry: aid,
  budgetMinistry: bfd,
  chapter: ch2530,
  post: p253070,
  account: a501,
  group: g50,
  accountClass: c5,
  amount,
});

/** A capital account's row: no chapter, no post, no budget ministry. */
const capitalRow = (period: string, amount: string): FixtureRow => ({
  period,
  agency: lanekassen,
  agencyMinistry: kd,
  account: a238,
  group: g23,
  accountClass: c2,
  amount,
});

export const rows2023: FixtureRow[] = [
  {
    ...digdirRow('202303', p154001, a670, '1000000,500'),
    agencyMinistry: kdd,
    budgetMinistry: kdd,
  },
  {
    ...digdirRow('202311', p154023, a671, '2500000,000'),
    agencyMinistry: kdd,
    budgetMinistry: kdd,
  },
  { ...digdirRow('202312', p154001, a501, '300,250'), agencyMinistry: kdd, budgetMinistry: kdd },
  navRow('202312', '5000000,000'),
];

export const rows2024: FixtureRow[] = [
  digdirRow('202401', p154001, a670, '1200000,330'),
  digdirRow('202402', p154023, a671, '3400000,670'),
  digdirRow('202402', p154023, a671, '-100000,000'),
  digdirRow('202405', p154001, a674, '50000,000'),
  digdirRow('202406', p154001, a501, '700000,010'),
  digdirRow('202412', p454003, a310, '-37138585,620'),
  digdirRow('202412', p154023, a670, ',500'),
  navRow('202407', '27300000000,000'),
  capitalRow('202401', '-4459227088,440'),
];

/** Chapter 0020 and post 002001: codes under 1000 keep their leading zeros in DFØ's files. */
export const smk = ['971524960', 'Statsministerens kontor'] as const;
export const smkMinistry = ['20', 'Statsministerens kontor'] as const;
export const ch0020 = ['0020', 'Statsministerens kontor'] as const;
export const p002001 = ['002001', 'Driftsutgifter'] as const;
export const smkRow = (period: string, amount: string): FixtureRow => ({
  period,
  agency: smk,
  agencyMinistry: smkMinistry,
  budgetMinistry: smkMinistry,
  chapter: ch0020,
  post: p002001,
  account: a670,
  group: g67,
  accountClass: c6,
  amount,
});

/** 2025 up to September: no December yet. */
export const rows2025: FixtureRow[] = [
  digdirRow('202503', p154001, a670, '900000,000'),
  navRow('202509', '2000000,000'),
];

const appropriationsHeader = [
  'År',
  'Periode',
  'Tildelings_periode',
  'Programområde_id',
  'Programområde',
  'Programkategori_id',
  'Programkategori',
  'Fagdepartement_id',
  'Fagdepartement',
  'Kapittel_id',
  'Kapittel',
  'Post_id',
  'Post',
  'Post_type',
  'Bevilgning_beløp',
  'Bevilgning_overføres_beløp',
  'Bevilgning_overført_beløp',
  'Bevilgning',
];

export const appropriationLine = (
  year: string,
  grant: string,
  post: readonly [string, string],
  amounts: readonly [string, string, string],
  decision: string,
  ministry: readonly [string, string] = dfd,
) =>
  quoted([
    year,
    `${year}01`,
    grant,
    '01',
    'Digitalisering og forvaltning',
    '0140',
    'Forvaltningsutvikling',
    ministry[0],
    ministry[1],
    post[0].slice(0, 4),
    post[0].startsWith('4540') ? ch4540[1] : ch1540[1],
    post[0],
    post[1],
    'Utgifter til drift',
    ...amounts,
    decision,
  ]);

/** Chapter 1540 post 23 in 2024 as DFØ's file has it: 422.3 + 108.4 + 4.1, 67.6 carried out. */
export const appropriationLines = [
  appropriationLine(
    '2024',
    '202401',
    p154023,
    ['4094000,000', ',000', '4094000,000'],
    'Overfort fra 2023',
  ),
  appropriationLine(
    '2024',
    '202401',
    p154023,
    [',000', '67625000,000', ',000'],
    'Overfores til 2025',
  ),
  appropriationLine(
    '2024',
    '202401',
    p154023,
    ['422308000,000', ',000', ',000'],
    '2024.01.01 Saldert budsjett 2024',
  ),
  appropriationLine(
    '2024',
    '202405',
    p154023,
    ['108448000,000', ',000', ',000'],
    '2024.05.14 Prp: p104/23-24 i447/23-24',
  ),
  appropriationLine(
    '2024',
    '202401',
    p454003,
    ['2285000,000', ',000', ',000'],
    '2024.01.01 Saldert budsjett 2024',
  ),
  appropriationLine(
    '2023',
    '202301',
    p154023,
    ['400000000,000', ',000', ',000'],
    '2023.01.01 Saldert budsjett 2023',
    kdd,
  ),
];

export const appropriationsFile = (lines = appropriationLines, header = appropriationsHeader) =>
  [quoted(header), ...lines].join('\r\n') + '\r\n';

const monthCsv = [
  '"År";"Periode";"Konto_no";"Fagdepartement_id";"Fagdepartement";"Fagdepartement_Virksomhet_id";"Fagdepartement_Virksomhet";"Virksomhet_id";"Virksomhet";"Beløp"',
  `"2025";"202509";"1";"15";"${dfd[1]}";"15";"${dfd[1]}";"${digdir[0]}";"${digdir[1]}";"100"`,
].join('\r\n');

/** What statsregnskapet.dfo.no serves, by URL; a test changes a file by replacing its entry. */
export const dfoFiles = (): Record<string, Uint8Array> => ({
  [accountsMonthUrl]: zipOf('statsregnskapet_siste_maaned.csv', monthCsv),
  [accountsYearUrl(2023)]: zipOf('statsregnskapet_aar_2023.csv', accountsFile(rows2023)),
  [accountsYearUrl(2024)]: zipOf('statsregnskapet_aar_2024.csv', accountsFile(rows2024)),
  [accountsYearUrl(2025)]: zipOf('statsregnskapet_aar_2025.csv', accountsFile(rows2025)),
  [appropriationsUrl]: zipOf('bevilgninger_full_historikk.csv', appropriationsFile()),
});

/** A guard that serves `files`, counts what it was asked for, and fails a URL in `failing`. */
export const dfoGuard = (files: Record<string, Uint8Array>, failing = new Set<string>()) => {
  const asked: string[] = [];
  const guard: GuardedRequest = {
    request: async (_hosts, url) => {
      asked.push(url);
      const bytes = files[url];
      if (failing.has(url) || !bytes) return { status: failing.has(url) ? 503 : 404, body: '' };
      return { status: 200, body: '', bytes };
    },
  };
  return { guard, asked };
};
