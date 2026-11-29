import { defineFeedbackLoop } from '../../src/convex';

// The feedback hub's functions, the same ones an app with its own backend exports, for apps without accounts. Each app
// sends its name and its key with every call; FEEDBACK_KEYS holds the keys, as JSON like {"ombu": "<random hex>"}. The
// runner on the Mac holds CHANGE_REQUEST_RUNNER_SECRET, as it does for every app.

function keys(): Record<string, string> {
  try { return JSON.parse(process.env.FEEDBACK_KEYS ?? '{}'); } catch { return {}; }
}

export const { enabled, uploadURL, send, mine, answer, dismiss, queue, job, report } = defineFeedbackLoop({
  table: 'changeRequests',
  allowed: async (_ctx, { app, key }) => (app && key && keys()[app] === key ? app : null),
});
