import { Paragraph } from '@digdir/designsystemet-react';
import {
  blocksIn,
  blockSpec,
  fromTemplate,
  listedTemplateIds,
  offerOf,
  templateKey,
  templates,
  zones,
  type BlockId,
  type ServiceFacts,
  type TemplateId,
  type Zone,
} from '@genai/ui-blocks/builder';
import { useT, type PlainKey } from '../../../i18n';
import { Fragment } from 'react';
import { blockLabel, ComingName } from './BlocksPanel';

const shortZone: Record<Zone, PlainKey> = {
  primary: 'builderBlocks.panelLeftShort',
  main: 'builderBlocks.panelMainShort',
  secondary: 'builderBlocks.panelRightShort',
};

/** A block the service cannot back yet: picking a template holds it, and «Plasser» leaves it out. */
const heldFor = (facts: ServiceFacts | undefined) => (block: BlockId) =>
  !offerOf(block, facts).offered;

/** The template as «Plasser» draws it, a bar per built block; what is held is dashed. */
export const TemplatePicture = ({
  id,
  facts,
}: {
  id: TemplateId;
  facts?: ServiceFacts | undefined;
}) => {
  const { layout } = fromTemplate(id);
  const held = heldFor(facts);
  return (
    <span className="blocks-stamp" aria-hidden="true" data-template={id}>
      {zones
        .map((zone) => [zone, blocksIn(layout, zone)] as const)
        .filter(([, blocks]) => blocks.length > 0)
        .map(([zone, blocks]) => (
          <span
            key={zone}
            className="blocks-stamp-panel"
            data-zone={zone}
            data-held={blocks.every(held) || undefined}
          >
            {blocks.map((block) => (
              <span
                key={block}
                data-block={block}
                data-bottom={blockSpec(block).slot === 'foot'}
                data-held={held(block) || undefined}
              />
            ))}
          </span>
        ))}
    </span>
  );
};

export const TemplatesPanel = ({
  current,
  onPick,
  facts,
}: {
  current: TemplateId | undefined;
  onPick: (id: TemplateId) => void;
  /** The draft's facts, when known: what it cannot back yet is drawn dashed. */
  facts?: ServiceFacts | undefined;
}) => {
  const t = useT();
  const held = heldFor(facts);
  const someHeld = listedTemplateIds.some((id) =>
    zones.some((zone) => blocksIn(fromTemplate(id).layout, zone).some(held)),
  );
  const nameOf = (id: Parameters<typeof blockLabel>[0]) =>
    blockSpec(id).status === 'planned' ? (
      <ComingName name={t(blockLabel(id))} />
    ) : (
      t(blockLabel(id))
    );
  return (
    <div className="blocks-panel">
      <Paragraph data-size="sm">{t('builderBlocks.templatesIntro')}</Paragraph>
      {someHeld ? (
        <Paragraph data-size="sm" className="meta">
          {t('builderBlocks.templatesHeld')}
        </Paragraph>
      ) : null}
      <ul className="blocks-templates">
        {listedTemplateIds.map((id) => {
          const template = templates[id];
          const name = t(templateKey(id));
          return (
            <li key={id}>
              <button
                type="button"
                className="blocks-template"
                aria-pressed={current === id}
                aria-label={t('builderBlocks.templateUse', { name })}
                onClick={() => onPick(id)}
              >
                <TemplatePicture id={id} facts={facts} />
                <span className="stack-xs">
                  <span className="blocks-template-name">{name}</span>
                  <span className="blocks-template-panels">
                    {zones.map((zone) => (
                      <span key={zone} className="meta">
                        <strong>{t(shortZone[zone])}:</strong>{' '}
                        {template[zone].length
                          ? template[zone].map((block, i) => (
                              <Fragment key={block}>
                                {i > 0 ? ', ' : null}
                                {nameOf(block)}
                              </Fragment>
                            ))
                          : t('builderBlocks.templateNone')}
                      </span>
                    ))}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
