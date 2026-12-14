import { createContext, useContext } from 'react';
import type { ApiClient } from '../../api';

export interface CatalogueEnv {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  proto: boolean;
  techniques: boolean;
  studio: boolean;
  service?: string | undefined;
  reload: () => void;
}

export const CatalogueEnvContext = createContext<CatalogueEnv | undefined>(undefined);

export const useCatalogueEnv = () => {
  const env = useContext(CatalogueEnvContext);
  if (!env) throw new Error('useCatalogueEnv outside CatalogueEnvContext');
  return env;
};
