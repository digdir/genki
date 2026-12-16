/** Display labels for licence addresses genki knows (ADR 0030); any other address gets none. */
const labels = new Map(
  Object.entries({
    'creativecommons.org/licenses/by/4.0': 'CC BY 4.0',
    'creativecommons.org/licenses/by/4.0/legalcode': 'CC BY 4.0',
    'creativecommons.org/publicdomain/zero/1.0': 'CC0 1.0',
    'creativecommons.org/publicdomain/zero/1.0/legalcode': 'CC0 1.0',
    'data.norge.no/nlod/no/2.0': 'NLOD 2.0',
    'data.norge.no/nlod/en/2.0': 'NLOD 2.0',
    'opensource.org/license/mit': 'MIT',
    'opensource.org/licenses/mit': 'MIT',
  }),
);

export const licenceLabel = (address: string): string | undefined => {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  const key = `${url.hostname.replace(/^www\./, '')}${url.pathname.replace(/\/+$/, '')}`;
  return labels.get(key.toLowerCase());
};
