import { Heading, Paragraph } from '@digdir/designsystemet-react';
import { useId, type ReactNode } from 'react';
import './layout.css';

export const V3Layout = ({
  side,
  sideLabel,
  children,
  className,
}: {
  side?: ReactNode | undefined;
  sideLabel?: string | undefined;
  children: ReactNode;
  className?: string | undefined;
}) => (
  <div
    className={className ? `v3-layout ${className}` : 'v3-layout'}
    data-side={side ? '' : undefined}
  >
    <div className="v3-layout-main">{children}</div>
    {side ? (
      <div className="v3-layout-side" role="group" aria-label={sideLabel}>
        {side}
      </div>
    ) : null}
  </div>
);

export const V3Section = ({
  id,
  title,
  titleId,
  meta,
  lead,
  action,
  size = 'xs',
  className,
  children,
}: {
  id?: string | undefined;
  title: ReactNode;
  titleId?: string | undefined;
  meta?: ReactNode | undefined;
  lead?: ReactNode | undefined;
  action?: ReactNode | undefined;
  size?: 'xs' | '2xs';
  className?: string | undefined;
  children?: ReactNode;
}) => {
  const own = useId();
  const headingId = titleId ?? own;
  return (
    <section
      id={id}
      className={className ? `v3-section ${className}` : 'v3-section'}
      aria-labelledby={headingId}
    >
      <div className="v3-section-head">
        <span className="v3-section-title">
          <Heading level={2} data-size={size} id={headingId} tabIndex={-1}>
            {title}
          </Heading>
          {meta ? <span className="v3-section-meta">{meta}</span> : null}
        </span>
        {action ? <span className="v3-section-action">{action}</span> : null}
      </div>
      {lead ? (
        <Paragraph data-size="sm" className="v3-section-lead">
          {lead}
        </Paragraph>
      ) : null}
      {children}
    </section>
  );
};
