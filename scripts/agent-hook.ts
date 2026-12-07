import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  ftruncateSync,
  openSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  git,
  gitleaksMissing,
  gitleaksStep,
  hasCommand,
  hasOwnChanges,
  mergeBase,
  readStamp,
  stampFresh,
  withoutRepoGitVars,
  workingTree,
} from './verify.ts';
import { npmCommand } from './setup.ts';

export interface BackgroundTask {
  type?: string;
  command?: string;
}

export interface HookInput {
  cwd?: string;
  tool_name?: string;
  tool_input?: { command?: string; file_path?: string };
  stop_hook_active?: boolean;
  background_tasks?: BackgroundTask[];
}

export interface Decision {
  code: 0 | 2;
  stderr?: string;
  stdout?: string;
}

export interface TreeState {
  ownChanges: boolean;
  fresh: boolean;
  /** The hash of the change to screens and their text, when there is one. */
  messages?: string;
  /** The hash the message check last ran on. */
  messagesChecked?: string;
}

const allow: Decision = { code: 0 };
const staleMessage = 'run npm run verify: the verify stamp does not match the working tree';

export const agentHooksOff = (env: NodeJS.ProcessEnv) => env.GITHUB_ACTIONS === 'true';

const backgroundTasksOf = (input: HookInput): BackgroundTask[] =>
  Array.isArray(input.background_tasks)
    ? input.background_tasks.filter((task) => typeof task === 'object' && task !== null)
    : [];

const verifySegment =
  /^\s*(?:\w+=\S*\s+)*(?:mise exec -- )?(?:npm run verify|node scripts\/verify\.ts)(?:\s|$)/;

