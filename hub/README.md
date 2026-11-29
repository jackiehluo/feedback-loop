# Feedback hub

A Convex backend for change requests from apps that don't have one, like a timer app with no accounts. Each app sends its name and a key with every call, and the hub keeps its requests apart from other apps'.

## Set up once

```bash
cd hub && bun install
npx convex deploy            # first time: pick "create a new project", e.g. feedback-hub
npx convex env set --prod CHANGE_REQUEST_RUNNER_SECRET "$(openssl rand -hex 32)"
npx convex env set --prod FEEDBACK_KEYS '{"ombu":"'"$(openssl rand -hex 24)"'"}'
```

Give each app its key, kept out of Git, and give the runner's clone of each app the runner secret in its `.env.local`.

## An app

```swift
ChangeRequests.shared.configure(backend: ConvexHTTPBackend(url: hubURL, scope: ["app": "ombu", "key": key]), appName: "Ombu")
```

Its runner script passes `app: 'ombu'` and the hub's URL to `feedbackRunner`, with `api: anyApi.changeRequests`.
