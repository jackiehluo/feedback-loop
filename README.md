# feedback-loop

Ask for a change to your app from inside it, and Claude makes it. Take a screenshot on iPhone, or press ⌘⇧E on the web, draw on it, and say what to change. The request goes to your Convex backend, a runner on your Mac hands it to Claude Code in a clone of your repository, and the change lands on main. The app lists each request, where it stands, and what Claude said, and you answer Claude's questions from there.

It comes in four parts, one per place it runs:

- `feedback-loop/convex`: the requests table and the functions the apps and the runner call.
- `FeedbackLoop` (Swift package): the screenshot editor, with PencilKit, and the list, for an iPhone app.
- `feedback-loop/react`: the same editor and list for a React web app.
- `feedback-loop/runner`: the runner, kept running on your Mac by launchd.

## Server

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

`bun scripts/change-requests.ts install` clones the repository to `~/Code/.<name>-change-requests` and keeps the runner going with launchd, using the `claude` and `gh` logins on the Mac; `uninstall` stops it. Logs are in `~/Library/Logs/<name>-change-requests`.
