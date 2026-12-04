import { Alert, Heading, Paragraph } from '@digdir/designsystemet-react';
import { useEffect, useRef } from 'react';
import { ApiError } from '../api';
import {
  exampleDefinitions,
  exampleMessages,
  exampleTemplate,
  exampleVersions,
  serviceRows,
  type ServiceRow,
} from '../data/services';
import { applySpec, asServiceDefinition, forTenant } from '../data/service-definition';
import { channelKeys, channelOn, jobOf } from '../data/service-form';
import { usePortalFormat } from '../format';
import { navigate, redirectFrom, useAsync } from '../hooks';
import { useT } from '../i18n';
import type { ScreenProps } from '../screen';
import { needsRight, rightLabel, useRights } from '../Shell';
import { EmptyState, ErrorState, Loading } from '../states';
import { listedServiceCount, rememberServiceNames } from '../listed-services';
import { modelLabel } from '../models';
import { StrategyCatalogue } from '../strategy-catalogue';
import { useFlag, useFlags } from '../flags';
import { saveRecommendedDraft } from './service-v3/new-draft';
import { ServiceLoading } from './service/ServiceLoading';
import { productionEnvironment } from '../api/environments';
import { availableSections, editionOf, editionView, locate, servicePath } from './service/sections';
import { Builder, newDraftId, newServiceInit, type BuilderInit } from './services/Builder';
import { ServiceList, type ListedService } from './services/ServiceList';
import { startKeysFor } from './service-v3/starts';
import './services.css';

const tweaks: Record<string, string> = {
  liste: '/services',
  ny: '/services/new',
  'uttrekk-samtale': '/services/soknadsuttrekk/setup',
  'uttrekk-inn-og-ut': '/services/soknadsuttrekk/setup?pane=tjeneste',
  'uttrekk-prove': '/services/soknadsuttrekk/test',
  'uttrekk-yaml': '/services/soknadsuttrekk/advanced/yaml',
  'uttrekk-publiser': '/services/soknadsuttrekk?publiser=1',
  samtaletjeneste: '/services/rapportassistenten/test',
};

