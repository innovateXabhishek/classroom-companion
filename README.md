# Classroom Companion

Classroom Companion helps a teacher see who needs a response before the next class. A student can report progress, ask for help or send work in Telegram. The Mini App holds the current deadline, submission, and feedback. A teacher can sort through the attention queue, open the underlying work, and send feedback.

## Run the interview scenario

Requires Node 24.4 or later and npm.

```sh
npm ci
npm test
npm run demo
```

Open [the local Mini App](http://127.0.0.1:3100/) and use **Open Telegram simulator** for the chat surface. Both run the same domain and command handlers as the Telegram application. The local walkthrough uses fictional identities, a fixed clock at 11:00 am IST on 2 December 2026, an in-memory store and deterministic model-response fixtures. Restart the demo to replay it. Start it with `npm run demo -- --showcase` to see an already populated attention queue. The simulator binds to loopback. Keep it off the tunnel.

| Account | School and role | Starting state |
| --- | --- | --- |
| Anjali Rao | Greenfield, teacher in 8A | Linked |
| Aanya Sharma | Greenfield, student in 8A | Linked |
| Kabir Mehta | Greenfield, student in 8A | Unlinked. The demo supplies a single-use invite. |
| Meera Iyer | Greenfield, coordinator | Linked. School aggregates and teaching access. |
| Dev Joshi | Maple Grove, teacher in its own 8A | Linked. Has no access to Greenfield. |

1. As Anjali, open the simulator and send `/assign Do exercise 4.2 q1 to q8 by tomorrow evening. Those who did the extra sheet can skip q8.` Confirm **Publish to 8A**.
2. In the teacher Mini App, open **Assignments → Edit assignment**. Change the date and time to 3 December 2026, 09:00 IST. The simulator shows the correction.
3. Switch to Kabir in chat. Send a message before linking, then use `/link <demo invite>`. The current assignment arrives with the corrected deadline. Leave this student's assignment unanswered.
4. As Aanya send `I finished questions one through four.` and then `I'm stuck on question 5. I don't understand which formula to use.` The teacher's attention queue shows **Needs help** and **No reply**. Open **Class pulse**, then select **Run reminders**. Switch chat accounts to compare both messages.
5. Submit text in chat with `/submit <answer>` or upload a photo in Aanya's Mini App. As Anjali, open **Review work**, send feedback, and mark it complete. Inspect the message in Aanya's simulator and her assignment's feedback history.
6. In Kabir's chat send `/use 1` to try to select Aanya's work. Expect a scoped rejection. Open the Mini App as Meera and confirm her school overview only includes Greenfield.

## Telegram setup and local HTTPS tunnel

Use a dedicated bot and four Telegram users or test accounts for the teacher, two students, and coordinator. Keep test data fictional. Start the bot in each chat so it can deliver messages. Three accounts are seeded directly and the second student links with a roster-bound invite. An optional additional Telegram account can attempt unauthorized access.

1. Create the bot with [@BotFather](https://t.me/BotFather). Copy `.env.example` to `.env`. Enter the bot token in `TELEGRAM_BOT_TOKEN`, write the handle without `@` into `TELEGRAM_BOT_USERNAME`, and configure `MODEL_NAME` and `MODEL_API_KEY`. A local OpenAI-compatible JSON-mode endpoint can be configured with `MODEL_BASE_URL`; set `MODEL_ALLOW_NO_KEY=1` only when the endpoint explicitly accepts local unauthenticated calls.
2. Run `npm start` with polling enabled. Each account can send `/whoami` to the bot and share its numeric ID with the setup lead. Add the teacher, coordinator, and first student IDs to the three `PILOT_*` variables. Run `npm run seed` once to get the second student's invite. The seed uses `DB_PATH`, outside the repository if hosted.
3. With the application on port 3000, start `cloudflared tunnel --url http://127.0.0.1:3000`. Set `APP_URL` to that session's HTTPS origin without a trailing slash. Restart `npm start` and run `npm run telegram` to register the **Classroom** menu button. Keep both processes running for reviewers. App identity is provided when opened through the menu in Telegram. For a stable direct `https://t.me/<bot>/<shortname>` link, register a named Mini App in BotFather using the HTTPS origin and verify that link in Telegram.
4. Link Kabir via the invite printed by the seed script or by sending `/link <code>` to the bot. To keep the minimum scenario intact, hand him the code and link during the interview.
5. Set the live scenario's corrected deadline within 24 hours of the demo to surface silence immediately. Student reminders and other proactive messages queue between 21:00 and 07:00 IST. Use the local simulator for a predictable daytime walkthrough. Leave existing Telegram data intact when changing from polling to webhook. In webhook mode, set a random `TELEGRAM_WEBHOOK_SECRET` and rerun `npm run telegram` after the application is reachable.

The project includes the assignment's local-tunnel route. A live handle, Mini App URL, and credentialed run are environment outputs after setup. [Quick Tunnel documentation](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) · [Telegram Mini Apps](https://core.telegram.org/bots/webapps)

## Architecture

```mermaid
flowchart LR
    T[Telegram private chat] --> H[Bot adapter]
    M[Telegram Mini App] --> A[HTTP API and signed identity check]
    H --> D[Scoped classroom services]
    A --> D
    D --> S[(SQLite state and outbox)]
    A -. interpretation .-> L[Model adapter]
    H -. interpretation .-> L
    S <--> W[Reminder and delivery worker]
    W --> L
    W --> T
```

| Relationship | Rule |
| --- | --- |
| School → classes, people, school roles | A school has many classes and teachers. The coordinator sees only school-level counts and can grant teaching access within that school. |
| Class ↔ people | Membership carries a role. Multiple teachers can share a class and a teacher may belong to several classes. A coordinator who also has a teacher role still needs the class membership for individual work. |
| Class → assignment → student work | The assignment records teacher author, class, current deadline, instructions, version, and cancellation. Publish fans out work to one student, selected students, or a snapshot of the class roster. |
| Work → submissions, feedback, activity and reminders | Each record retains its work or assignment reference. A student only reads their own work, including previews and feedback. Teachers read and manage work only in classes they teach. |
| Roster seat → Telegram identity | A single-use, 72-hour invite is tied to the role and class. The school-provided name remains the display name. The bot uses the private chat identity, while the API validates the Mini App HMAC and timestamp. One Telegram identity links one roster person in the pilot. |

### State and messages

A language draft is ephemeral until confirmed. Published work starts **assigned**. A student can acknowledge, report **in progress**, or mark **blocked**. Submission sets **submitted**. The teacher then chooses **completed** or **needs revision**. Revision opens the assignment for a new submission. An acknowledgement records receipt or interaction and does not erase a blocker. Overdue is computed from the current deadline; cancellation overrides the per-student status and stops writes. Feedback stays attached to the submission the teacher reviewed.

The worker runs immediately on service startup and then every minute. A teacher can also run it for an authorized class. Blockers get a prompt for a specific obstacle, unanswered work gets an acknowledgement reminder after 24 hours or within 24 hours of the deadline, active work gets a due-soon nudge in the last 12 hours, and late work gets an overdue nudge. Revision can get a follow-up after four hours. Reminders stop for unlinked, submitted, completed or cancelled work. Each reason sends at most once per assignment version, with an 18-hour pause after delivery. The worker rechecks the version, membership, current reason, and quiet hours before sending. A student who links after a deadline change receives the latest version.

### Language model boundary

The server requests JSON for assignment extraction, progress interpretation, class pulse and reminder copy. It checks size, status, confidence, and literal deadline phrases. The teacher confirms the exact title, instructions, audience, and deterministic IST timestamp. Date-only defaults to 18:00, morning to 09:00, and “next Friday” to the Friday of the next calendar week. Low-confidence assignment text returns a manual form. Low-confidence student updates return explicit choices and make no state change. Teacher summaries include deterministic counts and recent event kinds. The model sees counts for summary and a reason for reminder wording. It has no tools, writes, routing authority, or access to photos. Student text can contain personal information. A real-school pilot needs approved model handling and a retention decision.

`npm run eval` exercises the configured model against ten tests for deadline interpretation, omissions, negation, ambiguity, prompt injection boundaries, summary and reminder copy. Score field correctness and abstention separately against a labelled classroom corpus. Expand with Hinglish, conflicting dates and question exceptions before rollout. Treat fixture tests as contract tests and version the live provider and prompts before pilot comparison.

### Runbook

| Situation | Action |
| --- | --- |
| Model timeout, malformed output or low confidence | Inspect `model_failure` or `model_uncertain`. Manual forms and reminder templates remain available. |
| Telegram API error | Inspect `telegram_delivery_failure`. Pending rows persist and retry with backoff. Telegram's rate-limit retry time takes precedence. |
| No notifications in the evening | Confirm the student's link and IST quiet hours. Outbox rows stay pending until 07:00. |
| Duplicate webhook delivery, clicks, or submissions | Update IDs, request keys, publish confirmations and submission fingerprints guard writes. The outbox is at-least-once. A process dying after Telegram accepts a send but before SQLite records it can resend once. |
| Missing or invalid photo | Accepted payloads are images or PDFs of up to 5 MB. A photo is decoded, orientation-corrected, and previewed. Small, dim and low-detail images are flagged without blocking submission. PDF download is attachment-only. |
| Restart or rollback | Use one worker process and a durable SQLite directory. Stop the process, back up the database with SQLite backup or copy the stopped directory including WAL files, then revert to the known-good git commit and restart. Check `/healthz` and trigger class reminders once. |
| Observable logs | The process emits structured event names including `assignment_created`, `reminder_sent`, `submission_received`, `feedback_sent` and `model_failure`. Logs omit message bodies, invite codes, tokens and Telegram IDs. |

Tests cover the full interview path, cross-school and class boundaries, invite reuse and expiry, version conflicts, quiet hours and restart, model failure and uncertainty, preview authorization, and duplicates. For browser smoke, install Chromium with `npx playwright install chromium` or use `CHROMIUM_PATH=/path/to/chromium`, then run `npm run smoke`.

## Scope and ownership

The daily bet is the **attention queue**. It gives a teacher a short list of next actions between lessons. Measure the time to find the first student needing help and the share of blockers answered within one school day. The pilot avoids shared Telegram identities, student transfers, voice notes, admin imports, and multischool scaling. For a family phone, a wrong roster match goes through the coordinator. At larger scale, move to a tenant-scoped database and separate delivery workers, enforce retention and access audits, and add reviewed migration and retry policies.

This project starts from plain Node and browser modules with no third-party starter. Chrono Node handles date parsing, Sharp handles image decoding and local image checks, and Playwright drives browser smoke. The PRD is [here](docs/one-page-prd.md) and the short implementation note is [here](docs/implementation-note.md).
