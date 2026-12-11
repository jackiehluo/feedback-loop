// What the apps, the server, and the runner agree on about a request: where it stands, what was said about it, and
// where it was sent from.

export type RequestStatus = 'open' | 'working' | 'building' | 'replied' | 'done' | 'failed' | 'closed';
/** Where a request ends: Claude is done with it until you answer. */
export const FINISHED: RequestStatus[] = ['replied', 'done', 'failed'];
/** Waiting for the runner: new or answered, or left partway by a run that stopped. */
export const WAITING: RequestStatus[] = ['open', 'working', 'building'];

export type Message = { from: 'claude' | 'you'; text: string; at: number };
export type RequestContext = { screen?: string; version?: string; device?: string; system?: string; platform?: string; via?: string };
/** A request as the runner gets it; `image` is null for one sent in words alone. */
export type Job = { note: string; context?: RequestContext; messages: Message[]; image?: string | null; from?: string | null };

/**
 * The start of Claude's prompt: who asked for what, from where, the screenshot if they sent one, and the thread so far. The app adds how
 * to make and land the change in its own repository.
 */
export function describeRequest(request: Job, dir: string, { app, person }: { app: string; person: string }) {
  const c = request.context ?? {};
  // Sent before requests could come without a screenshot, a job has no image field; it had one.
  const pictured = request.image !== null;
  const from = [
    ['Sent from', c.via ?? (c.platform === 'web' ? 'the website' : 'the iPhone app')],
    ['Screen', c.screen],
    ['App', c.version],
    ['Device', [c.device, c.system].filter(Boolean).join(', ')],
  ].filter(([, value]) => value).map(([k, value]) => `- ${k}: ${value}`).join('\n');
  const thread = request.messages.map((m) => `${m.from === 'claude' ? 'You said' : `${person} answered`}:\n${m.text}`).join('\n\n');
  return `You're working on ${app}, in this repository. ${request.from || person} sent ${pictured ? 'a change request from inside the app' : 'feedback, in their own words'}:

${request.note}

${from}

${pictured ? `The screenshot they drew on is at ${dir}/screenshot.jpg; look at it with Read.` : "There's no screenshot: work out what in the app it's about from what they said."}
${thread ? `\nYou've talked about this one before:\n\n${thread}\n` : ''}`;
}

/** The last part of Claude's prompt: the note it leaves for the person, or the question it asks instead. */
export function replyInstructions(dir: string, person: string) {
  return `Last, write ${dir}/reply.md: two to four plain sentences for ${person}, saying what changed and where to see it. If the
request is unclear, or you shouldn't do it, commit nothing and use reply.md to ask or explain.`;
}
