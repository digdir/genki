import { Button } from '@digdir/designsystemet-react';
import type { BlockEvent } from '@genai/contracts/blocks';
import { useState } from 'react';
import { useT } from '../../i18n';
import { CodeUpload } from './CodeUpload';
import { asBlockDraft, bundlePath, sourcePrefix, type Bundle } from './definitions';
import { Problems } from './Problems';
import { useStudio } from './studio-context';

export const bundledDefinition = (
  definition: Record<string, unknown>,
  bundle: Bundle,
  reads: string[],
  events: BlockEvent[],
) => {
  const draft = asBlockDraft(definition);
  const spec = draft.spec;
  return {
    ...draft,
    spec: {
      ...spec,
      sharing: spec.sharing === 'everyone' ? 'organisation' : spec.sharing,
      events,
      code: { ...spec.code, sha256: bundle.sha256, bytes: bundle.bytes, reads },
    },
  } as unknown as Record<string, unknown>;
};

export const CodeBundle = ({ onSaved }: { onSaved: (version: number) => void }) => {
  const ctx = useStudio();
  const t = useT();
  const spec = asBlockDraft(ctx.definition).spec;
  const [bundle, setBundle] = useState<Bundle | undefined>(undefined);
  const [reads, setReads] = useState<string[]>([...(spec.code?.reads ?? [])]);
  const [events, setEvents] = useState<BlockEvent[]>([...(spec.events ?? [])]);
  const [sources, setSources] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const save = async () => {
    if (!bundle || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const carried = await ctx.api.design.files(ctx.tenant, ctx.detail.id, ctx.version);
      const files = {
        ...Object.fromEntries(Object.entries(carried).filter(([p]) => !p.startsWith(sourcePrefix))),
        [bundlePath]: bundle.text,
        ...Object.fromEntries(Object.entries(sources).map(([n, v]) => [`${sourcePrefix}${n}`, v])),
      };
      const result = await ctx.api.design.save(
        bundledDefinition(ctx.definition, bundle, reads, events),
        files,
        t('studio.saveReason', {
          version: Math.max(ctx.version, ctx.detail.latest.version) + 1,
          changes: t('design.newBundle'),
        }),
      );
      onSaved(result.version);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="studio-pop-col">
      <CodeUpload
        bundle={bundle}
        reads={reads}
        events={events}
        sources={sources}
        onBundle={setBundle}
        onReads={setReads}
        onEvents={setEvents}
        onSources={setSources}
      />
      <Button
        data-size="sm"
        aria-disabled={!bundle || busy || undefined}
        onClick={() => void save()}
      >
        {busy
          ? t('design.saving')
          : t('studio.makeEdition', {
              version: Math.max(ctx.version, ctx.detail.latest.version) + 1,
            })}
      </Button>
      {spec.sharing === 'everyone' ? (
        <span className="studio-sub">{t('studio.codeReview')}</span>
      ) : null}
      {error ? <Problems error={error} /> : null}
    </div>
  );
};
