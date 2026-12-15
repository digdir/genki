import { defineCatalogue, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nb = defineCatalogue({
  host: {
    loading: 'Laster …',
    notFound: 'Her er det ingen assistent.',
    notFoundDetail: 'Adressen er ikke koblet til noen tjeneste i genki.',
    failed: 'Assistenten kunne ikke lastes. Prøv igjen om litt.',
    home: 'Assistenten',
    signIn: 'Logg inn',
    signInTitle: 'Logg inn på Genki',
    signInLead: 'For å bruke {name} må du logge inn med Ansattporten.',
    signInFailed: 'Innloggingen mislyktes. Prøv igjen.',
    signInUnavailable: 'Innlogging er ikke satt opp her.',
    signOut: 'Logg ut',
    signedIn: 'Innlogget',
    signedOutTitle: 'Du er logget ut',
    signInAgain: 'Logg inn igjen',
    noLayout: 'Tjenesten har ikke noe oppsett for assistenten.',
    pageMissing: 'Siden finnes ikke.',
    backTo: 'Tilbake til {name}',
    guestLine: 'Du er gjest. Tjenesten tilhører {owner}.',
    guestLineNoOwner: 'Du er gjest i denne tjenesten.',
    previewOnlyFramed: 'Forhåndsvisningen vises bare i portalen.',
    previewOnlyFramedDetail: 'Åpne tjenesten i portalen, og velg «Prøv» i Utforming.',
    previewMain: 'Tjenesten i forhåndsvisningen',
  },
});

export const en = {
  host: {
    loading: 'Loading …',
    notFound: 'There is no assistant here.',
    notFoundDetail: 'This address is not linked to a service in genki.',
    failed: 'The assistant could not be loaded. Please try again shortly.',
    home: 'The assistant',
    signIn: 'Log in',
    signInTitle: 'Log in to Genki',
    signInLead: 'To use {name}, you need to log in with Ansattporten.',
    signInFailed: 'Logging in failed. Please try again.',
    signInUnavailable: 'Logging in is not set up here.',
    signOut: 'Log out',
    signedIn: 'Signed in',
    signedOutTitle: 'You are logged out',
    signInAgain: 'Log in again',
    noLayout: 'The service has no layout for the assistant.',
    pageMissing: 'The page does not exist.',
    backTo: 'Back to {name}',
    guestLine: 'You are a guest. The service belongs to {owner}.',
    guestLineNoOwner: 'You are a guest in this service.',
    previewOnlyFramed: 'The preview is shown only in the portal.',
    previewOnlyFramedDetail: 'Open the service in the portal, and choose «Try» in Design.',
    previewMain: 'The service in the preview',
  },
} satisfies Translation<typeof nb>;

export const { useT } = defineTranslations({ nb, en });
