// The runner: works change requests on your Mac. The apps send each to Convex (defineFeedbackLoop); this picks them up
// through a live query, has Claude Code make the change with your own login, checks it, and lands it on main. Each step
// reports back to Convex, which the apps read. The app keeps a small script that calls feedbackRunner with its own
// prompt and checks, and runs it:
//
//   bun scripts/change-requests.ts install    Adds the app to the one runner on this Mac (src/agent.ts), with launchd.
//   bun scripts/change-requests.ts uninstall  Takes it off.
//   bun scripts/change-requests.ts            Works every request waiting, as one batch, in the runner's clone; the
//                                             runner runs this when the app has requests.
//   bun scripts/change-requests.ts watch      Waits for requests and works them, on its own, without the runner.
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ConvexClient } from 'convex/browser';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { HOME, LABEL, LOGS as AGENT_LOGS, register, registered, type RegisteredApp } from './agent';
import type { Job, RequestStatus } from './shared';

type Id = string;
/** The runner's functions from defineFeedbackLoop, like `api.changeRequests`. */
export type RunnerApi = {
  queue: FunctionReference<'query', 'public', { secret: string; app?: string }, Id[]>;
  job: FunctionReference<'query', 'public', { secret: string; id: Id; app?: string }, (Job & { status: string; image: string | null }) | null>;
  report: FunctionReference<'mutation', 'public', { secret: string; id: Id; status: string; reply?: string; app?: string }, unknown>;
};

/** What an app's checks get: the files the batch changed, and ways to run commands into its log. */
export type Landing = {
  files: string[];
  /** Runs a command in the clone, into the batch's log; throws if it fails. */
  run: (command: string, args: string[]) => void;
  git: (...args: string[]) => string;
  /** Says the batch is building, for a long step like an app build. */
  building: () => Promise<void>;
};

export type RunnerOptions = {
  /** A short name for the app, like "pantry": the clone is ~/Code/.<name>-change-requests and the agent com.<name>.change-requests. */
  name: string;
  /** The Convex deployment the apps send to. */
  convexUrl: string;
  api: RunnerApi;
  /** What Claude is asked to do in the repository; start it with describeRequest(). */
  prompt: (job: Job, dir: string) => string;
  /**
   * Checks the batch, and ships it anywhere besides main, before it's pushed. Returns where it can be seen, for the
   * reply; throwing fails the batch, and its changes wait on request/<id> branches.
   */
  land?: (landing: Landing) => Promise<string | void> | string | void;
  /** The app's runner script, from the repository's root. Defaults to the one running. */
  script?: string;
  /** The environment variable with the secret the server checks the runner's calls against. */
  secretVariable?: string;
  /** At most this many requests share one run, so a long queue still lands in pieces. */
  batch?: number;
  /** On the shared feedback hub, the app's name there; its own key stays in the app. */
  app?: string;
  /** The time zone the agent runs in. */
  timeZone?: string;
};

