# EduLens — Student Profile API

A small backend that turns short student notes into a living profile.

> "I dropped biology club, built a Discord bot in TypeScript, and now want a remote backend internship."

becomes skills / interests / experiences / goals on the student's profile, with a
change log showing which note added or removed each item. Older history is kept,
duplicates are skipped, and bad input returns a clean error instead of crashing.

**Stack:** Node.js (>= 22.12) + TypeScript (ES modules / ES6 `import`/`export`) +
Express + MongoDB (Mongoose) + Zod.
No frontend, no auth, no paid API key needed.

## Run it

**Quick demo, no MongoDB setup at all** (temporary in-memory MongoDB,
data resets when it stops — just for trying the endpoints; the first run
downloads a MongoDB binary once, like the tests):

```bash
npm install
npm run demo           # http://localhost:5000
```

**Real run, with your own MongoDB (Atlas or local):**

```bash
npm install
cp .env.example .env   # then put your MongoDB Atlas URI in .env
npm start              # http://localhost:5000
```

You need a MongoDB to connect to — a free MongoDB Atlas cluster is enough:
create a cluster, add a database user, allow your IP under **Network Access**,
then copy the connection string into `.env` as `MONGODB_URI` (keep the
`/edulens` database name at the end; it is created automatically).
Running MongoDB locally instead also works:
`MONGODB_URI=mongodb://127.0.0.1:27017/edulens`.
If the server cannot connect, it prints exactly that checklist and exits
instead of starting in a broken state.

## Try the two endpoints

```bash
# 1. Send a note (creates the student on first use)
curl -X POST http://localhost:5000/students/demo-1/updates \
  -H "Content-Type: application/json" \
  -d '{"note":"I joined the biology club and I am learning TypeScript."}'

curl -X POST http://localhost:5000/students/demo-1/updates \
  -H "Content-Type: application/json" \
  -d '{"note":"I dropped biology club, built a Discord bot in TypeScript, and now want a remote backend internship."}'

# 2. Read the current profile + what changed recently
curl http://localhost:5000/students/demo-1/profile
```

On Windows PowerShell, use `curl.exe` instead of `curl` (PowerShell's `curl`
is an alias with different syntax).

### `POST /students/:id/updates`

Body: `{ "note": "..." }` — a non-empty string, max 1000 characters.
Student ids are 1–64 letters, numbers, `-` or `_`.

Returns `201` with what was extracted, what actually changed
(`added` / `removed` / `replaced` / `duplicate_skipped`), and the new profile:

```json
{
  "studentId": "demo-1",
  "updateId": "6950f2c1a1b2c3d4e5f60708",
  "duplicateNote": false,
  "extracted": {
    "skills": ["TypeScript"],
    "interests": [],
    "experiences": ["Discord bot"],
    "goals": ["Remote backend internship"],
    "removals": [{ "type": "interest", "value": "Biology club" }],
    "replaceGoals": true
  },
  "changes": [
    { "action": "removed", "type": "interest", "value": "Biology club" },
    { "action": "duplicate_skipped", "type": "skill", "value": "TypeScript" },
    { "action": "added", "type": "experience", "value": "Discord bot" },
    { "action": "added", "type": "goal", "value": "Remote backend internship" }
  ],
  "profile": {
    "skills": ["TypeScript"],
    "interests": [],
    "experiences": ["Discord bot"],
    "goals": ["Remote backend internship"]
  }
}
```

Sending the **exact same note again** (same student) returns `200` with
`"duplicateNote": true` and `"changes": []`: the stored extraction is reused,
the extractor/AI is not called a second time, and no item is written twice.
This works even if two identical notes arrive at the same moment, thanks to a
unique index on `(studentId, noteHash)`.

### `GET /students/:id/profile`

Returns the current profile plus the 20 most recent changes, each with the
note that caused it (`sourceNote`). Unknown student → `404 STUDENT_NOT_FOUND`.

### Errors

All errors use one shape: `{ "error": { "code": "...", "message": "..." } }`

