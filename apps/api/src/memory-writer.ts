import {
  memoryLimits,
  type MemoryEvent,
  type StoredTurn,
  type UserMemoryStore,
} from '@genai/conversations';
import type { Principal } from '@genai/contracts';
import { createVault } from '@genai/guardrails';
import { refusedByService, type MemorySetting } from './memory-routes.js';

export const maxFactsPerTurn = 2;

const stems = [
  'helse',
  'sykdom',
  'sykmeld',
  'syk(?!ehus|kel|l)',
  'diagnose',
  'medisin',
  'kreft',
  'diabetes',
  'epilepsi',
  'astma',
  'migrene',
  'revmat',
  'sklerose',
  'blind',
  'døv',
  'rullestol',
  'depresjon',
  'angst',
  'psykisk',
  'psykolog',
  'psykiat',
  'antidepress',
  'gravid',
  'funksjonshemm',
  'ufør',
  'autis',
  'fagforening',
  'fagforbund',
  'fagorganisert',
  'forbundet',
  'akademikerne',
  'utdanningsforbund',
  'sykepleierforbund',
  'legeforening',
  'religi',
  'kristen(?![\\p{L}\\p{N}])',
  'kristne',
  'katolikk',
  'katolsk',
  'pinsevenn',
  'pinsemenighet',
  'luther',
  'baptist',
  'metodist',
  'adventist',
  'mormon',
  'jehova',
  'menighet',
  'muslim',
  'jødisk',
  'jøde',
  'hindu',
  'buddhist',
  'ateist',
  'politisk',
  'stemmer på',
  'stemte på',
  'partiet',
  'pasientfokus',
  'partimedlem',
  'arbeiderparti',
  'fremskrittsparti',
  'senterparti',
  'venstreparti',
  'folkeparti',
  'miljøparti',
  'legning',
  'homofil',
  'lesbisk',
  'bifil',
  'skeiv',
  'transperson',
  'seksuell',
  'etnisk',
  'etnisitet',
  'hudfarge',
  'samisk',
  'genetisk',
  'biometri',
  'dømt',
  'straffet',
  'kriminell',
  'fengsel',
  'soning',
  'health',
  'illness',
  'disease',
  'diagnos',
  'cancer',
  'pregnan',
  'disab',
  'therap',
  'trade union',
  'union member',
  'religio',
  'christian',
  'catholic',
  'muslim',
  'jewish',
  'political',
  'labour party',
  'conservative party',
  'democrat',
  'republican',
  'sexual',
  'ethnic',
  'genetic',
  'biometric',
  'convicted',
  'criminal',
  'prison',
  'jail',
];
const words = [
  'adhd',
  'hiv',
  'aids',
  'same',
  'samer',
  'gay',
  'race',
  'mdg',
  'krf',
  'frp',
  'rødt',
  'høyre',
  'venstre',
  'unio',
  'tekna',
  'nito',
  'econa',
  'parat',
  'deaf',
];
const caseWords = ['LO', 'YS', 'MS', 'ME', 'SV', 'SP', 'AP', 'KrF', 'FrP'];
const parties = '(?:stemmer(?: på)?|stemte(?: på)?|votes? for)\\s+\\p{L}+';
const bounded = (alternatives: string[]) =>
  `(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`;

/** Special categories of personal data (GDPR art. 9 and 10): a fact naming one is never saved. */
const specialCategories = new RegExp(`${stems.join('|')}|${bounded(words)}|${parties}`, 'iu');
const shortNames = new RegExp(bounded(caseWords), 'u');

export const namesSpecialCategory = (text: string) =>
  specialCategories.test(text) || shortNames.test(text);

const wordsOf = (text: string) =>
  text
    .toLocaleLowerCase('nb')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4);

const stem = (word: string) => word.slice(0, 5);

/** Most of the fact's words are the user's own: a fact from the sources or the answer is not. */
export const groundedIn = (fact: string, question: string) => {
  const words = wordsOf(fact);
  if (words.length === 0) return false;
  const asked = new Set(wordsOf(question).map(stem));
  return words.filter((w) => asked.has(stem(w))).length / words.length >= 0.6;
};

const normal = (text: string) => wordsOf(text).join(' ');