/** Text as it goes in a plist: launchd reads the file as XML, so `&&` has to be `&amp;&amp;`. */
export const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The first available iPhone simulator, for an app's checks and its prompt. */
export function simulator() {
  const list = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available']).stdout?.toString() ?? '';
  return list.match(/iPhone [^(]+/)?.[0].trim() ?? 'iPhone 17';
}

/** What Claude Code prints when the login's usage limit is reached, like "You've hit your 5-hour limit · resets 11:30pm". */
export const usageLimited = (output: string) => /hit your .*limit|usage limit reached/i.test(output);
/** How long a request waits before Claude tries it again at a usage limit. */
const LIMIT_RETRY = 15 * 60_000;

export function feedbackRunner(options: RunnerOptions) {
  const { name, convexUrl, api, prompt, land: ship, secretVariable = 'CHANGE_REQUEST_RUNNER_SECRET', batch: BATCH = 5, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } = options;
  const CONVEX_URL = process.env.CHANGE_REQUEST_CONVEX_URL ?? convexUrl;
  const scope = options.app ? { app: options.app } : {};
  const CLONE = join(homedir(), `Code/.${name}-change-requests`);
  const LOGS = join(homedir(), `Library/Logs/${name}-change-requests`);
  const OLD_AGENT = `com.${name}.change-requests`;
  const OLD_PLIST = join(homedir(), 'Library/LaunchAgents', `${OLD_AGENT}.plist`);
  const PLIST = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);

  function run(command: string, args: string[], options: SpawnSyncOptions = {}) {
    const result = spawnSync(command, args, { stdio: 'inherit', ...options });
    if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed`);
    return result;
  }
  const output = (command: string, args: string[], options: SpawnSyncOptions = {}) =>
    run(command, args, { stdio: ['ignore', 'pipe', 'inherit'], ...options }).stdout!.toString().trim();
  const git = (...args: string[]) => output('git', args, { cwd: CLONE });

  /** The secret Convex checks the runner's calls against, from .env.local. */
  function secret() {
    const value = process.env[secretVariable];
    if (!value) throw new Error(`Set ${secretVariable} in .env.local and in Convex production.`);
    return value;
  }

  type Client = ConvexClient;
  type Changed = { id: Id; note: string; end: string };
  const report = (client: Client, id: Id, status: RequestStatus, reply?: string) =>
    client.mutation(api.report, { secret: secret(), id, status, reply, ...scope });
  const failed = (where: string, error: unknown, log: string) =>
    `This didn't go through on the Mac: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}. Nothing was pushed to main.${where} The log is at ${log}. Answer here to try again.`;

  /** Keeps a change that didn't land on its own branch, and says where. */
  function keep(id: Id, sha: string) {
    git('push', '-q', '--force', 'origin', `${sha}:refs/heads/request/${id}`);
    return ` The change waits on the request/${id} branch.`;
  }

  /**
   * Has Claude make one request's change on top of the batch so far. Returns it when it committed something; a request
   * Claude only answered, removed from the app meanwhile, or that broke, is reported here and left out.
   */
  async function change(client: Client, id: Id): Promise<Changed | null> {
    const job = await client.query(api.job, { secret: secret(), id, ...scope });
    if (!job || job.status === 'closed') return null;
    const log = join(LOGS, `${id}.log`);
    const fd = openSync(log, 'a');
    const dir = mkdtempSync(join(tmpdir(), `${name}-request-`));
    const start = git('rev-parse', 'HEAD');
    console.log(`\n${id} ${job.note.split('\n')[0]}`);
    try {
      await report(client, id, 'working');
      if (job.image) writeFileSync(join(dir, 'screenshot.jpg'), new Uint8Array(await (await fetch(job.image)).arrayBuffer()));
      // A usage limit isn't the request's doing: it goes back in line and Claude tries again until the limit resets.
      while (!claude(prompt(job, dir), dir, fd, log)) {
        reset(start);
        rmSync(join(dir, 'reply.md'), { force: true });
        await report(client, id, 'open');
        console.log(`${id} waits for Claude's usage limit to reset`);
        await new Promise((resolve) => setTimeout(resolve, LIMIT_RETRY));
        if ((await client.query(api.job, { secret: secret(), id, ...scope }))?.status === 'closed') return null;
        await report(client, id, 'working');
      }
      const reply = existsSync(join(dir, 'reply.md')) ? readFileSync(join(dir, 'reply.md'), 'utf8').trim() : '';
      // Removed from the app while Claude worked: nothing of it lands.
      if ((await client.query(api.job, { secret: secret(), id, ...scope }))?.status === 'closed') {
        reset(start);
        return null;
      }
      if (git('status', '--porcelain')) throw new Error('Claude left changes it didn’t commit.');
      const note = reply || 'Claude finished without a note.';
      if (git('rev-parse', 'HEAD') === start) {
        await report(client, id, 'replied', note);
        return null;
      }
      return { id, note, end: git('rev-parse', 'HEAD') };
    } catch (error) {
      console.error(error);
      const kept = git('rev-parse', 'HEAD') !== start ? keep(id, git('rev-parse', 'HEAD')) : '';
      reset(start);
      await report(client, id, 'failed', failed(kept, error, log));
      return null;
    } finally {
      rmSync(dir, { recursive: true, force: true });
      closeSync(fd);
    }
  }

  /** Has Claude make the change, into the request's log. False when it stopped at the login's usage limit. */
  function claude(text: string, dir: string, fd: number, log: string) {
    const before = statSync(log).size;
    const result = spawnSync('claude', [
      '-p', text, '--add-dir', dir, '--max-turns', '150',
      '--allowedTools', 'Bash Read Edit Write Glob Grep WebFetch WebSearch',
      '--settings', JSON.stringify({ includeCoAuthoredBy: false, attribution: { commit: '', pr: '' } }),
    ], { cwd: CLONE, stdio: ['ignore', fd, fd] });
    if (result.status === 0) return true;
    if (usageLimited(readFileSync(log).subarray(before).toString())) return false;
    throw new Error('Claude Code stopped with an error');
  }

  function reset(sha: string) {
    git('reset', '-q', '--hard', sha);
    git('clean', '-qfd');
  }

  /** Checks the batch's changes together, builds the iPhone app once if any touched it, and pushes them to main. */
  async function land(client: Client, base: string, changed: Changed[]) {
    const log = join(LOGS, changed.length === 1 ? `${changed[0].id}.log` : `batch-${changed[0].id}.log`);
    const fd = openSync(log, 'a');
    const logged: SpawnSyncOptions = { cwd: CLONE, stdio: ['ignore', fd, fd] };
    try {
      const files = git('diff', '--name-only', base, 'HEAD').split('\n').filter(Boolean);
      const where = (await ship?.({
        files, git, run: (command, args) => { run(command, args, logged); },
        building: async () => { for (const c of changed) await report(client, c.id, 'building'); },
      })) || 'It’s live once it deploys, in a few minutes.';
      // The changes are all committed; what the checks and builds left behind (lockfiles, generated code) isn't one of them.
      reset('HEAD');
      git('pull', '-q', '--rebase', 'origin', 'main');
      git('push', '-q', 'origin', 'HEAD:main');
      const sha = git('rev-parse', '--short', 'HEAD');
      const others = changed.length - 1;
      const landed = `Pushed to main${others ? ` with ${others} other request${others === 1 ? '' : 's'}` : ''} as ${sha}. ${where}`;
      for (const c of changed) await report(client, c.id, 'done', `${c.note}\n\n${landed}`);
    } catch (error) {
      console.error(error);
      for (const c of changed) await report(client, c.id, 'failed', failed(keep(c.id, c.end), error, log));
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Works every request waiting as one batch: Claude makes each change in turn, on top of the ones before it, picking up
   * requests sent meanwhile, and then the batch is checked, built, and pushed once. Says how many it worked.
   */
  async function drain(client: Client) {
    mkdirSync(LOGS, { recursive: true });
    const seen = new Set<string>();
    const next = async () => (await client.query(api.queue, { secret: secret(), ...scope })).filter((id) => !seen.has(id));
    let waiting = await next();
    if (!waiting.length) return 0;
    git('fetch', '-q', 'origin');
    git('checkout', '-q', '-B', 'main', 'origin/main');
    reset('origin/main');
    run('bun', ['install', '--frozen-lockfile'], { cwd: CLONE, stdio: 'ignore' });
    const base = git('rev-parse', 'HEAD');
    const changed: Changed[] = [];
    while (waiting.length && seen.size < BATCH) {
      for (const id of waiting.slice(0, BATCH - seen.size)) {
        seen.add(id);
        const c = await change(client, id);
        if (c) changed.push(c);
      }
      waiting = await next();
    }
    if (changed.length) await land(client, base, changed);
    return seen.size;
  }

  /** Works what's waiting now, once. */
  async function once() {
    const client = new ConvexClient(CONVEX_URL);
    try { await drain(client); } finally { await client.close(); }
  }

  /**
   * Starts on a request as soon as it's sent or answered, through a live query, which also catches up when the Mac wakes.
   * After working any, it exits, so launchd starts it again on the latest main, runner included.
   */
  function watch() {
    const client = new ConvexClient(CONVEX_URL);
    let busy = false;
    let again = false;
    const go = async () => {
      if (busy) { again = true; return; }
      busy = true;
      let worked = 0;
      try { worked = await drain(client); } catch (error) { console.error(error); }
      busy = false;
      if (worked) {
        await client.close();
        process.exit(0);
      }
      if (again) { again = false; void go(); }
    };
    client.onUpdate(api.queue, { secret: secret(), ...scope }, (waiting) => { if (waiting.length) void go(); }, (error) => console.error(error));
  }

  /**
   * Adds this app to the one runner on this Mac: clones the repository for it, registers the app, and installs or
   * restarts the runner, pinned to the version of feedback-loop this app uses. Replaces an app's own runner from before.
   */
  function install() {
    const source = output('git', ['rev-parse', '--show-toplevel']);
    if (!existsSync(CLONE)) run('git', ['clone', '-q', output('git', ['remote', 'get-url', 'origin']), CLONE]);
    // Commits as you, like this checkout; whatever isn't set here falls back to git's default, as it does here.
    for (const key of ['user.name', 'user.email']) {
      const value = spawnSync('git', ['config', key]).stdout?.toString().trim();
      if (value) run('git', ['config', key, value], { cwd: CLONE });
    }
    // The runner's secret, and any other keys the app's checks use, from your own checkout.
    if (!existsSync(join(CLONE, '.env.local')) && existsSync(join(source, '.env.local'))) symlinkSync(join(source, '.env.local'), join(CLONE, '.env.local'));
    mkdirSync(LOGS, { recursive: true });
    const app: RegisteredApp = {
      name, clone: CLONE, script: options.script ?? relative(source, process.argv[1]), convexUrl, queue: getFunctionName(api.queue), secretVariable, ...(options.app ? { args: { app: options.app } } : {}),
    };
    register([...registered().filter((a) => a.name !== name), app]);

    // The runner's own install, at the version of feedback-loop and Convex this app depends on.
    const deps = (JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).dependencies ?? {}) as Record<string, string>;
    writeFileSync(join(HOME, 'package.json'), `${JSON.stringify({
      name: 'feedback-loop-runner', private: true,
      dependencies: { 'feedback-loop': deps['feedback-loop'] ?? 'github:jackiehluo/feedback-loop', convex: deps.convex ?? '^1.20.0' },
    }, null, 2)}\n`);
    run('bun', ['install'], { cwd: HOME, stdio: 'ignore' });

    retire();
    mkdirSync(AGENT_LOGS, { recursive: true });
    const path = [join(homedir(), '.bun/bin'), join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
    const script = `cd "${HOME}" && exec bun node_modules/feedback-loop/src/agent.ts`;
    writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/bin/zsh</string><string>-c</string><string>${xml(script)}</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${path}</string><key>TZ</key><string>${timeZone}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${join(AGENT_LOGS, 'runner.log')}</string>
  <key>StandardErrorPath</key><string>${join(AGENT_LOGS, 'runner.log')}</string>
</dict>
</plist>
`);
    restart();
    console.log(`The runner works ${registered().map((a) => a.name).join(', ')}. Logs: ${join(AGENT_LOGS, 'runner.log')}, and each request's in ${LOGS}.`);
  }

  /** Takes this app off the runner; the runner stops when no app is left. */
  function uninstall() {
    retire();
    const left = registered().filter((a) => a.name !== name);
    register(left);
    if (left.length) restart();
    else {
      spawnSync('launchctl', ['bootout', `${domain()}/${LABEL}`], { stdio: 'ignore' });
      rmSync(PLIST, { force: true });
    }
    console.log(`Stopped working ${name}. The clone at ${CLONE} and the logs at ${LOGS} are still there.`);
  }

  const domain = () => `gui/${process.getuid!()}`;
  /** Stops and removes this app's own runner from before there was one for every app. */
  function retire() {
    spawnSync('launchctl', ['bootout', `${domain()}/${OLD_AGENT}`], { stdio: 'ignore' });
    rmSync(OLD_PLIST, { force: true });
  }
  /** Stops the runner if it's loaded and starts it from the plist. bootout returns before launchd has let go of the
   * service, and bootstrapping it meanwhile fails with an I/O error, so this waits until it's gone. */
  function restart() {
    const service = `${domain()}/${LABEL}`;
    spawnSync('launchctl', ['bootout', service], { stdio: 'ignore' });
    for (let i = 0; i < 50 && spawnSync('launchctl', ['print', service], { stdio: 'ignore' }).status === 0; i++)
      spawnSync('sleep', ['0.1']);
    run('launchctl', ['bootstrap', domain(), PLIST]);
  }

  /** Runs the command given on the command line: install, uninstall, watch, or nothing, to work what's waiting once. */
  function main(command = process.argv[2]) {
    const task = command === 'install' ? install : command === 'uninstall' ? uninstall : command === 'watch' ? watch : once;
    Promise.resolve(task()).catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  }

  return { main, once, watch, install, uninstall };
}