const ListScreen = ({ api, tenant, tenantName, live }: ScreenProps) => {
  const p = usePortalFormat();
  const { t } = p;
  const v3 = useFlag('serviceV3');
  const [state, retry] = useAsync(
    async (signal): Promise<{ rows: ListedService[]; listed?: number }> => {
      if (live) {
        const [services, drafts, models] = await Promise.all([
          api.services(tenant, signal),
          api.quality.drafts(tenant, signal),
          api.listModels({ all: true }, signal).catch(() => []),
        ]);
        const unpublished = drafts
          .filter((d) => d.latestVersion === null)
          .map((d): ServiceRow => ({
            id: d.id,
            name: d.name ?? t('services.newServiceName'),
            purpose: d.purpose,
            job: jobOf(d.outputKind),
            start: [],
            status: 'Utkast',
            usage: '–',
            unit: t('servicesScreen.runsUnit'),
            by: p.actor(d.by, d.byName),
            when: p.dateTime(d.at),
          }));
        const rows = [
          ...unpublished,
          ...services.data.map((s): ListedService => ({
            id: s.id,
            name: s.name,
            purpose: s.purpose,
            ...(s.model ? { model: modelLabel(s.model.id, models) } : {}),
            job: jobOf(s.outputKind),
            start: startKeysFor(s.channels, v3).map((key) => t(key)),
            status:
              s.lifecycle === 'archived'
                ? 'Arkivert'
                : s.status === 'paused'
                  ? 'Satt på pause'
                  : 'I bruk',
            usage: p.number(s.runsThisWeek),
            unit: t(v3 ? 'v3Overview.listUnit' : 'servicesScreen.runsUnit'),
            by: s.updatedBy ? p.actor(s.updatedBy, s.updatedByName) : '–',
            when: s.updatedAt ? p.dateTime(s.updatedAt) : '–',
          })),
        ];
        return { rows, listed: listedServiceCount(services.data, drafts) };
      }
      const definitions = await api.listDefinitions(tenant, signal);
      const unknown = definitions.filter(
        (d) => d.kind === 'Service' && !serviceRows.some((r) => r.id === d.id),
      );
      const extra = await Promise.all(
        unknown.map(async (d): Promise<ListedService> => {
          const full = await api.getDefinition(tenant, 'Service', d.id, signal);
          const service = asServiceDefinition(full.latest.definition);
          return {
            id: d.id,
            name: service.metadata.name ?? d.id,
            purpose: service.spec.purpose,
            ...(service.spec.model?.primary
              ? { model: modelLabel(service.spec.model.primary) }
              : {}),
            job: jobOf(service.spec.output.kind),
            start: startKeysFor(
              channelKeys.filter((key) => channelOn(service.spec, key)),
              v3,
            ).map((key) => t(key)),
            status: 'I bruk',
            usage: '–',
            unit: t('servicesScreen.runsUnit'),
            by: p.actor(full.latest.publishedBy, full.latest.publishedByName),
            when: p.dateTime(full.latest.publishedAt),
          };
        }),
      );
      const known = serviceRows.map((r): ListedService => {
        const model = exampleDefinitions[r.id]?.spec.model?.primary;
        return model ? { ...r, model: modelLabel(model) } : r;
      });
      return { rows: [...known, ...extra] };
    },
    [api, tenant, live, v3],
  );
  useEffect(() => {
    if (state.status === 'ready') rememberServiceNames(tenant, state.data.rows);
  }, [state, tenant]);
  if (state.status !== 'ready')
    return (
      <ServiceList
        tenantName={tenantName}
        placeholder={
          state.status === 'loading' ? (
            <Loading label={t('servicesScreen.loadingServices')} shape="list" onRetry={retry} />
          ) : (
            <ErrorState error={state.error} onRetry={retry} />
          )
        }
      />
    );
  return (
    <ServiceList
      rows={state.data.rows}
      tenantName={tenantName}
      {...(state.data.listed === undefined ? {} : { listed: state.data.listed })}
    />
  );
};

// Until the service loads, its address may name a section of either kind.
const eitherKind = [
  ...new Set([...availableSections({ isNew: false }), ...availableSections({ isNew: true })]),
];

const useLocation = (id: string, route: ScreenProps['route'], isNew: boolean) => {
  const location = locate(
    id,
    route.segments,
    route.query,
    isNew ? availableSections({ isNew }) : eitherKind,
  );
  const { redirect } = location;
  useEffect(() => {
    if (redirect) redirectFrom(route, `#${redirect}`);
  }, [redirect, route]);
  return location;
};

const paneOf = (query: URLSearchParams) => {
  const p = query.get('pane');
  return p === 'assistent' || p === 'tjeneste' ? p : undefined;
};