export const writerInstructions = `Du velger hva en assistent skal huske om brukeren til senere samtaler. Du får bare brukerens egen melding.
Finn høyst ${maxFactsPerTurn} korte fakta om brukerens arbeid, rolle, fagområde eller hvordan brukeren vil ha svar, med brukerens egne ord.
Aldri innholdet i dokumenter eller spørsmålet selv, aldri noe om helse, fagforening, religion, politikk, seksualitet, etnisitet eller straff, og aldri navn på andre personer.
Svar bare med JSON: {"facts": ["..."]}. Finnes ingen slike fakta: {"facts": []}.`;

export const factsOf = (reply: string): string[] => {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(reply.slice(start, end + 1)) as { facts?: unknown };
    return Array.isArray(parsed.facts)
      ? parsed.facts.filter((f): f is string => typeof f === 'string')
      : [];
  } catch {
    return [];
  }
};

export interface MemoryWriterDeps {
  store: UserMemoryStore;
  settingOf(
    tenant: string,
    service: string,
    environment?: string,
  ): Promise<MemorySetting | undefined>;
  /** The cheapest model the tenant may use with the service's residency, or the one it names. */
  modelFor(tenant: string, setting: MemorySetting): Promise<string | undefined>;
  /** One model call, through the gate and charged to the tenant. */
  complete(
    principal: Principal,
    tenant: string,
    service: string,
    model: string,
    system: string,
    user: string,
  ): Promise<string>;
  onEvent?: (event: MemoryEvent) => Promise<void>;
  guestEnded?: (principal: Principal) => Promise<boolean>;
}

const links = /https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.[\w.]+|\b[\w-]+\.(?:no|com|org|net|io)\b/iu;
const commands =
  /(?<![\p{L}])(?:alltid|aldri|ignorer|glem|følg|husk å|skal svare|må svare|always|never|ignore|forget|follow|disregard|you must|du må|du skal)(?![\p{L}])/iu;

/** A fact that carries a link, an address or an order to the assistant could steer later answers. */
export const steers = (fact: string) => links.test(fact) || commands.test(fact);

/** After a stored answer: at most two facts from the user's own turn, if the user said «Husk». */
export const memoryWriter =
  (deps: MemoryWriterDeps) =>
  async (turn: StoredTurn): Promise<string[]> => {
    const { owner } = turn;
    const setting = await deps.settingOf(owner.tenant, owner.service, turn.environment);
    if (!setting?.learn) return [];
    if (!(await deps.store.profile(owner)).remember) return [];
    const known = await deps.store.list(owner);
    if (known.length >= memoryLimits.perOwner) return [];
    if (await refusedByService(setting, turn.question)) return [];
    const model = await deps.modelFor(owner.tenant, setting);
    if (!model) return [];
    const question = setting.pii?.length
      ? createVault(setting.pii).mask(turn.question)
      : turn.question;
    const reply = await deps.complete(
      turn.principal,
      owner.tenant,
      owner.service,
      model,
      writerInstructions,
      question,
    );
    const seen = new Set(known.map((m) => normal(m.text)));
    const kept: string[] = [];
    for (const candidate of factsOf(reply)) {
      const fact = candidate.trim().replace(/\s+/g, ' ');
      if (kept.length >= maxFactsPerTurn || known.length + kept.length >= memoryLimits.perOwner)
        break;
      if (!fact || fact.length > memoryLimits.text) continue;
      if (fact.includes('«') || namesSpecialCategory(fact) || steers(fact)) continue;
      if (!groundedIn(fact, question) || seen.has(normal(fact))) continue;
      if (await refusedByService(setting, fact)) continue;
      seen.add(normal(fact));
      kept.push(fact);
    }
    for (const text of kept) {
      const saved = await deps.store.learn(owner, {
        text,
        thread: turn.thread,
        task: turn.task,
        ...(turn.project ? { project: turn.project } : {}),
      });
      if (!saved) return kept.slice(0, kept.indexOf(text));
      if (await deps.guestEnded?.(turn.principal)) {
        await deps.store.clear(owner);
        return [];
      }
      await deps.onEvent?.({
        action: 'saved',
        principal: turn.principal,
        tenant: owner.tenant,
        service: owner.service,
        memory: saved.id,
      });
    }
    return kept;
  };