| Case | Status | Code |
| --- | --- | --- |
| Empty / missing / over-1000-char note | 400 | `INVALID_NOTE` |
| Bad student id | 400 | `INVALID_STUDENT_ID` |
| Body is not valid JSON | 400 | `INVALID_JSON` |
| Body too large (> 16 KB) | 413 | `PAYLOAD_TOO_LARGE` |
| Unknown student on GET | 404 | `STUDENT_NOT_FOUND` |
| Extractor/AI returned unusable output | 502 | `EXTRACTION_FAILED` |

## How it works

```
note ──▶ extractor ──▶ validate shape (Zod) ──▶ MongoDB collections ──▶ profile + change log
              ▲
              └── rule-based by default; Gemini if GEMINI_API_KEY is set
```

**Database (4 small MongoDB collections, via Mongoose):**

- `students` — one document per student.
- `profileitems` — the *current* profile, one document per item
  (`skill | interest | experience | goal`), with a **unique compound index**
  on `(studentId, type, normalizedValue)` so duplicates are impossible even
  if the same note is sent twice at the same time — the database rejects the
  second insert and the API logs it as `duplicate_skipped`. New notes never
  overwrite old items.
- `updates` + `changelogs` — every note received and exactly what it changed,
  so the profile can explain itself ("Biology club was removed by this note").
  `updates` has a unique `(studentId, noteHash)` index, so the same note can
  only be stored (and extracted) once per student.
  The source note is stored on each change-log entry (notes never change), so
  the recent-changes query needs no join.

**Decisions worth knowing:**

- **Duplicates:** matching is case-insensitive (`typescript` = `TypeScript`);
  a repeat is logged as `duplicate_skipped`, not saved twice. On top of that,
  an *identical note* is detected by hash before extraction ever runs, so
  resending the same note is a cheap no-op (`200 duplicateNote: true`).
- **Removals:** "dropped / quit / left X" removes X from the current profile
  but keeps it in the change log. If a note both adds and removes the same
  item, the removal wins.
- **Changed goals:** a new goal is *added* normally, but if the note signals a
  change ("now I want…", "instead…", "changed my mind"), the old goal is
  replaced and logged as `replaced`. The history is still in the log.
- **Untrusted extractor output:** whatever the extractor returns is validated
  against a Zod schema (types, lengths, list sizes) *before* any database
  write. Broken AI JSON → `502`, profile untouched, and a bad extraction
  never reaches MongoDB.

**Extractor:** the default is a small rule-based extractor (skill/interest
dictionaries + patterns for "built…", "want…", "dropped…"), so anyone can run
this for free and tests are deterministic. If `GEMINI_API_KEY` is set, notes
go to Gemini instead and its JSON goes through the exact same validation.
The rule-based version only understands common phrasings — that is the honest
trade-off of the free default, and the extractor is one function to swap.

## Tests

```bash
npm test           # 6 tests: happy path, duplicates + removal, goal change,
                   # invalid input, broken extractor output, repeated note
                   # skipped without re-extraction
npm run typecheck
npm run build
```

Tests run against a real in-memory MongoDB (`mongodb-memory-server`), so they
need no Atlas account or local MongoDB. The first test run downloads a MongoDB
binary once, which can take a minute.

## Project layout

```
src/server.ts     starts the server (optional .env, port)
src/demo.ts       npm run demo: same API on temporary in-memory MongoDB
src/app.ts        the 2 endpoints, input validation, error shape
src/extractor.ts  rule-based + optional Gemini extractor, output validation
src/db.ts         Mongoose schemas, indexes and the profile update logic
tests/api.test.ts endpoint tests
AI_WORKFLOW.md    how AI was used on this assessment
```

## If this grew to 50,000 students

1. **Slow AI calls in the request path** — accept the note, return `202`, and
   extract in a background job (queue + worker), so a 5-second model call
   never blocks the student. Add timeouts, retries with backoff, and an
   idempotency key per note so a retried request can't double-apply.
2. **AI mistakes and cost** — cache/dedupe identical notes, use a small model
   with structured output, keep the schema validation, and store the raw
   extraction so a wrong profile item can be traced to its note and fixed.
   Track cost per note and set a budget/alert before it surprises anyone.
3. **Concurrent updates** — the unique index already stops duplicate items,
   but two notes for the same student at the same moment could still race on
   a goal replacement. Next step: wrap one update in a MongoDB transaction
   (Atlas/replica set) or a per-student lock, and add indexes/sharding by
   `studentId` as the collections grow.
