import { Heading } from '@digdir/designsystemet-react';
import { ChatElipsisIcon } from '@navikt/aksel-icons';
import { HeadingSkeleton } from '../../components/Skeleton';
import { Icon } from '../../components/Icon';
import { LinkTabs } from '../../components/LinkTabs';
import { useT } from '../../i18n';
import { knownServiceName } from '../../listed-services';
import { Loading } from '../../states';
import { v3Href, v3TabLabels, v3TabOf, v3Tabs } from '../service-v3/tabs';
import '../service-v3/edition.css';
import '../service-v3/v3.css';
import type { ServiceSection } from './sections';

export const ServiceLoading = ({
  tenant,
  id,
  section,
  label,
  onRetry,
}: {
  tenant: string;
  id: string;
  section: ServiceSection;
  label: string;
  onRetry?: () => void;
}) => {
  const t = useT();
  const name = knownServiceName(tenant, id);
  return (
    <div className="v3-page">
      <header className="v3-head">
        <div className="v3-head-row">
          <div className="v3-title">
            <span className="v3-tile" aria-hidden="true">
              <Icon icon={ChatElipsisIcon} />
            </span>
            <div className="v3-title-text">
              {name ? (
                <Heading level={1} data-size="sm" className="v3-name">
                  {name}
                </Heading>
              ) : (
                <HeadingSkeleton label={label} />
              )}
            </div>
          </div>
        </div>
        <div className="v3-tab-row">
          <LinkTabs
            label={t('v3Frame.tabsLabel', { name: name ?? '' })}
            className="v3-tabs"
            current={v3TabOf(section)}
            tabs={v3Tabs.map((tab) => ({
              key: tab,
              label: t(v3TabLabels[tab]),
              href: v3Href(id, tab),
            }))}
          />
        </div>
      </header>
      <div className="v3-body">
        <div className="v3-main">
          <Loading label={label} shape="service" {...(onRetry ? { onRetry } : {})} />
        </div>
      </div>
    </div>
  );
};
