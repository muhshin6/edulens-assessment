## 1. How I used AI on this assessment?
I used OpenCode as a pair programmer for this project. The brief said AI use is
allowed, so I did not try to hide it. My main reason was speed on the boring
parts — setting up the Express server, the Mongoose models, the test setup —
so I could spend more time thinking about the actual rules: what happens when
a student repeats a note, drops an interest, or changes their goal. Those
rules are the real problem in this assessment, not the boilerplate.
Some decisions were mine and I checked them before accepting any code. First,
I kept it to exactly the two endpoints from the brief. No login, no frontend,
no extra CRUD. It is tempting to add more to look impressive, but the brief
clearly said small and solid is better. Second, the database. The first
version was built with SQLite, but I asked to change it to MongoDB because
that is what I use in my other projects and I can explain it better. Same with
TypeScript(ES6) instead of require(). Third, the
extractor. I did not want the project to depend on a paid API key, so the
default extractor is rule-based and works offline. Gemini is optional — if a
key is present it is used, but its output goes through the same validation.

## 2. How I used AI to think through the problem?
The most useful part was not the code generation, it was listing the tricky
cases before writing code. For example: a student sends the same note twice —
should the profile get duplicate skills? No. So profileitems has a unique
compound index on (studentId, type, normalizedValue), which means MongoDB
itself rejects duplicates, not just my application code. When I tested this
by sending the same note twice, the second time everything came back as
duplicate_skipped, which is what I wanted. Later I tightened it: testing with
a real API key showed that an AI gives slightly different wording on every
run, so the same note could add "Discord bot" once and "Discord bot
development" the next time. So an identical note is now recognized by a hash
before extraction runs at all — it is not sent to the AI a second time and
comes back as duplicateNote with an empty change list.
Another case: "I dropped biology club." The interest should leave the current
profile, but the history should not disappear. So removals delete from the
profile and stay in the change log with the note that caused them. Goals were
similar. If a student says "I want a frontend internship" and later "now I
want a backend internship instead", the old goal should be replaced. But if
they just mention another goal without saying it changed, both can stay. The
word "now" or "instead" is the signal.
I also thought about what happens when the AI extractor itself fails, because
that actually happened to me during testing. I was using a Gemini model that
returned 503 (server busy), and then I tried an older model name that
returned 404 because it had been deprecated. Both times the API returned
EXTRACTION_FAILED and the profile was not changed. That is because the
extractor output is validated with Zod before anything is written to
MongoDB. Honestly, seeing that error message say "profile was not changed"
was the moment I understood why the validation step matters.
A few mistakes I made myself while testing: I sent my first request to port
3000 when the server was running on port 5000. I set up the Atlas cluster, database user, and IP allowlist
myself and tested both endpoints live from PowerShell with my own notes, for
example a student joining a robotics club, then dropping it and changing
their goal from frontend to backend internship. The change log showed
removed for the club and replaced for the goal, so the rules worked.

## 3. How I would go forward at 50,000 students?
The first thing that would break is the AI call inside the request. At 50,000
students, extraction should move to a background job: accept the note, return
202, and process it with a queue and workers. I would add an idempotency
key so a retried job does not apply the same note twice, plus timeouts and a
limit on retries.
For AI cost and mistakes, I would keep the schema validation, store the raw
extraction next to each note so wrong items can be traced back and corrected,
and cache results for identical notes. I would also use the smallest model
that is accurate enough and track the cost per note, because at that scale a
small cost per note becomes a real bill.
On the database side, the unique index already stops duplicate profile
items, but two updates for the same student arriving at the same time could
still race, especially on goal replacement. I would wrap one update in a
MongoDB transaction or use a per-student lock, and make sure everything is
indexed by studentId so profile reads stay fast. If it grew further,
sharding by studentId would be the next step, since almost every query is
about one student.