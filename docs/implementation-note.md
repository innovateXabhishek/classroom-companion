# Classroom Companion

**Implementation note · Greenfield pilot**

**Assumptions.** Greenfield operates on IST and sends proactive student messages between 07:00 and 21:00. A roster seat belongs to one school, and the pilot links one Telegram account to one person. Roster names come from the school. A student on a family phone uses a private chat and should protect access to that Telegram account. The coordinator resolves mismatches. The seeded walkthrough uses fictional people.

**Domain and access.** SQLite stores schools, people, roles, classes, memberships, assignments and per-student work. Submission, feedback, reminder and activity records follow that work. A teacher can teach multiple classes or share a class with another teacher. The API verifies signed Telegram identity and rejects stale signatures, then checks class membership or student ownership for every protected operation. The coordinator oversees only their school's aggregates and teaching access. Single-use invites expire after 72 hours and are tied to a roster seat and class.

**State.** Teacher confirmation publishes the draft to the selected audience. Student work can be assigned, acknowledged, in progress, blocked, submitted, awaiting revision or completed. Deadline corrections increment a version and supersede pending notifications. Overdue is computed from the current deadline. Cancellation closes new work while retaining history.

**Reminders.** A persisted worker queues different messages for blockers, unanswered work, near deadlines, overdue work or revisions. It rechecks state and quiet hours before sending, caps reminders by reason and version and enforces an 18-hour pause. It discovers jobs again on startup. Teachers can run the same policy on demand for their class.

**Failures.** Structured model output is validated. Vague assignments fall back to a teacher form, and uncertain student messages require explicit status selection. Rule-based reminder wording remains available during a model outage. Telegram updates and Mini App writes carry idempotency keys. Photo duplicates use a content hash. Lost connections retry with backoff. A crash after Telegram accepts a message can duplicate delivery. Photo hints use brightness and edge detail and never grade or block a submission.

**Next.** Use a consented classroom corpus to evaluate deadline extraction, abstention and mixed-language updates. Add an audited student transfer process and a plan for families sharing an account. As throughput increases, move delivery to a separate worker pool and enforce student data retention. The recorded demo uses a local transport and model fixture. Live Telegram and model provider require configuration.
