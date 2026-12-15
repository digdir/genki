import { Field, Label, Select, ValidationMessage } from '@digdir/designsystemet-react';
import { useT } from '../../i18n';
import { stricterResidency } from '../../data/service-form';
import type { Residency } from '../../types';
import { blocksTry, residencyWord, type ResidencyNeed } from './residency';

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
