import { defineFeedbackLoop } from '../../src/convex';
export const { enabled, uploadURL, send, mine, answer, dismiss, queue, job, report } = defineFeedbackLoop({
  table: 'changeRequests',
  allowed: async (ctx) => (await ctx.auth.getUserIdentity())?.subject ?? null,
});
