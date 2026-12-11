// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { InLocale } from '@genai/i18n/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnswerActions } from './AnswerActions.js';
import { FEEDBACK_MAX_LENGTH } from './Feedback.js';
import type { AnswerFeedback, AnswerFeedbackStatus } from './types.js';

// The spinner on «Send» while the app sends synchronises its animation.
document.getAnimations ??= () => [];
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const draw = (status?: AnswerFeedbackStatus) => {
  const sent: AnswerFeedback[] = [];
  const view = render(
    <AnswerActions feedback onFeedback={(f) => sent.push(f)} feedbackStatus={status} />,
  );
  const redraw = (next?: AnswerFeedbackStatus) =>
    view.rerender(
      <AnswerActions feedback onFeedback={(f) => sent.push(f)} feedbackStatus={next} />,
    );
  return { sent, redraw, container: view.container };
};

// The whole block: the thumbs stand in its row, the form and the status under it.
const group = () => document.querySelector('.uib-answer-actions') as HTMLElement;
const button = (name: string) => within(group()).getByRole('button', { name });
const status = () => within(group()).getByRole('status');

describe('the feedback on an answer', () => {
  it('is not asked for unless the app asks, as kunnskapsassistenten took it out', () => {
    const { container } = render(<AnswerActions onFeedback={() => {}} />);
    expect(container.innerHTML).toBe('');
    cleanup();
    render(<AnswerActions onCopyAnswer={() => {}} onFeedback={() => {}} />);
    expect(screen.queryByRole('group', { name: 'Var svaret nyttig?' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Svaret var nyttig' })).toBeNull();
  });

  it('draws the thumbs as icons named «Svaret var nyttig» and «Svaret var ikke nyttig», in a group that asks the question', () => {
    draw();
    const thumbs = screen.getByRole('group', { name: 'Var svaret nyttig?' });
    const named = within(thumbs)
      .getAllByRole('button')
      .map((b) => [b.getAttribute('aria-label'), b.textContent]);
    expect(named).toEqual([
      ['Svaret var nyttig', ''],
      ['Svaret var ikke nyttig', ''],
    ]);
  });

  it('sends the rating on the click, before any reason or comment', () => {
    const { sent, redraw } = draw();
    const yes = button('Svaret var nyttig');
    expect(yes.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(yes);
    expect(yes.getAttribute('aria-pressed')).toBe('true');
    expect(sent).toEqual([{ rating: 'up', reasons: [], comment: '' }]);
    expect(within(group()).queryByRole('group', { name: 'Hva var galt? (valgfritt)' })).toBeNull();

    redraw('sending');
    redraw('sent');
    // No thanks while the form is open: the person may still add a comment.
    expect(status().textContent).toBe('');
    // The comment is optional and comes after.
    expect(within(group()).getByRole('textbox', { name: 'Kommentar (valgfritt)' })).toBeTruthy();
  });

  it('sends reasons and a comment afterwards with the rating again, for the service', () => {
    const { sent, redraw, container } = draw();
    fireEvent.click(button('Svaret var ikke nyttig'));
    redraw('sending');
    redraw('sent');
    fireEvent.click(within(group()).getByRole('checkbox', { name: 'Mangler kilde' }));
    fireEvent.change(within(group()).getByRole('textbox', { name: 'Kommentar (valgfritt)' }), {
      target: { value: 'Mangler årstall' },
    });
    expect(
      within(group()).getByText('15 av 300 tegn. Ikke skriv personopplysninger.'),
    ).toBeTruthy();
    for (const element of container.querySelectorAll('[aria-describedby]'))
      expect(
        document.getElementById(element.getAttribute('aria-describedby') ?? ''),
      ).not.toBeNull();

    const send = button('Send');
    send.focus();
    fireEvent.click(send);
    expect(sent).toEqual([
      { rating: 'down', reasons: [], comment: '' },
      { rating: 'down', reasons: ['Mangler kilde'], comment: 'Mangler årstall' },
    ]);

    redraw('sending');
    redraw('sent');
    expect(status().textContent).toBe('Takk! Tilbakemeldingen din gjør tjenesten bedre.');
    expect(within(group()).queryByRole('textbox')).toBeNull();
    // «Send» is gone, so focus goes to the chosen thumb rather than the page.
    expect(document.activeElement).toBe(button('Svaret var ikke nyttig'));
  });

  it('changes the rating with the other thumb, sending the details already sent with it', () => {
    const { sent, redraw } = draw();
    fireEvent.click(button('Svaret var ikke nyttig'));
    redraw('sending');
    redraw('sent');
    fireEvent.click(within(group()).getByRole('checkbox', { name: 'Utdatert' }));
    fireEvent.change(within(group()).getByRole('textbox'), { target: { value: 'Gammel lov' } });
    fireEvent.click(button('Send'));
    redraw('sending');
    redraw('sent');

    fireEvent.click(button('Svaret var nyttig'));
    expect(button('Svaret var nyttig').getAttribute('aria-pressed')).toBe('true');
    expect(button('Svaret var ikke nyttig').getAttribute('aria-pressed')).toBe('false');
    // The platform keeps the latest feedback, so the comment goes with the new rating; the
    // reasons are for a no.
    expect(sent.at(-1)).toEqual({ rating: 'up', reasons: [], comment: 'Gammel lov' });
    redraw('sending');
    redraw('sent');
    fireEvent.click(button('Svaret var ikke nyttig'));
    expect(sent.at(-1)).toEqual({ rating: 'down', reasons: ['Utdatert'], comment: 'Gammel lov' });
  });

  it('sends nothing more when the chosen thumb is clicked again', () => {
    const { sent, redraw } = draw();
    fireEvent.click(button('Svaret var nyttig'));
    redraw('sending');
    redraw('sent');
    fireEvent.click(button('Svaret var nyttig'));
    expect(sent).toHaveLength(1);
    expect(button('Svaret var nyttig').getAttribute('aria-pressed')).toBe('true');
  });

  it('brings the form into sight once when the person opens it, above a docked question field', () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      draw();
      fireEvent.click(button('Svaret var ikke nyttig'));
      expect(scrolled).toHaveLength(1);
      expect(within(scrolled[0] as HTMLElement).getByRole('button', { name: 'Send' })).toBeTruthy();
      fireEvent.click(button('Svaret var nyttig'));
      expect(scrolled).toHaveLength(1);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('closes the details without sending more when the person skips them', () => {
    const { sent, redraw } = draw();
    fireEvent.click(button('Svaret var nyttig'));
    redraw('sending');
    redraw('sent');
    const skip = button('Hopp over');
    skip.focus();
    fireEvent.click(skip);
    expect(sent).toEqual([{ rating: 'up', reasons: [], comment: '' }]);
    expect(within(group()).queryByRole('textbox')).toBeNull();
    expect(status().textContent).toBe('Takk! Tilbakemeldingen din gjør tjenesten bedre.');
    expect(status().querySelector('.ds-validation-message')?.getAttribute('data-color')).toBe(
      'success',
    );
    expect(document.activeElement).toBe(button('Svaret var nyttig'));
  });

  it('says nothing is sent until the app says so', () => {
    const { sent } = draw();
    fireEvent.click(button('Svaret var nyttig'));
    fireEvent.click(button('Send'));
    expect(sent).toHaveLength(2);
    expect(status().textContent).toBe('');
    expect(within(group()).getByRole('textbox')).toBeTruthy();
  });

  it('tells the person when the app could not send it, and lets them try again', () => {
    const { sent, redraw } = draw();
    fireEvent.click(button('Svaret var nyttig'));
    redraw('sending');
    redraw('failed');
    expect(status().textContent).toBe('Tilbakemeldingen ble ikke sendt. Prøv å sende den på nytt.');
    // The same thumb again sends the rating again.
    fireEvent.click(button('Svaret var nyttig'));
    expect(sent).toEqual([
      { rating: 'up', reasons: [], comment: '' },
      { rating: 'up', reasons: [], comment: '' },
    ]);
    redraw('sent');

    fireEvent.change(within(group()).getByRole('textbox'), { target: { value: 'Bra' } });
    fireEvent.click(button('Send'));
    redraw('sending');
    redraw('failed');
    expect(status().textContent).toBe('Tilbakemeldingen ble ikke sendt. Prøv å sende den på nytt.');
    expect((within(group()).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Bra');
    fireEvent.click(button('Send'));
    expect(sent).toHaveLength(4);
    expect(sent.at(-1)).toEqual({ rating: 'up', reasons: [], comment: 'Bra' });
  });

  it('sends once while the app is sending', () => {
    const { sent, redraw } = draw();
    fireEvent.click(button('Svaret var ikke nyttig'));
    redraw('sending');
    fireEvent.click(button('Svaret var nyttig'));
    fireEvent.click(button('Send'));
    expect(sent).toHaveLength(1);
    expect(button('Svaret var ikke nyttig').getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps a comment within the feedback limit', () => {
    draw();
    fireEvent.click(button('Svaret var nyttig'));
    expect(within(group()).getByRole('textbox').getAttribute('maxlength')).toBe(
      String(FEEDBACK_MAX_LENGTH),
    );
  });

  it('sends the reasons in bokmål whatever language the person reads', () => {
    const sent: AnswerFeedback[] = [];
    render(
      <InLocale locale="en">
        <AnswerActions feedback onFeedback={(f) => sent.push(f)} />
      </InLocale>,
    );
    const thumbs = screen.getByRole('group', { name: 'Was the answer useful?' });
    fireEvent.click(within(thumbs).getByRole('button', { name: 'The answer was not useful' }));
    const form = screen.getByRole('group', { name: 'Feedback on the answer' });
    fireEvent.click(within(form).getByRole('checkbox', { name: 'Missing source' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    expect(sent.at(-1)).toEqual({ rating: 'down', reasons: ['Mangler kilde'], comment: '' });
  });

  it('never calls the platform itself', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { sent } = draw();
    fireEvent.click(button('Svaret var nyttig'));
    fireEvent.click(button('Send'));
    expect(sent).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
  });
});

// The next look's feedback (dev-tilbakemelding-1-rad and -2-dialog): a thumb opens «Tilbakemelding».
describe('the feedback in a dialog', () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };

  const drawDialog = () => {
    const sent: AnswerFeedback[] = [];
    const view = render(
      <AnswerActions feedback feedbackForm="dialog" onFeedback={(f) => sent.push(f)} />,
    );
    const redraw = (next?: AnswerFeedbackStatus) =>
      view.rerender(
        <AnswerActions
          feedback
          feedbackForm="dialog"
          onFeedback={(f) => sent.push(f)}
          feedbackStatus={next}
        />,
      );
    return { sent, redraw };
  };
  const thumbs = () => screen.getByRole('group', { name: 'Var svaret nyttig?' });
  const thumb = (name: string) => within(thumbs()).getByRole('button', { name });
  const dialog = () => screen.queryByRole('dialog', { name: 'Tilbakemelding' });
  const open = () => {
    const shown = dialog();
    if (!shown) throw new Error('the dialog is open');
    return within(shown);
  };

  it('sends the rating on the click and opens «Tilbakemelding» with focus in «Fortell oss mer» and no scrolling', () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    const { sent } = drawDialog();
    expect(dialog()).toBeNull();
    try {
      fireEvent.click(thumb('Svaret var nyttig'));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
    expect(scrolled).toEqual([]);
    expect(sent).toEqual([{ rating: 'up', reasons: [], comment: '' }]);
    const field = open().getByRole('textbox', { name: /^Fortell oss mer/ });
    expect(document.querySelector(`label[for="${field.id}"]`)?.textContent).toMatch(/Valgfritt$/);
    expect(field.getAttribute('placeholder')).toBe('Svaret var nyttig');
    expect(field.getAttribute('maxlength')).toBe(String(FEEDBACK_MAX_LENGTH));
    expect(document.activeElement).toBe(field);
    expect(open().getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(open().getByRole('button', { name: 'Avbryt' })).toBeTruthy();
    expect(open().getByRole('button', { name: 'Lukk dialogvindu' })).toBeTruthy();
    expect(document.querySelector('.uib-answer-actions-form')).toBeNull();
  });

  it('gives focus to the first reason, «Feil», when «Tilbakemelding» opens for a thumbs down', () => {
    const { sent } = drawDialog();
    fireEvent.click(thumb('Svaret var ikke nyttig'));
    expect(sent).toEqual([{ rating: 'down', reasons: [], comment: '' }]);
    const reasons = open().getByRole('group', { name: /^Hva var galt\?/ });
    expect(document.activeElement).toBe(within(reasons).getByRole('checkbox', { name: 'Feil' }));
    expect(open().getByRole('textbox').getAttribute('placeholder')).toBe('Svaret var ikke nyttig');
  });

  it('sends the comment with the rating, closes, thanks the person beside the thumbs and gives focus back to the thumb', () => {
    const { sent, redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    expect(open().getByRole('textbox').getAttribute('placeholder')).toBe('Svaret var nyttig');
    redraw('sending');
    redraw('sent');
    fireEvent.change(open().getByRole('textbox'), { target: { value: 'Godt svar' } });
    fireEvent.click(open().getByRole('button', { name: 'Send' }));
    expect(sent.at(-1)).toEqual({ rating: 'up', reasons: [], comment: 'Godt svar' });
    redraw('sending');
    redraw('sent');
    expect(dialog()).toBeNull();
    expect(within(thumbs()).getByRole('status').textContent).toBe('Takk for tilbakemeldingen!');
    expect(document.activeElement).toBe(thumb('Svaret var nyttig'));
  });

  it('closes on «Avbryt» without sending more, and gives focus back to the thumb', () => {
    const { sent, redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    redraw('sending');
    redraw('sent');
    fireEvent.click(open().getByRole('button', { name: 'Avbryt' }));
    expect(dialog()).toBeNull();
    expect(sent).toHaveLength(1);
    expect(within(thumbs()).getByRole('status').textContent).toBe('Takk for tilbakemeldingen!');
    expect(document.activeElement).toBe(thumb('Svaret var nyttig'));
  });

  it('keeps the thanks beside the thumbs empty while the dialog is open, which speaks for itself', () => {
    const { redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    redraw('sending');
    redraw('sent');
    expect(dialog()).not.toBeNull();
    expect(within(thumbs()).getByRole('status').textContent).toBe('');
  });

  it('closes on its close button or Escape without sending more', () => {
    // jsdom has neither the dialog's Escape nor invoker commands, so this does what the browser does.
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') (event.target as Element).closest('dialog')?.close();
    };
    const command = (event: MouseEvent) => {
      const invoker = (event.target as Element).closest('[command="close"]');
      const target = document.getElementById(invoker?.getAttribute('commandfor') ?? '');
      if (target instanceof HTMLDialogElement) target.close();
    };
    document.addEventListener('keydown', escape);
    document.addEventListener('click', command);
    try {
      for (const close of [
        () => fireEvent.keyDown(open().getByRole('textbox'), { key: 'Escape' }),
        () => fireEvent.click(open().getByRole('button', { name: 'Lukk dialogvindu' })),
      ]) {
        cleanup();
        const { sent, redraw } = drawDialog();
        fireEvent.click(thumb('Svaret var nyttig'));
        redraw('sent');
        close();
        expect(dialog()).toBeNull();
        expect(sent).toHaveLength(1);
        expect(document.activeElement).toBe(thumb('Svaret var nyttig'));
        expect(within(thumbs()).getByRole('status').textContent).toBe('Takk for tilbakemeldingen!');
      }
    } finally {
      document.removeEventListener('keydown', escape);
      document.removeEventListener('click', command);
    }
  });

  it('keeps a failed send beside the thumbs as a danger message once the dialog is closed', () => {
    const { redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    redraw('sending');
    redraw('failed');
    fireEvent.click(open().getByRole('button', { name: 'Avbryt' }));
    expect(dialog()).toBeNull();
    const said = within(thumbs()).getByRole('status');
    expect(said.textContent).toBe('Tilbakemeldingen ble ikke sendt. Prøv å sende den på nytt.');
    expect(said.querySelector('.ds-validation-message')?.getAttribute('data-color')).toBe('danger');
  });

  it('shows «Send» busy while the rating is still being sent, and sends nothing then', () => {
    const { sent, redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    redraw('sending');
    const send = open().getByRole('button', { name: 'Send' });
    expect(send.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(send);
    expect(sent).toHaveLength(1);
  });

  it('says in the dialog, as a danger message, when the rating could not be sent', () => {
    const { redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    redraw('sending');
    redraw('failed');
    const said = open().getByRole('status');
    expect(said.textContent).toBe('Tilbakemeldingen ble ikke sendt. Prøv å sende den på nytt.');
    expect(said.querySelector('.ds-validation-message')?.getAttribute('data-color')).toBe('danger');
  });

  it('sends the reasons chosen in the dialog with a thumbs down, as the form under the row sends them', () => {
    const { sent, redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var ikke nyttig'));
    redraw('sending');
    redraw('sent');
    const reasons = open().getByRole('group', { name: /^Hva var galt\?/ });
    expect(within(reasons).getByText('Valgfritt')).toBeTruthy();
    expect(
      within(reasons)
        .getAllByRole('checkbox')
        .map((chip) => chip.closest('label')?.textContent),
    ).toEqual(['Feil', 'Mangler kilde', 'Utdatert', 'Vanskelig å forstå']);
    // Above «Fortell oss mer».
    const field = open().getByRole('textbox', { name: /^Fortell oss mer/ });
    expect(reasons.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(within(reasons).getByRole('checkbox', { name: 'Mangler kilde' }));
    fireEvent.click(within(reasons).getByRole('checkbox', { name: 'Utdatert' }));
    fireEvent.change(field, { target: { value: 'Gammel lov' } });
    fireEvent.click(open().getByRole('button', { name: 'Send' }));
    const fromDialog = sent.at(-1);
    expect(fromDialog).toEqual({
      rating: 'down',
      reasons: ['Mangler kilde', 'Utdatert'],
      comment: 'Gammel lov',
    });

    cleanup();
    const inline = draw();
    fireEvent.click(button('Svaret var ikke nyttig'));
    inline.redraw('sent');
    fireEvent.click(within(group()).getByRole('checkbox', { name: 'Mangler kilde' }));
    fireEvent.click(within(group()).getByRole('checkbox', { name: 'Utdatert' }));
    fireEvent.change(within(group()).getByRole('textbox'), { target: { value: 'Gammel lov' } });
    fireEvent.click(button('Send'));
    expect(inline.sent.at(-1)).toEqual(fromDialog);
  });

  it('shows no reasons for a thumbs up', () => {
    const { sent, redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    redraw('sending');
    redraw('sent');
    expect(open().queryByRole('group', { name: /^Hva var galt\?/ })).toBeNull();
    expect(open().queryByRole('checkbox')).toBeNull();
    fireEvent.click(open().getByRole('button', { name: 'Send' }));
    expect(sent.at(-1)).toEqual({ rating: 'up', reasons: [], comment: '' });
  });

  it('sends the reasons chosen in the dialog in bokmål whatever language the person reads', () => {
    const sent: AnswerFeedback[] = [];
    render(
      <InLocale locale="en">
        <AnswerActions feedback feedbackForm="dialog" onFeedback={(f) => sent.push(f)} />
      </InLocale>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'The answer was not useful' }));
    const shown = within(screen.getByRole('dialog', { name: 'Feedback' }));
    const reasons = shown.getByRole('group', { name: /^What was wrong\?/ });
    expect(within(reasons).getByText('Optional')).toBeTruthy();
    fireEvent.click(within(reasons).getByRole('checkbox', { name: 'Missing source' }));
    fireEvent.click(shown.getByRole('button', { name: 'Send' }));
    expect(sent.at(-1)).toEqual({ rating: 'down', reasons: ['Mangler kilde'], comment: '' });
  });

  it('marks the block for the dev board’s row, the thumbs together and a size-1 to «Kopier»', () => {
    drawDialog();
    const root = document.querySelector('.uib-answer-actions') as HTMLElement;
    expect(root.getAttribute('data-feedback-form')).toBe('dialog');
    cleanup();
    draw();
    expect(document.querySelector('.uib-answer-actions')?.hasAttribute('data-feedback-form')).toBe(
      false,
    );
  });

  it('stays open with the comment when the app could not send it, and says so in the dialog', () => {
    const { sent, redraw } = drawDialog();
    fireEvent.click(thumb('Svaret var nyttig'));
    redraw('sent');
    fireEvent.change(open().getByRole('textbox'), { target: { value: 'Bra' } });
    fireEvent.click(open().getByRole('button', { name: 'Send' }));
    redraw('sending');
    redraw('failed');
    expect(open().getByRole('status').textContent).toBe(
      'Tilbakemeldingen ble ikke sendt. Prøv å sende den på nytt.',
    );
    expect((open().getByRole('textbox') as HTMLTextAreaElement).value).toBe('Bra');
    fireEvent.click(open().getByRole('button', { name: 'Send' }));
    expect(sent).toHaveLength(3);
  });

  it('speaks English when the person does', () => {
    render(
      <InLocale locale="en">
        <AnswerActions feedback feedbackForm="dialog" onFeedback={() => {}} />
      </InLocale>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'The answer was not useful' }));
    const shown = within(screen.getByRole('dialog', { name: 'Feedback' }));
    expect(shown.getByRole('textbox', { name: /^Tell us more/ })).toBeTruthy();
    expect(shown.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(shown.getByRole('button', { name: 'Close dialog' })).toBeTruthy();
  });
});
