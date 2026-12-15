import { Alert, Button, Heading, Paragraph, Textfield } from '@digdir/designsystemet-react';
import { useId, useState } from 'react';
import type { ApiClient } from '../../api';
import type { Recipe } from '../../api/recipes';
import { navigate } from '../../hooks';
import { useT } from '../../i18n';
import { servicePath } from '../service/sections';
import { startServiceFromRecipe } from './test-edition';

export const NewServiceFromRecipe = ({
  api,
  tenant,
  recipe,
  name: recipeName,
  onCancel,
}: {
  api: ApiClient;
  tenant: string;
  recipe: Recipe;
  name: string;
  onCancel: () => void;
}) => {
  const t = useT();
  const heading = useId();
  const [name, setName] = useState(recipeName);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const missing = tried && !name.trim();
  const start = async () => {
    setTried(true);
    if (!name.trim() || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const id = await startServiceFromRecipe(
        api,
        tenant,
        recipe,
        name.trim(),
        t('catalogue.newFromRecipeReason', { recipe: recipeName }),
      );
      navigate(`${servicePath(id, 'setup')}?from-recipe=${encodeURIComponent(recipe.id)}`);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby={heading} className="cat-panel">
      <Heading level={2} data-size="xs" id={heading}>
        {t('catalogue.newFromRecipe')}
      </Heading>
      <Textfield
        label={t('catalogue.serviceName')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        {...(missing ? { error: t('catalogue.serviceNameMissing') } : {})}
      />
      <Paragraph data-size="sm" className="cat-meta">
        {t('catalogue.newFromRecipeLead')}
      </Paragraph>
      {failed ? (
        <Alert data-color="danger" data-size="sm">
          {t('catalogue.newFromRecipeFailed')}
        </Alert>
      ) : null}
      <div className="actions">
        <Button aria-busy={busy || undefined} onClick={() => void start()}>
          {t('catalogue.createService')}
        </Button>
        <Button variant="tertiary" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </section>
  );
};
