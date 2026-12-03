import { Checkbox, Details, Fieldset, Heading, Tag } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useState } from 'react';
import { useT, type PlainKey } from '../../i18n';
import type { Edition } from '../service/sections';
import { useRights } from '../../Shell';
import type { QualityStore } from './compare-store';
import { useServiceV3 } from './context';
import { TenantGates } from '../config/TenantGates';
import { gateMeasured, gateName, judgeGate, type GateState } from './quality-gates';
import { qualityAnchors, useAnchor } from './quality-nav';
import { v3Href } from './tabs';

export const requirementsId = qualityAnchors.requirements;

export const requirementsHref = (routeId: string, edition: Edition) =>
  v3Href(routeId, 'quality', edition, `/${requirementsId}`);

const stateTags: Record<GateState, [PlainKey, 'success' | 'danger' | 'warning' | 'neutral']> = {
  passes: ['qualityTabs.gatePasses', 'success'],
  stops: ['qualityTabs.gateStops', 'danger'],
  advisory: ['v3Quality.gateAdvisory', 'warning'],
  waiting: ['v3Quality.gateNotMeasured', 'neutral'],
  stale: ['v3Quality.measuredBefore', 'neutral'],
};

export const Requirements = ({ store }: { store: QualityStore }) => {
  const t = useT();
  const f = useFormat();
  const { api, tenant, definition, patch, readOnly, tenantName } = useServiceV3();
  const canManage = useRights().has('manage-services') && !readOnly;
  const listed = definition.spec.evaluation?.gates ?? [];
  const shown = store.gates.length > 0;
  const heading = useAnchor<HTMLHeadingElement>('requirements', shown);
  const [orgOpen, setOrgOpen] = useState(false);
  if (!shown) return null;
  const toggle = (gate: string, on: boolean) =>
    patch((d) => {
      const evaluation = d.spec.evaluation ?? {};
      const now = evaluation.gates ?? [];
      const gates = on ? [...new Set([...now, gate])] : now.filter((g) => g !== gate);
      const next = { ...evaluation, gates: gates.length ? gates : undefined };
      return {
        evaluation:
          next.gates === undefined && next.testSets === undefined
            ? undefined
            : Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)),
      };
    });
  return (
    <Fieldset data-size="sm" className="v3-quality-section" id={requirementsId}>
      <Fieldset.Legend>
        <Heading level={2} data-size="2xs" tabIndex={-1} ref={heading}>
          {t('v3Quality.requirementsTitle')}
        </Heading>
      </Fieldset.Legend>
      <Fieldset.Description>{t('v3Quality.requirementsLead')}</Fieldset.Description>
      {store.gates.map((gate) => {
        const mandatory = gate.mandatory === true;
        const on = mandatory || listed.includes(gate.id);
        const judged = judgeGate(gate, store.comparison);
        const [key, color] = stateTags[judged.state];
        const description = [
          mandatory
            ? gate.scope === 'platform'
              ? t('qualityTabs.gateRequiredByPlatform')
              : t('qualityTabs.gateRequiredBy', { org: tenantName })
            : undefined,
          on ? gateMeasured(t, f, judged) : undefined,
        ]
          .filter(Boolean)
          .join('. ');
        return (
          <div key={gate.id} className="v3-quality-gate">
            <Checkbox
              label={gateName(t, f, gate)}
              description={description || undefined}
              checked={on}
              readOnly={mandatory || !canManage}
              disabled={mandatory || !canManage}
              onChange={(e) => toggle(gate.id, e.target.checked)}
            />
            {on ? (
              <Tag data-size="sm" data-color={color}>
                {t(key)}
              </Tag>
            ) : null}
          </div>
        );
      })}
      {canManage ? (
        <Details data-size="sm" onToggle={() => setOrgOpen(true)}>
          <Details.Summary>{t('v3Quality.orgGates')}</Details.Summary>
          <Details.Content>
            {orgOpen ? <TenantGates api={api} tenant={tenant} /> : null}
          </Details.Content>
        </Details>
      ) : null}
    </Fieldset>
  );
};
