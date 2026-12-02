import { Fieldset, FieldsetDescription, FieldsetLegend, Radio } from '@digdir/designsystemet-react';
import {
  demoVoiceOf,
  demoVoiceProviders,
  demoVoices,
  silentVoice,
  type DemoVoice,
} from '@genai/contracts';
import { useId, useState } from 'react';
import type { ApiClient } from '../../api';
import { useT } from '../../i18n';
import { useVoiceSamples, VoiceSample } from './VoiceSample';

const languageKey = {
  'nb-NO': 'demos.voiceNbNo',
  'en-GB': 'demos.voiceEnGb',
  'en-US': 'demos.voiceEnUs',
} as const;

const genderKey = { female: 'demos.voiceFemale', male: 'demos.voiceMale' } as const;

export const VoiceSelect = ({
  api,
  label,
  description,
  value,
  onChange,
}: {
  api?: ApiClient | undefined;
  label: string;
  description?: string;
  value: string;
  onChange: (voice: string, known: DemoVoice | undefined) => void;
}) => {
  const t = useT();
  const name = useId();
  const samples = useVoiceSamples(api);
  const [first] = useState(value);
  const unlisted = [...new Set([first, value])].filter((v) => v !== silentVoice && !demoVoiceOf(v));
  const pick = (voice: string) => onChange(voice, demoVoiceOf(voice));
  return (
    <Fieldset>
      <FieldsetLegend>{label}</FieldsetLegend>
      {description ? <FieldsetDescription>{description}</FieldsetDescription> : null}
      {unlisted.map((v) => (
        <Radio
          key={v}
          name={name}
          value={v}
          label={v}
          checked={value === v}
          onChange={() => pick(v)}
        />
      ))}
      {demoVoiceProviders.map((provider) =>
        provider.available ? (
          demoVoices
            .filter((v) => v.provider === provider.id)
            .map((v) => (
              <div key={v.id} className="voice-option">
                <Radio
                  name={name}
                  value={v.id}
                  label={v.name}
                  description={t('demos.voiceMeta', {
                    gender: t(genderKey[v.gender]),
                    language: t(languageKey[v.language]),
                    provider: provider.name,
                  })}
                  checked={value === v.id}
                  onChange={() => pick(v.id)}
                />
                {api ? (
                  <VoiceSample api={api} voice={v.id} name={v.name} samples={samples} />
                ) : null}
              </div>
            ))
        ) : (
          <Radio
            key={provider.id}
            name={name}
            value={provider.id}
            label={provider.name}
            description={t('demos.voiceNotYet')}
            checked={false}
            disabled
            readOnly
          />
        ),
      )}
      <Radio
        name={name}
        value={silentVoice}
        label={t('demos.voiceNone')}
        description={t('demos.voiceNoneHelp')}
        checked={value === silentVoice}
        onChange={() => pick(silentVoice)}
      />
    </Fieldset>
  );
};
