// The one runner on your Mac, for every app that uses feedback-loop. launchd keeps it running (com.feedback-loop.runner).
// It holds a live query of each registered app's queue, and when one has requests waiting, it brings that app's clone
// up to date with its main and runs the app's own runner script there, which works the batch with the app's prompt and
// checks. Apps take turns, one batch at a time, so two never build at once. An app joins with its script's `install`.
//
// It runs from its own pinned install in ~/Code/.feedback-loop, not from any app's main, so a bad push to an app breaks
// only that app's run.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ConvexClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';

/** One app the runner works for, as its script's `install` registers it. */
export type RegisteredApp = {
  name: string;
  /** The runner's clone of the app's repository. */
  clone: string;
  /** The app's runner script, from the repository's root. */
  script: string;
  convexUrl: string;
  /** The queue query's name, like `changeRequests:queue`. */
  queue: string;
  /** The environment variable with the runner's secret, in the clone's .env.local. */
  secretVariable: string;
};

export const HOME = join(homedir(), 'Code/.feedback-loop');
export const REGISTRY = join(HOME, 'apps.json');
export const LABEL = 'com.feedback-loop.runner';
export const LOGS = join(homedir(), 'Library/Logs/feedback-loop');

export function registered(): RegisteredApp[] {
  try { return JSON.parse(readFileSync(REGISTRY, 'utf8')); } catch { return []; }
}
export function register(apps: RegisteredApp[]) {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(REGISTRY, `${JSON.stringify(apps, null, 2)}\n`);
}

/** A value from a dotenv file, or undefined. */
export function envValue(text: string, key: string) {
  for (const line of text.split('\n')) {
    const match = line.match(/^\s*(?:export\s+)?([\w.]+)\s*=\s*(.*)\s*$/);
    if (match?.[1] === key) return match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

function secret(app: RegisteredApp) {
  for (const file of ['.env.local', '.env']) {
    const path = join(app.clone, file);
    const value = existsSync(path) ? envValue(readFileSync(path, 'utf8'), app.secretVariable) : undefined;
    if (value) return value;
  }
  throw new Error(`${app.name}: set ${app.secretVariable} in ${join(app.clone, '.env.local')}.`);
}

/** Brings the clone up to its main and runs the app's script once, which works what's waiting. */
function work(app: RegisteredApp) {
  const step = (command: string, args: string[]) => {
    const result = spawnSync(command, args, { cwd: app.clone, stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`${app.name}: ${command} ${args.slice(0, 2).join(' ')} failed`);
  };
  console.log(`\n${new Date().toISOString()} ${app.name}`);
  step('git', ['fetch', '-q', 'origin']);
  step('git', ['checkout', '-q', '-B', 'main', 'origin/main']);
  step('git', ['reset', '-q', '--hard', 'origin/main']);
  step('bun', ['install', '--frozen-lockfile']);
  step('bun', [app.script]);
}

function start() {
  const apps = registered();
  if (!apps.length) console.log(`No apps yet. Run an app's runner script with install to add one (${REGISTRY}).`);
  const waiting = new Set<string>();
  let busy = false;
  const next = () => {
    if (busy) return;
    const app = apps.find((a) => waiting.has(a.name));
    if (!app) return;
    waiting.delete(app.name);
    busy = true;
    try { work(app); } catch (error) { console.error(error instanceof Error ? error.message : error); }
    busy = false;
    // Whatever came in meanwhile, for this app or another, goes next; queries that still show requests ask again.
    setTimeout(next, 0);
  };
  for (const app of apps) {
    const client = new ConvexClient(app.convexUrl);
    try {
      client.onUpdate(makeFunctionReference<'query'>(app.queue), { secret: secret(app) }, (ids: unknown[]) => {
        if (!ids.length) return;
        waiting.add(app.name);
        setTimeout(next, 0);
      }, (error) => console.error(`${app.name}: ${error.message}`));
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
    }
    console.log(`Watching ${app.name} (${app.clone}).`);
  }
}

if (import.meta.main) start();
