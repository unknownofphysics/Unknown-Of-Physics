import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Bot,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  User as UserIcon,
} from 'lucide-react';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
}

interface StudyBuddyChatProps {
  courseId: string;
  userId: string;
  courseTitle: string;
  subjectTitle?: string;
  chapterTitle?: string;
  lessonId?: string;
  lessonTitle?: string;
  lessonDuration?: string;
  lessonNotes?: string;
  materialTitles?: string[];
}

const STARTER_PROMPTS = [
  'এই লেকচারের মূল কনসেপ্ট ও সূত্রগুলো সহজভাবে বুঝিয়ে দাও',
  'বাস্তব জীবনের উদাহরণ দিয়ে এই টপিকটি ব্যাখ্যা করো',
  'এই ক্লাস থেকে পরীক্ষার জন্য ৩টি গুরুত্বপূর্ণ MCQ প্রশ্ন ও উত্তর দাও',
];

export default function StudyBuddyChat({
  courseId,
  userId,
  courseTitle,
  subjectTitle,
  chapterTitle,
  lessonId,
  lessonTitle,
  lessonDuration,
  lessonNotes,
  materialTitles,
}: StudyBuddyChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Reset error banner cleanly when lesson changes; keep chat clear & context-scoped
  useEffect(() => {
    setErrorMsg(null);
  }, [lessonId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages, sending]);

  const sendMessage = async (textOverride?: string) => {
    const query = (textOverride ?? input).trim();
    if (!query || sending) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: query,
    };

    const nextHistory = messages.map((m) => ({
      role: m.role,
      text: m.text,
    }));

    setMessages((prev) => [...prev, userMsg]);
    if (!textOverride) setInput('');
    setSending(true);
    setErrorMsg(null);

    try {
      const res = await fetch('/api/ai/study-buddy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          courseId,
          message: query,
          history: nextHistory,
          lessonContext: {
            courseTitle,
            subjectTitle,
            chapterTitle,
            lessonTitle,
            lessonDuration,
            lessonNotes,
            materialTitles,
          },
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'Study Buddy থেকে উত্তর আনা যায়নি।');
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `m_${Date.now()}`,
          role: 'model',
          text: String(data.reply),
        },
      ]);
    } catch (err: any) {
      setErrorMsg(err?.message || 'নেটওয়ার্ক সমস্যা হয়েছে। আবার চেষ্টা করুন।');
    } finally {
      setSending(false);
    }
  };

  const renderFormattedLines = (text: string) => {
    return text.split('\n').map((line, i) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return <div key={i} className="h-2" />;
      }
      const isBullet = /^[-*•]\s+/.test(trimmed);
      const isNumbered = /^\d+[.)]\s+/.test(trimmed);
      return (
        <p
          key={i}
          className={`leading-relaxed break-words ${
            isBullet || isNumbered ? 'pl-2' : ''
          }`}
        >
          {line}
        </p>
      );
    });
  };

  return (
    <div className="flex flex-col h-[650px] bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
      {/* Header */}
      <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/50">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
              AI Study Buddy
            </h3>
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate flex items-center gap-1">
              <BookOpen className="w-3 h-3 shrink-0" />
              {lessonTitle || chapterTitle || courseTitle}
            </p>
          </div>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setErrorMsg(null);
            }}
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
            title="নতুন কথোপকথন শুরু করুন"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Chat Transcript */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 ? (
          <div className="space-y-4 pt-2">
            <div className="p-4 rounded-2xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/60 space-y-2">
              <p className="text-xs font-extrabold text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                <Bot className="w-4 h-4" />
                লেকচার সহায়ক (Context-Aware Tutor)
              </p>
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                আসসালামু আলাইকুম! আমি আপনার Study Buddy। বর্তমানে চালু থাকা{' '}
                <strong className="text-slate-900 dark:text-white">
                  {lessonTitle || 'এই লেকচার'}
                </strong>{' '}
                সম্পর্কে যেকোনো কনসেপ্ট, গাণিতিক সমস্যা বা সূত্র নিয়ে প্রশ্ন করতে পারেন।
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400 px-1">
                দ্রুত প্রশ্ন করুন
              </p>
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => sendMessage(prompt)}
                  disabled={sending}
                  className="w-full text-left p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 hover:border-blue-500 dark:hover:border-blue-500 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex items-start gap-2.5 ${
                  isUser ? 'flex-row-reverse' : 'flex-row'
                }`}
              >
                <div
                  className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    isUser
                      ? 'bg-slate-900 dark:bg-blue-600 text-white'
                      : 'bg-blue-100 dark:bg-blue-950/70 text-blue-600 dark:text-blue-400'
                  }`}
                >
                  {isUser ? (
                    <UserIcon className="w-3.5 h-3.5" />
                  ) : (
                    <Bot className="w-3.5 h-3.5" />
                  )}
                </div>

                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs space-y-1 ${
                    isUser
                      ? 'bg-slate-900 dark:bg-blue-600 text-white rounded-tr-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-tl-sm'
                  }`}
                >
                  {renderFormattedLines(msg.text)}
                </div>
              </div>
            );
          })
        )}

        {sending && (
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400 pl-1">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            <span>Study Buddy উত্তর তৈরি করছে...</span>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs font-semibold flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="p-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex items-center gap-2"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={sending}
          placeholder="এই ক্লাস নিয়ে যেকোনো প্রশ্ন লিখুন..."
          className="flex-1 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-blue-600"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          aria-label="Send message to Study Buddy"
          className="p-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white transition-colors shrink-0"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );
}
