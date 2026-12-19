import {
  Details,
  Divider,
  Fieldset,
  Heading,
  Link,
  Paragraph,
  Switch,
  Tag,
} from '@digdir/designsystemet-react';
import {
  keepsOwnDocuments,
  projectDocumentsOn,
  strategySearchesFiles,
  takesConversationFiles,
} from '@genai/definitions/uploads';
import { SchemaForm, type UiSchema, type Value } from '@genai/schema-forms';
import {
  blockSpec,
  blocksAllowedIn,
  moveTo,
  nameKey,
  needKey,
  offerOf,
  optionInForce,
  optionKey,
  optionOfferOf,
  partnersOf,
  placeIn,
  placesHelpKey,
  settingsOf,
  settingsSchema,
  turnOff,
  withSetting,
  zonesOf,
  type BlockId,
  type BuilderKey,
  type BuilderState,
  type Need,
  type ServiceFacts,
  type Zone,
} from '@genai/ui-blocks/builder';
import { Fragment } from 'react';

/** A name with the «Kommer» tag, for what is not built yet. */
export const ComingName = ({ name }: { name: string }) => {
  const t = useT();
  return (
    <span className="coming-name">
      {name}
      <Tag data-size="sm" data-color="neutral">
        {t('setupList.comingTag')}
      </Tag>
    </span>
  );
};
import { useT, type PlainKey, type T } from '../../../i18n';

/** The catalogue key of a block's name. */
export const blockLabel = (id: BlockId) => nameKey(id);

/** The block out of the zone; one that stands in another zone too stays there. */
export const takeOut = (state: BuilderState, id: BlockId, zone: Zone) => {
  const elsewhere = zonesOf(state.layout, id).find((other) => other !== zone);
  return elsewhere ? moveTo(state, id, elsewhere) : turnOff(state, id);
};

const helpKey = (id: BlockId) => `${nameKey(id)}Help` as BuilderKey;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The block's options schema with the catalogue's words in place of its keys. */
const wordedSchema = (id: BlockId, t: T): UiSchema => {
  const schema = settingsSchema(id);
  return {
    ...schema,
    properties: Object.fromEntries(
      blockSpec(id).options.map((option) => {
        const key = optionKey(id, option.id);
        return [
          option.id,
          {
            ...schema.properties[option.id],
            'x-label': t(key),
            'x-help': t(`${key}Help` as BuilderKey),
            ...(option.kind === 'choice'
              ? {
                  'x-enumLabels': Object.fromEntries(
                    option.choices.map((choice) => [
                      choice,
                      t(`${key}${capital(choice)}` as BuilderKey),
                    ]),
                  ),
                }
              : {}),
          },
        ];
      }),
    ),
  } as unknown as UiSchema;
};

export const zoneLabel: Record<Zone, PlainKey> = {
  primary: 'builderBlocks.panelLeft',
  main: 'builderBlocks.panelMain',
  secondary: 'builderBlocks.panelRight',
};

const groups: { zone: Zone; legend: PlainKey }[] = [
  { zone: 'primary', legend: 'builderBlocks.groupLeft' },
  { zone: 'main', legend: 'builderBlocks.groupMain' },
  { zone: 'secondary', legend: 'builderBlocks.groupRight' },
];

const reasons = (t: T, needs: readonly Need[]) => needs.map((need) => t(needKey(need))).join(' ');

/** The two switches for documents a person keeps, as the draft has them (#1374). */
export interface KeptDocumentsChange {
  own: boolean;
  projects: boolean;
}

export interface KeptDocuments extends KeptDocumentsChange {
  /** Only a strategy that searches can search them (#1374 Q2). */
  offered: boolean;
  onChange: (next: KeptDocumentsChange) => void;
}

/**
 * Chat's «Filer i samtalen»: the definition's `spec.uploads.conversation`, not a layout setting; and
 * beside it the documents a person keeps, `spec.uploads.kept` and `spec.uploads.projectDocuments`.
 */
export interface ConversationFiles {
  on: boolean;
  offered: boolean;
  searches?: boolean;
  onChange: (on: boolean) => void;
  kept?: KeptDocuments | undefined;
}

export const readsConversationFiles = (strategy: unknown) => strategy !== 'remote-agent';

