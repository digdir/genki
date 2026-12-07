import type { UiText } from '@genai/contracts';
import { serviceFactsToolRef, sourceFactsToolRef } from '@genai/strategy-agent-loop';
import { stateAccountsToolRef } from './state-accounts-tool.js';
import { stateOrganisationToolRef } from './state-organisation-tool.js';
import { stortingetToolRef } from './stortinget-tool.js';

/** What a service must have before a platform tool can answer anything. */
export type PlatformToolNeed = 'dataset';

/**
 * A tool the platform itself runs, which a service adds by its ref in `spec.tools` (#669). This
 * list seeds the definition check's tool map and is what the builder and its assistant offer, so
 * what a definition accepts and what the builder lists cannot drift apart.
 */
export interface PlatformTool {
  ref: string;
  name: UiText;
  /** One line on what it answers. */
  description: UiText;
  /** The strategies that call tools and so can use it. */
  strategies: string[];
  needs: PlatformToolNeed[];
}

const toolStrategies = ['agent-loop', 'step-flow'];

export const platformTools: readonly PlatformTool[] = [
  {
    ref: sourceFactsToolRef,
    name: { nb: 'Fakta om kildene', en: 'Source facts' },
    description: {
      nb: 'Hvor mange dokumenter kildene har, når de sist ble hentet, de nyeste dokumentene og verdiene i filtrene.',
      en: 'How many documents the sources hold, when they were last imported, the newest documents and the values of the filters.',
    },
    strategies: toolStrategies,
    needs: ['dataset'],
  },
  {
    ref: serviceFactsToolRef,
    name: { nb: 'Fakta om tjenesten', en: 'Service facts' },
    description: {
      nb: 'Navnet, eieren, versjonen, miljøet, modellen og risikonivået til tjenesten.',
      en: "The service's name, owner, version, environment, model and risk class.",
    },
    strategies: toolStrategies,
    needs: [],
  },
  {
    ref: stateOrganisationToolRef,
    name: { nb: 'Statens organisasjon', en: 'State organisation' },
    description: {
      nb: 'Enhetene under eller over en statlig virksomhet, og enheter etter navn, fra Enhetsregisteret.',
      en: 'The units under or over a state agency, and units by name, from the Central Coordinating Register.',
    },
    strategies: toolStrategies,
    needs: [],
  },
  {
    ref: stateAccountsToolRef,
    name: { nb: 'Statsregnskapet', en: 'State accounts' },
    description: {
      nb: 'Summer fra statsregnskapet hos DFØ, og en posts bevilgning mot det som er brukt.',
      en: "Sums from DFØ's state accounts, and a post's appropriation against what was spent.",
    },
    strategies: toolStrategies,
    needs: [],
  },
  {
    ref: stortingetToolRef,
    name: { nb: 'Stortinget', en: 'Stortinget' },
    description: {
      nb: 'Stortingets saker med komité og voteringer, og skriftlige spørsmål med statsrådens svar, fra data.stortinget.no.',
      en: "Stortinget's cases with their committee and votes, and written questions with the minister's answer, from data.stortinget.no.",
    },
    strategies: toolStrategies,
    needs: [],
  },
];
