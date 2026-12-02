# Build plan

| Brief | Implementation | Acceptance |
|---|---|---|
| Pilot onboarding and role boundaries | School roles, class memberships, single-use roster invitations, verified Telegram identity | Start with 8A and 8B. Link the second student and reject reuse, wrong school and wrong-class access. |
| Natural-language assignment and progress | Schema-checked model proposal, deterministic deadline policy, explicit teacher confirmation | Resolve tomorrow evening and next Friday in IST. A vague message returns a form or explicit status controls. |
| Corrections and lifecycle | Versioned assignment, per-student state, append-only activity | Update the due date, ask for help, submit, review and show the final result in both surfaces. |
| Background work | SQLite outbox, policy keyed per recipient and version, scheduler and manual trigger | Blocked and silent students get different reminders, quiet hours are respected, persisted work recovers. |
| Teacher's daily reason to return | Attention queue ordered by practical next action | Explain blocked, overdue, silent and review states in a glance. Can open the underlying student work. |
| Photo bonus | Raster validation, auto-rotation, safe image preview and advisory quality check | A readable photo previews. A dim/low-detail photo is flagged. A duplicated photo is recorded once. |
| Handoff | Tunnel setup, seed, tests, PRD, implementation note and demo | Another person can run the scenario without changing the database. |

Node 24 and SQLite keep the pilot runnable on one machine. Chrono helps interpret date phrases. Sharp handles image decoding and photo preview. The Mini App uses standard HTML, CSS and browser modules. The production app uses an OpenAI-compatible model endpoint and the Telegram Bot API.
