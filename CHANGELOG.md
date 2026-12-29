# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [1.1.0] - 2026-12-29

Workflows written for 1.0.0 keep working without changes.

### Added

- Approvals: `question` sends a push with Approve and Deny buttons and holds the job until it is answered.
  Own answers with `options` and `continue_on`, text replies with `allow_text`, a fallback with
  `default_answer`, and `timeout` from 30 seconds to 24 hours.
- Alert levels with `level`, from `silent` to `critical`.
- Up to three buttons with `actions`: open a URL, call a webhook, copy text.
- Scheduled delivery with `send_at` or `delay`.
- Images from the workspace or by URL with `image`.
- `fail_on_error: false` turns a failed notification into a warning.
- Outputs `message_id`, `scheduled`, `deliver_at`, `status`, `answer` and `answer_text`.
- The `v1` tag, which follows the latest 1.x release.

### Changed

- The action runs on Node.js 24. Self-hosted runners need version 2.327.1 or newer.
- The message text is no longer printed to the job log.
- Short rate limits (a minute or less) are retried.

### Security

- Redirects are no longer followed, so the API key cannot reach another host.
- Texts printed to the job log can no longer carry workflow commands.

## [1.0.0]

- First release: push notifications with a title and a message to all devices or one.
