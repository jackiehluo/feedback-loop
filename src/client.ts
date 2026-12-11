// Sending feedback from any text the app has, in whatever shape it takes: a form, a chat box, a review prompt, a
// support screen, a command. No UI and no dependencies, just fetch, so it works on the web, in React Native and on a
// server. It calls the same functions the editor and the list do (`changeRequests:send` and so on), on the app's own
// Convex backend, the feedback hub, or Familiar, where each one is considered for Claude to make.
//
//   const loop = feedbackClient({ url: 'https://your-deployment.convex.cloud', key });
//   const id = await loop.send(text, { from: 'Sam', via: 'the support form' });
//   const [mine] = await loop.list(); // where each stands, and what Claude said

import type { Message } from './shared';

export type FeedbackClientOptions = {
  /** The Convex deployment's address, like https://happy-otter-123.convex.cloud. */
  url: string;
  /** On the feedback hub or Familiar: the app's key there, and on the hub its name. */
  key?: string;
  app?: string;
  /** For a backend with accounts: the signed-in user's auth token, or null when nobody is. */
  token?: () => string | null | undefined | Promise<string | null | undefined>;
  /** The module the functions are exported from. */
  module?: string;
  fetch?: typeof fetch;
};

/** Who said it and where, all optional. `via` names the place it was said: "the support form", "an App Store review". */
export type About = { from?: string; via?: string; screen?: string; version?: string; device?: string; system?: string; platform?: string };

/** One request, as the list shows it: where it stands, what was said about it, and its screenshot if it had one. */
export type Sent = {
  id: string; at: number; note: string; status: string; reply: string | null; messages: Message[]; aspect: number | null; image: string | null;
};

/** What the server said went wrong, in words to show the person. */
export class FeedbackError extends Error {}

export function feedbackClient({ url, key, app, token, module = 'changeRequests', fetch: send = fetch }: FeedbackClientOptions) {
  const base = url.replace(/\/+$/, '');
  async function call<T>(kind: 'query' | 'mutation', name: string, args: Record<string, unknown> = {}): Promise<T> {
    const auth = await token?.();
    const response = await send(`${base}/api/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
      body: JSON.stringify({ path: `${module}:${name}`, args: { ...args, ...(app ? { app } : {}), ...(key ? { key } : {}) }, format: 'json' }),
    });
    let body: { status?: string; value?: T; errorMessage?: string; errorData?: unknown };
    try {
      body = await response.json();
    } catch {
      throw new FeedbackError('The server had a problem. Try again.');
    }
    if (body.status !== 'success') {
      throw new FeedbackError(typeof body.errorData === 'string' ? body.errorData : body.errorMessage || 'The server had a problem. Try again.');
    }
    return body.value as T;
  }

  return {
    /** Whether this app or account can send feedback, so it offers it only then. */
    enabled: () => call<boolean>('query', 'enabled').catch(() => false),

    /** Sends what someone said, to be considered for Claude to make; gives back its id, to find it in list(). */
    async send(text: string, { from, ...context }: About = {}) {
      if (!text.trim()) throw new FeedbackError('Say what to change.');
      return await call<string>('mutation', 'send', { note: text, context: tidy(context), ...(from?.trim() ? { from: from.trim() } : {}) });
    },

    /** The latest requests from this app or account, newest first. */
    list: () => call<Sent[]>('query', 'mine'),

    /** Answers Claude's question about one, or says more about one that failed, which puts it back in line. */
    answer: (id: string, text: string) => call<null>('mutation', 'answer', { id, text }),

    /** Takes one off the list; one Claude hasn't finished stops there. */
    dismiss: (id: string) => call<null>('mutation', 'dismiss', { id }),
  };
}

export type FeedbackClient = ReturnType<typeof feedbackClient>;

/** The context with its empty fields left out, since the server takes only the ones it knows, and no nulls. */
function tidy(context: Omit<About, 'from'>) {
  return Object.fromEntries(Object.entries(context).filter(([, value]) => typeof value === 'string' && value.trim()));
}
