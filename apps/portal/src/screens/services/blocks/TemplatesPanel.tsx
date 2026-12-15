import { Paragraph } from '@digdir/designsystemet-react';
import {
  blocksIn,
  blockSpec,
  fromTemplate,
  listedTemplateIds,
  templateKey,
  templates,
  zones,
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

/** The template as «Plasser» draws it: panels with blocks, a bar per built block. */
export const TemplatePicture = ({ id }: { id: TemplateId }) => {
  const { layout } = fromTemplate(id);
  return (
    <span className="blocks-stamp" aria-hidden="true" data-template={id}>
      {zones
        .filter((zone) => blocksIn(layout, zone).length > 0)
        .map((zone) => (
          <span key={zone} className="blocks-stamp-panel" data-zone={zone}>
            {blocksIn(layout, zone).map((block) => (
              <span key={block} data-block={block} data-bottom={blockSpec(block).slot === 'foot'} />
            ))}
          </span>
        ))}
    </span>
  );
};

export const TemplatesPanel = ({
  current,
  onPick,
}: {
  current: TemplateId | undefined;
  onPick: (id: TemplateId) => void;
}) => {
  const t = useT();
  const nameOf = (id: Parameters<typeof blockLabel>[0]) =>
    blockSpec(id).status === 'planned' ? (
      <ComingName name={t(blockLabel(id))} />
    ) : (
      t(blockLabel(id))
    );
  return (
    <div className="blocks-panel">
      <Paragraph data-size="sm">{t('builderBlocks.templatesIntro')}</Paragraph>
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
                <TemplatePicture id={id} />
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
