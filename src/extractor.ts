import { z } from "zod";

export type ItemType = "skill" | "interest" | "experience" | "goal";

export interface Removal {
  type: ItemType;
  value: string;
}

export interface ExtractedUpdate {
  skills: string[];
  interests: string[];
  experiences: string[];
  goals: string[];
  removals: Removal[];
  replaceGoals: boolean;
}

export type Extractor = (note: string) => Promise<unknown>;

export class ExtractionError extends Error {}


const extractedSchema = z.object({
  skills: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
  interests: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
  experiences: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  goals: z.array(z.string().trim().min(1).max(120)).max(10).default([]),
  removals: z
    .array(
      z.object({
        type: z.enum(["skill", "interest", "experience", "goal"]),
        value: z.string().trim().min(1).max(120),
      }),
    )
    .max(10)
    .default([]),
  replaceGoals: z.boolean().default(false),
});

export function validateExtraction(raw: unknown): ExtractedUpdate {
  const parsed = extractedSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ExtractionError(
      "Extractor returned an unexpected shape; profile was not changed.",
    );
  }
  const clean = (values: string[]) => dedupe(values.map(cleanValue).filter(Boolean));
  const removals = parsed.data.removals
    .map((r) => ({ type: r.type, value: cleanValue(r.value) }))
    .filter((r) => r.value.length > 0);

  
  const removedKeys = new Set(removals.map((r) => `${r.type}:${key(r.value)}`));
  const withoutRemoved = (type: ItemType, values: string[]) =>
    values.filter((v) => !removedKeys.has(`${type}:${key(v)}`));

  return {
    skills: withoutRemoved("skill", clean(parsed.data.skills)),
    interests: withoutRemoved("interest", clean(parsed.data.interests)),
    experiences: withoutRemoved("experience", clean(parsed.data.experiences)),
    goals: withoutRemoved("goal", clean(parsed.data.goals)),
    removals,
    replaceGoals: parsed.data.replaceGoals,
  };
}

export const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

