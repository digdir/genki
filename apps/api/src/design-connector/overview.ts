import type { BlockDetail, BlockEdition, BlockSummary, BlockUse } from '@genai/contracts/blocks';
import { parseBlockRef } from '@genai/definitions';
import { diffOf } from './patch.js';
import type { ToolContext } from './tools.js';

export const overviewLimits = { page: 10, editions: 10, changes: 20 } as const;

type Tree = Record<string, unknown>;

const isTree = (value: unknown): value is Tree =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const tenantPath = (context: ToolContext) => `/tenants/${encodeURIComponent(context.tenant)}`;

const json = async <T>(context: ToolContext, path: string): Promise<T | undefined> => {
  const response = await context.call('GET', path);
  if (!response.ok) return undefined;
  return (await response.json()) as T;
};

export const valueAt = (document: unknown, path: string): unknown =>
  path
    .slice(1)
    .split('/')
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce<unknown>(
      (value, key) => (isTree(value) && Object.hasOwn(value, key) ? value[key] : undefined),
      document,
    );

const withoutVersion = (definition: unknown) => {
  const copy = structuredClone(definition) as { metadata?: Tree };
  if (copy.metadata) delete copy.metadata.version;
  return copy;
};

const variantsOf = (definition: unknown) => {
  const spec = isTree(definition) && isTree(definition.spec) ? definition.spec : undefined;
  const template = spec && isTree(spec.template) ? spec.template : undefined;
  const variants = template && isTree(template.variants) ? template.variants : undefined;
  return variants ? JSON.stringify(variants) : undefined;
};

interface Placement {
  zone: string;
  settings?: unknown;
}

const placementsIn = (service: unknown, publisher: string, id: string): Placement[] => {
  const spec = isTree(service) && isTree(service.spec) ? service.spec : undefined;
  const shown = spec && isTree(spec.interface) ? spec.interface : undefined;
  const layout = shown && isTree(shown.layout) ? shown.layout : undefined;
  const zones = layout && isTree(layout.zones) ? layout.zones : {};
  return Object.entries(zones).flatMap(([zone, placed]) =>
    (Array.isArray(placed) ? placed : []).flatMap((entry: unknown) => {
      const ref =
        isTree(entry) && typeof entry.ref === 'string' ? parseBlockRef(entry.ref) : undefined;
      if (ref?.publisher !== publisher || ref.id !== id) return [];
      return [{ zone, ...(isTree(entry) && entry.settings ? { settings: entry.settings } : {}) }];
    }),
  );
};

const editionLine = (edition: BlockEdition, authors: Map<number, string>) =>
  `- edition ${edition.version}, ${edition.publishedAt.slice(0, 10)}, by ${
    authors.get(edition.version) === 'claude' ? 'Claude' : 'a person'
  }${edition.publishedByName ? ` (${edition.publishedByName})` : ''}: ${edition.reason}`;

const useLine = (use: BlockUse, placements: Placement[] | undefined) => {
  const editions = [
    use.draft === undefined ? undefined : `draft ${use.draft}`,
    use.test === undefined ? undefined : `test edition ${use.test}`,
    use.inUse === undefined ? undefined : `live edition ${use.inUse}`,
  ].filter(Boolean);
  const where = placements?.length
    ? `; placed ${placements
        .map(
          (p) => `in ${p.zone}${p.settings ? ` with settings ${JSON.stringify(p.settings)}` : ''}`,
        )
        .join(', ')}`
    : '';
  return `- app ${use.service} "${use.name}": ${editions.join(', ')}${where}`;
};

