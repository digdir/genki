import { Link } from '@digdir/designsystemet-react';
import { useEffect, useRef } from 'react';
import { useT, type PlainKey } from '../../i18n';
import { useServiceV3 } from './context';
import { v3Href } from './tabs';

export const qualityAnchors = {
  cases: 'sporsmal',
  requirements: 'krav',
  sets: 'testsett',
  runs: 'kjoringer',
  feedback: 'tilbakemeldinger',
} as const;

type Anchor = keyof typeof qualityAnchors;

const labels: Record<Anchor, PlainKey> = {
  cases: 'v3Quality.casesTitle',
  requirements: 'v3Quality.navRequirements',
  sets: 'v3Quality.setsTitle',
  runs: 'v3Quality.runsTitle',
  feedback: 'v3Quality.feedbackTitle',
};

export const useAnchor = <E extends HTMLElement>(anchor: Anchor, shown: boolean) => {
  const { detail } = useServiceV3();
  const ref = useRef<E>(null);
  useEffect(() => {
    if (!shown || detail !== qualityAnchors[anchor]) return;
    ref.current?.scrollIntoView?.({ block: 'start' });
    ref.current?.focus();
  }, [shown, detail, anchor]);
  return ref;
};

export const QualityNav = ({ shown }: { shown: readonly Anchor[] }) => {
  const t = useT();
  const { routeId, edition } = useServiceV3();
  return (
    <nav aria-label={t('v3Quality.navLabel')} className="v3-quality-nav">
      {shown.map((anchor) => (
        <Link
          key={anchor}
          data-size="sm"
          href={v3Href(routeId, 'quality', edition, `/${qualityAnchors[anchor]}`)}
        >
          {t(labels[anchor])}
        </Link>
      ))}
    </nav>
  );
};
