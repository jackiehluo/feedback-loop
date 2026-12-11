import { describe, expect, test } from 'bun:test';
import { aspectOf } from '../src/convex';
import { describeRequest, FINISHED, WAITING } from '../src/shared';

const who = { app: 'Pantry', person: 'Sam' };

describe('describeRequest', () => {
  test('Claude gets the note, where it was sent from, and the screenshot', () => {
    const prompt = describeRequest({ note: 'Make the button wine', context: { screen: 'Recipes › Soup', version: '0.1.0 (1)', device: 'iPhone', system: 'iOS 26.1' }, messages: [] }, '/tmp/r', who);
    expect(prompt).toStartWith("You're working on Pantry, in this repository. Sam sent a change request");
    expect(prompt).toContain('- Sent from: the iPhone app');
    expect(prompt).toContain('- Screen: Recipes › Soup');
    expect(prompt).toContain('- Device: iPhone, iOS 26.1');
    expect(prompt).toContain('/tmp/r/screenshot.jpg');
    expect(prompt).not.toContain('talked about this one before');
  });

  test('feedback in words alone sends Claude to the app, not a screenshot', () => {
    const prompt = describeRequest({ note: 'The receipt never came', context: { via: 'the feedback form', platform: 'web' }, messages: [], image: null, from: 'Ana' }, '/tmp/r', who);
    expect(prompt).toContain('Ana sent feedback, in their own words:');
    expect(prompt).toContain('- Sent from: the feedback form');
    expect(prompt).toContain("There's no screenshot");
    expect(prompt).not.toContain('screenshot.jpg');
  });

  test('an answered request carries the thread', () => {
    const prompt = describeRequest({
      note: 'Fix this', context: { platform: 'web' },
      messages: [{ from: 'claude', text: 'Which button?', at: 1 }, { from: 'you', text: 'The one at the top.', at: 2 }],
    }, '/tmp/r', who);
    expect(prompt).toContain('- Sent from: the website');
    expect(prompt).toContain('You said:\nWhich button?\n\nSam answered:\nThe one at the top.');
  });
});

test('every status is either waiting or finished, but closed', () => {
  for (const s of WAITING) expect(FINISHED).not.toContain(s);
});

test('a web screenshot keeps the window’s shape', () => {
  expect(aspectOf({ device: '1600×1000 window' })).toBe(1.6);
  expect(aspectOf({ device: 'iPhone' })).toBeNull();
});

test('the launch command is escaped for the plist', async () => {
  const { xml } = await import('../src/runner');
  expect(xml('cd "a" && bun x <y>')).toBe('cd "a" &amp;&amp; bun x &lt;y&gt;');
});

test('the runner reads its secret from a dotenv file', async () => {
  const { envValue } = await import('../src/agent');
  const file = 'A=1\nexport CHANGE_REQUEST_RUNNER_SECRET="abc123"\n# B=2\n';
  expect(envValue(file, 'CHANGE_REQUEST_RUNNER_SECRET')).toBe('abc123');
  expect(envValue(file, 'A')).toBe('1');
  expect(envValue(file, 'B')).toBeUndefined();
});