/** The switch as a draft has it: on with the new field or the old `knowledge.runtimeDocuments`. */
export const conversationFilesOf = (
  definition: Record<string, unknown>,
  onChange: (on: boolean) => void,
  onKept?: (next: KeptDocumentsChange) => void,
): ConversationFiles => {
  const spec = (definition.spec ?? {}) as { strategy?: { id?: unknown } };
  const searches = strategySearchesFiles(spec.strategy?.id);
  return {
    on: takesConversationFiles(spec),
    offered: readsConversationFiles(spec.strategy?.id),
    searches,
    onChange,
    ...(onKept
      ? {
          kept: {
            own: keepsOwnDocuments(spec),
            projects: projectDocumentsOn(spec),
            offered: searches,
            onChange: onKept,
          },
        }
      : {}),
  };
};

/** An option the definition holds, which the layout's settings do not draw. */
const inDefinition = (id: BlockId, option: string) => {
  const spec = blockSpec(id).options.find((o) => o.id === option);
  return spec?.kind === 'switch' && spec.definition !== undefined;
};

/** The person's choice of a block the draft cannot back yet, let go: it stays off. */
const release = (state: BuilderState, id: BlockId, zone: Zone): BuilderState => {
  const held = (state.held ?? []).filter((e) => !(e.zone === zone && e.placed.block === id));
  return { ...state, held: held.length > 0 ? held : undefined };
};

/** «Brukernes egne dokumenter» and «Dokumenter i prosjekter», or why the service cannot have them. */
export const KeptSwitches = ({
  kept,
  disabled = false,
}: {
  kept: KeptDocuments;
  disabled?: boolean;
}) => {
  const t = useT();
  if (!kept.offered)
    return (
      <Paragraph data-size="sm" className="meta">
        {t('builderBlocks.keptNotSearched')}
      </Paragraph>
    );
  return (
    <>
      <Switch
        label={t('builderBlocks.keptOwn')}
        description={t('builderBlocks.keptOwnHelp')}
        checked={kept.own}
        disabled={disabled}
        onChange={() => kept.onChange({ own: !kept.own, projects: kept.projects })}
      />
      <Switch
        label={t('builderBlocks.keptProjects')}
        description={t('builderBlocks.keptProjectsHelp')}
        checked={kept.projects}
        disabled={disabled}
        onChange={() => kept.onChange({ own: kept.own, projects: !kept.projects })}
      />
    </>
  );
};

/** A block's options the draft backs, drawn from their schema; the rest with why not. */
export const BlockOptionsFields = ({
  id,
  state,
  facts,
  onChange,
  conversationFiles,
  disabled = false,
}: {
  id: BlockId;
  state: BuilderState;
  facts: ServiceFacts | undefined;
  onChange: (next: BuilderState) => void;
  conversationFiles: ConversationFiles | undefined;
  disabled?: boolean;
}) => {
  const t = useT();
  const options = blockSpec(id).options.filter((o) => !inDefinition(id, o.id));
  const offered = options.filter((o) => optionOfferOf(id, o.id, facts).offered);
  const value = settingsOf(state.layout, id);
  // Where nothing writes the definition, such as the playground, its switches are not drawn.
  const files = id === 'chat' ? conversationFiles : undefined;
  const filesLabel = t(optionKey('chat', 'attachments'));
  const notes = options.flatMap((option) => {
    const offer = optionOfferOf(id, option.id, facts);
    const label = t(optionKey(id, option.id));
    if (offer.planned) return [t('builderBlocks.plannedNote', { block: label })];
    if (!offer.offered) return [`${label}: ${reasons(t, offer.unmet)}`];
    // On, but with no partner in the layout: it is not in force.
    const partners = (option.needs ?? []).filter((need) => partnersOf(need).length > 0);
    return value[option.id] === true && !optionInForce(state.layout, id, option.id)
      ? [`${label}: ${reasons(t, partners)}`]
      : [];
  });
  return (
    <>
      {offered.length ? (
        <SchemaForm
          schema={wordedSchema(id, t)}
          value={value as Value}
          only={offered.map((o) => o.id)}
          summary={false}
          disabled={disabled}
          idPrefix={`blocks-${id}`}
          onChange={(next) =>
            onChange(
              offered.reduce(
                (s, o) =>
                  next[o.id] === undefined || next[o.id] === value[o.id]
                    ? s
                    : withSetting(s, id, o.id, next[o.id] as boolean | string),
                state,
              ),
            )
          }
        />
      ) : null}
      {files?.offered ? (
        <Switch
          label={filesLabel}
          description={
            files.searches === false
              ? t('builderBlocks.filesWhole')
              : t(`${optionKey('chat', 'attachments')}Help` as BuilderKey)
          }
          checked={files.on}
          disabled={disabled}
          onChange={() => files.onChange(!files.on)}
        />
      ) : files ? (
        <Paragraph data-size="sm" className="meta">
          {`${filesLabel}: ${t('builderBlocks.filesRemote')}`}
        </Paragraph>
      ) : null}
      {files?.kept ? <KeptSwitches kept={files.kept} disabled={disabled} /> : null}
      {notes.map((note) => (
        <Paragraph key={note} data-size="sm" className="meta">
          {note}
        </Paragraph>
      ))}
    </>
  );
};

