// Turns the text of a school PDF into lessons + quizzes, and writes revision
// notes for the questions he got wrong. The child never types to the model:
// every request is built here from his school material only.
import { extractText } from 'unpdf';
import { respond } from './chatgpt.js';
import { setting } from './db.js';

const MOCK = process.env.AI_MODE === 'mock'; // offline demo/testing, no ChatGPT needed
const CHUNK_CHARS = 6000;
export const MAX_LESSONS = Number(process.env.MAX_LESSONS_PER_PDF || 12);

export const isArabic = (s) => (s.match(/[؀-ۿ]/g) || []).length > s.length * 0.2;

/** PDF bytes -> chunks of about one lesson each, split on page boundaries. */
export async function pdfChunks(buffer) {
  const { text } = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages = text.map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  for (const page of pages) {
    if (current && current.length + page.length > CHUNK_CHARS) { chunks.push(current); current = ''; }
    current += (current ? '\n\n' : '') + page;
    while (current.length > CHUNK_CHARS * 1.5) { chunks.push(current.slice(0, CHUNK_CHARS)); current = current.slice(CHUNK_CHARS); }
  }
  if (current.trim().length > 200) chunks.push(current);
  return chunks;
}

function parseJson(text) {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The AI answer was not valid JSON.');
  return JSON.parse(text.slice(start, end + 1));
}

const lessonPrompt = () => `You are a patient, friendly teacher for a grade ${setting('grade')} pupil.
Using ONLY the source text from his school book, write one short lesson and a quiz.
Rules:
- Write in the same language as the source text (Arabic source -> Arabic lesson, English source -> English lesson).
- Simple words and short sentences. It will be read aloud to him, so no markdown, lists, symbols or emoji.
- Teach only what the source says. Never add facts, methods or terms that are not in it.
- The quiz checks understanding of this lesson: exactly 5 questions, 4 options each, one correct.
Answer with JSON only, in this shape:
{"title":"...","lesson":"150 to 300 words, paragraphs separated by \\n\\n","key_points":["3 to 5 short points"],
"quiz":[{"q":"...","options":["...","...","...","..."],"answer":0,"explanation":"one sentence on why"}]}
"answer" is the index (0-3) of the correct option.
If the source has nothing to teach (cover page, contents, blank), answer {"skip":true}.`;

function mockLesson(source, n) {
  const sentences = source.split(/(?<=[.!?؟])\s+/).filter((s) => s.length > 20).slice(0, 6);
  const ar = isArabic(source);
  return {
    title: (ar ? 'درس تجريبي ' : 'Demo lesson ') + n,
    lesson: sentences.join(' ') || source.slice(0, 600),
    key_points: sentences.slice(0, 3),
    quiz: Array.from({ length: 5 }, (_, i) => ({
      q: ar ? `سؤال تجريبي ${i + 1}: اختر الإجابة الأولى` : `Demo question ${i + 1}: pick the first option`,
      options: ar ? ['صحيح', 'خطأ', 'ربما', 'لا أعرف'] : ['Correct', 'Wrong', 'Maybe', 'No idea'],
      answer: 0,
      explanation: ar ? 'هذا وضع تجريبي.' : 'This is demo mode.',
    })),
  };
}

/** One chunk -> { title, lesson, key_points, quiz } or null when there is nothing to teach. */
export async function makeLesson(source, n) {
  const out = MOCK ? mockLesson(source, n) : parseJson(await respond(lessonPrompt(), `SOURCE TEXT:\n${source}`));
  if (out.skip) return null;
  const quiz = (out.quiz || []).filter((q) =>
    q && typeof q.q === 'string' && Array.isArray(q.options) && q.options.length >= 2 &&
    Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length);
  if (!out.title || !out.lesson || quiz.length < 3) throw new Error('The AI answer was incomplete.');
  return {
    title: String(out.title).slice(0, 200),
    lesson: String(out.lesson),
    key_points: (out.key_points || []).map(String).slice(0, 6),
    quiz: quiz.map((q) => ({ q: q.q, options: q.options.map(String), answer: q.answer, explanation: String(q.explanation || '') })),
  };
}

/** Short re-teach of exactly what he got wrong, grounded in the same source text. */
export async function makeRevision(lesson, wrong) {
  const missed = wrong.map((w, i) => `${i + 1}. ${w.q}\nCorrect answer: ${w.correct}`).join('\n');
  if (MOCK) return (lesson.lang === 'ar' ? 'مراجعة تجريبية:\n\n' : 'Demo revision:\n\n') + missed;
  return (await respond(
    `You are a patient, friendly teacher for a grade ${setting('grade')} pupil. He just took a quiz and got some questions wrong.
Re-teach ONLY the ideas behind those questions, in a new and simpler way, using only the source text.
Same language as the source. Simple words, short sentences, no markdown or lists (it is read aloud). Encourage him in one short sentence at the end. Under 200 words.
Do not just list the answers: explain the idea so he can answer the same questions again himself.`,
    `SOURCE TEXT:\n${lesson.source}\n\nQUESTIONS HE GOT WRONG:\n${missed}`)).trim();
}
