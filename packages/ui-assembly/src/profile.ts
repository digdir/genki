// What a host knows about its service that genki does not say: the assistant's name, its
// suggested questions, and per collection the labels of its filter fields and where a document
// lives. kunnskapsassistenten's own choices are one such profile. A layout may carry the part of
// it that is data (`ProfileData`), which fills what the host's leaves out; without either, the
// assembly uses genki's names as they come.
import {
  isDocumentLink,
  isHttpsLink,
  profileIn,
  type AssistantLayout,
  type DrawnProfile,
  type DocumentFile,
  type DocumentIdPattern,
  type FieldKind,
  type ProfileLanguage,
  type ShellProfileProps,
  type YearBounds,
} from '@genai/ui-blocks';

export type { DocumentIdPattern, YearBounds } from '@genai/ui-blocks';

/** One filter field as the reader sees it. */
export interface FieldSpec {
  id: string;
  label: string;
  /** The field's name over its row in the next look's filter, singular: «Dokumenttype». */
  heading?: string | undefined;
  kind?: FieldKind | undefined;
  /** For a field of `kind: 'year'`, the years it offers. Without it, 1900 up to this year. */
  years?: YearBounds | undefined;
  /** The values are integers on the wire; without it, as the dataset declares the field. */
  integer?: boolean | undefined;
}

export interface CorpusProfile {
  /** The collection's name in the page, «Kudos». */
  label?: string | undefined;
  description?: string | undefined;
  /** The fields offered and their order; the rest of the collection's fields are not. */
  fields?: readonly FieldSpec[] | undefined;
  /** The plural of each document type, for «Leser fra 45 778 årsrapporter». */
  typePlurals?: Readonly<Record<string, string>> | undefined;
  /** The field the document type is in, for the line above. */
  typeField?: string | undefined;
  /** Where a document lives, from its number, when the source carries no link. Goes first. */
  documentUrl?: ((documentId: string) => string | undefined) | undefined;
  /** The same as data: an address per kind of number, `{id}` where it goes. */
  documentLinks?: Readonly<Partial<Record<DocumentIdPattern, string>>> | undefined;
  /**
   * The facets that describe one document, read by its number for the line under its title in
   * «Dokumenter»: the field holding the number, and the fields to show.
   */
  about?: { idField: string; fields: readonly string[] } | undefined;
}

export interface AssistantProfile {
  /** Who answers, in the page and for a screen reader. */
  assistantName?: string | undefined;
  /** The three questions offered under the greeting. */
  suggestions?: readonly string[] | undefined;
  /** The follow-ups offered over the field after an answer. */
  followUps?: readonly string[] | undefined;
  /** Per collection, by its key. */
  corpora?: Readonly<Record<string, CorpusProfile>> | undefined;
  /**
   * Who the reader is: «Innlogget som» under the threads, or in the template's next look the name
   * on the profile button at the primary panel's foot, which opens the profile menu.
   */
  signedInAs?: string | undefined;
  /** The reader's organisation, under their name at the top of the profile menu (next look). */
  organisation?: string | undefined;
  /**
   * The host's pages in the profile menu (next look), each a link or an action, after
   * «Innstillinger». One not given is not drawn, and «Endringslogg» has its dot only when `news`
   * says something is new. `extra` holds the host's own entries, in its words, before «Logg ut».
   */
  menu?:
    Pick<ShellProfileProps, 'feedback' | 'changelog' | 'about' | 'contact' | 'extra'> | undefined;
  /**
   * «Logg ut»: the host's sign-out, a full navigation to `href`. The assembly first forgets the
   * reader's choices kept in this browser, then calls `onSignOut`. Without it, no «Logg ut» is drawn.
   */
  signOut?: { href: string; onSignOut?: (() => void) | undefined } | undefined;
  /**
   * The services the reader may switch between as variants, and whose threads are listed, when
   * more than the service's own, as kunnskapsassistenten's picker offers its family of services.
   */
  family?: ((service: string) => boolean) | undefined;
  documentFile?:
    | ((
        documentId: string,
        signal: AbortSignal,
        excerpt?: { file?: string },
      ) => Promise<DocumentFile | undefined>)
    | undefined;
  /**
   * The trials the reader may turn on in «Innstillinger», «Eksperimenter». The assembly knows what
   * kunnskapsassistenten's do: `filters-right-panel`, which puts the filter over the sources in the
   * secondary panel.
   */
  experiments?: readonly AssistantExperiment[] | undefined;
  /** The note at the foot of «Innstillinger». */
  settingsNote?: string | undefined;
}

/** genki's own trial «Tekniske detaljer»; it wins over a profile trial with the same id. */
export const technicalDetailsFlag = 'technical-details';

/**
 * genki's own trial «Notater» while the block is a first draft: where Notater is placed, it is drawn
 * only for readers who turn it on. It wins over a profile trial with the same id.
 */
export const notesFlag = 'notes';

export interface AssistantExperiment {
  id: string;
  title: string;
  description?: string | undefined;
  /** Where it is discussed, such as its issue, with the link's words. */
  href?: string | undefined;
  hrefLabel?: string | undefined;
}

/** Only what is set: an `undefined` the host passes says nothing, and fills nothing. */
const set = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string) =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/** Each collection of either, the host's fields over the layout's, one by one. */
const corporaOf = (
  host: AssistantProfile['corpora'],
  data: DrawnProfile['corpora'],
): AssistantProfile['corpora'] => {
  if (!host || !data) return host ?? data;
  const keys = [...new Set([...Object.keys(data), ...Object.keys(host)])];
  return Object.fromEntries(
    keys.map((key) => {
      const hostCorpus = own(host, key);
      const dataCorpus = own(data, key);
      return [
        key,
        hostCorpus && dataCorpus
          ? { ...dataCorpus, ...set(hostCorpus) }
          : (hostCorpus ?? dataCorpus),
      ];
    }),
  ) as AssistantProfile['corpora'];
};

// A stored layout may not have been checked: only the links the checks take are drawn.
const httpsLinks = (data: DrawnProfile): DrawnProfile => {
  const corpora = data.corpora && {
    corpora: Object.fromEntries(
      Object.entries(data.corpora).map(([key, corpus]) => [
        key,
        corpus.documentLinks
          ? {
              ...corpus,
              documentLinks: Object.fromEntries(
                Object.entries(corpus.documentLinks).filter(
                  ([, url]) => url !== undefined && isDocumentLink(url),
                ),
              ),
            }
          : corpus,
      ]),
    ),
  };
  const experiments = data.experiments && {
    experiments: data.experiments.map((experiment) =>
      experiment.href === undefined || isHttpsLink(experiment.href)
        ? experiment
        : { ...experiment, href: undefined, hrefLabel: undefined },
    ),
  };
  return { ...data, ...corpora, ...experiments };
};

/**
 * The profile a layout is drawn with: the host's, the layout's own filling what it leaves out.
 * What the host sets wins whole, an empty list too; each collection is filled value by value.
 */
export const profileOf = (
  layout: Pick<AssistantLayout, 'profile'>,
  host?: AssistantProfile,
  language: ProfileLanguage = 'nb',
): AssistantProfile | undefined => {
  if (!layout.profile) return host;
  const data = httpsLinks(profileIn(layout.profile, language));
  if (!host) return data;
  const corpora = corporaOf(host.corpora, data.corpora);
  return { ...data, ...set(host), ...(corpora ? { corpora } : {}) };
};