/** «Valg for …», folded under the block's switch. */
const BlockOptions = (props: {
  id: BlockId;
  state: BuilderState;
  facts: ServiceFacts | undefined;
  onChange: (next: BuilderState) => void;
  conversationFiles: ConversationFiles | undefined;
}) => {
  const t = useT();
  return (
    <Details data-color="neutral" className="blocks-options">
      <Details.Summary>
        {t('builderBlocks.optionsFor', { block: t(blockLabel(props.id)) })}
      </Details.Summary>
      <Details.Content className="stack-sm">
        <BlockOptionsFields {...props} />
      </Details.Content>
    </Details>
  );
};

export const BlocksPanel = ({
  state,
  facts,
  onChange,
  conversationFiles,
  optionsHref,
}: {
  state: BuilderState;
  /** What the draft can back; without it every built block is offered. */
  facts?: ServiceFacts | undefined;
  onChange: (next: BuilderState) => void;
  /** Chat's files switch, where the builder writes the draft's definition. */
  conversationFiles?: ConversationFiles | undefined;
  /** Where a block's options live instead of under its switch: the service page's Avansert. */
  optionsHref?: ((id: BlockId) => string) | undefined;
}) => {
  const t = useT();
  return (
    <div className="blocks-panel">
      <Paragraph data-size="sm">{t('builderBlocks.intro')}</Paragraph>
      {groups.map(({ zone, legend }) => (
        <Fragment key={zone}>
          <Divider />
          <Fieldset className="blocks-group">
            <Fieldset.Legend>
              <Heading level={2} data-size="2xs">
                {t(legend)}
              </Heading>
            </Fieldset.Legend>
            {blocksAllowedIn(zone).map((id) => {
              const spec = blockSpec(id);
              const at = zonesOf(state.layout, id);
              const here = at.includes(zone);
              // Where else it stands; a block that may stand in both its zones is turned on in each.
              const elsewhere = at.find((other) => other !== zone);
              const offer = offerOf(id, facts);
              const name = t(blockLabel(id));
              // Chosen here, and drawn once the draft can back it.
              const held =
                !here &&
                !offer.offered &&
                (state.held ?? []).some((e) => e.zone === zone && e.placed.block === id);
              const description = held
                ? t('builderBlocks.held', { reasons: reasons(t, offer.unmet) })
                : elsewhere !== undefined && !here && !spec.both
                  ? t('builderBlocks.usedIn', { panel: t(zoneLabel[elsewhere]).toLowerCase() })
                  : !offer.offered && !offer.planned
                    ? reasons(t, offer.unmet)
                    : t(spec.both ? placesHelpKey(id) : helpKey(id));
              // Prosjekter's «Egne dokumenter» need their switch under Samtale's options (#1374).
              const keptNote =
                id === 'projects' &&
                here &&
                conversationFiles?.kept?.offered &&
                !conversationFiles.kept.projects
                  ? ` ${t('builderBlocks.projectsNeedDocuments')}`
                  : '';
              const toggled = () =>
                held
                  ? release(state, id, zone)
                  : here
                    ? takeOut(state, id, zone)
                    : elsewhere && spec.both
                      ? moveTo(state, id, 'both')
                      : placeIn(state, id, zone);
              return (
                <Fragment key={id}>
                  <Switch
                    variant="outline"
                    position="end"
                    label={offer.planned ? <ComingName name={name} /> : name}
                    description={`${description}${keptNote}`}
                    checked={here || held}
                    disabled={!offer.offered && !here && !held}
                    onChange={() => onChange(toggled())}
                  />
                  {here && at[0] === zone && spec.options.length > 0 && optionsHref ? (
                    <Paragraph data-size="sm" className="meta">
                      <Link href={optionsHref(id)}>
                        {t('builderBlocks.optionsMoved', { block: name })}
                      </Link>
                    </Paragraph>
                  ) : here && at[0] === zone && spec.options.length > 0 ? (
                    <BlockOptions
                      id={id}
                      state={state}
                      facts={facts}
                      onChange={onChange}
                      conversationFiles={conversationFiles}
                    />
                  ) : null}
                </Fragment>
              );
            })}
          </Fieldset>
        </Fragment>
      ))}
    </div>
  );
};
