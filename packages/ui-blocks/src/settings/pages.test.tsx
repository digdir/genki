// @vitest-environment jsdom
import { inEnglish } from '@genai/i18n/react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SettingsExperiment } from './Choices.js';
import { generalRowsOf } from './general.js';
import { ColorSchemeToggle } from './Settings.js';
import { SettingsMenu, settingsPageIds } from './SettingsMenu.js';
import {
  SettingsAboutYou,
  SettingsBeta,
  SettingsGeneral,
  SettingsPrivacy,
} from './SettingsPages.js';

afterEach(cleanup);

const nothingYet = () => screen.queryByText('Ingen valg her ennå.');
const notice = () => document.querySelector('.uib-settings-page-notice');
const lead = () => document.querySelector('.uib-settings-page-lead')?.textContent;
const answerLanguage = { value: 'nb' as const, onChange: () => {} };
const colorScheme = { value: 'auto' as const, onChange: () => {} };
const rowTitles = () =>
  [...document.querySelectorAll('.uib-settings-row-title, .uib-settings-row .ds-label')].map(
    (title) => title.textContent,
  );

describe('the settings menu', () => {
  const pages = settingsPageIds.map((id) => ({ id }));

  it('names the four pages in the boards’ order, each with its line under it', () => {
    render(<SettingsMenu onChange={() => {}} pages={pages} value="general" />);
    const list = screen.getByRole('list', { name: 'Sidene i innstillingene' });
    expect(
      within(list)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      'Generelt',
      'Om degRolle og kontekst',
      'Beta-funksjonerPrøv før de er ferdige',
      'Personvern og dataLagring og sletting',
    ]);
  });

  it('marks the page on screen, and reports the reader’s choice', () => {
    const onChange = vi.fn<(id: string) => void>();
    render(<SettingsMenu onChange={onChange} pages={pages} value="beta" />);
    const current = screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-current'));
    expect(current.map((b) => [b.textContent, b.getAttribute('aria-current')])).toEqual([
      ['Beta-funksjonerPrøv før de er ferdige', 'page'],
    ]);
    fireEvent.click(screen.getByRole('button', { name: /^Om deg/ }));
    expect(onChange).toHaveBeenLastCalledWith('about-you');
  });

  it('draws a badge only for a count over 0, and says the count in words too', () => {
    const { rerender } = render(
      <SettingsMenu onChange={() => {}} pages={[{ id: 'beta', badge: 2 }]} value="general" />,
    );
    const button = screen.getByRole('button', {
      // jsdom trims each element's words; a browser keeps the space.
      name: /^Beta-funksjoner ?\(2 slått på\)$/,
      description: 'Prøv før de er ferdige',
    });
    expect(button.querySelector('.ds-badge')?.getAttribute('aria-hidden')).toBe('true');
    rerender(
      <SettingsMenu onChange={() => {}} pages={[{ id: 'beta', badge: 0 }]} value="general" />,
    );
    expect(document.querySelector('.ds-badge')).toBeNull();
  });

  it('offers «Tilbake til trådene» only with an address, and hands a plain click to the host', () => {
    const { rerender } = render(<SettingsMenu onChange={() => {}} pages={pages} value="general" />);
    expect(screen.queryByRole('link', { name: 'Tilbake til trådene' })).toBeNull();
    const onBack = vi.fn();
    rerender(
      <SettingsMenu
        backHref="/?t=abc"
        onBack={onBack}
        onChange={() => {}}
        pages={pages}
        value="general"
      />,
    );
    const back = screen.getByRole('link', { name: 'Tilbake til trådene' });
    expect(back.getAttribute('href')).toBe('/?t=abc');
    expect(fireEvent.click(back)).toBe(false);
    expect(onBack).toHaveBeenCalledOnce();
    // A click for a new tab is the browser's.
    expect(fireEvent.click(back, { ctrlKey: true })).toBe(true);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('names under «Generelt» only the rows the page draws, in its order', () => {
    const { rerender } = render(
      <SettingsMenu
        onChange={() => {}}
        pages={[{ id: 'general', rows: ['colorScheme'] }]}
        value="general"
      />,
    );
    expect(screen.getByRole('button', { name: 'Generelt', description: 'Utseende' })).toBeTruthy();
    rerender(
      <SettingsMenu
        onChange={() => {}}
        pages={[{ id: 'general', rows: ['colorScheme', 'answerLanguage', 'answerLength'] }]}
        value="general"
      />,
    );
    expect(
      screen.getByRole('button', {
        name: 'Generelt',
        description: 'Språk, svarlengde, utseende',
      }),
    ).toBeTruthy();
  });

  it('promises nothing under «Generelt» when the host does not say what the page draws', () => {
    render(<SettingsMenu onChange={() => {}} pages={[{ id: 'general' }]} value="general" />);
    expect(screen.getByRole('button', { name: 'Generelt' }).hasAttribute('aria-describedby')).toBe(
      false,
    );
  });

  it('takes a host’s own page by its words', () => {
    render(
      <SettingsMenu
        onChange={() => {}}
        pages={[{ id: 'tilgang', title: 'Tilgang', summary: 'Hvem som ser hva' }]}
        value="tilgang"
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Tilgang', description: 'Hvem som ser hva' }),
    ).toBeTruthy();
  });
});

describe('the colour scheme choice on a settings page', () => {
  it('says «Lyst», «Mørkt» and «Følg systemet» in words alone, at the text’s size, named by its row', () => {
    render(
      <>
        <span id="row">Utseende</span>
        <ColorSchemeToggle labelledBy="row" look="full" onChange={() => {}} value="auto" />
      </>,
    );
    const group = screen.getByRole('group', { name: 'Utseende' });
    expect(group.hasAttribute('data-size')).toBe(false);
    const items = within(group).getAllByRole('radio');
    expect(items.map((item) => item.closest('label')?.textContent)).toEqual([
      'Lyst',
      'Mørkt',
      'Følg systemet',
    ]);
    expect(group.querySelector('svg')).toBeNull();
    expect(items.filter((item) => (item as HTMLInputElement).checked)).toHaveLength(1);
  });
});

describe('«Generelt»', () => {
  it('draws only «Utseende» when the colour scheme is all the host can keep, with no info box', () => {
    const onChange = vi.fn();
    render(<SettingsGeneral colorScheme={{ value: 'dark', onChange }} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Generelt' })).toBeTruthy();
    expect(rowTitles()).toEqual(['Utseende']);
    expect(notice()).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Lyst' }));
    expect(onChange).toHaveBeenLastCalledWith('light');
  });

  it('draws each choice the host can honour in the boards’ order, and the info box with an answer choice', () => {
    const onLength = vi.fn();
    render(
      <SettingsGeneral
        answerLanguage={{ value: 'nb', onChange: () => {} }}
        answerLength={{ value: 'normal', onChange: onLength }}
        colorScheme={{ value: 'auto', onChange: () => {} }}
        openWith={{ value: 'new', onChange: () => {} }}
        textSize={{ value: 'standard', onChange: () => {} }}
      />,
    );
    expect(rowTitles()).toEqual([
      'Språk i svarene',
      'Svarlengde',
      'Når du åpner tjenesten',
      'Utseende',
      'Tekststørrelse',
    ]);
    expect(notice()?.textContent).toContain('Gjelder hele tjenesten.');
    const length = screen.getByRole('group', { name: 'Svarlengde' });
    expect(length.getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.click(within(length).getByRole('radio', { name: 'Utfyllende' }));
    expect(onLength).toHaveBeenLastCalledWith('long');
  });

  it('draws the service’s language first, in the slot of the boards’ language row, with the platform’s locales', () => {
    const onLanguage = vi.fn();
    render(
      <SettingsGeneral
        language={{ value: 'nb', onChange: onLanguage }}
        colorScheme={{ value: 'auto', onChange: () => {} }}
      />,
    );
    expect(rowTitles()).toEqual(['Språk', 'Utseende']);
    const language = screen.getByRole('group', { name: 'Språk' });
    expect(within(language).getAllByRole('radio')).toHaveLength(2);
    expect(within(language).getByRole('radio', { name: 'Bokmål' })).toBeTruthy();
    fireEvent.click(within(language).getByRole('radio', { name: 'Engelsk' }));
    expect(onLanguage).toHaveBeenLastCalledWith('en');
    expect(lead()).toBe('Språket i tjenesten og hvordan tjenesten ser ut.');
    expect(notice()).toBeNull();
  });

  it('names a language once in the menu’s line when both language rows are drawn', () => {
    render(
      <SettingsMenu
        onChange={() => {}}
        pages={[
          {
            id: 'general',
            rows: generalRowsOf({ language: answerLanguage, answerLanguage, colorScheme }),
          },
        ]}
        value="general"
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Generelt', description: 'Språk, utseende' }),
    ).toBeTruthy();
  });

  it('says there is nothing to choose rather than draw a dead control', () => {
    render(<SettingsGeneral />);
    expect(nothingYet()).toBeTruthy();
    expect(screen.queryAllByRole('radio')).toEqual([]);
  });

  it('says in its lead only what its rows offer', () => {
    render(<SettingsGeneral colorScheme={{ value: 'dark', onChange: () => {} }} />);
    expect(lead()).toBe('Hvordan tjenesten ser ut.');
  });

  it('names every row it draws in its lead, in the boards’ order', () => {
    render(
      <SettingsGeneral
        answerLanguage={{ value: 'nb', onChange: () => {} }}
        answerLength={{ value: 'normal', onChange: () => {} }}
        colorScheme={{ value: 'auto', onChange: () => {} }}
        openWith={{ value: 'new', onChange: () => {} }}
        textSize={{ value: 'standard', onChange: () => {} }}
      />,
    );
    expect(lead()).toBe(
      'Språket i svarene, hvor lange svarene er, hvor du starter, hvordan tjenesten ser ut og hvor stor teksten er.',
    );
  });

  it('has no lead when it draws none of its own rows', () => {
    render(
      <SettingsGeneral>
        <p>Vertens egen rad</p>
      </SettingsGeneral>,
    );
    expect(lead()).toBeUndefined();
  });

  it('says its lead and the menu’s line in English on an English page', () => {
    render(
      inEnglish(
        <>
          <SettingsMenu
            onChange={() => {}}
            pages={[{ id: 'general', rows: generalRowsOf({ answerLanguage, colorScheme }) }]}
            value="general"
          />
          <SettingsGeneral answerLanguage={answerLanguage} colorScheme={colorScheme} />
        </>,
      ),
    );
    expect(
      screen.getByRole('button', { name: 'General', description: 'Language, appearance' }),
    ).toBeTruthy();
    expect(lead()).toBe('The language of the answers and how the service looks.');
  });
});

describe('«Om deg»', () => {
  it('shows the reader’s name and organisation from the sign-in, locked, and promises nothing more', () => {
    render(<SettingsAboutYou name="Kari Marie Nordmann" organisation="Digdir" />);
    const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Navn' });
    expect(name.value).toBe('Kari Marie Nordmann');
    expect(name.readOnly).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Virksomhet' }).readOnly).toBe(
      true,
    );
    expect(screen.getByText('Fra innloggingen. Kan ikke endres her.')).toBeTruthy();
    // Nothing tailors the answers yet, so neither the line nor the box says it does.
    expect(screen.queryByText(/bruker når den svarer/)).toBeNull();
    expect(notice()).toBeNull();
  });

  it('draws what tailors the answers only with its handler, and the line and box with it', () => {
    const role = vi.fn();
    const onRemove = vi.fn();
    const onForget = vi.fn();
    render(
      <SettingsAboutYou
        memories={{
          groups: [
            {
              title: 'Arbeidet ditt',
              items: [{ id: 'm1', text: 'Jobber med KI.', thread: 'Hindre', when: '2. okt.' }],
            },
          ],
          onForget,
        }}
        note={{ value: '', onChange: () => {} }}
        remember={{ on: true, onChange: () => {} }}
        role={{ value: 'Rådgiver', onChange: role }}
        subjects={{ values: ['Digitalisering'], onAdd: () => {}, onRemove }}
      />,
    );
    expect(screen.getByText('Det assistenten vet om deg, og bruker når den svarer.')).toBeTruthy();
    expect(notice()?.textContent).toContain('Brukes til å tilpasse svarene.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Rolle' }), {
      target: { value: 'Seniorrådgiver' },
    });
    expect(role).toHaveBeenLastCalledWith('Seniorrådgiver');
    fireEvent.click(screen.getByRole('button', { name: 'Fjern Digitalisering' }));
    expect(onRemove).toHaveBeenLastCalledWith('Digitalisering');
    expect(screen.getByRole('switch', { name: 'Husk ting fra tidligere tråder' })).toBeTruthy();
    expect(screen.getByText('Fra tråden «Hindre» · 2. okt.')).toBeTruthy();
    // «Endre» only with its handler; «Glem» named by what it forgets.
    expect(screen.queryByRole('button', { name: /^Endre/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Glem: Jobber med KI.' }));
    expect(onForget).toHaveBeenLastCalledWith('m1');
  });

  it('changes a memory in place with «Endre», and saves only on «Lagre»', () => {
    const onEdit = vi.fn();
    render(
      <SettingsAboutYou
        memories={{
          groups: [{ title: 'Fra tråder', items: [{ id: 'm1', text: 'Jobber med KI.' }] }],
          onForget: () => {},
          onEdit,
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Endre: Jobber med KI.' }));
    const field = screen.getByRole('textbox', { name: 'Endre minnet' });
    fireEvent.change(field, { target: { value: 'Jobber med KI i staten.' } });
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    expect(onEdit).toHaveBeenLastCalledWith('m1', 'Jobber med KI i staten.');
    expect(screen.queryByRole('textbox', { name: 'Endre minnet' })).toBeNull();
  });

  it('forgets everything only after «Glem alt» is confirmed', () => {
    const onForgetAll = vi.fn();
    render(
      <SettingsAboutYou
        memories={{
          groups: [{ title: 'Fra tråder', items: [{ id: 'm1', text: 'Jobber med KI.' }] }],
          onForget: () => {},
          onForgetAll,
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    expect(onForgetAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Avbryt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    expect(onForgetAll).toHaveBeenCalledTimes(1);
  });

  it('adds a subject typed in place, and promises nothing about the sources', () => {
    const onAdd = vi.fn();
    render(<SettingsAboutYou subjects={{ values: [], onAdd, onRemove: () => {} }} />);
    expect(screen.queryByText(/prioriterer kilder/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Legg til' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Nytt fagområde' }), {
      target: { value: 'Datadeling' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Legg til' }));
    expect(onAdd).toHaveBeenLastCalledWith('Datadeling');
  });

  it('says there is nothing to choose without a reader', () => {
    render(<SettingsAboutYou />);
    expect(nothingYet()).toBeTruthy();
  });
});

describe('«Beta-funksjoner»', () => {
  const trials = (on: readonly boolean[]): SettingsExperiment[] =>
    on.map((one, i) => ({ id: `t${i}`, title: `Forsøk ${i}`, on: one }));

  it('lists the host’s trials, each a switch, with how many are on and «Slå av alle»', () => {
    const onChange = vi.fn();
    const onAllOff = vi.fn();
    render(
      <SettingsBeta
        experiments={trials([true, false, true])}
        onAllOff={onAllOff}
        onExperimentChange={onChange}
      />,
    );
    expect(document.querySelector('.uib-settings-count')?.textContent).toContain('2 av 3 slått på');
    expect(notice()?.textContent).toContain('Ting vi tester.');
    const switches = screen.getAllByRole<HTMLInputElement>('switch');
    expect(switches.map((one) => one.checked)).toEqual([true, false, true]);
    fireEvent.click(screen.getByRole('switch', { name: 'Forsøk 1' }));
    expect(onChange).toHaveBeenLastCalledWith('t1', true);
    fireEvent.click(screen.getByRole('button', { name: 'Slå av alle' }));
    expect(onAllOff).toHaveBeenCalledOnce();
  });

  it('offers «Slå av alle» only while one is on', () => {
    render(
      <SettingsBeta
        experiments={trials([false, false])}
        onAllOff={() => {}}
        onExperimentChange={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Slå av alle' })).toBeNull();
  });

  it('asks for feedback only where the host has somewhere to send it', () => {
    const { rerender } = render(<SettingsBeta />);
    expect(screen.queryByText('Si hva du synes')).toBeNull();
    expect(nothingYet()).toBeTruthy();
    rerender(<SettingsBeta feedback={{ href: '/tilbakemelding' }} />);
    expect(screen.getByRole('heading', { name: 'Si hva du synes' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Gi tilbakemelding' }).getAttribute('href')).toBe(
      '/tilbakemelding',
    );
  });
});

describe('«Personvern og data»', () => {
  it('says there is nothing to choose while the service keeps no such choice', () => {
    render(<SettingsPrivacy corpus="Kudos" />);
    expect(screen.getByRole('heading', { level: 1, name: 'Personvern og data' })).toBeTruthy();
    expect(nothingYet()).toBeTruthy();
    expect(notice()).toBeNull();
  });

  it('draws each part the host can honour, and the box names the collection', () => {
    const keep = vi.fn();
    const stop = vi.fn();
    const clear = vi.fn();
    render(
      <SettingsPrivacy
        clearHistory={{ onClear: clear }}
        corpus="Kudos"
        download={{ href: '/eksport.zip' }}
        improve={{ on: false, onChange: () => {} }}
        keepThreads={{ value: 60, onChange: keep }}
        shared={{
          threads: [{ id: 's1', title: 'KI i årsrapportene', detail: 'Delt med lenke' }],
          onStopSharing: stop,
        }}
      />,
    );
    expect(notice()?.textContent).toContain('Dokumentene i Kudos er offentlige.');
    const days = screen.getByRole('group', { name: 'Lagre tråder' });
    expect(within(days).getByRole<HTMLInputElement>('radio', { name: '60 dager' }).checked).toBe(
      true,
    );
    fireEvent.click(within(days).getByRole('radio', { name: '90 dager' }));
    expect(keep).toHaveBeenLastCalledWith(90);
    fireEvent.click(screen.getByRole('button', { name: 'Slutt å dele: KI i årsrapportene' }));
    expect(stop).toHaveBeenLastCalledWith('s1');
    expect(screen.getByRole('link', { name: 'Last ned' }).getAttribute('href')).toBe(
      '/eksport.zip',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Slett historikk' }));
    expect(clear).toHaveBeenCalledOnce();
  });
});

describe('the host’s note on a settings page', () => {
  const note = 'Valgene huskes i denne nettleseren.';
  const page = () => document.querySelector('.uib-settings-page');

  it('ends each page with the host’s note, under the rows, as quiet small text', () => {
    const pages = [
      <SettingsGeneral
        colorScheme={{ value: 'auto', onChange: () => {} }}
        key="general"
        settingsNote={note}
      />,
      <SettingsAboutYou key="about-you" name="Kari Marie Nordmann" settingsNote={note} />,
      <SettingsBeta
        experiments={[{ id: 't0', title: 'Forsøk 0', on: false }]}
        key="beta"
        onExperimentChange={() => {}}
        settingsNote={note}
      />,
      <SettingsPrivacy
        improve={{ on: false, onChange: () => {} }}
        key="privacy"
        settingsNote={note}
      />,
    ];
    for (const drawn of pages) {
      render(drawn);
      const last = page()?.lastElementChild;
      expect(last?.textContent).toBe(note);
      expect(last?.classList.contains('uib-settings-note')).toBe(true);
      expect(last?.getAttribute('data-size')).toBe('sm');
      cleanup();
    }
  });

  it('leaves the host’s note off a page with nothing to choose, where it would speak of nothing', () => {
    render(<SettingsPrivacy settingsNote={note} />);
    expect(nothingYet()).toBeTruthy();
    expect(screen.queryByText(note)).toBeNull();
  });
});
