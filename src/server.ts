import { createApp } from "./app.js";
import { Store } from "./db.js";


try {
  process.loadEnvFile();
} catch {
  // No .env file: the local MongoDB default below is used.
}

const port = Number(process.env.PORT ?? 3000);
const mongoUri =
  process.env.MONGODB_URI?.trim() || "mongodb://127.0.0.1:27017/edulens";

const store = new Store();
try {
  await store.connect(mongoUri);
} catch (error) {
  console.error("Could not start: MongoDB connection or index setup failed.");
  console.error(`Details: ${(error as Error).message}`);
  console.error(
    "Checklist: set MONGODB_URI in .env to your MongoDB Atlas connection string " +
      "(see .env.example), make sure your IP is allowed in Atlas " +
      "Network Access, or start a local MongoDB on port 27017.",
  );
  process.exit(1);
}

createApp({ store }).listen(port, () => {
  console.log(`EduLens profile API listening on http://localhost:${port}`);
  console.log("Database: MongoDB connected");
  console.log(
    process.env.GEMINI_API_KEY
      ? "Extractor: Gemini (responses are validated before saving)"
      : "Extractor: built-in rule-based (set GEMINI_API_KEY to use Gemini)",
  );
});
