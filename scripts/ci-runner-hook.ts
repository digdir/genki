import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const trustedRepository = 'digdir/genki';

export interface JobContext {
  repository: string | undefined;
  eventName: string | undefined;
  ref: string | undefined;
  actor: string | undefined;
  event: Record<string, unknown>;
}

export type Decision = { allowed: true; reason: string } | { allowed: false; reason: string };

const at = (value: unknown, ...path: string[]): unknown => {
  let current = value;
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
};

const text = (value: unknown) => (typeof value === 'string' ? value.toLowerCase() : undefined);

const refuse = (reason: string): Decision => ({ allowed: false, reason });
const allow = (reason: string): Decision => ({ allowed: true, reason });

export const parseMaintainers = (raw: string): Set<string> => {
  const list: unknown = JSON.parse(raw);
  if (!Array.isArray(list) || !list.every((login) => typeof login === 'string' && login !== '')) {
    throw new Error('the maintainer list is not a JSON array of logins');
  }
  if (list.length === 0) throw new Error('the maintainer list is empty');
  return new Set(list.map((login: string) => login.toLowerCase()));
};

export const decide = (job: JobContext, maintainers: Set<string>): Decision => {
  const repository = text(job.repository);
  if (
    repository !== trustedRepository ||
    text(at(job.event, 'repository', 'full_name')) !== trustedRepository
  ) {
    return refuse(
      `this runner serves only ${trustedRepository}, not ${job.repository ?? 'an unknown repository'}`,
    );
  }
  const isMaintainer = (login: unknown) => {
    const name = text(login);
    return name !== undefined && maintainers.has(name);
  };
  switch (job.eventName) {
    case 'merge_group':
      return text(at(job.event, 'merge_group', 'base_ref')) === 'refs/heads/main'
        ? allow('a merge queue run for main')
        : refuse('a merge queue run for another branch than main');
    case 'push':
      return job.ref === 'refs/heads/main' && at(job.event, 'ref') === 'refs/heads/main'
        ? allow('a push to main')
        : refuse(`a push to ${job.ref ?? 'an unknown ref'}, not main`);
    case 'pull_request': {
      if (text(at(job.event, 'pull_request', 'head', 'repo', 'full_name')) !== trustedRepository) {
        return refuse('a pull request from a fork runs only on GitHub-hosted runners');
      }
      if (text(at(job.event, 'pull_request', 'base', 'repo', 'full_name')) !== trustedRepository) {
        return refuse('a pull request into another repository');
      }
      const sender = at(job.event, 'sender', 'login');
      return isMaintainer(sender)
        ? allow(`a pull request in ${trustedRepository} from maintainer ${String(sender)}`)
        : refuse(
            `${typeof sender === 'string' ? sender : 'the sender'} is not a maintainer of ${trustedRepository}`,
          );
    }
    case 'workflow_dispatch':
    case 'schedule':
      return isMaintainer(job.actor)
        ? allow(`${job.eventName} by maintainer ${job.actor ?? ''}`)
        : refuse(
            `${job.eventName} by ${job.actor ?? 'an unknown actor'}, who is not a maintainer of ${trustedRepository}`,
          );
    default:
      return refuse(`the event ${job.eventName ?? 'unknown'} never runs on this runner`);
  }
};

const readEvent = (path: string | undefined): Record<string, unknown> => {
  if (!path) return {};
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
};

export const trustedMarker = 'genki-runner-trusted';

export const run = (argv: string[], env: NodeJS.ProcessEnv): number => {
  const [listPath, mode] = argv;
  if (!listPath) {
    console.error('usage: ci-runner-hook.ts <maintainers.json> [--check-list]');
    return 2;
  }
  let maintainers: Set<string>;
  try {
    maintainers = parseMaintainers(readFileSync(listPath, 'utf8'));
  } catch (error) {
    console.error(`genki runner: refused, ${(error as Error).message}`);
    return 1;
  }
  if (mode === '--check-list') {
    console.log(`genki runner: ${maintainers.size} maintainers`);
    return 0;
  }
  const nonce = mode === '--verdict' ? argv[2] : undefined;
  let event: Record<string, unknown>;
  try {
    event = readEvent(env.GITHUB_EVENT_PATH);
  } catch {
    console.error('genki runner: refused, the event payload cannot be read');
    return 1;
  }
  const decision = decide(
    {
      repository: env.GITHUB_REPOSITORY,
      eventName: env.GITHUB_EVENT_NAME,
      ref: env.GITHUB_REF,
      actor: env.GITHUB_ACTOR,
      event,
    },
    maintainers,
  );
  if (!decision.allowed) {
    console.error(
      `::error title=genki runner refused this job::${decision.reason}. Self-hosted runners take only trusted runs (docs/adr/0092-self-hosted-ci-runners-trial.md).`,
    );
    return 1;
  }
  console.error(`genki runner: allowed, ${decision.reason}`);
  if (nonce) console.log(`${trustedMarker} ${nonce}`);
  return 0;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2), process.env);
}
