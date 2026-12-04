import { Button, Paragraph } from '@digdir/designsystemet-react';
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
        {t('builderBlocks.residencyWhy', { where: residencyWord(t, fix.required) })}
      </Paragraph>
      <div className="actions">
        <Button data-size="sm" variant="secondary" onClick={() => fix.onAllow(fix.needed)}>
          {fix.needed === 'global'
            ? t('builderBlocks.residencyAllowAnywhere')
            : t('builderBlocks.residencyAllow', { where: residencyWord(t, fix.needed) })}
        </Button>
        {swap ? (
          <Button data-size="sm" variant="tertiary" onClick={() => fix.onModel(swap.id)}>
            {t('builderBlocks.residencyNorwayModel', { name: displayName(swap) })}
          </Button>
        ) : null}
      </div>
    </>
  );
};
