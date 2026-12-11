# feedback-loop

Ask for a change to your app from inside it, and Claude makes it. Take a screenshot on iPhone, or press ⌘⇧E on the web, draw on it, and say what to change; or send any text your app has, from whatever UI it has, as feedback. The request goes to your Convex backend, a runner on your Mac hands it to Claude Code in a clone of your repository, and the change lands on main. The app lists each request, where it stands, and what Claude said, and you answer Claude's questions from there.

It comes in five parts:

- `feedback-loop/convex`: the requests table and the functions the apps and the runner call.
- `feedback-loop/client` and `FeedbackClient` (Swift): send text from any UI, with no UI of their own.
- `FeedbackLoop` (Swift package): the screenshot editor, with PencilKit, and the list, for an iPhone app.
- `feedback-loop/react`: the same editor and list for a React web app.
- `feedback-loop/runner`: the runner, kept running on your Mac by launchd.

## Server

An app with its own Convex backend keeps its requests there. An app without one, or without accounts, sends to the shared feedback hub instead (`hub/`, with its own README).

```ts
// convex/schema.ts
import { feedbackTable } from 'feedback-loop/convex';
export default defineSchema({ /* ... */ changeRequests: feedbackTable() });

// convex/changeRequests.ts
import { getAuthUserId } from '@convex-dev/auth/server';
import { defineFeedbackLoop } from 'feedback-loop/convex';
export const { enabled, uploadURL, send, mine, answer, dismiss, queue, job, report } = defineFeedbackLoop({
  table: 'changeRequests',
  // Who may send requests: return their user id, or null for everyone else.
  allowed: async (ctx) => { const id = await getAuthUserId(ctx); return id === process.env.CHANGE_REQUEST_USER ? id : null; },
});
```

Set `CHANGE_REQUEST_RUNNER_SECRET` in Convex and in the app's `.env.local` to the same random value: only the runner, which holds it, can report on requests.

## iPhone

Add the package (`https://github.com/jackiehluo/feedback-loop`, this repository) and start it once you're signed in:

```swift
import FeedbackLoop

ChangeRequests.shared.configure(backend: ConvexHTTPBackend(url: convexURL, token: { session?.token }), appName: "Pantry",
  style: FeedbackStyle(accent: .indigo))
ChangeRequests.shared.start()
Task { await ChangeRequests.shared.refresh() }
```

An app with its own Convex client can conform it to `FeedbackBackend` instead. A screenshot opens the editor; the tray in it opens the list.

## Web

```tsx
import { FeedbackLoop } from 'feedback-loop/react';
import 'feedback-loop/style.css';

<FeedbackLoop api={api.changeRequests} listing={open} onListing={setOpen} />
```

Open the list from your own menu with `listing`. Set the `--fl-*` CSS variables to your colors, and pass `Modal` to use your own dialog.

## Any text, from any UI

Your app's own text boxes can send to the same place: a support form, a chat, a rating prompt, a command, a server hook. The client has no UI; you call it with the text and, if you know them, who said it (`from`) and where (`via`). Each one lands as a request like a drawn-on screenshot does, shows in the list, and is considered for Claude to make; without a screenshot, `describeRequest` tells Claude to work out what it's about.

```ts
// Any JavaScript: the web, React Native, a server. Just fetch.
import { feedbackClient } from 'feedback-loop/client';

const loop = feedbackClient({ url: 'https://your-deployment.convex.cloud', key });  // or token: () => session?.token
const id = await loop.send(text, { from: 'Sam', via: 'the support chat', screen: 'Orders' });
const mine = await loop.list();  // where each stands, and what Claude said; loop.answer(id, text) replies
```

```swift
let feedback = FeedbackClient(url: convexURL, key: key)  // or FeedbackClient(backend: yourBackend)
try await feedback.send(text, from: "Sam", via: "the support chat")
```

`enabled()` says whether the key or account can send, so you offer feedback only then. Errors come back in words to show.

## Runner

```ts
// scripts/change-requests.ts
import { describeRequest, replyInstructions } from 'feedback-loop';
import { feedbackRunner } from 'feedback-loop/runner';
import { api } from '../convex/_generated/api';

feedbackRunner({
  name: 'pantry',
  convexUrl: 'https://your-deployment.convex.cloud',
  api: api.changeRequests,
  prompt: (job, dir) => `${describeRequest(job, dir, { app: 'Pantry', person: 'Sam' })}
Make the change, run the tests, and commit to main. Don't push; the runner does.

${replyInstructions(dir, 'Sam')}`,
  // Checks the batch before it's pushed, and ships it anywhere else; returns where to see it.
  land: ({ run }) => { run('bun', ['test']); return 'It’s live once Vercel deploys.'; },
}).main();
```

`bun scripts/change-requests.ts install` adds the app to the one runner on your Mac, which launchd keeps going as `com.feedback-loop.runner`. It clones the repository to `~/Code/.<name>-change-requests` and registers it in `~/Code/.feedback-loop/apps.json`. The runner runs from its own install there, pinned to the version of feedback-loop the app depends on, so a bad push to an app's main can't break it.

The runner watches every registered app's queue and works one batch at a time, so two apps never build at once. For each batch it brings that app's clone up to its main, runs `bun install`, and then runs the app's script there, which makes the changes with the `claude` and `gh` logins on the Mac and lands them. `uninstall` takes the app off. The runner's log is `~/Library/Logs/feedback-loop/runner.log`, and each request's is in `~/Library/Logs/<name>-change-requests`.

Pin feedback-loop by tag, like `github:jackiehluo/feedback-loop#v0.5.0` in package.json and `from: 0.5.0` in SwiftPM. A backend on 0.5.0 or later takes text without a screenshot, and who said it; update it before the apps.
