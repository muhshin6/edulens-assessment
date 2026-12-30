import express, { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { Store } from "./db.js";
import {
  ExtractionError,
  Extractor,
  defaultExtractor,
  validateExtraction,
} from "./extractor.js";

export interface AppOptions {
  store: Store;
  extractor?: Extractor;
}

const studentIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "student id must be 1-64 letters, numbers, - or _");

const updateBodySchema = z.object({
  note: z
    .string({ error: "note is required and must be a string" })
    .trim()
    .min(1, "note must not be empty")
    .max(1000, "note must be 1000 characters or less"),
});

function sendError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

export function createApp(options: AppOptions) {
  const store = options.store;
  const extractor = options.extractor ?? defaultExtractor();

  const app = express();
  app.disable("x-powered-by");
  
  app.use(express.json({ limit: "16kb" }));

  app.get("/health", (_req, res) =>
    res.json({ status: "ok", database: store.connected ? "connected" : "disconnected" }),
  );

  app.post("/students/:id/updates", async (req: Request, res: Response) => {
    const id = studentIdSchema.safeParse(req.params.id);
    if (!id.success) {
      return sendError(res, 400, "INVALID_STUDENT_ID", id.error.issues[0].message);
    }

    const body = updateBodySchema.safeParse(req.body);
    if (!body.success) {
      return sendError(res, 400, "INVALID_NOTE", body.error.issues[0].message);
    }

    // Exact same note already stored for this student? Return it as-is —
    // no extractor/AI call, no repeated changes, no duplicated items.
    const duplicate = await store.findDuplicateUpdate(id.data, body.data.note);
    if (duplicate) {
      const current = await store.getProfile(id.data);
      return res.status(200).json({
        studentId: id.data,
        updateId: duplicate.updateId,
        duplicateNote: true,
        extracted: duplicate.extracted,
        changes: [],
        profile: current?.profile,
      });
    }

    let extracted;
    try {
      extracted = validateExtraction(await extractor(body.data.note));
    } catch (error) {
      if (error instanceof ExtractionError) {
        return sendError(res, 502, "EXTRACTION_FAILED", error.message);
      }
      throw error;
    }

    const { updateId, changes, duplicateNote } = await store.applyUpdate(
      id.data,
      body.data.note,
      extracted,
    );
    const current = await store.getProfile(id.data);
    return res.status(duplicateNote ? 200 : 201).json({
      studentId: id.data,
      updateId,
      duplicateNote: duplicateNote === true,
      extracted,
      changes,
      profile: current?.profile,
    });
  });

  app.get("/students/:id/profile", async (req: Request, res: Response) => {
    const id = studentIdSchema.safeParse(req.params.id);
    if (!id.success) {
      return sendError(res, 400, "INVALID_STUDENT_ID", id.error.issues[0].message);
    }
    const result = await store.getProfile(id.data);
    if (!result) {
      return sendError(res, 404, "STUDENT_NOT_FOUND", `No profile yet for student ${id.data}.`);
    }
    return res.json(result);
  });

  app.use((_req, res) => sendError(res, 404, "NOT_FOUND", "Route not found."));


  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const err = error as { type?: string; status?: number };
    if (err?.type === "entity.parse.failed") {
      return sendError(res, 400, "INVALID_JSON", "Request body must be valid JSON.");
    }
    if (err?.type === "entity.too.large") {
      return sendError(res, 413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
    }
    console.error(error);
    return sendError(res, 500, "INTERNAL_ERROR", "Something went wrong.");
  });

  return app;
}
