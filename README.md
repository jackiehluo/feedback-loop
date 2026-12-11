# feedback-loop

Ask for a change to your app from inside it, and Claude makes it. Take a screenshot on iPhone, or press ⌘⇧E on the web, draw on it, and say what to change; or just say it in words, from the list or from your app's own feedback form. The request goes to your Convex backend, a runner on your Mac hands it to Claude Code in a clone of your repository, and the change lands on main. The app lists each request, where it stands, and what Claude said, and you answer Claude's questions from there.

It comes in four parts, one per place it runs:

- `feedback-loop/convex`: the requests table and the functions the apps and the runner call.
- `FeedbackLoop` (Swift package): the screenshot editor, with PencilKit, and the list, with a field for asking in words, for an iPhone app.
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

An app with its own Convex client can conform it to `FeedbackBackend` instead. A screenshot opens the editor; the tray in it opens the list, where a field at the bottom asks in words. Your own feedback form or button can send words alone, naming where they were said:

```swift
try await ChangeRequests.shared.send(note: text, via: "the feedback form")
```

## Web

```tsx
import { FeedbackLoop } from 'feedback-loop/react';
import 'feedback-loop/style.css';

<FeedbackLoop api={api.changeRequests} listing={open} onListing={setOpen} />
```

Open the list from your own menu with `listing`; a field at its top asks in words, about the page under it. Set the `--fl-*` CSS variables to your colors, and pass `Modal` to use your own dialog.

Your own feedback form can send words alone, with the page it was sent from:

```tsx
const send = useSendFeedback(api.changeRequests);
await send(text, { via: 'the feedback form' });
```

A request without a screenshot reaches Claude as feedback in the person's own words; `describeRequest` tells it there's no screenshot to look at.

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

Pin feedback-loop by tag, like `github:jackiehluo/feedback-loop#v0.4.0` in package.json and `from: 0.4.0` in SwiftPM. A backend on 0.4.0 or later takes requests in words alone; update it before the apps.
