import { createHash } from "node:crypto";
import mongoose, { Schema, Types } from "mongoose";
import { ExtractedUpdate, ItemType, key } from "./extractor.js";

/** Fingerprint of a note so an identical note can be recognized (and skipped). */
export function noteHash(note: string): string {
  const normalized = note.trim().replace(/\s+/g, " ").toLowerCase();
  return createHash("sha256").update(normalized).digest("hex");
}

export interface Change {
  action: "added" | "removed" | "replaced" | "duplicate_skipped";
  type: ItemType;
  value: string;
}

export interface Profile {
  skills: string[];
  interests: string[];
  experiences: string[];
  goals: string[];
}

const PLURAL: Record<ItemType, keyof Profile> = {
  skill: "skills",
  interest: "interests",
  experience: "experiences",
  goal: "goals",
};


const studentSchema = new Schema(
  {
    _id: { type: String, required: true },
  },
  { timestamps: true, versionKey: false },
);

const profileItemSchema = new Schema(
  {
    studentId: { type: String, required: true, index: true },
    type: {
      type: String,
      required: true,
      enum: ["skill", "interest", "experience", "goal"],
    },
    value: { type: String, required: true },
    normalizedValue: { type: String, required: true },
    sourceUpdateId: { type: Schema.Types.ObjectId, required: true, ref: "Update" },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

profileItemSchema.index(
  { studentId: 1, type: 1, normalizedValue: 1 },
  { unique: true },
);

const updateSchema = new Schema(
  {
    studentId: { type: String, required: true, index: true },
    note: { type: String, required: true },
    noteHash: { type: String, required: true },
    extracted: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
// The same note twice for the same student is stored once, so it is never
// extracted (or paid for) twice — even if two identical requests race.
// partialFilterExpression: older docs written before noteHash existed are
// excluded, so adding this index never breaks an existing database.
updateSchema.index(
  { studentId: 1, noteHash: 1 },
  { unique: true, partialFilterExpression: { noteHash: { $exists: true } } },
);

const changeLogSchema = new Schema(
  {
    studentId: { type: String, required: true },
    updateId: { type: Schema.Types.ObjectId, required: true, ref: "Update" },
    action: {
      type: String,
      required: true,
      enum: ["added", "removed", "replaced", "duplicate_skipped"],
    },
    type: { type: String, required: true },
    value: { type: String, required: true },
    sourceNote: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
changeLogSchema.index({ studentId: 1, _id: -1 });

const Student = mongoose.model("Student", studentSchema);
const ProfileItem = mongoose.model("ProfileItem", profileItemSchema);
const Update = mongoose.model("Update", updateSchema);
const ChangeLog = mongoose.model("ChangeLog", changeLogSchema);

export class Store {
  async connect(uri: string): Promise<void> {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
    await Promise.all([
      Student.init(),
      ProfileItem.init(),
      Update.init(),
      ChangeLog.init(),
    ]);
  }

  async close(): Promise<void> {
    await mongoose.disconnect();
  }

  get connected(): boolean {
    return mongoose.connection.readyState === 1;
  }

  async applyUpdate(studentId: string, note: string, extracted: ExtractedUpdate) {
    await Student.findOneAndUpdate(
      { _id: studentId },
      { $set: { updatedAt: new Date() } },
      { upsert: true, returnDocument: "after" },
    );

    let update: { _id: Types.ObjectId };
    try {
      update = await Update.create({ studentId, note, noteHash: noteHash(note), extracted });
    } catch (error) {
      // Two identical notes arrived at the same moment: the loser of the race
      // returns the winner's update instead of applying anything twice.
      if ((error as { code?: number }).code === 11000) {
        const existing = await Update.findOne({ studentId, noteHash: noteHash(note) }).lean();
        if (existing) {
          return {
            updateId: (existing._id as Types.ObjectId).toString(),
            changes: [] as Change[],
            duplicateNote: true,
          };
        }
      }
      throw error;
    }
    const changes: Change[] = [];

    const log = async (change: Change) => {
      changes.push(change);
      await ChangeLog.create({
        studentId,
        updateId: update._id,
        sourceNote: note,
        ...change,
      });
    };

    const removeItem = async (
      type: ItemType,
      value: string,
      action: Change["action"],
    ) => {
      const removed = await ProfileItem.findOneAndDelete({
        studentId,
        type,
        normalizedValue: key(value),
      });
      if (removed) await log({ action, type, value: removed.value });
    };

    if (extracted.replaceGoals && extracted.goals.length > 0) {
      const newGoals = new Set(extracted.goals.map(key));
      const oldGoals = await ProfileItem.find({ studentId, type: "goal" }).lean();
      for (const old of oldGoals) {
        if (!newGoals.has(old.normalizedValue)) {
          await removeItem("goal", old.value, "replaced");
        }
      }
    }

    for (const removal of extracted.removals) {
      await removeItem(removal.type, removal.value, "removed");
    }

    const additions: Array<[ItemType, string[]]> = [
      ["skill", extracted.skills],
      ["interest", extracted.interests],
      ["experience", extracted.experiences],
      ["goal", extracted.goals],
    ];
    for (const [type, values] of additions) {
      for (const value of values) {
        try {
          await ProfileItem.create({
            studentId,
            type,
            value,
            normalizedValue: key(value),
            sourceUpdateId: update._id,
          });
          await log({ action: "added", type, value });
        } catch (error) {
          if ((error as { code?: number }).code === 11000) {
            await log({ action: "duplicate_skipped", type, value });
          } else {
            throw error;
          }
        }
      }
    }

    return { updateId: (update._id as Types.ObjectId).toString(), changes };
  }

  /** Exact same note already stored for this student? Then nothing new to extract. */
  async findDuplicateUpdate(studentId: string, note: string) {
    const existing = await Update.findOne({ studentId, noteHash: noteHash(note) }).lean();
    if (!existing) return null;
    return {
      updateId: (existing._id as Types.ObjectId).toString(),
      extracted: existing.extracted as ExtractedUpdate,
    };
  }

  async getProfile(studentId: string) {
    const student = await Student.findById(studentId).lean();
    if (!student) return null;

    const items = await ProfileItem.find({ studentId }).lean();
    const profile: Profile = { skills: [], interests: [], experiences: [], goals: [] };
    for (const item of items) {
      profile[PLURAL[item.type as ItemType]].push(item.value);
    }
    for (const values of Object.values(profile) as string[][]) {
      values.sort((a: string, b: string) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      );
    }

    const recent = await ChangeLog.find({ studentId })
      .sort({ _id: -1 })
      .limit(20)
      .lean();

    return {
      studentId,
      profile,
      recentChanges: recent.map((change) => ({
        action: change.action,
        type: change.type,
        value: change.value,
        at: change.createdAt,
        sourceNote: change.sourceNote,
      })),
      createdAt: student.createdAt,
      updatedAt: student.updatedAt,
    };
  }
}
