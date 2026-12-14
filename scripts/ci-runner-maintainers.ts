import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

interface Collaborator {
  login?: unknown;
  permissions?: { push?: unknown; maintain?: unknown; admin?: unknown };
}

export const maintainersFrom = (pages: Collaborator[][]): string[] => {
  const logins = new Set<string>();
  for (const page of pages) {
    for (const person of page) {
      const { push, maintain, admin } = person.permissions ?? {};
      if (
        typeof person.login === 'string' &&
        (push === true || maintain === true || admin === true)
      ) {
        logins.add(person.login.toLowerCase());
      }
    }
  }
  if (logins.size === 0) throw new Error('no one with write, maintain or admin access was found');
  return [...logins].sort();
};

const fetchPages = (repository: string): Collaborator[][] => {
  const out = execFileSync(
    'gh',
    [
      'api',
      '--paginate',
      '--slurp',
      `repos/${repository}/collaborators?permission=push&per_page=100`,
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  return JSON.parse(out) as Collaborator[][];
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [target, repository = 'digdir/genki'] = process.argv.slice(2);
  if (!target) {
    console.error('usage: ci-runner-maintainers.ts <out.json> [owner/repo]');
    process.exit(2);
  }
  const list = maintainersFrom(fetchPages(repository));
  writeFileSync(target, `${JSON.stringify(list, null, 2)}\n`);
  console.log(`${list.length} maintainers of ${repository} written to ${target}`);
}
