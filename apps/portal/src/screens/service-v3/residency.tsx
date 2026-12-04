import {
  Button,
  Field,
  Label,
  Paragraph,
  Select,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { createContext, useContext } from 'react';
import { useT, type PlainKey, type T } from '../../i18n';
import { datasetsOf, neededResidency, stricterResidency } from '../../data/service-form';
import type { ServiceSpec } from '../../data/service-definition';
import { displayName, fitsOperation, usable } from '../../models';
import type { ModelOption, Residency } from '../../types';

const whereKeys: Record<Residency, PlainKey> = {
  norway: 'setupList.whereNorway',
  eu: 'setupList.whereEu',
  global: 'setupList.residencyAnywhere',
};

export const residencyWord = (t: T, r: Residency) => t(whereKeys[r]);

export interface ResidencyNeed {
  required: Residency;
  needed: Residency | undefined;
  othersNeed: Residency;
  norwayModel: ModelOption | undefined;
}

export const residencyNeed = (
  spec: ServiceSpec,
  models: ModelOption[] | undefined,
  datasets: { id: string; residency?: Residency | undefined }[] | undefined,
): ResidencyNeed => {
  const placeOf = (ref: string) =>
    (datasets?.find((d) => d.id === ref) ?? datasets?.find((d) => d.id.endsWith(`/${ref}`)))
      ?.residency;
  const modelOf = (id: string) => models?.find((m) => m.id === id);
  const others = [spec.model.fallback, ...Object.values(spec.model.operations ?? {})].filter(
    (id): id is string => !!id,
  );
  const othersNeed = neededResidency(
    ...datasetsOf(spec).map((d) => placeOf(d.dataset)),
    ...others.map((id) => modelOf(id)?.residency),
  );
  const primary = modelOf(spec.model.primary);
  const needed = primary && datasets ? neededResidency(primary.residency, othersNeed) : undefined;
  return {
    required: (spec.model.residency as Residency | undefined) ?? needed ?? 'eu',
    needed,
    othersNeed,
    norwayModel: models?.find(
      (m) => m.residency === 'norway' && usable(m) && fitsOperation(m, 'chat'),
    ),
  };
};

export const isResidencyProblem = (problem: { message: string }) =>
  /, outside (norway|eu)\b|krever at data behandles/.test(problem.message);

export interface ResidencyFix extends ResidencyNeed {
  onAllow: (residency: Residency) => void;
  onModel: (id: string) => void;
}

const FixContext = createContext<ResidencyFix | undefined>(undefined);
export const ResidencyFixProvider = FixContext.Provider;
export const useResidencyFix = () => useContext(FixContext);

export const blocksTry = (
  need: ResidencyNeed | undefined,
): need is ResidencyNeed & {
  needed: Residency;
} => !!need?.needed && stricterResidency(need.required, need.needed);

/** One sentence on what requires the place and where it is set, with a button for each way out. */
export const ResidencyActions = ({ fix }: { fix: ResidencyFix }) => {
  const t = useT();
  if (!blocksTry(fix)) return null;
  const swap = stricterResidency(fix.required, fix.othersNeed) ? undefined : fix.norwayModel;
  return (
    <>
      <Paragraph data-size="sm">
        {t('v3Advanced.residencyWhy', { where: residencyWord(t, fix.required) })}
      </Paragraph>
      <div className="actions">
        <Button data-size="sm" variant="secondary" onClick={() => fix.onAllow(fix.needed)}>
          {fix.needed === 'global'
            ? t('v3Advanced.residencyAllowAnywhere')
            : t('v3Advanced.residencyAllow', { where: residencyWord(t, fix.needed) })}
        </Button>
        {swap ? (
          <Button data-size="sm" variant="tertiary" onClick={() => fix.onModel(swap.id)}>
            {t('v3Advanced.residencyNorwayModel', { name: displayName(swap) })}
          </Button>
        ) : null}
      </div>
    </>
  );
};

/** Where the service may process data: what its setup needs, or a stricter place the owner requires. */
export const ResidencyRequirement = ({
  need,
  readOnly,
  onChange,
}: {
  need: ResidencyNeed;
  readOnly: boolean;
  onChange: (residency: Residency) => void;
}) => {
  const t = useT();
  const { required, needed } = need;
  const label = (r: Residency) =>
    r === needed
      ? t('v3Advanced.residencyNeeded', { where: residencyWord(t, r) })
      : needed && stricterResidency(r, needed)
        ? t('v3Advanced.residencyRequire', { where: residencyWord(t, r) })
        : residencyWord(t, r);
  return (
    <Field className="narrow-field">
      <Label htmlFor="v3-residency">{t('v3Advanced.residencyLabel')}</Label>
      <Select
        id="v3-residency"
        value={required}
        disabled={readOnly}
        aria-invalid={blocksTry(need) || undefined}
        onChange={(e) => onChange(e.target.value as Residency)}
      >
        {(['norway', 'eu', 'global'] as const).map((r) => (
          <Select.Option key={r} value={r}>
            {label(r)}
          </Select.Option>
        ))}
      </Select>
      {blocksTry(need) ? (
        <ValidationMessage>
          {t('v3Advanced.residencyBlocked', { where: residencyWord(t, need.needed) })}
        </ValidationMessage>
      ) : null}
    </Field>
  );
};
