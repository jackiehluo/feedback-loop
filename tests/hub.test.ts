import { expect, test } from 'bun:test';
import { anyApi } from 'convex/server';
import { convexTest } from 'convex-test';
import schema from '../hub/convex/schema';

const api = anyApi.changeRequests;
const modules = { './changeRequests.ts': () => import('../hub/convex/changeRequests'), './_generated/api.ts': async () => ({}) };
process.env.CHANGE_REQUEST_RUNNER_SECRET = 'secret';
process.env.FEEDBACK_KEYS = JSON.stringify({ ombu: 'k-ombu', pantry: 'k-pantry' });

test('each app sends with its own key and sees only its own requests', async () => {
  const t = convexTest(schema, modules);
  const ombu = { app: 'ombu', key: 'k-ombu' };
  expect(await t.query(api.enabled, ombu)).toBe(true);
  expect(await t.query(api.enabled, { app: 'ombu', key: 'wrong' })).toBe(false);
  expect(await t.query(api.enabled, {})).toBe(false);
  await expect(t.mutation(api.uploadURL, { app: 'ombu', key: 'k-pantry' })).rejects.toThrow();

  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['jpg'])));
  const id = await t.mutation(api.send, { ...ombu, note: 'Quieter bell', storageId, context: { screen: 'Timer' } });
  await t.mutation(api.send, { app: 'pantry', key: 'k-pantry', note: 'Other', storageId, context: {} });

  expect((await t.query(api.mine, ombu)).map((r: { note: string }) => r.note)).toEqual(['Quieter bell']);
  expect(await t.query(api.queue, { secret: 'secret', app: 'ombu' })).toEqual([id]);
  expect(await t.query(api.queue, { secret: 'secret', app: 'pantry' })).toHaveLength(1);

  await t.mutation(api.report, { secret: 'secret', app: 'ombu', id, status: 'replied', reply: 'Which bell?' });
  await expect(t.mutation(api.answer, { app: 'pantry', key: 'k-pantry', id, text: 'x' })).rejects.toThrow('That request is gone.');
  await t.mutation(api.answer, { ...ombu, id, text: 'The end bell.' });
  expect(await t.query(api.queue, { secret: 'secret', app: 'ombu' })).toEqual([id]);
});
