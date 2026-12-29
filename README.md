<div align="center">

# Pocket Alert GitHub Action

**Push notifications to your phone from GitHub Actions.**

Find out when a build breaks, and approve a deploy from the lock screen while the job waits.

[![Release](https://img.shields.io/github/v/release/PocketAlert/notification-action?color=f97316)](https://github.com/PocketAlert/notification-action/releases/latest)
[![CI](https://github.com/PocketAlert/notification-action/actions/workflows/ci.yml/badge.svg)](https://github.com/PocketAlert/notification-action/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Website](https://pocketalert.app) · [Documentation](https://info.pocketalert.app/) · [Releases](https://github.com/PocketAlert/notification-action/releases)

<img src="https://raw.githubusercontent.com/PocketAlert/notification-action/main/assets/hero.png" alt="A workflow step that asks for a deploy approval, and the push notification with Approve and Deny buttons" width="900">

</div>

## Features

- **Send in one step.** A title and a message are enough; every device on your account gets the push.
- **Ask and wait.** Set `question`, and the job stops until someone taps Approve or Deny on the phone.
- **Action buttons.** Open the failed run, call a webhook or copy the commit right from the notification.
- **Alert levels.** Levels run from `silent` to `critical`, and critical alerts get through Do Not Disturb.
- **Scheduled delivery.** Send at a set time or after a delay.
- **Images.** Attach a chart or a screenshot from the workspace, or a picture by URL.
- **No dependencies.** Plain JavaScript that runs on Linux, macOS and Windows runners.

## Quick start

1. Install the Pocket Alert app ([iOS](https://apps.apple.com/us/app/pocket-alert/id6446805143), [Android](https://play.google.com/store/apps/details?id=com.pocketalert.app)) and sign in.
2. Create an API key at [pocketalert.app/account/apikeys](https://pocketalert.app/account/apikeys).
3. In your repository open **Settings → Secrets and variables → Actions** and save the key as `POCKET_ALERT_TOKEN`.
4. Add a step:

```yaml
- uses: PocketAlert/notification-action@v1
  with:
    token: ${{ secrets.POCKET_ALERT_TOKEN }}
    title: Build finished
    message: ${{ github.repository }} is ready
```

## Get told when a job fails

Put this step last in the job. The button opens the failed run.

```yaml
- if: failure()
  uses: PocketAlert/notification-action@v1
  with:
    token: ${{ secrets.POCKET_ALERT_TOKEN }}
    title: ${{ github.workflow }} failed
    message: ${{ github.repository }}, ${{ github.ref_name }} by ${{ github.actor }}
    level: high
    actions: |
      view:Open run:${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
      copy:Copy commit:${{ github.sha }}
```

## Approve a deploy from your phone

With `question` the action sends a push with Approve and Deny buttons and waits for the answer. Approve lets the job go on. Deny, or no answer within `timeout`, fails the step, so nothing after it runs.

```yaml
jobs:
  approve:
    runs-on: ubuntu-latest
    steps:
      - uses: PocketAlert/notification-action@v1
        with:
          token: ${{ secrets.POCKET_ALERT_TOKEN }}
          question: Deploy ${{ github.ref_name }} to production?
          details: ${{ github.event.head_commit.message }}
          timeout: 30m

  deploy:
    needs: approve
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - run: ./deploy.sh
```

The runner stays busy while it waits, and GitHub counts those minutes. Cancelling the workflow withdraws the question from the phone.

### Your own answers

Give up to three `options`. The first one lets the job continue and the others stop it; `continue_on` changes that. The choice is in the `answer` output:

```yaml
- id: rollout
  uses: PocketAlert/notification-action@v1
  with:
    token: ${{ secrets.POCKET_ALERT_TOKEN }}
    question: How should we roll out v1.4.2?
    options: canary, full, stop
    continue_on: canary, full

- run: ./deploy.sh --mode "$MODE"
  env:
    MODE: ${{ steps.rollout.outputs.answer }}
```

Your own options can be tapped only on an unlocked phone, except the one in `default_answer`. For full control pass a JSON array: `[{"id": "full", "label": "Full rollout", "auth": true, "destructive": true}]`.

### If nobody answers

`default_answer` names the option that applies when the time runs out. It is treated like a tap on that button, so `default_answer: approve` lets the job continue without anyone looking. Without it, silence stops the job.

### Text replies

`allow_text: true` adds a reply field. The text is in the `answer_text` output:

```yaml
- id: notes
  uses: PocketAlert/notification-action@v1
  with:
    token: ${{ secrets.POCKET_ALERT_TOKEN }}
    question: What goes into the release notes?
    allow_text: true

- run: echo "$NOTES" >> notes.md
  env:
    NOTES: ${{ steps.notes.outputs.answer_text }}
```

Pass replies to scripts through `env`, as above. Text placed directly into `run` would be executed by the shell.

The reply field takes the place of one option. When you use it together with `options`, set `continue_on: any` to let a text reply continue the job.

## More for notifications

### Levels

| `level`    | Behavior                                                      |
| ---------- | ------------------------------------------------------------- |
| `silent`   | Delivered to the tray only, no sound or vibration             |
| `low`      | Quiet, does not interrupt                                     |
| `default`  | Standard banner and sound                                     |
| `high`     | Time-sensitive, gets through Focus and the scheduled summary  |
| `critical` | Wakes the device through the silent switch and Do Not Disturb |

Without `level`, the application's default level applies. Critical needs a paid plan; on the free plan it is delivered as high and the step shows a warning.

### Buttons

Up to three, one `type:label:value` per line:

| Type   | Value                                                                  | On tap                        |
| ------ | ---------------------------------------------------------------------- | ----------------------------- |
| `view` | A URL                                                                  | Opens it                      |
| `http` | A URL (sent as POST), `METHOD URL`, or a JSON object with the request  | Calls it in the background    |
| `copy` | Any text                                                               | Copies it                     |

```yaml
actions: |
  view:Open site:https://example.com
  http:Roll back:POST https://deploy.example.com/rollback
  copy:Copy version:1.4.2
```

A JSON array of `{"type", "label", "value"}` objects works too.

### Schedule

```yaml
delay: 30m # or 2h, 1d, 1h30m, or seconds
```

```yaml
send_at: "2027-03-01T08:55:00Z" # or Unix seconds, or "2027-03-01 08:55" in your account timezone
```

Use one of the two, up to 30 days ahead.

### Images

A path in the workspace or a URL, up to 10 MB. Images need a paid plan; on the free plan the message is refused.

```yaml
image: reports/coverage.png
```

### Keep the job green

A notification that cannot be sent fails the step. Set `fail_on_error: false` to get a warning instead. Questions ignore this setting: an approval that could not be asked for never counts as given.

## Inputs

| Input            | Description                                                                 | Default               |
| ---------------- | --------------------------------------------------------------------------- | --------------------- |
| `token`          | API key. **Required**                                                       |                       |
| `title`          | Notification title. **Required** unless `question` is set                   |                       |
| `message`        | Notification text. **Required** unless `question` is set                    |                       |
| `application_id` | [Application](https://pocketalert.app/applications) to send from            |                       |
| `device_id`      | [Device](https://pocketalert.app/devices) to send to                        | every device          |
| `level`          | `silent`, `low`, `default`, `high` or `critical`                            | application's default |
| `actions`        | Up to 3 buttons, one `type:label:value` per line, or a JSON array           |                       |
| `image`          | Image URL or a path in the workspace                                        |                       |
| `send_at`        | Deliver at this time                                                        |                       |
| `delay`          | Deliver after this long                                                     |                       |
| `fail_on_error`  | `false` turns a failed notification into a warning                          | `true`                |

With `question`:

| Input              | Description                                                                      | Default          |
| ------------------ | -------------------------------------------------------------------------------- | ---------------- |
| `question`         | Ask this and wait for the answer                                                 |                  |
| `details`          | Text under the question                                                          |                  |
| `options`          | Up to 3 answers, one per line or comma-separated, or a JSON array                | Approve and Deny |
| `continue_on`      | Answers that let the job continue, or `any`                                      | first option     |
| `default_answer`   | Option that applies if nobody answers in time                                    |                  |
| `timeout`          | How long to wait, from `30s` to `24h`                                            | `10m`            |
| `allow_text`       | `true` adds a text reply field                                                   | `false`          |
| `text_placeholder` | Hint in the reply field                                                          |                  |

`title`, `level`, `application_id` and `device_id` work with questions as well. `message`, `actions`, `image`, `send_at` and `delay` do not. The built-in answers are called `approve` and `deny` in `continue_on`, `default_answer` and the `answer` output.

## Outputs

| Output        | Description                                                              |
| ------------- | ------------------------------------------------------------------------ |
| `success`     | `true` if the notification was sent, or the answer lets the job continue |
| `message_id`  | ID of the message                                                        |
| `scheduled`   | `true` if the message will be delivered later                            |
| `deliver_at`  | Delivery time of a scheduled message, RFC 3339 in UTC                    |
| `status`      | Question status: `answered`, `expired` or `cancelled`                    |
| `answer`      | ID of the chosen option                                                  |
| `answer_text` | Text reply                                                               |
| `response`    | API response as a JSON-encoded string: `fromJSON(fromJSON(...))` reads it |

## Troubleshooting

- **Token is required.** The secret is missing or has another name. GitHub does not pass secrets to workflows started from a fork or by Dependabot.
- **HTTP 401.** The API key is wrong or was deleted. Create a new one and update the secret.
- **HTTP 429.** The daily message limit of your plan is used up. The action retries only when the wait is a minute or less.
- **The step succeeds but no push arrives.** Check that the app is signed in to the same account and that `device_id`, if set, is the right phone.
- **Self-hosted runner cannot start the action.** It runs on Node.js 24, which needs runner 2.327.1 or newer.

## Other SDKs and tools

[CLI](https://github.com/PocketAlert/cli) · [Node.js](https://github.com/PocketAlert/pocketalert-node) · [Python](https://github.com/PocketAlert/pocketalert-python) · [Go](https://github.com/PocketAlert/pocketalert-go) · [PHP](https://github.com/PocketAlert/pocketalert-php) · [Ruby](https://github.com/PocketAlert/pocketalert-ruby) · [Rust](https://github.com/PocketAlert/pocketalert-rust) · [.NET](https://github.com/PocketAlert/pocketalert-dotnet)

<details>
<summary><b>Development</b></summary>

The action has no dependencies and no build step. Tests run it against a local mock of the API:

```bash
npm test
```

`POCKETALERT_BASE_URL` points the action at another server.

**Release.** Update `version` in `package.json` and [CHANGELOG.md](CHANGELOG.md), merge to `main`, then push a matching tag:

```bash
git tag v1.1.0 && git push origin v1.1.0
```

The release workflow checks that the tag matches the version, runs the tests, creates the GitHub release and moves the `v1` tag to it.

</details>

## License

[MIT](LICENSE)
