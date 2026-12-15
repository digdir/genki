import {
  Alert,
  Button,
  Field,
  Fieldset,
  Heading,
  Input,
  Label,
  Paragraph,
  Radio,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import {
  guestModes,
  loginModes,
  loginModeNotOfferedType,
  serviceNotForGuestsType,
  type AppGuestsView,
  type AppInvite,
  type GuestLimit,
  type LoginMode,
} from '../api/app-login';
import { ApiError } from '../api/error';
import { CopyButton } from '../components/CopyButton';
import { useAsync } from '../hooks';
import { useT, type PlainKey, type T } from '../i18n';
import type { ScreenProps } from '../screen';
import type { ClientView } from '../types';
import './access.css';

type Api = ScreenProps['api'];

const modeText: Record<LoginMode, [label: PlainKey, line: PlainKey]> = {
  organisation: ['appLogin.modeOrganisation', 'appLogin.modeOrganisationLine'],
  invited: ['appLogin.modeInvited', 'appLogin.modeInvitedLine'],
  'anyone-with-id': ['appLogin.modeAnyone', 'appLogin.modeAnyoneLine'],
  open: ['appLogin.modeOpen', 'appLogin.modeOpenLine'],
};

const typeOf = (error: unknown) => (error instanceof ApiError ? error.problem?.type : undefined);

const failureText = (error: unknown, t: T) => {
  const type = typeOf(error);
  if (type === loginModeNotOfferedType) return t('appLogin.notOffered');
  if (type === serviceNotForGuestsType) return t('appLogin.notForGuests');
  return t('appLogin.failed');
};

const reasonOk = (reason: string) => reason.trim().length >= 10;

const ReasonAsk = ({
  text,
  confirm,
  danger,
  children,
  onConfirm,
  onCancel,
}: {
  text?: string;
  confirm: string;
  danger?: boolean;
  children?: ReactNode;
  onConfirm: (reason: string) => Promise<unknown>;
  onCancel: () => void;
}) => {
  const t = useT();
  const id = useId();
  const [reason, setReason] = useState('');
  const [short, setShort] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    if (busy) return;
    if (!reasonOk(reason)) {
      setShort(true);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onConfirm(reason.trim());
    } catch (e) {
      setError(failureText(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="group" aria-label={text ?? confirm} className="remove-ask">
      {text ? <span>{text}</span> : null}
      {children}
      <Field>
        <Label htmlFor={id}>{t('appLogin.reason')}</Label>
        <Input
          id={id}
          value={reason}
          aria-invalid={short || undefined}
          onChange={(e) => {
            setReason(e.target.value);
            if (reasonOk(e.target.value)) setShort(false);
          }}
        />
        {short ? <ValidationMessage>{t('access.reasonTooShort')}</ValidationMessage> : null}
      </Field>
      {error ? <ValidationMessage>{error}</ValidationMessage> : null}
      <div className="access-actions">
        <Button
          data-size="sm"
          {...(danger ? { 'data-color': 'danger' as const } : {})}
          aria-disabled={busy || undefined}
          onClick={() => void go()}
        >
          {confirm}
        </Button>
        <Button variant="secondary" data-size="sm" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
};

interface LoginDraft {
  mode: LoginMode;
  questions: string;
  kr: string;
  documents: string;
  megabytes: string;
}

const draftOf = (view: AppGuestsView): LoginDraft => ({
  mode: view.mode,
  questions: view.guestLimit?.questionsPerDay?.toString() ?? '',
  kr: view.guestLimit?.krPerDay?.toString() ?? '',
  documents: view.guestLimit?.keptDocuments?.toString() ?? '',
  megabytes: view.guestLimit?.keptMegabytes?.toString() ?? '',
});

const sameDraft = (a: LoginDraft, b: LoginDraft) =>
  a.mode === b.mode &&
  (!guestModes.includes(a.mode) ||
    (a.questions.trim() === b.questions &&
      a.kr.trim() === b.kr &&
      a.documents.trim() === b.documents &&
      a.megabytes.trim() === b.megabytes));

const wholeIn = (text: string, max: number) => {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= max;
};

const limitOf = (draft: LoginDraft) => {
  const q = draft.questions.trim();
  const k = draft.kr.trim().replace(',', '.');
  const d = draft.documents.trim();
  const mb = draft.megabytes.trim();
  const errors: {
    questions?: PlainKey;
    kr?: PlainKey;
    limit?: PlainKey;
    documents?: PlainKey;
    megabytes?: PlainKey;
  } = {};
  const questions = Number(q);
  const kr = Number(k);
  if (!q && !k) errors.limit = 'appLogin.limitNeeded';
  if (q && !(Number.isInteger(questions) && questions >= 1 && questions <= 1000))
    errors.questions = 'appLogin.questionsInvalid';
  if (k && !(Number.isFinite(kr) && kr > 0 && kr <= 10000)) errors.kr = 'appLogin.krInvalid';
  if (d && !wholeIn(d, 500)) errors.documents = 'appLogin.documentsInvalid';
  if (mb && !wholeIn(mb, 2000)) errors.megabytes = 'appLogin.megabytesInvalid';
  const limit: GuestLimit = {
    ...(q ? { questionsPerDay: questions } : {}),
    ...(k ? { krPerDay: kr } : {}),
    ...(d ? { keptDocuments: Number(d) } : {}),
    ...(mb ? { keptMegabytes: Number(mb) } : {}),
  };
  return { limit, errors };
};

// The API stores an end date as the last second of that day in UTC.
const dateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

const Guests = ({
  api,
  tenant,
  client,
  view,
  onChanged,
}: {
  api: Api;
  tenant: string;
  client: string;
  view: AppGuestsView;
  onChanged: () => void;
}) => {
  const t = useT();
  const f = useFormat();
  const dateId = useId();
  const daysId = useId();
  const untilId = useId();
  const inviteNameId = useId();
  const [ask, setAsk] = useState<{ kind: 'end' | 'remove' | 'revoke'; id: string }>();
  const [endDate, setEndDate] = useState('');
  const [inviting, setInviting] = useState(false);
  const [days, setDays] = useState('7');
  const [until, setUntil] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [daysWrong, setDaysWrong] = useState(false);
  const [link, setLink] = useState<string>();
  const nameOf = (name: string | null) => name ?? t('appLogin.unnamed');
  const labelOf = (i: AppInvite) => i.name ?? i.reason;
  const done = () => {
    setAsk(undefined);
    onChanged();
  };

  return (
    <section className="access-stack" aria-labelledby={`${dateId}-guests`}>
      <Heading level={3} data-size="2xs" id={`${dateId}-guests`}>
        {t('appLogin.guests')}
      </Heading>
      {view.guests.length ? (
        <ul className="plain-list member-list" aria-labelledby={`${dateId}-guests`}>
          {view.guests.map((g) => (
            <li key={g.id} className="access-stack">
              <div className="member-row">
                <span className="strong-md">{nameOf(g.name)}</span>
                <span className="subtle member-note">
                  {t('appLogin.addedOn', { date: f.date(g.addedAt) })}.{' '}
                  {g.endsAt
                    ? t('appLogin.endsOn', { date: f.date(dateInput(g.endsAt)) })
                    : t('appLogin.noEnd')}
                </span>
                <Button
                  variant="tertiary"
                  data-size="sm"
                  aria-label={t('appLogin.changeEndFor', { name: nameOf(g.name) })}
                  onClick={() => {
                    setEndDate(dateInput(g.endsAt));
                    setAsk({ kind: 'end', id: g.id });
                  }}
                >
                  {t('appLogin.changeEnd')}
                </Button>
                <Button
                  variant="tertiary"
                  data-size="sm"
                  aria-label={t('appLogin.removeNamed', { name: nameOf(g.name) })}
                  onClick={() => setAsk({ kind: 'remove', id: g.id })}
                >
                  {t('appLogin.remove')}
                </Button>
              </div>
              {ask?.id === g.id && ask.kind === 'end' ? (
                <ReasonAsk
                  confirm={t('access.save')}
                  onCancel={() => setAsk(undefined)}
                  onConfirm={async (reason) => {
                    await api.appLogin.setGuestEnd(tenant, client, g.id, endDate || null, reason);
                    done();
                  }}
                >
                  <div className="add-person">
                    <Field>
                      <Label htmlFor={dateId}>{t('appLogin.endDate')}</Label>
                      <Input
                        id={dateId}
                        type="date"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                      />
                    </Field>
                    {endDate ? (
                      <Button variant="tertiary" data-size="sm" onClick={() => setEndDate('')}>
                        {t('appLogin.clearEnd')}
                      </Button>
                    ) : null}
                  </div>
                </ReasonAsk>
              ) : null}
              {ask?.id === g.id && ask.kind === 'remove' ? (
                <ReasonAsk
                  text={t('appLogin.removeAsk', { name: nameOf(g.name) })}
                  confirm={t('appLogin.removeConfirm')}
                  danger
                  onCancel={() => setAsk(undefined)}
                  onConfirm={async (reason) => {
                    await api.appLogin.removeGuest(tenant, client, g.id, reason);
                    done();
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <Paragraph data-size="sm">{t('appLogin.noGuests')}</Paragraph>
      )}
      {view.invites.length ? (
        <>
          <Heading level={4} data-size="2xs" id={`${dateId}-invites`}>
            {t('appLogin.invites')}
          </Heading>
          <ul className="plain-list member-list" aria-labelledby={`${dateId}-invites`}>
            {view.invites.map((i) => (
              <li key={i.id} className="access-stack">
                <div className="member-row">
                  <span className="strong-md">{labelOf(i)}</span>
                  <span className="subtle member-note">
                    {t('appLogin.expiresOn', { date: f.date(i.expiresAt) })}
                  </span>
                  <Button
                    variant="tertiary"
                    data-size="sm"
                    aria-label={t('appLogin.revokeNamed', { label: labelOf(i) })}
                    onClick={() => setAsk({ kind: 'revoke', id: i.id })}
                  >
                    {t('appLogin.revoke')}
                  </Button>
                </div>
                {ask?.id === i.id && ask.kind === 'revoke' ? (
                  <ReasonAsk
                    text={t('appLogin.revokeAsk', { label: labelOf(i) })}
                    confirm={t('appLogin.revokeConfirm')}
                    danger
                    onCancel={() => setAsk(undefined)}
                    onConfirm={async (reason) => {
                      await api.appLogin.revokeInvite(tenant, client, i.id, reason);
                      done();
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {link ? (
        <Alert data-color="success" data-size="sm">
          <div className="access-stack">
            <Field>
              <Label htmlFor={`${dateId}-link`}>{t('appLogin.link')}</Label>
              <Input id={`${dateId}-link`} readOnly value={link} />
            </Field>
            <Paragraph data-size="sm">{t('appLogin.linkOnce')}</Paragraph>
            <div className="access-actions">
              <CopyButton text={link} />
              <Button variant="secondary" data-size="sm" onClick={() => setLink(undefined)}>
                {t('appLogin.done')}
              </Button>
            </div>
          </div>
        </Alert>
      ) : inviting ? (
        <ReasonAsk
          confirm={t('appLogin.makeLink')}
          onCancel={() => setInviting(false)}
          onConfirm={async (reason) => {
            const n = Number(days);
            if (!Number.isInteger(n) || n < 1 || n > 30) {
              setDaysWrong(true);
              return;
            }
            const made = await api.appLogin.invite(
              tenant,
              client,
              {
                expiresInDays: n,
                ...(inviteName.trim() ? { name: inviteName.trim() } : {}),
                ...(until ? { guestEndsAt: until } : {}),
              },
              reason,
            );
            setInviting(false);
            setLink(made.url);
            onChanged();
          }}
        >
          <Field>
            <Label htmlFor={inviteNameId}>{t('appLogin.inviteName')}</Label>
            <Input
              id={inviteNameId}
              maxLength={100}
              autoComplete="off"
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
            />
          </Field>
          <div className="add-person">
            <Field>
              <Label htmlFor={daysId}>{t('appLogin.validDays')}</Label>
              <Input
                id={daysId}
                type="number"
                min={1}
                max={30}
                value={days}
                aria-invalid={daysWrong || undefined}
                onChange={(e) => {
                  setDays(e.target.value);
                  setDaysWrong(false);
                }}
              />
              {daysWrong ? (
                <ValidationMessage>{t('appLogin.validDaysInvalid')}</ValidationMessage>
              ) : null}
            </Field>
            <Field>
              <Label htmlFor={untilId}>{t('appLogin.guestUntil')}</Label>
              <Input
                id={untilId}
                type="date"
                value={until}
                onChange={(e) => setUntil(e.target.value)}
              />
            </Field>
          </div>
        </ReasonAsk>
      ) : (
        <div>
          <Button
            variant="secondary"
            data-size="sm"
            onClick={() => {
              setDays('7');
              setUntil('');
              setInviteName('');
              setDaysWrong(false);
              setInviting(true);
            }}
          >
            {t('appLogin.invite')}
          </Button>
        </div>
      )}
    </section>
  );
};

const AppLoginPanel = ({
  api,
  tenant,
  client,
  host,
  onDirty,
}: {
  api: Api;
  tenant: string;
  client: string;
  host: string | undefined;
  onDirty: (client: string, dirty: boolean) => void;
}) => {
  const t = useT();
  const f = useFormat();
  const qId = useId();
  const krId = useId();
  const documentsId = useId();
  const megabytesId = useId();
  const reasonId = useId();
  const [state, reload] = useAsync(
    (signal) => api.appLogin.guests(tenant, client, signal),
    [api, tenant, client],
  );
  const [draft, setDraft] = useState<LoginDraft>();
  const [reason, setReason] = useState('');
  const [reasonShort, setReasonShort] = useState(false);
  const [errors, setErrors] = useState<ReturnType<typeof limitOf>['errors']>({});
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');
  const view = state.status === 'ready' ? state.data : undefined;
  const current = draft ?? (view ? draftOf(view) : undefined);
  const dirty = !!(draft && view && !sameDraft(draft, draftOf(view)));

  useEffect(() => onDirty(client, dirty), [client, dirty, onDirty]);

  if (state.status === 'loading')
    return <Paragraph data-size="sm">{t('appLogin.loading')}</Paragraph>;
  if (!view || !current)
    return (
      <Alert data-color="warning" data-size="sm">
        <span>{t('appLogin.loadFailed')}</span>{' '}
        <Button variant="tertiary" data-size="sm" onClick={reload}>
          {t('common.tryAgain')}
        </Button>
      </Alert>
    );

  const change = (next: Partial<LoginDraft>) => {
    setDraft({ ...current, ...next });
    setSaved('');
    setSaveError('');
    setErrors({});
  };
  const discard = () => {
    setDraft(undefined);
    setReason('');
    setReasonShort(false);
    setErrors({});
    setSaveError('');
  };
  const save = async () => {
    if (saving) return;
    const guests = guestModes.includes(current.mode);
    const checked = limitOf(current);
    if (guests && Object.keys(checked.errors).length) {
      setErrors(checked.errors);
      return;
    }
    if (!reasonOk(reason)) {
      setReasonShort(true);
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      await api.appLogin.setLogin(
        tenant,
        client,
        { mode: current.mode, ...(guests ? { guestLimit: checked.limit } : {}) },
        reason.trim(),
      );
      setDraft(undefined);
      setReason('');
      setSaved(t('appLogin.saved', { time: f.time(new Date()) }));
      reload();
    } catch (e) {
      setSaveError(failureText(e, t));
    } finally {
      setSaving(false);
    }
  };

  const showsLimit = guestModes.includes(current.mode);
  const offered = (mode: LoginMode) => mode !== 'open';

  return (
    <div className="access-stack app-login">
      <Fieldset>
        <Fieldset.Legend>
          {host ? t('appLogin.titleOn', { host }) : t('appLogin.title')}
        </Fieldset.Legend>
        {loginModes.map((mode) => {
          const [label, line] = modeText[mode];
          return (
            <Radio
              key={mode}
              name={`login-${client}`}
              value={mode}
              label={t(label)}
              description={t(line)}
              checked={current.mode === mode}
              disabled={!offered(mode)}
              onChange={() => change({ mode })}
            />
          );
        })}
      </Fieldset>
      {showsLimit ? (
        <Fieldset>
          <Fieldset.Legend>{t('appLogin.limit')}</Fieldset.Legend>
          <div className="add-person">
            <Field>
              <Label htmlFor={qId}>{t('appLogin.questionsPerDay')}</Label>
              <Input
                id={qId}
                type="number"
                inputMode="numeric"
                min={1}
                max={1000}
                step={1}
                value={current.questions}
                aria-invalid={errors.questions || errors.limit ? true : undefined}
                onChange={(e) => change({ questions: e.target.value })}
              />
              {errors.questions ? (
                <ValidationMessage>{t(errors.questions)}</ValidationMessage>
              ) : null}
            </Field>
            <Field>
              <Label htmlFor={krId}>{t('appLogin.krPerDay')}</Label>
              <Input
                id={krId}
                type="number"
                inputMode="decimal"
                min={0}
                max={10000}
                step="any"
                value={current.kr}
                aria-invalid={errors.kr || errors.limit ? true : undefined}
                onChange={(e) => change({ kr: e.target.value })}
              />
              {errors.kr ? <ValidationMessage>{t(errors.kr)}</ValidationMessage> : null}
            </Field>
            <Field>
              <Label htmlFor={documentsId}>{t('appLogin.keptDocuments')}</Label>
              <Input
                id={documentsId}
                type="number"
                inputMode="numeric"
                min={1}
                max={500}
                step={1}
                placeholder="50"
                value={current.documents}
                aria-invalid={errors.documents ? true : undefined}
                onChange={(e) => change({ documents: e.target.value })}
              />
              {errors.documents ? (
                <ValidationMessage>{t(errors.documents)}</ValidationMessage>
              ) : null}
            </Field>
            <Field>
              <Label htmlFor={megabytesId}>{t('appLogin.keptMegabytes')}</Label>
              <Input
                id={megabytesId}
                type="number"
                inputMode="numeric"
                min={1}
                max={2000}
                step={1}
                placeholder="200"
                value={current.megabytes}
                aria-invalid={errors.megabytes ? true : undefined}
                onChange={(e) => change({ megabytes: e.target.value })}
              />
              {errors.megabytes ? (
                <ValidationMessage>{t(errors.megabytes)}</ValidationMessage>
              ) : null}
            </Field>
          </div>
          {errors.limit ? <ValidationMessage>{t(errors.limit)}</ValidationMessage> : null}
        </Fieldset>
      ) : null}
      {dirty ? (
        <div className="access-save-bar app-login-save">
          <div className="access-save-text">
            <strong>{t('access.unsaved')}</strong>
            <Field>
              <Label htmlFor={reasonId}>{t('access.reasonLabel')}</Label>
              <Input
                id={reasonId}
                value={reason}
                aria-invalid={reasonShort || undefined}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (reasonOk(e.target.value)) setReasonShort(false);
                }}
              />
              {reasonShort ? (
                <ValidationMessage>{t('access.reasonTooShort')}</ValidationMessage>
              ) : null}
            </Field>
            {saveError ? <ValidationMessage>{saveError}</ValidationMessage> : null}
          </div>
          <div className="access-actions">
            <Button variant="secondary" onClick={discard}>
              {t('access.discardChanges')}
            </Button>
            <Button aria-disabled={saving || undefined} onClick={() => void save()}>
              {saving ? t('access.saving') : t('access.save')}
            </Button>
          </div>
        </div>
      ) : null}
      {saved ? (
        <p role="status" className="body-sm">
          {saved}
        </p>
      ) : null}
      {guestModes.includes(view.mode) ? (
        <Guests api={api} tenant={tenant} client={client} view={view} onChanged={reload} />
      ) : null}
    </div>
  );
};

const hostOf = (c: ClientView) =>
  c.definition.spec.hostnames?.[0]?.hostname ??
  c.definition.metadata.name ??
  c.definition.metadata.id;

export const AppLogin = ({
  api,
  tenant,
  service,
  onDirty,
}: {
  api: Api;
  tenant: string;
  service: string;
  onDirty: (dirty: boolean) => void;
}) => {
  const [clients] = useAsync(
    (signal) => api.listClients(tenant, service, signal),
    [api, tenant, service],
  );
  const [dirtyIds, setDirtyIds] = useState<string[]>([]);
  const markDirty = useCallback((client: string, dirty: boolean) => {
    setDirtyIds((ids) =>
      dirty
        ? ids.includes(client)
          ? ids
          : [...ids, client]
        : ids.includes(client)
          ? ids.filter((i) => i !== client)
          : ids,
    );
  }, []);
  const anyDirty = dirtyIds.length > 0;
  useEffect(() => onDirty(anyDirty), [anyDirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  if (clients.status !== 'ready') return null;
  const hosted = clients.data.clients.filter((c) => c.definition.spec.hosted);
  if (hosted.length === 0) return null;
  return (
    <>
      {hosted.map((c) => (
        <AppLoginPanel
          key={c.definition.metadata.id}
          api={api}
          tenant={tenant}
          client={c.definition.metadata.id}
          host={hosted.length > 1 ? hostOf(c) : undefined}
          onDirty={markDirty}
        />
      ))}
    </>
  );
};