const elementText = async (
  context: ToolContext,
  summary: BlockSummary,
  services: Map<string, Promise<unknown>>,
) => {
  const base = `${tenantPath(context)}/blocks/${encodeURIComponent(summary.publisher)}/${encodeURIComponent(summary.id)}`;
  const detail = await json<BlockDetail>(context, base);
  if (!detail)
    return `## ${summary.title.nb ?? summary.id} (${summary.publisher}/${summary.id})\nNot readable.`;
  const own = summary.publisher === context.tenant;
  const history = own
    ? await json<{ versions: { version: number; author?: string }[] }>(
        context,
        `${tenantPath(context)}/definitions/blocks/${encodeURIComponent(summary.id)}`,
      )
    : undefined;
  const authors = new Map((history?.versions ?? []).map((v) => [v.version, v.author ?? 'person']));
  const editions = detail.editions.slice(-overviewLimits.editions).reverse();
  const older = detail.editions.length - editions.length;
  const previous = detail.editions.at(-2);
  const before = previous
    ? await json<BlockDetail>(context, `${base}?version=${previous.version}`)
    : undefined;
  const changes = before
    ? diffOf(withoutVersion(before.edition.definition), withoutVersion(detail.edition.definition))
    : [];
  const placements = await Promise.all(
    detail.usedIn.map(async (use) => {
      if (!services.has(use.service))
        services.set(
          use.service,
          json<{ latest?: { definition?: unknown } }>(
            context,
            `${tenantPath(context)}/definitions/services/${encodeURIComponent(use.service)}`,
          ).then((found) => found?.latest?.definition),
        );
      return placementsIn(await services.get(use.service), summary.publisher, summary.id);
    }),
  );
  const spec = isTree(detail.edition.definition.spec) ? detail.edition.definition.spec : {};
  const variants = variantsOf(detail.edition.definition);
  return [
    `## ${summary.title.nb ?? summary.id} (${summary.publisher}/${summary.id})`,
    `${summary.origin}, ${String(spec.tier ?? summary.tier)}${
      typeof spec.builtIn === 'string' && spec.builtIn !== summary.id
        ? `, the organisation's look of the built-in ${spec.builtIn}`
        : ''
    }, ${summary.sharing}, zones ${summary.zones.join(', ')}, newest edition ${detail.edition.version}${summary.summary?.nb ? `. ${summary.summary.nb}` : ''}`,
    `Variants: ${variants ?? 'none'}`,
    `Editions, newest first:\n${editions.map((e) => editionLine(e, authors)).join('\n')}${older > 0 ? `\n- and ${older} older editions` : ''}`,
    previous
      ? `What edition ${detail.edition.version} changed from edition ${previous.version}:\n${
          changes.length
            ? changes
                .slice(0, overviewLimits.changes)
                .map((c) => `- ${c.change} ${c.path}`)
                .join('\n')
            : '- nothing in the design'
        }${changes.length > overviewLimits.changes ? `\n- and ${changes.length - overviewLimits.changes} more` : ''}`
      : 'It has one edition.',
    detail.usedIn.length
      ? `Used in:\n${detail.usedIn.map((use, i) => useLine(use, placements[i])).join('\n')}`
      : 'No app uses it.',
  ].join('\n');
};

export const organisationText = async (context: ToolContext, page = 1) => {
  const listed = await json<{ data: BlockSummary[] }>(context, `${tenantPath(context)}/blocks`);
  if (!listed) return 'The design elements of the organisation could not be read.';
  const pages = Math.max(1, Math.ceil(listed.data.length / overviewLimits.page));
  const shown = listed.data.slice((page - 1) * overviewLimits.page, page * overviewLimits.page);
  const services = new Map<string, Promise<unknown>>();
  const elements = await Promise.all(shown.map((s) => elementText(context, s, services)));
  return [
    `Organisation ${context.tenant} has ${listed.data.length} design elements, its own, built in and shared with it. Page ${page} of ${pages}, ${overviewLimits.page} a page.${
      page < pages
        ? ` Read the next with get_design_context, parts ["organisation"], page ${page + 1}.`
        : ''
    }`,
    ...elements,
  ].join('\n\n');
};

interface ThemeEntry {
  id: string;
  layer: string;
  name: string;
  version?: number;
  pending?: boolean;
  own: unknown;
  theme: unknown;
}

export const themeText = async (context: ToolContext) => {
  const found = await json<{ data: ThemeEntry[] }>(context, `${tenantPath(context)}/themes`);
  if (!found)
    return "Theme layers: Designsystemet's Digdir default. This genki serves no organisation or app themes, so design against the default and leave colours to the theme.";
  return `Theme layers, from the bottom: Digdir's default, the organisation's own layer, and each app's own layer on top of both. "own" is what the layer sets itself, "theme" what the layer draws with. Design elements never set colours or fonts: the layers give them.\n${found.data
    .map((entry) =>
      JSON.stringify({
        id: entry.id,
        layer: entry.layer,
        name: entry.name,
        ...(entry.version === undefined ? {} : { version: entry.version }),
        ...(entry.pending === undefined ? {} : { pending: entry.pending }),
        own: entry.own,
        theme: entry.theme,
      }),
    )
    .join('\n')}`;
};

export const requestText = async (context: ToolContext) => {
  const handoff = await context.handoff?.read();
  if (!handoff)
    return { text: 'There is no open request from Utforming. Ask the person what to change.' };
  const detail = await json<BlockDetail>(
    context,
    `${tenantPath(context)}/blocks/${encodeURIComponent(handoff.publisher ?? context.tenant)}/${encodeURIComponent(handoff.element)}?version=${handoff.edition}`,
  );
  if (!detail)
    return {
      error: `The request is about ${handoff.element}, edition ${handoff.edition}, which the organisation no longer has.`,
    };
  return { handoff, definition: detail.edition.definition };
};
