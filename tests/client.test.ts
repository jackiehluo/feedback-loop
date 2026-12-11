import { expect, test } from 'bun:test';
import { FeedbackError, feedbackClient } from '../src/client';

/** A stand-in Convex HTTP API that keeps what it's sent and answers as Convex does. */
function server(answer: (path: string, args: any) => { status: string; value?: unknown; errorMessage?: string; errorData?: unknown }) {
  const calls: { url: string; auth: string | null; path: string; args: any }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const { path, args, format } = JSON.parse(String(init.body));
    expect(format).toBe('json');
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), path, args });
    return Response.json(answer(path, args));
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

test('any text goes to send with its key, who said it and where, and nothing empty', async () => {
  const s = server(() => ({ status: 'success', value: 'k123' }));
  const loop = feedbackClient({ url: 'https://x.convex.cloud/', key: 'fr_1', fetch: s.fetch });
  expect(await loop.send('The receipt never came', { from: ' Ana ', via: 'the support form', screen: '' })).toBe('k123');
  expect(s.calls[0]).toEqual({
    url: 'https://x.convex.cloud/api/mutation', auth: null, path: 'changeRequests:send',
    args: { note: 'The receipt never came', context: { via: 'the support form' }, from: 'Ana', key: 'fr_1' },
  });
  await expect(loop.send('  ')).rejects.toThrow('Say what to change.');
  expect(s.calls).toHaveLength(1);
});

test('a signed-in account sends its token; the list, answers and removal use the same module', async () => {
  const s = server((path) => ({ status: 'success', value: path.endsWith(':mine') ? [] : path.endsWith(':enabled') ? true : null }));
  const loop = feedbackClient({ url: 'https://x.convex.cloud', token: async () => 'jwt', module: 'asks', fetch: s.fetch });
  expect(await loop.enabled()).toBe(true);
  expect(await loop.list()).toEqual([]);
  await loop.answer('k1', 'The top one');
  await loop.dismiss('k1');
  expect(s.calls.map((c) => [c.url.split('/api/')[1], c.path, c.auth])).toEqual([
    ['query', 'asks:enabled', 'Bearer jwt'], ['query', 'asks:mine', 'Bearer jwt'], ['mutation', 'asks:answer', 'Bearer jwt'], ['mutation', 'asks:dismiss', 'Bearer jwt'],
  ]);
  expect(s.calls[2].args).toEqual({ id: 'k1', text: 'The top one' });
});

test("the server's words come back as the error; an app it doesn't know isn't enabled", async () => {
  const s = server(() => ({ status: 'error', errorMessage: '[Request ID: 1] Server Error', errorData: 'Feedback isn’t on for this app.' }));
  const loop = feedbackClient({ url: 'https://x.convex.cloud', key: 'nope', fetch: s.fetch });
  const error = await loop.send('Hi').catch((e) => e);
  expect(error).toBeInstanceOf(FeedbackError);
  expect(error.message).toBe('Feedback isn’t on for this app.');
  expect(await loop.enabled()).toBe(false);
});
