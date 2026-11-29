// What the apps, the server, and the runner agree on about a request: where it stands, what was said about it, and
// where it was sent from.

export type RequestStatus = 'open' | 'working' | 'building' | 'replied' | 'done' | 'failed' | 'closed';
/** Where a request ends: Claude is done with it until you answer. */
export const FINISHED: RequestStatus[] = ['replied', 'done', 'failed'];
/** Waiting for the runner: new or answered, or left partway by a run that stopped. */
export const WAITING: RequestStatus[] = ['open', 'working', 'building'];

export type Message = { from: 'claude' | 'you'; text: string; at: number };
export type RequestContext = { screen?: string; version?: string; device?: string; system?: string; platform?: string };
export type Job = { note: string; context?: RequestContext; messages: Message[] };

/**
 * The start of Claude's prompt: who asked for what, from where, the screenshot, and the thread so far. The app adds how
 * to make and land the change in its own repository.
 */
export function describeRequest(request: Job, dir: string, { app, person }: { app: string; person: string }) {
  const c = request.context ?? {};
  const from = [
    ['Sent from', c.platform === 'web' ? 'the website' : 'the iPhone app'],
    ['Screen', c.screen],
    ['App', c.version],
    ['Device', [c.device, c.system].filter(Boolean).join(', ')],
  ].filter(([, value]) => value).map(([k, value]) => `- ${k}: ${value}`).join('\n');
  const thread = request.messages.map((m) => `${m.from === 'claude' ? 'You said' : `${person} answered`}:\n${m.text}`).join('\n\n');
  return `You're working on ${app}, in this repository. ${person} sent a change request from inside the app:

${request.note}

${from}

The screenshot they drew on is at ${dir}/screenshot.jpg; look at it with Read.
${thread ? `\nYou've talked about this one before:\n\n${thread}\n` : ''}`;
}

/** The last part of Claude's prompt: the note it leaves for the person, or the question it asks instead. */
export function replyInstructions(dir: string, person: string) {
  return `Last, write ${dir}/reply.md: two to four plain sentences for ${person}, saying what changed and where to see it. If the
request is unclear, or you shouldn't do it, commit nothing and use reply.md to ask or explain.`;
}