const BuilderScreen = (
  props: ScreenProps & { id: string; location: ReturnType<typeof locate> },
) => {
  const { api, tenant, id, route, location } = props;
  const p = usePortalFormat();
  const { t } = p;
  const canManage = useRights().has('manage-services');
  const v3 = useFlag('serviceV3');
  const inUse =
    editionOf(route.query) === 'inUse' && editionView(location.section, 'inUse') === 'inUse';
  const [state, retry] = useAsync(
    async (signal) => {
      try {
        if (inUse && props.live) {
          const [found, pointers] = await Promise.all([
            api.getDefinition(tenant, 'Service', id, signal),
            api.environments.list(tenant, id, signal).catch(() => undefined),
          ]);
          const prod = pointers?.environments.find((e) => e.name === productionEnvironment);
          const version = prod?.version ?? found.latest.version;
          const shown =
            version === found.latest.version
              ? found.latest
              : await api.getVersion(tenant, 'Service', id, version, signal);
          return { found, draft: undefined, inUse: shown };
        }
        const [found, opened] = await Promise.all([
          api.getDefinition(tenant, 'Service', id, signal),
          props.live ? api.quality.openDraft(tenant, id, t('services.rebaseReason')) : undefined,
        ]);
        if (opened?.behind && !canManage) return { found, draft: undefined };
        if (opened?.rebasedFrom !== undefined)
          return { found, draft: opened, rebasedTo: opened.latestVersion ?? found.latest.version };
        return { found, draft: opened };
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        const unpublished = props.live ? await api.quality.draft(tenant, id, signal) : undefined;
        return unpublished ? { unpublished } : undefined;
      }
    },
    [api, tenant, id, props.live, canManage, inUse],
  );
  const loadedInUse = state.status === 'ready' && state.data !== undefined && 'inUse' in state.data;
  const otherEdition =
    state.status === 'ready' &&
    state.data !== undefined &&
    'found' in state.data &&
    loadedInUse !== (inUse && props.live === true);
  const unpublishedDraft =
    state.status === 'ready' && state.data !== undefined && 'unpublished' in state.data;
  const settled = locate(
    id,
    route.segments,
    route.query,
    availableSections({ isNew: unpublishedDraft }),
  );
  const settledRedirect = state.status === 'ready' ? settled.redirect : undefined;
  useEffect(() => {
    if (settledRedirect) redirectFrom(route, `#${settledRedirect}`);
  }, [settledRedirect, route]);
  if (state.status === 'loading' || otherEdition)
    return (
      <ServiceLoading
        tenant={tenant}
        id={id}
        section={location.section}
        label={t('servicesScreen.loadingService')}
        onRetry={retry}
      />
    );
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  if (state.data && 'unpublished' in state.data) {
    const { unpublished } = state.data;
    const sections = availableSections({ isNew: true });
    return (
      <Builder
        key={id}
        api={api}
        tenant={tenant}
        tenantName={props.tenantName}
        live={props.live}
        init={{
          id,
          isNew: true,
          definition: asServiceDefinition(unpublished.definition),
          files: unpublished.files,
          draftRevision: unpublished.revision,
          messages: [],
          extraCards: {},
          versions: [],
          status: 'Utkast',
        }}
        route={route}
        section={
          v3 && !route.segments[2]
            ? 'overview'
            : sections.includes(settled.section)
              ? settled.section
              : 'setup'
        }
        detail={settled.detail}
        pane={paneOf(route.query)}
        openPublish={false}
      />
    );
  }
  const live = state.data?.found;
  const draft = live ? state.data?.draft : undefined;
  const shownInUse = state.data && 'inUse' in state.data ? state.data.inUse : undefined;
  const current = shownInUse ?? draft ?? live?.latest;
  const row = props.live ? undefined : serviceRows.find((r) => r.id === id);
  const example = props.live ? undefined : exampleDefinitions[id];
  if (!live && !row && !example)
    return (
      <EmptyState title={t('servicesScreen.notFoundTitle')}>
        <Paragraph>
          {t.rich('servicesScreen.notFoundText', {
            link: (c) => <a href="#/services">{c}</a>,
          })}
        </Paragraph>
      </EmptyState>
    );
  const definition =
    example ??
    (current
      ? asServiceDefinition(current.definition)
      : applySpec(exampleTemplate(row?.job ?? 'answers', row?.name ?? id), {
          purpose: row?.purpose ?? '',
        }));
  const init: BuilderInit = {
    id,
    isNew: false,
    definition,
    messages: props.live ? [] : (exampleMessages[id] ?? []),
    extraCards: {},
    versions: live
      ? [...live.versions].reverse().map((v, i) => ({
          n: v.version,
          when: p.dateTime(v.publishedAt),
          who: p.actor(v.publishedBy, v.publishedByName),
          state: i === 0 ? ('I bruk' as const) : ('Tidligere' as const),
          score: '',
          diff: [],
          reason: v.reason,
          live: true,
        }))
      : props.live
        ? []
        : (exampleVersions[id] ?? []),
    status: row?.status ?? 'I bruk',
    ...(current?.files ? { files: current.files } : {}),
    ...(draft ? { draftRevision: draft.revision } : {}),
    ...(state.data && 'rebasedTo' in state.data ? { rebasedTo: state.data.rebasedTo } : {}),
    ...(props.live && live ? { opened: draft ?? null } : {}),
  };
  const pane = paneOf(route.query);
  return (
    <Builder
      key={`${id}-${live?.latest.version ?? 0}-${inUse ? 'in-use' : 'test'}`}
      api={api}
      tenant={tenant}
      tenantName={props.tenantName}
      live={props.live}
      init={init}
      route={route}
      section={settled.section}
      detail={settled.detail}
      pane={pane}
      openPublish={route.query.get('publiser') === '1'}
      edition={inUse ? 'inUse' : 'test'}
      {...(shownInUse ? { inUseEdition: shownInUse } : {})}
      onPublished={retry}
    />
  );
};

