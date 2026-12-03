import type { ReactNode } from 'react';

export interface PublishBlocker {
  key: string;
  text: string;
  href?: string | undefined;
  gate?: boolean | undefined;
}

export interface PublishSetup {
  blockers: PublishBlocker[];
  checking: boolean;
  problems: ReactNode;
  refusedGates?: string[] | undefined;
  risk: ReactNode;
  riskLevel: string | undefined;
  firstPublish: boolean;
  onPublish: (reason: string, stampRisk: boolean) => Promise<void>;
}
