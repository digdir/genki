import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, ftruncateSync, openSync, readFileSync, writeSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  git,
  gitleaksMissing,
  gitleaksStep,
  hasCommand,
  codeChangesSince,
  hasCodeChanges,
  hasOwnChanges,
  mergeBase,
  mergeBaseOf,
  replayOnto,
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
  codeChanges: boolean;
  fresh: boolean;
}

const allow: Decision = { code: 0 };
const staleMessage = 'run npm run verify: the verify stamp does not match the working tree';

export const agentHooksOff = (env: NodeJS.ProcessEnv) => env.GITHUB_ACTIONS === 'true';

export const verifyOff = (root: string) => {
  try {
    return git(root, ['config', '--get', 'genki.verify']) === 'off';
  } catch {
    return false;
  }
};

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
  if (!state.codeChanges || state.fresh || waitingOnOwnWork(backgroundTasks)) return allow;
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

export const bashDecision = (command: string, state: TreeState): Decision =>
  isPushCommand(command) && state.ownChanges && !state.fresh
    ? { code: 2, stderr: `${staleMessage}, so git push and gh pr create are blocked` }
    : allow;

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

export interface PushedTree {
  tree: string;
  fresh: boolean;
}

export const prePushDecision = (pushed: PushedTree[], tree: string): PrePush => {
  if (pushed.every((ref) => ref.fresh)) return 'allow';
  const distinct = new Set(pushed.map((ref) => ref.tree));
  return distinct.size === 1 && distinct.has(tree) ? 'verify' : 'dirty';
};

export const pushedState = (root: string, refs: PushedRef[]): PushedTree[] => {
  const stamp = readStamp(root);
  return refs.map((ref) => {
    const tree = git(root, ['rev-parse', `${ref.localSha}^{tree}`]);
    return {
      tree,
      fresh: stampFresh(stamp, tree, replayOnto(root, mergeBaseOf(root, ref.localSha))),
    };
  });
};

export const pushHook = (root: string, refs: PushedRef[]): PrePush =>
  verifyOff(root) ? 'allow' : prePushDecision(pushedState(root, refs), workingTree(root));

export const treeState = (root: string): TreeState => {
  const base = mergeBase(root);
  if (!base) return { ownChanges: false, codeChanges: false, fresh: true };
  const tree = workingTree(root);
  const ownChanges = hasOwnChanges(root, base, tree);
  return {
    ownChanges,
    codeChanges: ownChanges && hasCodeChanges(codeChangesSince(root, base)),
    fresh: stampFresh(readStamp(root), tree, replayOnto(root, base)),
  };
};

const repoOf = (dir: string): string | undefined => {
  try {
    const root = git(dir, ['rev-parse', '--show-toplevel']);
    return existsSync(join(root, 'scripts', 'verify.ts')) ? root : undefined;
  } catch {
    return undefined;
  }
};

export const stopHook = (root: string, input: HookInput): Decision =>
  verifyOff(root) ? allow : stopFromInput(treeState(root), input);

export const bashHook = (root: string, command: string): Decision =>
  !isPushCommand(command) || verifyOff(root) ? allow : bashDecision(command, treeState(root));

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
  const decision = pushHook(root, refs);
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
  if (mode === 'stop') return emit(stopHook(root, input));
  if (mode === 'bash') return emit(bashHook(root, input.tool_input?.command ?? ''));
  emit(allow);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