const ServiceNeedsRight = () => {
  const t = useT();
  return (
    <div className="state">
      <Alert data-color="info" data-size="sm">
        <Heading level={1} data-size="2xs">
          {t('states.noAccess')}
        </Heading>
        <Paragraph data-size="sm">{needsRight('manage-services', t)}</Paragraph>
      </Alert>
    </div>
  );
};

export const Services = (props: ScreenProps) => {
  const t = useT();
  const { route } = props;
  const [, id] = route.segments;
  const tweak = route.query.get('visning');
  const canManage = useRights().has('manage-services');
  useEffect(() => {
    const target = tweak ? tweaks[tweak] : undefined;
    if (target) navigate(target);
  }, [tweak]);
  if (!id) return <ListScreen {...props} />;
  if (id !== 'new' && !canManage) return <ServiceNeedsRight />;
  const fallback =
    id === 'new' ? undefined : (
      <ServiceLoading
        tenant={props.tenant}
        id={id}
        section={
          locate(id, route.segments, route.query, availableSections({ isNew: false })).section
        }
        label={t('servicesScreen.loadingService')}
      />
    );
  return (
    <StrategyCatalogue api={props.api} tenant={props.tenant} fallback={fallback}>
      <ServiceScreens {...props} />
    </StrategyCatalogue>
  );
};

/** A new service in the example portal, which has no drafts to save. */
const mockStart: BuilderInit = {
  ...newServiceInit('answers', '', '', false),
  messages: [],
  extraCards: {},
};

/** Saves an empty draft for a new service and opens its Oppsett. */
const StartDraft = ({ api, tenant }: Pick<ScreenProps, 'api' | 'tenant'>) => {
  const t = useT();
  const reason = t('services.draftSavedReason');
  // One draft per visit and tenant: React may run the effect twice in development.
  const started = useRef<{ tenant: string; id: Promise<string> }>(undefined);
  const opened = useRef(tenant);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [state, retry] = useAsync(() => {
    // Switching organisation leaves this screen; save nothing for the one switched to.
    if (tenant !== opened.current) return new Promise<string>(() => undefined);
    if (started.current?.tenant !== tenant)
      started.current = {
        tenant,
        id: (async () => {
          const template = await api.definitionTemplate(tenant, 'Service');
          if (!mounted.current) throw new Error('left Ny tjeneste');
          const id = newDraftId();
          const { definition } = newServiceInit('answers', '', '', true, template);
          const stamped = forTenant(definition, { tenant, id: 'ny-tjeneste', version: 1 });
          const draft = { ...stamped, metadata: { ...stamped.metadata, name: '' } };
          await api.quality.saveDraft(
            tenant,
            id,
            { definition: draft as unknown as Record<string, unknown>, files: {}, revision: 0 },
            reason,
          );
          return id;
        })(),
      };
    const current = started.current;
    return current.id.catch((error: unknown) => {
      if (started.current === current) started.current = undefined;
      throw error;
    });
  }, [api, tenant]);
  useEffect(() => {
    if (state.status === 'ready') window.location.replace(`#${servicePath(state.data, 'setup')}`);
  }, [state]);
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  return <Loading label={t('servicesScreen.loadingStart')} shape="form" />;
};