function cleanValue(value: string): string {
  return value.trim().replace(/^["']|["'.!,;:]+$/g, "").replace(/\s+/g, " ");
}

function dedupe(values: string[]): string[] {
  const seen = new Set<string>();
  return values.filter((v) => {
    const k = key(v);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function titleCase(value: string): string {
  const cleaned = cleanValue(value).replace(/^(a|an|the)\s+/i, "");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

// Rule-based extractor (default: free, offline, deterministic)

const SKILLS: Array<[RegExp, string]> = [
  [/\btypescript\b/i, "TypeScript"],
  [/\bjavascript\b/i, "JavaScript"],
  [/\bnode(?:\.js)?\b/i, "Node.js"],
  [/\bexpress(?:\.js)?\b/i, "Express"],
  [/\breact\b/i, "React"],
  [/\bnext(?:\.js)?\b/i, "Next.js"],
  [/\bpython\b/i, "Python"],
  [/\bjava\b/i, "Java"],
  [/\bc\+\+\b/i, "C++"],
  [/\bpostgres(?:ql)?\b/i, "PostgreSQL"],
  [/\bmongo(?:db)?\b/i, "MongoDB"],
  [/\bsqlite\b/i, "SQLite"],
  [/\bsql\b/i, "SQL"],
  [/\bhtml\b/i, "HTML"],
  [/\bcss\b/i, "CSS"],
  [/\btailwind(?:\s*css)?\b/i, "Tailwind CSS"],
  [/\bgit(?:hub)?\b/i, "Git"],
  [/\bdocker\b/i, "Docker"],
  [/\brest\s*apis?\b/i, "REST APIs"],
];

const INTERESTS: Array<[RegExp, string]> = [
  [/\bbiology\b/i, "Biology"],
  [/\brobotics\b/i, "Robotics"],
  [/\bmusic\b/i, "Music"],
  [/\bfootball\b/i, "Football"],
  [/\bphotography\b/i, "Photography"],
  [/\bchess\b/i, "Chess"],
  [/\bdesign\b/i, "Design"],
  [/\bmachine learning\b/i, "Machine learning"],
  [/\bweb development\b/i, "Web development"],
  [/\bbackend development\b/i, "Backend development"],
];

function matchDictionary(note: string, dictionary: Array<[RegExp, string]>): string[] {
  return dictionary.filter(([pattern]) => pattern.test(note)).map(([, label]) => label);
}

/** "biology club" should stay one interest, not also become "Biology". */
function clubInterests(note: string): string[] {
  const clubs: string[] = [];
  for (const match of note.matchAll(/\b([a-z][a-z ]*?)\s+club\b/gi)) {
    const name = match[1].trim().split(/\s+/).slice(-2).join(" ");
    const cleaned = name.replace(/^(joined|dropped|quit|left|the|a|an)\s+/i, "");
    if (cleaned) clubs.push(titleCase(`${cleaned} club`));
  }
  return dedupe(clubs);
}

function capture(note: string, pattern: RegExp): string[] {
  const values: string[] = [];
  for (const match of note.matchAll(pattern)) {
    if (match[1]) values.push(titleCase(match[1]));
  }
  return dedupe(values);
}

export async function ruleBasedExtractor(note: string): Promise<ExtractedUpdate> {
  const clubs = clubInterests(note);
  const clubWords = new Set(clubs.flatMap((c) => key(c).split(" ")));

  const interests = dedupe([
    ...clubs,
    ...matchDictionary(note, INTERESTS).filter((i) => !clubWords.has(key(i))),
    ...capture(note, /\binterested in\s+([^.,;]+?)(?=\s+and\s+|\s+but\s+|[.,;]|$)/gi),
  ]);

  const experiences = capture(
    note,
    /\b(?:built|created|made|developed|launched|shipped)\s+(?:a\s+|an\s+|the\s+)?([^.,;]+?)(?=\s+(?:in|with|using)\s+|\s+and\s+|[.,;]|$)/gi,
  );

  const goals = dedupe([
    ...capture(
      note,
      /\b(?:now\s+)?(?:want|wants|looking for|aiming for|hope to get)\s+(?!to\b)(?:a\s+|an\s+|the\s+)?([^.,;]+?)(?=[.,;]|$)/gi,
    ),
    ...capture(note, /\b(?:goal is to|want to|aim to|hope to)\s+([^.,;]+?)(?=[.,;]|$)/gi),
  ]);

  const removals: Removal[] = [];
  const removalPhrases = capture(
    note,
    /\b(?:dropped|quit|left|stopped|no longer interested in|no longer want)\s+(?:the\s+|a\s+|an\s+)?([^.,;]+?)(?=\s+and\s+|[.,;]|$)/gi,
  );
  for (const phrase of removalPhrases) {
    removals.push({ type: classifyRemoval(phrase), value: phrase });
  }

  return validateExtraction({
    skills: matchDictionary(note, SKILLS),
    interests,
    experiences,
    goals,
    removals,
    replaceGoals: goals.length > 0 && /\b(now|instead|changed|switched|rather)\b/i.test(note),
  });
}

function classifyRemoval(phrase: string): ItemType {
  if (SKILLS.some(([pattern]) => pattern.test(phrase))) return "skill";
  if (/\b(internship|job|career|engineer|developer)\b/i.test(phrase)) return "goal";
  return "interest";
}


// Optional Gemini extractor (only when GEMINI_API_KEY is set)


export function geminiExtractor(apiKey: string, model: string): Extractor {
  return async (note: string) => {
    const prompt = [
      "Extract structured profile updates from this student note.",
      'Reply with JSON only, exactly this shape:',
      '{"skills":[],"interests":[],"experiences":[],"goals":[],',
      '"removals":[{"type":"interest","value":"Biology club"}],"replaceGoals":false}',
      "Use removals for things the student dropped/quit. Set replaceGoals true",
      "only if the note says their goal changed. Do not invent facts.",
      `Note: ${JSON.stringify(note)}`,
    ].join("\n");

    let response: Response;
    try {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0 },
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );
    } catch {
      throw new ExtractionError("AI extractor could not be reached; profile was not changed.");
    }
    if (!response.ok) {
      throw new ExtractionError(`AI extractor failed (${response.status}); profile was not changed.`);
    }

    const body = (await response.json().catch(() => null)) as any;
    const text = body?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof text !== "string") {
      throw new ExtractionError("AI extractor returned no text; profile was not changed.");
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new ExtractionError("AI extractor returned broken JSON; profile was not changed.");
    }
  };
}

export function defaultExtractor(): Extractor {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) return geminiExtractor(apiKey, process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash");
  return ruleBasedExtractor;
}
