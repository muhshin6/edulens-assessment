import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { Store } from "../src/db.js";
import { ruleBasedExtractor } from "../src/extractor.js";


let mongo: MongoMemoryServer;
let store: Store;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  store = new Store();
  await store.connect(mongo.getUri("edulens-test"));
});

afterAll(async () => {
  await store.close();
  await mongo.stop();
});

function testApp(options: Omit<Parameters<typeof createApp>[0], "store"> = {}) {
  return createApp({ store, ...options });
}

describe("student profile API", () => {
  it("turns a note into a profile and keeps a change log", async () => {
    const app = testApp();

    const created = await request(app)
      .post("/students/rahim-1/updates")
      .send({
        note: "I joined the biology club and I am learning TypeScript. I built a Discord bot in TypeScript and now want a remote backend internship.",
      })
      .expect(201);

    expect(created.body.profile.skills).toContain("TypeScript");
    expect(created.body.profile.interests).toContain("Biology club");
    expect(created.body.profile.experiences).toContain("Discord bot");
    expect(created.body.profile.goals).toContain("Remote backend internship");

    const profile = await request(app).get("/students/rahim-1/profile").expect(200);
    expect(profile.body.profile).toEqual(created.body.profile);
    expect(profile.body.recentChanges.length).toBeGreaterThan(0);
    expect(profile.body.recentChanges[0].sourceNote).toContain("Discord bot");
  });

  it("does not duplicate items, and a dropped interest is removed but logged", async () => {
    const app = testApp();
    const note = "I joined the biology club and built a Discord bot in TypeScript.";

    await request(app).post("/students/s1/updates").send({ note }).expect(201);

    // The exact same note again: recognized as a duplicate, nothing re-applied.
    const again = await request(app).post("/students/s1/updates").send({ note }).expect(200);
    expect(again.body.duplicateNote).toBe(true);
    expect(again.body.changes).toEqual([]);
    expect(again.body.profile.skills).toEqual(["TypeScript"]);

    // A *different* note repeating a skill: skipped at the value level.
    const repeat = await request(app)
      .post("/students/s1/updates")
      .send({ note: "I also use TypeScript every day." })
      .expect(201);
    expect(repeat.body.profile.skills).toEqual(["TypeScript"]);
    expect(repeat.body.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "duplicate_skipped", value: "TypeScript" }),
      ]),
    );

    const dropped = await request(app)
      .post("/students/s1/updates")
      .send({ note: "I dropped biology club." })
      .expect(201);
    expect(dropped.body.profile.interests).not.toContain("Biology club");
    // Older history is not erased: the skill and project are still there.
    expect(dropped.body.profile.skills).toContain("TypeScript");
    expect(dropped.body.profile.experiences).toContain("Discord bot");
  });

  it("never runs the extractor twice for an identical note", async () => {
    let calls = 0;
    const app = testApp({
      extractor: async (note) => {
        calls++;
        return ruleBasedExtractor(note);
      },
    });
    const note = "I am learning TypeScript.";

    await request(app).post("/students/s5/updates").send({ note }).expect(201);
    const again = await request(app).post("/students/s5/updates").send({ note }).expect(200);

    expect(calls).toBe(1);
    expect(again.body.duplicateNote).toBe(true);
    expect(again.body.profile.skills).toEqual(["TypeScript"]);
  });

  it("replaces the goal when the student says it changed", async () => {
    const app = testApp();
    await request(app)
      .post("/students/s2/updates")
      .send({ note: "I want a frontend internship." })
      .expect(201);

    const changed = await request(app)
      .post("/students/s2/updates")
      .send({ note: "I changed my mind and now want a remote backend internship." })
      .expect(201);

    expect(changed.body.profile.goals).toEqual(["Remote backend internship"]);
    expect(changed.body.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "replaced", value: "Frontend internship" }),
      ]),
    );
  });

  it("rejects empty, missing and over-long notes without crashing", async () => {
    const app = testApp();

    await request(app).post("/students/s3/updates").send({ note: "   " }).expect(400);
    await request(app).post("/students/s3/updates").send({}).expect(400);
    await request(app)
      .post("/students/s3/updates")
      .send({ note: "x".repeat(1001) })
      .expect(400);
    await request(app)
      .post("/students/s3/updates")
      .set("Content-Type", "application/json")
      .send("{not json")
      .expect(400);

    // Nothing was saved by the bad requests.
    await request(app).get("/students/s3/profile").expect(404);
  });

  it("survives broken extractor output and leaves the profile unchanged", async () => {
    const app = testApp({
      // Simulates an AI model returning the wrong shape.
      extractor: async () => ({ skills: "TypeScript", goals: [42] }),
    });

    const res = await request(app)
      .post("/students/s4/updates")
      .send({ note: "I built a Discord bot in TypeScript." })
      .expect(502);
    expect(res.body.error.code).toBe("EXTRACTION_FAILED");

    await request(app).get("/students/s4/profile").expect(404);
  });
});
