import { expect, test } from 'bun:test';
import { anyApi } from 'convex/server';
import { convexTest } from 'convex-test';
import schema from './convex/schema';

const api = anyApi.changeRequests;
const modules = { './changeRequests.ts': () => import('./convex/changeRequests'), './_generated/api.ts': async () => ({}) };
process.env.CHANGE_REQUEST_RUNNER_SECRET = 'secret';

test('a request goes from sent to answered to done', async () => {
  const t = convexTest(schema, modules);
  const user = await t.run((ctx) => ctx.db.insert('users', {}));
  const me = t.withIdentity({ subject: user });
  expect(await t.query(api.enabled, {})).toBe(false);
  expect(await me.query(api.enabled, {})).toBe(true);
  await expect(t.mutation(api.uploadURL, {})).rejects.toThrow();

  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['jpg'])));
  const id = await me.mutation(api.send, { note: '  Make it wine ', storageId, context: { screen: 'Recipes', device: '1600×1000 window', platform: 'web' } });
  await expect(me.mutation(api.send, { note: ' ', storageId, context: {} })).rejects.toThrow('Say what to change.');

  await expect(t.query(api.queue, { secret: 'wrong' })).rejects.toThrow('Not the runner.');
  expect(await t.query(api.queue, { secret: 'secret' })).toEqual([id]);
  const job = await t.query(api.job, { secret: 'secret', id });
  expect(job).toMatchObject({ note: 'Make it wine', status: 'open', messages: [] });

  await expect(me.mutation(api.answer, { id, text: 'hi' })).rejects.toThrow('Claude is still on this one.');
  await t.mutation(api.report, { secret: 'secret', id, status: 'replied', reply: 'Which button?' });
  expect(await t.query(api.queue, { secret: 'secret' })).toEqual([]);
  await me.mutation(api.answer, { id, text: 'The top one.' });
  await t.mutation(api.report, { secret: 'secret', id, status: 'done', reply: 'Done.' });

  const [row] = await me.query(api.mine, {});
  expect(row).toMatchObject({ id, note: 'Make it wine', status: 'done', reply: 'Done.', aspect: 1.6, url: null });
  expect(row.messages.map((m: { from: string }) => m.from)).toEqual(['claude', 'you', 'claude']);
  expect(typeof row.image).toBe('string');
});

test('cancelling one Claude is on closes it, and the runner leaves it be', async () => {
  const t = convexTest(schema, modules);
  const user = await t.run((ctx) => ctx.db.insert('users', {}));
  const me = t.withIdentity({ subject: user });
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['jpg'])));
  const id = await me.mutation(api.send, { note: 'x', storageId, context: {} });
  await t.mutation(api.report, { secret: 'secret', id, status: 'working' });
  await me.mutation(api.dismiss, { id });
  expect((await t.query(api.job, { secret: 'secret', id }))?.status).toBe('closed');
  await t.mutation(api.report, { secret: 'secret', id, status: 'done', reply: 'late' });
  expect(await me.query(api.mine, {})).toEqual([]);
  expect(await t.query(api.queue, { secret: 'secret' })).toEqual([]);
});

test('a request in words alone has no screenshot, and says where it was said', async () => {
  const t = convexTest(schema, modules);
  const user = await t.run((ctx) => ctx.db.insert('users', {}));
  const me = t.withIdentity({ subject: user });
  const id = await me.mutation(api.send, { note: 'The receipt email never came' });
  const other = await me.mutation(api.send, { note: 'Dark mode, please', from: 'Ana', context: { via: 'the feedback form', platform: 'web' } });
  expect(await t.query(api.job, { secret: 'secret', id })).toMatchObject({ note: 'The receipt email never came', image: null, from: null });
  expect(await t.query(api.job, { secret: 'secret', id: other })).toMatchObject({ from: 'Ana' });
  expect((await t.query(api.job, { secret: 'secret', id: other }))?.context).toEqual({ via: 'the feedback form', platform: 'web' });
  const rows = await me.query(api.mine, {});
  expect(rows.map((r: { image: string | null }) => r.image)).toEqual([null, null]);
});
