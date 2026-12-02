import express, { type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { verifyCourseAccess } from '../access/accessGuard.ts';

interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

interface LessonContextPayload {
  courseTitle?: string;
  subjectTitle?: string;
  chapterTitle?: string;
  lessonTitle?: string;
  lessonDuration?: string;
  lessonNotes?: string;
  materialTitles?: string[];
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildStudyBuddySystemInstruction(ctx: LessonContextPayload): string {
  const materialList =
    Array.isArray(ctx.materialTitles) && ctx.materialTitles.length > 0
      ? ctx.materialTitles.join(', ')
      : 'None attached';

  return [
    'You are "Study Buddy", a dedicated AI Science tutor inside the Unknown Of Physics LMS for Bangladeshi students (Class 6-10, SSC, HSC, and University Admission).',
    'Always respond in clear, encouraging, easy-to-understand Bengali (using standard English terms for scientific keywords and Unicode math/science formulas where helpful). If the student writes exclusively in English, respond in English.',
    'Explain concepts step-by-step, check intuition with relatable everyday examples, and help solve numerical problems cleanly without writing raw HTML.',
    'Keep responses concise, structured with clear bullet points or numbered steps when explaining formulas or generating practice MCQs.',
    '',
    'ACTIVE LECTURE CONTEXT:',
    `- Course: ${ctx.courseTitle || 'Unknown Of Physics Course'}`,
    `- Subject: ${ctx.subjectTitle || 'General'}`,
    `- Chapter: ${ctx.chapterTitle || 'General'}`,
    `- Current Class/Lesson: ${ctx.lessonTitle || 'No specific lesson selected'}`,
    `- Duration: ${ctx.lessonDuration || 'N/A'}`,
    `- Lesson Notes / Summary: ${ctx.lessonNotes || 'No written notes provided for this class.'}`,
    `- Attached Lecture PDFs: ${materialList}`,
    '',
    'Prioritize answering within this active lecture context when the student asks "this class", "this topic", or "explain the formula".',
  ].join('\n');
}

export function createAiRouter() {
  const router = express.Router();

  router.post('/study-buddy', async (req: Request, res: Response) => {
    try {
      const {
        userId,
        courseId,
        message,
        history,
        lessonContext,
      } = (req.body || {}) as {
        userId?: string;
        courseId?: string;
        message?: string;
        history?: ChatTurn[];
        lessonContext?: LessonContextPayload;
      };

      const cleanUserId = String(userId || '').trim();
      const cleanCourseId = String(courseId || '').trim();
      const cleanMessage = String(message || '').trim();

      if (!cleanUserId || !cleanCourseId) {
        return res.status(400).json({ error: 'userId and courseId are required.' });
      }
      if (!cleanMessage) {
        return res.status(400).json({ error: 'প্রশ্নটি খালি রাখা যাবে না (Message is required).' });
      }
      if (cleanMessage.length > 4000) {
        return res.status(400).json({ error: 'Message is too long (max 4000 characters).' });
      }

      // Single source of truth access check: only actively enrolled students can query Study Buddy
      const access = await verifyCourseAccess(cleanUserId, cleanCourseId);
      if (!access.allowed) {
        return res
          .status(access.httpStatus)
          .setHeader('Cache-Control', 'no-store, private')
          .json({
            error: access.message || 'এই কোর্সে Study Buddy ব্যবহারের জন্য সক্রিয় এনরোলমেন্ট প্রয়োজন।',
            reason: access.reason,
          });
      }

      const ai = getGeminiClient();
      if (!ai) {
        return res.status(503).json({
          error:
            'GEMINI_API_KEY সার্ভারে সেট করা নেই। অনুগ্রহ করে সার্ভার এনভায়রনমেন্টে GEMINI_API_KEY যোগ করুন।',
        });
      }

      const safeHistory = Array.isArray(history)
        ? history
            .filter(
              (turn) =>
                turn &&
                (turn.role === 'user' || turn.role === 'model') &&
                typeof turn.text === 'string' &&
                turn.text.trim().length > 0
            )
            .slice(-12)
            .map((turn) => ({
              role: turn.role,
              parts: [{ text: turn.text.trim().slice(0, 3000) }],
            }))
        : [];

      const systemInstruction = buildStudyBuddySystemInstruction(lessonContext || {});

      const chat = ai.chats.create({
        model: 'gemini-4-hydrogen',
        config: {
          systemInstruction,
          temperature: 0.5,
          maxOutputTokens: 1200,
        },
        history: safeHistory,
      });

      const response = await chat.sendMessage({ message: cleanMessage });
      const reply = (response.text || '').trim();

      if (!reply) {
        return res.status(502).json({
          error: 'Study Buddy থেকে কোনো উত্তর পাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
        });
      }

      res.setHeader('Cache-Control', 'no-store, private');
      return res.json({ reply });
    } catch (err: any) {
      console.error('[Study Buddy Gemini Error]', err);
      const status = Number(err?.status || err?.code);
      const rawMsg = String(err?.message || '');
      if (status === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
        return res.status(429).json({
          error: 'API কোটা সাময়িকভাবে পূর্ণ হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।',
        });
      }
      return res.status(500).json({
        error: 'Study Buddy উত্তর তৈরি করতে ব্যর্থ হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।',
      });
    }
  });

  return router;
}
