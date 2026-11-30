import { Button, Paragraph, Radio, Tag, Textfield } from '@digdir/designsystemet-react';
import {
  isFromClaude,
  type BlockDetail,
  type BlockReview,
  type BlockSharing,
} from '@genai/contracts/blocks';
import { useLocale } from '@genai/i18n/react';
import { useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import type { ElementEdition, ElementUse } from '../../api/design';
import { BusyButton } from '../../components/BusyButton';
import { reasonProblem } from '../../components/ReasonField';
import { navigate, useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { useRights } from '../../Shell';
import { asBlockDraft } from './definitions';
import { dayOf, titleOf, versionName } from './naming';
import { Panel } from './parts';
import { useStudio } from './studio-context';
import { productionEnvironment } from '../../api/environments';
import { Problems } from './Problems';

const reviewKey: Record<BlockReview['status'], PlainKey> = {
  pending: 'design.inReview',
  approved: 'design.approved',
  declined: 'design.declined',
};

const useBusy = () => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
};

const ReasonInput = ({
  value,
  onChange,
  tried,
  label,
  hint,
}: {
  value: string;
  onChange: (value: string) => void;
  tried: boolean;
  label: string;
  hint?: string;
}) => {
  const t = useT();
  const problem = tried ? reasonProblem(value, t) : undefined;
  return (
    <Textfield
      multiline
      rows={2}
      label={label}
      {...(hint ? { description: hint } : {})}
      value={value}
      {...(problem ? { error: problem } : {})}
      onChange={(e) => onChange(e.target.value)}
    />
  );
};

export const Sharing = ({
  api,
  tenant,
  tenantName,
  detail,
  onDone,
}: {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  detail: BlockDetail;
  onDone: () => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const manage = useRights().has('manage-services');
  const own = detail.origin === 'own' && detail.tier !== 'built-in';
  const name = titleOf(detail.title, locale);
  const review = detail.review;
  const pending = review?.status === 'pending';
  const [choice, setChoice] = useState<BlockSharing>(pending ? 'everyone' : detail.sharing);
  const [why, setWhy] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, error, run } = useBusy();
  const code = detail.tier === 'code';
  const toReview = code && choice === 'everyone' && detail.sharing !== 'everyone';
  const options: { value: BlockSharing; label: PlainKey; help: string }[] = [
    { value: 'private', label: 'design.sharingPrivate', help: t('design.sharingPrivateHelp') },
    {
      value: 'organisation',
      label: 'design.sharingOrganisation',
      help: t('design.sharingOrganisationHelp', { org: tenantName }),
    },
    { value: 'everyone', label: 'design.sharingEveryone', help: t('design.sharingEveryoneHelp') },
  ];
  const save = () =>
    run(async () => {
      const base = asBlockDraft(detail.edition.definition);
      const label = t(
        options.find((o) => o.value === choice)?.label ?? 'design.sharingOrganisation',
      );
      const files = await api.design.files(tenant, detail.id, detail.edition.version);
      await api.design.save(
        { ...base, spec: { ...base.spec, sharing: choice } } as unknown as Record<string, unknown>,
        files,
        t('design.sharingReason', { choice: label }),
      );
      onDone();
    });
  const send = () => {
    setTried(true);
    if (reasonProblem(why, t)) return;
    void run(async () => {
      await api.design.requestShare(tenant, detail.id, detail.latest.version, why.trim());
      onDone();
    });
  };
  const readOnly = !own || !manage;
  return (
    <Panel title={t('design.sharing')}>
      <fieldset className="design-radios" disabled={readOnly}>
        <legend className="visually-hidden">{t('design.sharing')}</legend>
        {options.map((o) => (
          <Radio
            key={o.value}
            name="design-sharing"
            value={o.value}
            label={t(o.label)}
            description={o.help}
            checked={choice === o.value}
            onChange={() => setChoice(o.value)}
          />
        ))}
      </fieldset>
      {detail.origin === 'built-in' ? (
        <Paragraph data-size="sm" className="meta">
          {t('design.sharingGenki', { name })}
        </Paragraph>
      ) : detail.origin === 'shared' ? (
        <Paragraph data-size="sm" className="meta">
          {t('design.sharingOther', { name, org: detail.publisherName })}
        </Paragraph>
      ) : null}
      {!readOnly ? (
        <div className="stack-sm">
          {toReview && !pending ? (
            <ReasonInput value={why} onChange={setWhy} tried={tried} label={t('design.whyShare')} />
          ) : null}
          <div className="design-actions">
            {toReview ? (
              <BusyButton
                data-size="sm"
                busy={busy}
                busyLabel={t('design.saving')}
                aria-disabled={pending || undefined}
                onClick={() => !pending && send()}
              >
                {t('design.sendToReview')}
              </BusyButton>
            ) : (
              <BusyButton
                data-size="sm"
                busy={busy}
                busyLabel={t('design.saving')}
                aria-disabled={choice === detail.sharing || undefined}
                onClick={() => choice !== detail.sharing && void save()}
              >
                {t('design.sharingSave')}
              </BusyButton>
            )}
            {code && review ? (
              <span role="status" className="design-review">
                <Tag
                  data-size="sm"
                  data-color={
                    review.status === 'approved'
                      ? 'success'
                      : review.status === 'declined'
                        ? 'danger'
                        : 'warning'
                  }
                >
                  {t(reviewKey[review.status])}
                </Tag>
                <span className="meta">
                  {t('design.sentAt', { date: dayOf(review.at, locale) })}
                </span>
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {error ? <Problems error={error} /> : null}
    </Panel>
  );
};

export const Archive = ({
  api,
  tenant,
  detail,
}: {
  api: ApiClient;
  tenant: string;
  detail: BlockDetail;
}) => {
  const t = useT();
  const manage = useRights().has('manage-services');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const { busy, error, run } = useBusy();
  if (!manage || detail.origin !== 'own' || detail.tier === 'built-in') return null;
  const archive = () => {
    setTried(true);
    if (reasonProblem(reason, t)) return;
    void run(async () => {
      await api.design.archive(tenant, detail.id, reason.trim());
      navigate('/design');
    });
  };
  const inUse = error instanceof ApiError && error.status === 409 ? error.problem : undefined;
  return (
    <div className="design-archive">
      {open ? (
        <div
          className="design-panel design-danger stack-sm"
          role="group"
          aria-label={t('design.archive')}
        >
          <Paragraph data-size="sm">{t('design.archiveHelp')}</Paragraph>
          <ReasonInput
            value={reason}
            onChange={setReason}
            tried={tried}
            label={t('design.reason')}
          />
          <div className="design-actions">
            <BusyButton
              data-size="sm"
              data-color="danger"
              busy={busy}
              busyLabel={t('design.saving')}
              onClick={archive}
            >
              {t('design.archiveConfirm')}
            </BusyButton>
            <Button variant="tertiary" data-size="sm" onClick={() => setOpen(false)}>
              {t('design.archiveCancel')}
            </Button>
          </div>
          {inUse ? (
            <div role="alert" className="design-core">
              <Paragraph data-size="sm">
                <strong>{inUse.title}</strong>
              </Paragraph>
              <ul>
                {(inUse.errors ?? []).map((e) => (
                  <li key={e.message}>{e.message}</li>
                ))}
              </ul>
            </div>
          ) : error ? (
            <Problems error={error} />
          ) : null}
        </div>
      ) : (
        <Button variant="tertiary" data-color="danger" data-size="sm" onClick={() => setOpen(true)}>
          {t('design.archive')}
        </Button>
      )}
    </div>
  );
};

const testEnvironment = 'test';

export const EditionsMenu = ({
  onCompare,
  onStartFrom,
}: {
  onCompare: (version: number, definition: Record<string, unknown>) => void;
  onStartFrom: (version: number, definition: Record<string, unknown>) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const { locale } = useLocale();
  const [error, setError] = useState<unknown>(undefined);
  const editions = ctx.version > 0 ? [...ctx.detail.editions].reverse() : [];
  const open = (version: number, then: typeof onCompare) =>
    ctx.api.design
      .detail(ctx.tenant, ctx.detail.publisher, ctx.detail.id, version)
      .then((d) => then(version, d.edition.definition), setError);
  return (
    <div className="studio-pop studio-pop-wide" role="dialog" aria-label={t('studio.editions')}>
      <h2 className="studio-poph">{t('studio.editionsOf', { name: ctx.name })}</h2>
      <span className="studio-sub studio-pop-note">{t('studio.editionsHint')}</span>
      {editions.length === 0 ? <p className="studio-pop-row">{t('studio.editionsEmpty')}</p> : null}
      {editions.map((e) => {
        const where = [
          ...ctx.detail.usedIn
            .filter((u) => u.inUse === e.version)
            .map((u) => t('studio.inUseIn', { name: u.name })),
          ...ctx.detail.usedIn
            .filter((u) => u.test === e.version)
            .map((u) => t('studio.testIn', { name: u.name })),
        ].join(' · ');
        const current = e.version === ctx.version && !ctx.dirty;
        return (
          <div key={e.version} className="studio-pop-row studio-edition">
            <strong>{versionName(t, e.version)}</strong>
            <div className="studio-grow studio-pop-col">
              <span>{e.reason}</span>
              <span className="studio-sub">
                {[
                  (e as ElementEdition).author === 'claude' || isFromClaude(e.reason)
                    ? t('studio.byClaude', { name: e.publishedByName ?? t('studio.someone') })
                    : e.publishedByName,
                  dayOf(e.publishedAt, locale),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {where ? <span className="studio-inuse">{where}</span> : null}
            </div>
            {!current ? (
              <div className="studio-pop-col studio-edit-only">
                <Button
                  variant="secondary"
                  data-size="sm"
                  onClick={() => void open(e.version, onCompare)}
                >
                  {t('studio.compare')}
                </Button>
                {ctx.editable ? (
                  <Button
                    variant="tertiary"
                    data-size="sm"
                    onClick={() => void open(e.version, onStartFrom)}
                  >
                    {t('studio.startFrom')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      {error ? <Problems error={error} /> : null}
    </div>
  );
};

const editionOptions = (versions: number[], t: ReturnType<typeof useT>) =>
  versions.map((v) => (
    <option key={v} value={v}>
      {versionName(t, v)}
    </option>
  ));

const ServiceUse = ({ use, onChanged }: { use: ElementUse; onChanged: () => void }) => {
  const ctx = useStudio();
  const t = useT();
  const manage = useRights().has('manage-services');
  const all = ctx.detail.editions.map((e) => e.version).reverse();
  const [pickTest, setPickTest] = useState(ctx.version);
  const older = all.filter((v) => use.inUse !== undefined && v !== use.inUse);
  const [pickBack, setPickBack] = useState(older[0] ?? 0);
  const back = older.includes(pickBack) ? pickBack : (older[0] ?? 0);
  const { busy, error, run } = useBusy();
  const target = { publisher: ctx.detail.publisher, id: ctx.detail.id };
  const reason = (
    key: 'studio.reasonTest' | 'studio.reasonLive' | 'studio.reasonBack',
    version: number,
  ) => t(key, { name: ctx.name, version, service: use.name });
  const act = (work: () => Promise<unknown>, toast: string) =>
    run(async () => {
      await work();
      ctx.toast({ text: toast });
      onChanged();
    });
  const line = [
    use.test === undefined ? t('studio.noTest') : t('studio.testLine', { version: use.test }),
    use.inUse === undefined ? t('studio.notLive') : t('studio.liveLine', { version: use.inUse }),
  ].join(' · ');
  return (
    <div className="studio-svc">
      <div className="studio-row studio-spread">
        <strong>{use.name}</strong>
        <span className="studio-sub">{line}</span>
      </div>
      {manage ? (
        <>
          {use.hasTest === false ? null : (
            <div className="studio-pickrow">
              <label className="visually-hidden" htmlFor={`pt-${use.service}`}>
                {t('studio.pickTest', { name: use.name })}
              </label>
              <select
                id={`pt-${use.service}`}
                className="studio-select"
                value={pickTest}
                onChange={(e) => setPickTest(Number(e.target.value))}
              >
                {editionOptions(all, t)}
              </select>
              <Button
                variant="secondary"
                data-size="sm"
                aria-disabled={busy || pickTest === use.test || undefined}
                onClick={() =>
                  pickTest !== use.test &&
                  void act(
                    () =>
                      ctx.api.design.putInEnvironment(
                        ctx.tenant,
                        use.service,
                        testEnvironment,
                        target,
                        { version: pickTest },
                        reason('studio.reasonTest', pickTest),
                      ),
                    t('studio.putInTestDone', { version: pickTest, name: use.name }),
                  )
                }
              >
                {t('studio.putInTest', { version: pickTest })}
              </Button>
            </div>
          )}
          {use.test !== undefined && use.inUse !== undefined && use.test !== use.inUse ? (
            <div className="studio-pickrow">
              <Button
                variant="tertiary"
                data-size="sm"
                onClick={() => ctx.set({ app: use.service, pop: null, view: 'filled' })}
              >
                {t('studio.seeInTest')}
              </Button>
              <Button
                data-size="sm"
                aria-disabled={busy || undefined}
                onClick={() =>
                  void act(
                    () =>
                      ctx.api.design.putInEnvironment(
                        ctx.tenant,
                        use.service,
                        productionEnvironment,
                        target,
                        { version: use.test ?? 0 },
                        reason('studio.reasonLive', use.test ?? 0),
                      ),
                    t('studio.liveDone', { version: use.test ?? 0, name: use.name }),
                  )
                }
              >
                {t('studio.takeLive', { version: use.test })}
              </Button>
            </div>
          ) : null}
          {use.inUse !== undefined && older.length > 0 ? (
            <div className="studio-pickrow">
              <label className="visually-hidden" htmlFor={`pb-${use.service}`}>
                {t('studio.pickBack', { name: use.name })}
              </label>
              <select
                id={`pb-${use.service}`}
                className="studio-select"
                value={back}
                onChange={(e) => setPickBack(Number(e.target.value))}
              >
                {editionOptions(older, t)}
              </select>
              <Button
                variant="secondary"
                data-size="sm"
                aria-disabled={busy || undefined}
                onClick={() =>
                  void act(
                    () =>
                      ctx.api.design.rollbackInEnvironment(
                        ctx.tenant,
                        use.service,
                        productionEnvironment,
                        target,
                        { version: back },
                        reason('studio.reasonBack', back),
                      ),
                    t('studio.backDone', { version: back, name: use.name }),
                  )
                }
              >
                {t('studio.goBack', { version: back })}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      {error ? <Problems error={error} /> : null}
    </div>
  );
};

const FirstService = ({ version, onChanged }: { version: number; onChanged: () => void }) => {
  const ctx = useStudio();
  const t = useT();
  const [services] = useAsync(
    (signal) => ctx.api.services(ctx.tenant, signal),
    [ctx.api, ctx.tenant],
  );
  const [service, setService] = useState('');
  const { busy, error, run } = useBusy();
  const list = (services.status === 'ready' ? services.data.data : []).filter(
    (s) => !ctx.detail.usedIn.some((u) => u.service === s.id),
  );
  const chosen = service || list[0]?.id || '';
  const chosenName = list.find((s) => s.id === chosen)?.name ?? chosen;
  if (services.status === 'ready' && list.length === 0) return null;
  return (
    <div className="studio-svc">
      <div className="studio-pickrow">
        <label className="visually-hidden" htmlFor="studio-first-service">
          {t('design.chooseService')}
        </label>
        <select
          id="studio-first-service"
          className="studio-select"
          value={chosen}
          onChange={(e) => setService(e.target.value)}
        >
          {list.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <Button
          data-size="sm"
          aria-disabled={busy || !chosen || undefined}
          onClick={() =>
            chosen &&
            void run(async () => {
              await ctx.api.design.pin(
                ctx.tenant,
                chosen,
                { publisher: ctx.detail.publisher, id: ctx.detail.id },
                { version },
                t('studio.reasonFirst', { name: ctx.name, version, service: chosenName }),
              );
              ctx.toast({ text: t('studio.firstDone', { version, name: chosenName }) });
              onChanged();
            })
          }
        >
          {t('studio.putInService', { version })}
        </Button>
      </div>
      {error ? <Problems error={error} /> : null}
    </div>
  );
};

export const UseMenu = ({ version, onChanged }: { version: number; onChanged: () => void }) => {
  const ctx = useStudio();
  const t = useT();
  return (
    <div
      className="studio-pop studio-pop-end studio-pop-use"
      role="dialog"
      aria-label={t('studio.useInService')}
    >
      <h2 className="studio-poph">{t('studio.whereUsed', { name: ctx.name })}</h2>
      {ctx.detail.usedIn.map((u) => (
        <ServiceUse key={u.service} use={u} onChanged={onChanged} />
      ))}
      {ctx.editable ? <FirstService version={version} onChanged={onChanged} /> : null}
      <span className="studio-sub studio-pop-note">{t('studio.backNote')}</span>
    </div>
  );
};