const runsVerify = (command: unknown) =>
  typeof command === 'string' && command.split(/[;&|(\n]/).some((part) => verifySegment.test(part));

// Subagents and verify runs wake the session when they end; other shells and monitors may not.
const waitingOnOwnWork = (tasks: BackgroundTask[]) =>
  tasks.some((task) => task.type === 'subagent' || runsVerify(task.command));

export const stopDecision = (
  state: TreeState,
  stopHookActive: boolean,
  backgroundTasks: BackgroundTask[] = [],
): Decision => {
  if (!state.ownChanges || state.fresh || waitingOnOwnWork(backgroundTasks)) return allow;
  if (stopHookActive)
    return {
      code: 0,
      stdout: JSON.stringify({
        systemMessage:
          'Stopped with a stale verify stamp: npm run verify has not passed on this tree.',
      }),
    };
  return { code: 2, stderr: staleMessage };
};

export const stopFromInput = (state: TreeState, input: HookInput): Decision =>
  stopDecision(state, input.stop_hook_active === true, backgroundTasksOf(input));

const gitSubcommand = (words: string[], start: number) => {
  let at = start + 1;
  while (words[at]?.startsWith('-')) at += words[at] === '-C' || words[at] === '-c' ? 2 : 1;
  return words[at];
};

const pushesOrOpensPr = (segment: string) => {
  const words = segment.trim().split(/\s+/);
  let at = 0;
  while (words[at] !== undefined && /^\w+=/.test(words[at] ?? '')) at += 1;
  if (words[at] === 'git') return gitSubcommand(words, at) === 'push';
  return words[at] === 'gh' && words[at + 1] === 'pr' && words[at + 2] === 'create';
};

export const isPushCommand = (command: string) => command.split(/[;&|(\n]/).some(pushesOrOpensPr);

// Screens, their styles and the text users read: what the message check looks at.
const messagePath =
  /^(apps|packages)\/[^/]+\/src\/(?!.*\.(test|stories)\.)(.+\.(tsx|css)|(.+\/)?i18n(\.ts|\/.+\.(ts|json))|(.+\/)?([^/]+-)?text\.ts)$/;

export const touchesMessages = (path: string) => messagePath.test(path);

export const messageCheckMessage =
  'the change touches screens or their text and the message check has not run on it: follow .claude/skills/message-check/SKILL.md, then run node scripts/agent-hook.ts message-check-done';

export const bashDecision = (command: string, state: TreeState): Decision => {
  if (!isPushCommand(command) || !state.ownChanges) return allow;
  if (!state.fresh)
    return { code: 2, stderr: `${staleMessage}, so git push and gh pr create are blocked` };
  if (state.messages && state.messages !== state.messagesChecked)
    return { code: 2, stderr: `${messageCheckMessage}, so git push and gh pr create are blocked` };
  return allow;
};

export interface PushedRef {
  localRef: string;
  localSha: string;
}

export const parsePushedRefs = (stdin: string): PushedRef[] =>
  stdin
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 4)
    .map(([localRef = '', localSha = '']) => ({ localRef, localSha }))
    .filter((ref) => !/^0+$/.test(ref.localSha) && !ref.localRef.startsWith('refs/tags/'));

export type PrePush = 'allow' | 'verify' | 'dirty';

export const prePushDecision = (
  pushedTrees: string[],
  stamp: string | undefined,
  tree: string,
): PrePush => {
  const distinct = new Set(pushedTrees);
  if ([...distinct].every((pushed) => stampFresh(stamp, pushed))) return 'allow';
  return distinct.size === 1 && distinct.has(tree) ? 'verify' : 'dirty';
};

const messageStampPath = (root: string) =>
  resolve(root, git(root, ['rev-parse', '--git-dir']), 'genki-message-check-ok');

/** A hash of the change to screens and their text since base, or undefined when there is none. */
export const messagesHash = (root: string, base: string, tree: string): string | undefined => {
  const paths = git(root, ['diff', '--name-only', '-z', base, tree])
    .split('\0')
    .filter(touchesMessages);
  if (paths.length === 0) return undefined;
  const diff = git(root, ['diff', base, tree, '--', ...paths]);
  return createHash('sha256').update(diff).digest('hex');
};

const readMessageStamp = (root: string) => {
  const path = messageStampPath(root);
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined;
};

const treeState = (root: string, withMessages = false): TreeState => {
  const base = mergeBase(root);
  if (!base) return { ownChanges: false, fresh: true };
  const tree = workingTree(root);
  const state = {
    ownChanges: hasOwnChanges(root, base, tree),
    fresh: stampFresh(readStamp(root), tree),
  };
  if (!withMessages || !state.ownChanges) return state;
  return {
    ...state,
    messages: messagesHash(root, base, tree),
    messagesChecked: readMessageStamp(root),
  };
};

const messageCheckDone = (root: string): number => {
  const base = mergeBase(root);
  const hash = base ? messagesHash(root, base, workingTree(root)) : undefined;
  if (!hash) {
    console.log('message check: the change touches no screens or their text');
    return 0;
  }
  writeFileSync(messageStampPath(root), `${hash}\n`);
  console.log('message check: recorded for the current change to screens and their text');
  return 0;
};

const repoOf = (dir: string): string | undefined => {
  try {
    const root = git(dir, ['rev-parse', '--show-toplevel']);
    return existsSync(join(root, 'scripts', 'verify.ts')) ? root : undefined;
  } catch {
    return undefined;
  }
};

const formatFile = async (root: string, file: string) => {
  const path = isAbsolute(file) ? file : resolve(root, file);
  if (relative(root, path).startsWith('..')) return;
  let fd: number;
  try {
    fd = openSync(path, 'r+');
  } catch {
    return;
  }
  try {
    const prettier = await import('prettier');
    const info = await prettier.getFileInfo(path, {
      ignorePath: [join(root, '.gitignore'), join(root, '.prettierignore')],
    });
    if (info.ignored || !info.inferredParser) return;
    const source = readFileSync(fd, 'utf8');
    const options = await prettier.resolveConfig(path);
    const formatted = await prettier.format(source, { ...options, filepath: path });
    if (formatted === source) return;
    ftruncateSync(fd);
    writeSync(fd, formatted, 0);
  } finally {
    closeSync(fd);
  }
};

/** How the pre-push hook runs verify: in the worktree, without the git variables git gave the hook. */
export const verifyRun = (root: string, env: NodeJS.ProcessEnv) => {
  const npm = npmCommand(['run', 'verify']);
  return {
    command: npm.command,
    args: npm.args,
    options: { cwd: root, stdio: 'inherit' as const, env: withoutRepoGitVars(env) },
  };
};

const prePush = (root: string, stdin: string): number => {
  const refs = parsePushedRefs(stdin);
  const trees = refs.map((ref) => git(root, ['rev-parse', `${ref.localSha}^{tree}`]));
  const decision = prePushDecision(trees, readStamp(root), workingTree(root));
  if (decision === 'dirty') {
    console.error(
      'pre-push: what you push is not the working tree, so npm run verify cannot check it. Commit or set aside the other changes and push again. git push --no-verify skips this, for emergencies only.',
    );
    return 1;
  }
  if (decision === 'verify') {
    const run = verifyRun(root, process.env);
    const result = spawnSync(run.command, run.args, run.options);
    return result.status ?? 1;
  }
  if (!hasCommand('gitleaks')) {
    console.warn(gitleaksMissing);
    return 0;
  }
  for (const sha of new Set(refs.map((ref) => ref.localSha))) {
    const step = gitleaksStep(`origin/main..${sha}`);
    if (spawnSync(step.command, step.args, { cwd: root, stdio: 'inherit' }).status !== 0) return 1;
  }
  return 0;
};

const readStdin = () => {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
};

const emit = (decision: Decision) => {
  if (decision.stdout) process.stdout.write(`${decision.stdout}\n`);
  if (decision.stderr) process.stderr.write(`${decision.stderr}\n`);
  process.exit(decision.code);
};

const main = async () => {
  const mode = process.argv[2];
  if (mode === 'message-check-done')
    process.exit(messageCheckDone(repoOf(process.cwd()) ?? process.cwd()));
  const stdin = readStdin();
  if (mode === 'pre-push') process.exit(prePush(repoOf(process.cwd()) ?? process.cwd(), stdin));
  const input = JSON.parse(stdin || '{}') as HookInput;
  const root = repoOf(input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  if (!root || agentHooksOff(process.env)) return emit(allow);
  if (mode === 'post-edit') {
    if (input.tool_input?.file_path)
      await formatFile(root, input.tool_input.file_path).catch(() => {});
    return emit(allow);
  }
  if (mode === 'stop') return emit(stopFromInput(treeState(root), input));
  if (mode === 'bash') {
    const command = input.tool_input?.command ?? '';
    return emit(isPushCommand(command) ? bashDecision(command, treeState(root, true)) : allow);
  }
  emit(allow);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
