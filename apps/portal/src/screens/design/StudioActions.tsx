import { useT } from '../../i18n';
import { useRights } from '../../Shell';

export const StudioActions = () => {
  const t = useT();
  const manage = useRights().has('manage-services');
  return (
    <div className="design-actions">
      <a className="ds-button" data-variant="secondary" href="#/design/theme">
        {t('studio.theme')}
      </a>
      {manage ? (
        <a className="ds-button" data-variant="primary" href="#/design/new">
          {t('design.newElement')}
        </a>
      ) : null}
    </div>
  );
};
