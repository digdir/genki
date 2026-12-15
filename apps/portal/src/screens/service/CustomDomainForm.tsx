import {
  Button,
  Field,
  Fieldset,
  Label,
  Radio,
  Select,
  Textfield,
} from '@digdir/designsystemet-react';
import { useState } from 'react';
import type { ApiClient } from '../../api';
import { productionEnvironment } from '../../api/environments';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { HostnameView } from '../../types';
import { placeName } from './dev-format';

type Purpose = 'show' | 'redirect';

export const redirectTargets = (hostnames: readonly HostnameView[], client: string) =>
  hostnames
    .filter(
      (h) =>
        h.client === client &&
        !h.redirectTo &&
        h.state !== 'removed' &&
        h.state !== 'failed' &&
        h.state !== 'lapsed',
    )
    .map((h) => h.hostname);

export const CustomDomainForm = ({
  api,
  tenant,
  service,
  client,
  hostnames,
  busy,
  act,
}: {
  api: ApiClient;
  tenant: string;
  service: string;
  client: string;
  hostnames: readonly HostnameView[];
  busy: boolean;
  act: (work: () => Promise<unknown>) => Promise<boolean>;
}) => {
  const t = useT();
  const [clients] = useAsync(
    (signal) => api.listClients(tenant, service, signal).catch(() => undefined),
    [api, tenant, service],
  );
  const [domain, setDomain] = useState('');
  const [purpose, setPurpose] = useState<Purpose>('show');
  const [environment, setEnvironment] = useState(productionEnvironment);
  const [target, setTarget] = useState('');

  const listed = clients.status === 'ready' ? (clients.data?.clients ?? []) : [];
  const allowed = listed.find((c) => c.definition.metadata.id === client)?.definition.spec
    .environments;
  const environments = allowed?.length ? allowed : [productionEnvironment];
  const targets = redirectTargets(hostnames, client);
  const redirecting = purpose === 'redirect' && targets.length > 0;
  const chosenTarget = targets.includes(target) ? target : targets[0];
  const chosenEnvironment = environments.includes(environment)
    ? environment
    : (environments[0] ?? productionEnvironment);

  const add = async () => {
    const hostname = domain.trim().toLowerCase();
    if (!hostname || busy) return;
    const done = await act(() =>
      api.addHostname(
        tenant,
        client,
        redirecting && chosenTarget
          ? { hostname, redirectTo: chosenTarget }
          : { hostname, environment: chosenEnvironment },
        t('serviceAddress.reasonAdd', { hostname }),
      ),
    );
    if (done) setDomain('');
  };

  return (
    <form
      className="fe-address-add"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <Textfield
        label={t('serviceAddress.customDomain')}
        data-size="sm"
        value={domain}
        onChange={(e) => setDomain(e.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
      {targets.length > 0 ? (
        <Fieldset data-size="sm">
          <Fieldset.Legend>{t('serviceRequests.purpose')}</Fieldset.Legend>
          <Radio
            name="fe-address-purpose"
            value="show"
            label={t('serviceRequests.purposeShow')}
            checked={purpose === 'show'}
            onChange={() => setPurpose('show')}
          />
          <Radio
            name="fe-address-purpose"
            value="redirect"
            label={t('serviceRequests.purposeRedirect')}
            checked={purpose === 'redirect'}
            onChange={() => setPurpose('redirect')}
          />
        </Fieldset>
      ) : null}
      {redirecting ? (
        <Field data-size="sm">
          <Label htmlFor="fe-address-target">{t('serviceRequests.redirectTarget')}</Label>
          <Select
            id="fe-address-target"
            value={chosenTarget ?? ''}
            onChange={(e) => setTarget(e.target.value)}
          >
            {targets.map((name) => (
              <Select.Option key={name} value={name}>
                {name}
              </Select.Option>
            ))}
          </Select>
        </Field>
      ) : environments.length > 1 ? (
        <Field data-size="sm">
          <Label htmlFor="fe-address-environment">{t('serviceRequests.environment')}</Label>
          <Select
            id="fe-address-environment"
            value={chosenEnvironment}
            onChange={(e) => setEnvironment(e.target.value)}
          >
            {environments.map((name) => (
              <Select.Option key={name} value={name}>
                {placeName(t, name)}
              </Select.Option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Button
        type="submit"
        variant="secondary"
        data-size="sm"
        aria-disabled={busy || !domain.trim() || undefined}
      >
        {t('serviceAddress.add')}
      </Button>
    </form>
  );
};