/** Saves a draft with the recommended setup and opens its Oppsett. */
const StartRecommendedDraft = ({
  api,
  tenant,
  start,
}: Pick<ScreenProps, 'api' | 'tenant'> & { start: string | undefined }) => {
  const t = useT();
  const reason = t('services.draftSavedReason');
  const started = useRef<{ tenant: string; id: Promise<string> }>(undefined);
  const opened = useRef(tenant);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [state, retry] = useAsync(() => {
    if (tenant !== opened.current) return new Promise<string>(() => undefined);
    if (started.current?.tenant !== tenant)
      started.current = {
        tenant,
        id: saveRecommendedDraft({
          api,
          tenant,
          start,
          locale: t.locale,
          reason,
          stillOpen: () => mounted.current,
        }),
      };
    const current = started.current;
    return current.id.catch((error: unknown) => {
      if (started.current === current) started.current = undefined;
      throw error;
    });
  }, [api, tenant]);
  useEffect(() => {
    if (state.status === 'ready') window.location.replace(`#${servicePath(state.data, 'setup')}`);
  }, [state]);
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  return <Loading label={t('servicesScreen.loadingStart')} shape="form" />;
};

const ServiceScreens = (props: ScreenProps) => {
  const t = useT();
  const canCreate = useRights().has('manage-services');
  const { route } = props;
  const [, id] = route.segments;
  const building = id === 'new';
  const v3 = useFlag('serviceV3');
  const flagsReady = useFlags().ready;
  const flagsSeen = useRef(false);
  if (flagsReady) flagsSeen.current = true;
  const location = useLocation(id ?? '', route, building);

  if (!id) return <ListScreen {...props} />;
  if (id === 'new' && !canCreate)
    return (
      <div className="stack">
        <Heading level={1} data-size="lg">
          {t('services.newTitle')}
        </Heading>
        <Alert data-color="info">
          <Heading level={2} data-size="xs">
            {t('servicesScreen.cannotCreateTitle')}
          </Heading>
          <Paragraph>
            {t('servicesScreen.cannotCreateText', { right: rightLabel(t, 'manage-services') })}
          </Paragraph>
        </Alert>
        <a href="#/services">{t('servicesScreen.backToServices')}</a>
      </div>
    );
  if (building) {
    const start = route.query.get('start');
    if (props.live && v3 && start !== 'blank')
      return (
        <StartRecommendedDraft
          key={`${route.query.get('org') ?? ''}-${start ?? ''}`}
          api={props.api}
          tenant={props.tenant}
          start={start ?? undefined}
        />
      );
    if (props.live && !flagsSeen.current)
      return <Loading label={t('servicesScreen.loadingStart')} shape="form" />;
    if (props.live)
      return (
        <StartDraft
          key={`${route.query.get('org') ?? ''}-${start ?? ''}`}
          api={props.api}
          tenant={props.tenant}
        />
      );
    return (
      <Builder
        key="new"
        api={props.api}
        tenant={props.tenant}
        tenantName={props.tenantName}
        live={props.live}
        init={mockStart}
        route={route}
        section={location.section}
        detail={location.detail}
        pane={paneOf(route.query)}
        openPublish={false}
      />
    );
  }
  if (!flagsSeen.current)
    return (
      <ServiceLoading
        tenant={props.tenant}
        id={id}
        section={location.section}
        label={t('servicesScreen.loadingService')}
      />
    );
  return <BuilderScreen key={id} {...props} id={id} location={location} />;
};
