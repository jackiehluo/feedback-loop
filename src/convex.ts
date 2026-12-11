// The server side of the loop, for a Convex app: the table requests live in, and the functions the apps and the runner
// call. Export them from one module, like convex/changeRequests.ts, and the apps call `changeRequests:send` and so on.
//
//   // convex/schema.ts
//   changeRequests: feedbackTable(),
//   // convex/changeRequests.ts
//   export const { enabled, uploadURL, send, mine, answer, dismiss, queue, job, report } = defineFeedbackLoop({
//     table: 'changeRequests', allowed: async (ctx) => await getAuthUserId(ctx),
//   });
import { defineTable, mutationGeneric, queryGeneric, type GenericMutationCtx, type GenericQueryCtx } from 'convex/server';
import { ConvexError, v, type GenericId } from 'convex/values';
import { FINISHED, WAITING, type Message, type RequestStatus } from './shared';

/**
 * The table of requests. `users` names the table their senders are in; pass null for a backend shared by apps without
 * accounts, where each request belongs to the app it came from (the feedback hub, hub/).
 */
export function feedbackTable(users: string | null = 'users') {
  return defineTable({
    userId: users === null ? v.string() : v.id(users),
    note: v.string(),
    /** The drawn-on screenshot; feedback in words alone has none. */
    storageId: v.optional(v.id('_storage')),
    /** Who said it, when the app says: someone other than the account it's sent from, like a customer. */
    from: v.optional(v.string()),
    context: v.any(),
    status: v.string(),
    reply: v.optional(v.string()),
    messages: v.optional(v.array(v.object({ from: v.union(v.literal('claude'), v.literal('you')), text: v.string(), at: v.number() }))),
    /** Removed from the app's list; one Claude hadn't finished stops there. */
    dismissed: v.optional(v.boolean()),
  }).index('by_user', ['userId']);
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type QueryCtx = GenericQueryCtx<any>;
type MutationCtx = GenericMutationCtx<any>;
type Row = {
  _id: string; _creationTime: number; userId: string; note: string; storageId?: string; from?: string; context?: { device?: string } & Record<string, unknown>;
  status: string; reply?: string; messages?: Message[]; dismissed?: boolean;
};

export type FeedbackOptions<Table extends string> = {
  /** The table from feedbackTable(). */
  table: Table;
  /**
   * Who may send requests: the signed-in user's id, or null for everyone else, who sees none of it. A shared backend
   * checks the app and key the app sends with every call instead, and returns the app.
   */
  allowed: (ctx: QueryCtx, scope: Scope) => Promise<string | null>;
  /** The environment variable holding the secret the runner's calls are checked against. */
  secretVariable?: string;
};

/** The app and key an app without its own backend sends with every call; apps with accounts send neither. */
export type Scope = { app?: string; key?: string };
const scope = { app: v.optional(v.string()), key: v.optional(v.string()) };

const context = v.object({
  screen: v.optional(v.string()), version: v.optional(v.string()), device: v.optional(v.string()), system: v.optional(v.string()),
  /** 'web' from the website; iPhone builds don't send it. */
  platform: v.optional(v.string()),
  /** Where it was said when that isn't the app's editor or list: "the contact form", "a support email". */
  via: v.optional(v.string()),
});

/** Width over height of a screenshot from the website, from the window it recorded; iPhone ones are the phone's shape. */
export function aspectOf(context: { device?: string } | undefined) {
  const size = context?.device?.match(/^(\d+)×(\d+) window$/);
  return size ? Number(size[1]) / Number(size[2]) : null;
}

const imageOf = (ctx: QueryCtx, r: Row) => (r.storageId ? ctx.storage.getUrl(r.storageId as GenericId<'_storage'>) : null);

export function defineFeedbackLoop<Table extends string>({ table, allowed, secretVariable = 'CHANGE_REQUEST_RUNNER_SECRET' }: FeedbackOptions<Table>) {
  const id = v.id(table);
  const get = async (ctx: QueryCtx, key: GenericId<Table>) => (await ctx.db.get(key)) as Row | null;
  const patch = (ctx: MutationCtx, key: GenericId<Table>, value: Partial<Row>) => ctx.db.patch(key, value as any);
  async function sender(ctx: QueryCtx, { app, key }: Scope) {
    const userId = await allowed(ctx, { app, key });
    if (!userId) throw new ConvexError('Change requests aren’t on for this account.');
    return userId;
  }
  function runner(secret: string) {
    const expected = process.env[secretVariable];
    if (!expected || secret !== expected) throw new ConvexError('Not the runner.');
  }

  return {
    /** Whether this account can send requests, so the app offers one after a screenshot, or in words. */
    enabled: queryGeneric({ args: scope, handler: async (ctx, { app, key }) => !!(await allowed(ctx, { app, key })) }),

    uploadURL: mutationGeneric({
      args: scope,
      handler: async (ctx, { app, key }) => {
        await sender(ctx, { app, key });
        return await ctx.storage.generateUploadUrl();
      },
    }),

    /** A request: what to change, in words, and the screenshot drawn on when there is one. */
    send: mutationGeneric({
      args: { note: v.string(), storageId: v.optional(v.id('_storage')), context: v.optional(context), from: v.optional(v.string()), ...scope },
      handler: async (ctx, { note, storageId, context = {}, from, app, key }) => {
        const userId = await sender(ctx, { app, key });
        if (!note.trim()) throw new ConvexError('Say what to change.');
        if (note.length > 4000) throw new ConvexError('That’s too long for one request.');
        const who = from?.trim().slice(0, 80) || undefined;
        return (await ctx.db.insert(table, { userId, note: note.trim(), storageId, from: who, context, status: 'open', messages: [] } as any)) as GenericId<Table>;
      },
    }),

    /** Your latest requests, where each stands, what Claude and you said, and the drawn-on screenshot if there is one. */
    mine: queryGeneric({
      args: scope,
      handler: async (ctx, { app, key }) => {
        const userId = await allowed(ctx, { app, key });
        if (!userId) return [];
        const rows = (await ctx.db.query(table).withIndex('by_user', (q: any) => q.eq('userId', userId)).order('desc').take(60)) as Row[];
        const shown = rows.filter((r) => !r.dismissed).slice(0, 20);
        return await Promise.all(shown.map(async (r) => ({
          id: r._id as GenericId<Table>, at: r._creationTime, note: r.note, status: r.status, reply: r.reply ?? null, messages: r.messages ?? [],
          aspect: aspectOf(r.context),
          // Builds from before requests left GitHub link to an issue when there's a url.
          url: null,
          image: await imageOf(ctx, r),
        })));
      },
    }),

    /** Answers Claude's question, or says more about one that failed, and puts the request back in line. */
    answer: mutationGeneric({
      args: { id, text: v.string(), ...scope },
      handler: async (ctx, { id, text, app, key }) => {
        const userId = await sender(ctx, { app, key });
        const request = await get(ctx, id);
        if (!request || request.userId !== userId || request.dismissed) throw new ConvexError('That request is gone.');
        if (!text.trim()) throw new ConvexError('Say what to tell Claude.');
        if (request.status !== 'replied' && request.status !== 'failed') throw new ConvexError('Claude is still on this one.');
        const messages: Message[] = [...(request.messages ?? []), { from: 'you', text: text.trim(), at: Date.now() }];
        await patch(ctx, id, { messages, status: 'open' });
      },
    }),

    /** Takes a request off your list; if Claude hasn't finished it, it stops there. */
    dismiss: mutationGeneric({
      args: { id, ...scope },
      handler: async (ctx, { id, app, key }) => {
        const userId = await sender(ctx, { app, key });
        const request = await get(ctx, id);
        if (!request || request.userId !== userId) return;
        await patch(ctx, id, { dismissed: true, ...(FINISHED.includes(request.status as RequestStatus) ? {} : { status: 'closed' }) });
      },
    }),

    // The runner's side.

    /**
     * The requests waiting for Claude, oldest first, which the runner subscribes to. One left working or building is
     * waiting too: the runner works one at a time, so it's from a run that stopped partway. On a shared backend, the
     * runner asks for one app's.
     */
    queue: queryGeneric({
      args: { secret: v.string(), app: v.optional(v.string()) },
      handler: async (ctx, { secret, app }) => {
        runner(secret);
        const rows = (app
          ? await ctx.db.query(table).withIndex('by_user', (q: any) => q.eq('userId', app)).order('desc').take(50)
          : await ctx.db.query(table).order('desc').take(50)) as Row[];
        return rows.filter((r) => !r.dismissed && WAITING.includes(r.status as RequestStatus)).map((r) => r._id as GenericId<Table>).reverse();
      },
    }),

    /** One request in full, for Claude: the note, where it was sent from, the screenshot if any, and the thread so far. */
    job: queryGeneric({
      args: { secret: v.string(), id, app: v.optional(v.string()) },
      handler: async (ctx, { secret, id }) => {
        runner(secret);
        const r = await get(ctx, id);
        if (!r) return null;
        return {
          note: r.note, from: r.from ?? null, context: r.context, status: r.dismissed ? 'closed' : r.status, messages: r.messages ?? [],
          image: await imageOf(ctx, r),
        };
      },
    }),

    /** Where a request stands, and what Claude said, if anything. */
    report: mutationGeneric({
      args: { secret: v.string(), id, status: v.string(), reply: v.optional(v.string()), app: v.optional(v.string()) },
      handler: async (ctx, { secret, id, status, reply }) => {
        runner(secret);
        const request = await get(ctx, id);
        // Removed from the app while Claude worked: it stays closed.
        if (!request || request.dismissed) return;
        const messages = reply ? [...(request.messages ?? []), { from: 'claude' as const, text: reply, at: Date.now() }] : request.messages;
        await patch(ctx, id, { status, ...(reply ? { reply, messages } : {}) });
      },
    }),
  };
}
