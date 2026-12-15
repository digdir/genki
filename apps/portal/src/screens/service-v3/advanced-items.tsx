import { Button, Heading, Textfield } from '@digdir/designsystemet-react';
import { examplesOf, withExamples } from '../../data/service-form';
import { takesOf } from '../../data/strategies';
import { useT } from '../../i18n';
import { useRights } from '../../Shell';
import { MemorySwitch } from '../services/MemorySwitch';
import { useServiceAddress } from '../service/service-address';
import { useServiceV3 } from './context';

export const MemoryItem = () => {
  const rights = useRights();
  const { api, tenant, id, live, isNew, definition, inUse, patch, readOnly } = useServiceV3();
  const remembers = inUse?.spec.memory !== undefined;
  const { address } = useServiceAddress(api, tenant, id, live && !isNew && remembers);
  return (
    <MemorySwitch
      spec={definition.spec}
      patch={patch}
      readOnly={readOnly}
      appAddress={remembers ? address : undefined}
      clear={
        live && !isNew && inUse && rights.has('manage-services')
          ? { api, tenant, service: id }
          : undefined
      }
    />
  );
};

export const ExamplesEditor = () => {
  const t = useT();
  const { definition, patch, readOnly } = useServiceV3();
  if (takesOf(definition.spec.strategy.id).examples === 'no') return null;
  const examples = examplesOf(definition.spec);
  const setExample = (at: number, part: 'input' | 'output', value: string) =>
    patch((cur) =>
      withExamples(
        cur.spec,
        examplesOf(cur.spec).map((e, j) => (j === at ? { ...e, [part]: value } : e)),
      ),
    );
  return (
    <div className="v3-setup-examples" id="examples">
      <Heading level={3} data-size="2xs">
        {t('v3Setup.examplesRow')}
      </Heading>
      {examples.map((e, i) => (
        <div key={i} className="v3-setup-example">
          <Textfield
            label={t('v3Setup.exampleInLabel', { n: i + 1 })}
            value={e.input}
            readOnly={readOnly}
            onChange={(ev) => setExample(i, 'input', ev.target.value)}
          />
          <Textfield
            label={t('v3Setup.exampleOutLabel', { n: i + 1 })}
            value={e.output}
            readOnly={readOnly}
            onChange={(ev) => setExample(i, 'output', ev.target.value)}
          />
          {readOnly ? null : (
            <Button
              variant="tertiary"
              data-size="sm"
              aria-label={t('setup.removeExampleLabel', { n: i + 1 })}
              onClick={() =>
                patch((cur) =>
                  withExamples(
                    cur.spec,
                    examplesOf(cur.spec).filter((_x, j) => j !== i),
                  ),
                )
              }
            >
              {t('setup.remove')}
            </Button>
          )}
        </div>
      ))}
      {readOnly ? null : (
        <Button
          variant="secondary"
          data-size="sm"
          onClick={() =>
            patch((cur) =>
              withExamples(cur.spec, [...examplesOf(cur.spec), { input: '', output: '' }]),
            )
          }
        >
          {t('setup.addExample')}
        </Button>
      )}
    </div>
  );
};
