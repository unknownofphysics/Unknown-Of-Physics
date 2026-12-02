import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../components/auth/AuthProvider';
import Navbar from '../components/layout/Navbar';
import Footer from '../components/layout/Footer';
import PaymentModal from '../components/enrollment/PaymentModal';
import StudentAuthModal from '../components/auth/StudentAuthModal';
import CourseVideoPlayer, {
  PlayerLesson,
} from '../components/player/CourseVideoPlayer';
import CourseExamSection from '../components/course/CourseExamSection';
import CoursePerformanceSection from '../components/course/CoursePerformanceSection';
import StudyBuddyChat from '../components/player/StudyBuddyChat';
import CourseGroupAccessCard, {
  CourseGroupAccessData,
} from '../components/enrollment/CourseGroupAccessCard';
import CoursePriceDisplay from '../components/course/CoursePriceDisplay';
import {
  PlayCircle,
  Lock,
  Loader2,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CheckCircle,
  Plus,
  Clock,
  AlertTriangle,
  SkipForward,
  FileText,
  Download,
  RotateCcw,
  ShieldAlert,
  BookMarked,
  FolderOpen,
  Video,
  ClipboardCheck,
  BarChart3,
  Upload,
  Sparkles,
  ExternalLink,
  StickyNote,
  Film,
  KeyRound,
  ChevronDown,
} from 'lucide-react';
import { MOCK_LESSONS } from '../data/mockData';
import { loadCoursesSynced, safeJsonParse, safeSetLocal } from '../lib/catalogSync';
import { parseCoursePriceValue } from '../lib/courseClassification';

interface Course {
  id: string;
  title: string;
  category: string;
  price?: string;
  originalPrice?: string;
  discountPercent?: number | null;
  accessDurationDays?: number | null;
}

interface Subject {
  id: string;
  course_id: string;
  title: string;
  description?: string;
  order_index: number;
}

interface Chapter {
  id: string;
  course_id?: string;
  subject_id?: string;
  title: string;
  order_index: number;
}

interface Lesson extends PlayerLesson {
  videoFile?: string;
  subject_id?: string;
  chapter_id?: string;
}

interface CourseMaterial {
  id: string;
  course_id?: string;
  lesson_id?: string;
  title: string;
  file_url?: string;
  source: 'upload' | 'url';
  downloadUrl?: string;
  mime_type?: string;
}

interface ExtraItem {
  id: string;
  course_id: string;
  title: string;
  type: 'video' | 'pdf' | 'link' | 'note';
  url?: string;
  video_source?: 'url' | 'upload';
  mime_type?: string;
  mimeType?: string;
  duration?: string;
  description?: string;
  created_at?: string;
  fileExists?: boolean;
  streamUrl?: string;
  downloadUrl?: string;
}

type AccessStatusType =
  | 'ACTIVE'
  | 'EXPIRED'
  | 'REFUNDED'
  | 'REVOKED'
  | 'NOT_ENROLLED'
  | 'UNAUTHENTICATED';

interface AccessStatusMeta {
  status: AccessStatusType;
  message: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
}

type ClassroomSectionTab = 'CLASSES' | 'EXAMS' | 'EXTRA' | 'PERFORMANCE';

const GENERAL_SUBJECT_ID = '__general_subject__';
const GENERAL_CHAPTER_ID = '__general_chapter__';

function formatBengaliDate(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('bn-BD', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return String(iso).slice(0, 10);
  }
}

export default function CoursePlayerPage() {
  const { courseId } = useParams<{ courseId: string }>();
  const { user, isAdmin, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  const [course, setCourse] = useState<Course | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [materials, setMaterials] = useState<CourseMaterial[]>([]);
  const [extras, setExtras] = useState<ExtraItem[]>([]);
  const [selectedExtraVideo, setSelectedExtraVideo] = useState<ExtraItem | null>(null);

  // Section tabs: Classes vs Exams vs EXTRA vs Performance
  const [activeSection, setActiveSection] = useState<ClassroomSectionTab>('CLASSES');
  const [playerSidebarTab, setPlayerSidebarTab] = useState<'PLAYLIST' | 'STUDY_BUDDY'>('PLAYLIST');

  // Strict Classroom Drill-down: Course -> Subject -> Chapter -> Class
  const [selectedSubjectId, setSelectedSubjectId] = useState<string | null>(null);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [currentLesson, setCurrentLesson] = useState<Lesson | null>(null);

  const [isEnrolled, setIsEnrolled] = useState(false);
  const [accessMeta, setAccessMeta] = useState<AccessStatusMeta>({
    status: 'NOT_ENROLLED',
    message: '',
    expiresAt: null,
    revokedAt: null,
    revocationReason: null,
  });
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<Record<string, boolean>>({});

  const [enrolling, setEnrolling] = useState(false);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [lockedClassCount, setLockedClassCount] = useState(0);
  const [groupAccess, setGroupAccess] = useState<CourseGroupAccessData | null>(null);
  const [showGroupPanel, setShowGroupPanel] = useState(false);

  // Admin quick class-note PDF upload directly inside Class Section
  const [showQuickPdfUpload, setShowQuickPdfUpload] = useState(false);
  const [quickPdfTitle, setQuickPdfTitle] = useState('');
  const [quickPdfUploading, setQuickPdfUploading] = useState(false);
  const [quickPdfFeedback, setQuickPdfFeedback] = useState<string | null>(null);

  const checkEnrollmentAndFetchData = useCallback(async () => {
    if (!courseId) return;
    setLoading(true);

    try {
      const allCourses: Course[] = await loadCoursesSynced();
      const courseData = allCourses.find((c) => c.id === courseId);
      if (courseData) {
        setCourse(courseData);
      } else {
        setCourse({ id: courseId, title: 'Course Classroom', category: 'COURSE' });
      }

      if (!user) {
        try {
          const countRes = await fetch(
            `/api/courses/${encodeURIComponent(courseId)}/curriculum`
          );
          if (countRes.ok) {
            const countJson = await countRes.json();
            setLockedClassCount(Number(countJson.lessonCount || 0));
          }
        } catch {
          const localLessons = safeJsonParse<any[]>(
            localStorage.getItem('restored_lessons'),
            MOCK_LESSONS
          );
          setLockedClassCount(
            localLessons.filter((l: any) => l.course_id === courseId).length
          );
        }

        setIsEnrolled(false);
        setAccessMeta({
          status: 'UNAUTHENTICATED',
          message: 'কোর্সটি দেখার জন্য অনুগ্রহ করে লগইন করুন।',
          expiresAt: null,
          revokedAt: null,
          revocationReason: null,
        });
        setSubjects([]);
        setChapters([]);
        setLessons([]);
        setMaterials([]);
        setExtras([]);
        setSelectedExtraVideo(null);
        setCurrentLesson(null);
        setLoading(false);
        return;
      }

      const currRes = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/curriculum?userId=${encodeURIComponent(
          user.id
        )}`,
        { cache: 'no-store' }
      );

      if (!currRes.ok) {
        setIsEnrolled(false);
        setSubjects([]);
        setChapters([]);
        setLessons([]);
        setMaterials([]);
        setExtras([]);
        setSelectedExtraVideo(null);
        setCurrentLesson(null);
        setLoading(false);
        return;
      }

      const currData = await currRes.json();
      setLockedClassCount(Number(currData.lessonCount || 0));

      if (!currData.enrolled || currData.accessStatus !== 'ACTIVE') {
        const enrollList = safeJsonParse<string[]>(
          localStorage.getItem(`enrollments_${user.id}`),
          []
        );
        if (enrollList.includes(courseId)) {
          safeSetLocal(
            `enrollments_${user.id}`,
            enrollList.filter((id) => id !== courseId)
          );
        }

        setIsEnrolled(false);
        setAccessMeta({
          status: (currData.accessStatus as AccessStatusType) || 'NOT_ENROLLED',
          message: currData.message || '',
          expiresAt: currData.expiresAt || null,
          revokedAt: currData.revokedAt || null,
          revocationReason: currData.revocationReason || null,
        });
        setSubjects([]);
        setChapters([]);
        setLessons([]);
        setMaterials([]);
        setExtras([]);
        setSelectedExtraVideo(null);
        setCurrentLesson(null);
        setGroupAccess(null);
        setLoading(false);
        return;
      }

      setIsEnrolled(true);
      setGroupAccess(currData.groupAccess || null);
      setAccessMeta({
        status: 'ACTIVE',
        message: 'Access granted',
        expiresAt: currData.expiresAt || null,
        revokedAt: null,
        revocationReason: null,
      });

      const localProgress = safeJsonParse<Record<string, boolean>>(
        localStorage.getItem(`progress_${user.id}_${courseId}`),
        {}
      );
      const localCompletedIds = Object.entries(localProgress)
        .filter(([, done]) => Boolean(done))
        .map(([lid]) => lid);

      let mergedProgress: Record<string, boolean> = { ...localProgress };
      try {
        const progRes = await fetch(
          `/api/courses/progress?userId=${encodeURIComponent(user.id)}`,
          { cache: 'no-store' }
        );
        if (progRes.ok) {
          const progData = await progRes.json();
          const serverIds: string[] = Array.isArray(
            progData?.progressByCourse?.[courseId]?.completedLessonIds
          )
            ? progData.progressByCourse[courseId].completedLessonIds
            : [];
          for (const lid of serverIds) {
            mergedProgress[lid] = true;
          }
          const serverSet = new Set(serverIds);
          const missingOnServer = localCompletedIds.filter((lid) => !serverSet.has(lid));
          if (missingOnServer.length > 0) {
            fetch(`/api/courses/${encodeURIComponent(courseId)}/progress`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                userId: user.id,
                completedLessonIds: missingOnServer,
              }),
            }).catch(() => {});
          }
          safeSetLocal(`progress_${user.id}_${courseId}`, mergedProgress);
        }
      } catch {
        // retain local progress on network failure
      }
      setProgress(mergedProgress);

      const serverSubjects: Subject[] = Array.isArray(currData.subjects)
        ? currData.subjects
        : [];
      const serverChapters: Chapter[] = Array.isArray(currData.chapters)
        ? currData.chapters
        : [];
      const serverLessons: any[] = Array.isArray(currData.lessons) ? currData.lessons : [];
      const serverMaterials: CourseMaterial[] = Array.isArray(currData.materials)
        ? currData.materials
        : [];

      setSubjects(
        serverSubjects
          .filter((s) => s.course_id === courseId)
          .sort((a, b) => (a.order_index || 0) - (b.order_index || 0))
      );

      const courseChapters = serverChapters
        .filter((c: any) => c.course_id === courseId)
        .sort((a: any, b: any) => (a.order_index || 0) - (b.order_index || 0));
      setChapters(courseChapters);

      const courseLessons: Lesson[] = serverLessons
        .filter((l: any) => l.course_id === courseId)
        .sort((a: any, b: any) => (a.order_index || 0) - (b.order_index || 0))
        .map((l: any, idx: number) => ({
          ...l,
          order_index:
            typeof l.order_index === 'number' && l.order_index > 0
              ? l.order_index
              : idx + 1,
          videoUrl: l.streamUrl || l.video_url || l.videoUrl || l.videoFile || '',
          video_source: l.video_source,
          mimeType: l.mimeType,
          duration: l.duration || '15:00',
        }));

      setLessons(courseLessons);
      setMaterials(serverMaterials);

      const serverExtras: ExtraItem[] = Array.isArray(currData.extras)
        ? currData.extras
        : [];
      setExtras(serverExtras);
      const firstExtraVideo = serverExtras.find((ex) => ex.type === 'video') || null;
      setSelectedExtraVideo(firstExtraVideo);
    } catch (error) {
      console.error('Error fetching course classroom data:', error);
    }
    setLoading(false);
  }, [courseId, user]);

  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const examIdParam = searchParams.get('examId');
  const resolvedSectionFromUrl: 'CLASSES' | 'EXAMS' | 'EXTRA' | 'PERFORMANCE' =
    tabParam === 'exams'
      ? 'EXAMS'
      : tabParam === 'performance'
      ? 'PERFORMANCE'
      : tabParam === 'extra'
      ? 'EXTRA'
      : 'CLASSES';

  useEffect(() => {
    if (!authLoading && courseId) {
      // Reset drill-down when changing courses, honoring URL ?tab= deep links (e.g. from live exam notifications)
      setActiveSection(resolvedSectionFromUrl);
      setSelectedSubjectId(null);
      setSelectedChapterId(null);
      setCurrentLesson(null);
      setSelectedExtraVideo(null);
      checkEnrollmentAndFetchData();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, courseId, checkEnrollmentAndFetchData]);

  useEffect(() => {
    if (tabParam) {
      setActiveSection(resolvedSectionFromUrl);
    }
  }, [tabParam, resolvedSectionFromUrl]);

  // Build navigable Subject cards (explicit Subjects + fallback General Subject if uncategorized items exist)
  const displaySubjects = useMemo(() => {
    const explicitIds = new Set(subjects.map((s) => s.id));
    const hasUncategorizedChapters = chapters.some(
      (c) => !c.subject_id || !explicitIds.has(c.subject_id)
    );
    const hasUncategorizedLessons = lessons.some(
      (l) => !l.subject_id || !explicitIds.has(l.subject_id)
    );

    const list: Subject[] = [...subjects];
    if (hasUncategorizedChapters || hasUncategorizedLessons) {
      list.push({
        id: GENERAL_SUBJECT_ID,
        course_id: courseId || '',
        title:
          subjects.length === 0
            ? course?.title || 'মূল বিষয় (General Subject)'
            : 'অন্যান্য বিষয় (General)',
        description: 'এই বিষয়ের অন্তর্ভুক্ত অধ্যায় ও ক্লাসসমূহ দেখুন',
        order_index: list.length,
      });
    }
    return list;
  }, [subjects, chapters, lessons, courseId, course?.title]);

  const subjectNameMap = useMemo(() => {
    const map = new Map<string, string>();
    displaySubjects.forEach((s) => map.set(s.id, s.title));
    return map;
  }, [displaySubjects]);

  // Chapters inside the currently selected Subject
  const chaptersInSelectedSubject = useMemo(() => {
    if (!selectedSubjectId) return [];
    const explicitSubIds = new Set(subjects.map((s) => s.id));

    const chList = chapters.filter((ch) => {
      if (selectedSubjectId === GENERAL_SUBJECT_ID) {
        return !ch.subject_id || !explicitSubIds.has(ch.subject_id);
      }
      return ch.subject_id === selectedSubjectId;
    });

    const explicitChIds = new Set(chapters.map((c) => c.id));
    const looseLessons = lessons.filter((l) => {
      const belongsToSub =
        selectedSubjectId === GENERAL_SUBJECT_ID
          ? !l.subject_id || !explicitSubIds.has(l.subject_id)
          : l.subject_id === selectedSubjectId;
      if (!belongsToSub) return false;
      return !l.chapter_id || !explicitChIds.has(l.chapter_id);
    });

    const result: Chapter[] = [...chList];
    if (looseLessons.length > 0) {
      result.push({
        id: GENERAL_CHAPTER_ID,
        course_id: courseId,
        subject_id: selectedSubjectId,
        title:
          chList.length === 0 ? 'লেকচার ক্লাসসমূহ (Lectures)' : 'অন্যান্য ক্লাস (General)',
        order_index: result.length,
      });
    }
    return result;
  }, [selectedSubjectId, subjects, chapters, lessons, courseId]);

  // Lessons inside the currently selected Chapter
  const lessonsInSelectedChapter = useMemo(() => {
    if (!selectedSubjectId || !selectedChapterId) return [];
    const explicitSubIds = new Set(subjects.map((s) => s.id));
    const explicitChIds = new Set(chapters.map((c) => c.id));

    if (selectedChapterId === GENERAL_CHAPTER_ID) {
      return lessons.filter((l) => {
        const belongsToSub =
          selectedSubjectId === GENERAL_SUBJECT_ID
            ? !l.subject_id || !explicitSubIds.has(l.subject_id)
            : l.subject_id === selectedSubjectId;
        return belongsToSub && (!l.chapter_id || !explicitChIds.has(l.chapter_id));
      });
    }

    return lessons.filter((l) => l.chapter_id === selectedChapterId);
  }, [selectedSubjectId, selectedChapterId, subjects, chapters, lessons]);

  // Helper counts for Subject cards
  const getSubjectStats = (subId: string) => {
    const explicitSubIds = new Set(subjects.map((s) => s.id));
    const subChapters = chapters.filter((c) =>
      subId === GENERAL_SUBJECT_ID
        ? !c.subject_id || !explicitSubIds.has(c.subject_id)
        : c.subject_id === subId
    );
    const subLessons = lessons.filter((l) => {
      const ch = chapters.find((c) => c.id === l.chapter_id);
      const effSub = l.subject_id || ch?.subject_id;
      return subId === GENERAL_SUBJECT_ID
        ? !effSub || !explicitSubIds.has(effSub)
        : effSub === subId;
    });
    const lessonIdSet = new Set(subLessons.map((l) => l.id));
    const subPdfs = materials.filter((m) => m.lesson_id && lessonIdSet.has(m.lesson_id));
    return {
      chapterCount: subChapters.length || (subLessons.length > 0 ? 1 : 0),
      lessonCount: subLessons.length,
      pdfCount: subPdfs.length,
    };
  };

  const getChapterLessons = (chId: string): Lesson[] => {
    const explicitSubIds = new Set(subjects.map((s) => s.id));
    const explicitChIds = new Set(chapters.map((c) => c.id));
    if (chId === GENERAL_CHAPTER_ID && selectedSubjectId) {
      return lessons.filter((l) => {
        const belongsToSub =
          selectedSubjectId === GENERAL_SUBJECT_ID
            ? !l.subject_id || !explicitSubIds.has(l.subject_id)
            : l.subject_id === selectedSubjectId;
        return belongsToSub && (!l.chapter_id || !explicitChIds.has(l.chapter_id));
      });
    }
    return lessons.filter((l) => l.chapter_id === chId);
  };

  const openChapter = (chId: string) => {
    setSelectedChapterId(chId);
    const chLessons = getChapterLessons(chId);
    if (chLessons.length > 0) {
      const firstPlayable =
        chLessons.find((l) => l.fileExists !== false) || chLessons[0];
      setCurrentLesson(firstPlayable);
    } else {
      setCurrentLesson(null);
    }
  };

  const handleEnroll = async () => {
    if (!course) return;
    if (!user) {
      setIsAuthOpen(true);
      return;
    }

    const normalizedPrice = (course.price || '').replace(/[০-৯]/g, (d) =>
      String('০১২৩৪৫৬৭৮৯'.indexOf(d))
    );
    const priceValue = normalizedPrice
      ? normalizedPrice.toLowerCase() === 'free'
        ? 0
        : parseInt(normalizedPrice.replace(/[^0-9]/g, ''), 10) || 0
      : 0;

    if (priceValue > 0) {
      setIsPaymentModalOpen(true);
      return;
    }

    setEnrolling(true);
    try {
      await fetch('/api/payments/enroll-activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: user.id,
          courseId,
          mode: 'AUTO',
          courseTitle: course.title,
          priceBdt: 0,
        }),
      });
    } catch {
      // ignore
    }

    await checkEnrollmentAndFetchData();
    setEnrolling(false);
  };

  const markLessonCompleted = useCallback(
    (lessonId: string, completed = true) => {
      if (!user || !courseId) return;
      setProgress((prev) => {
        const next = { ...prev, [lessonId]: completed };
        safeSetLocal(`progress_${user.id}_${courseId}`, next);
        return next;
      });
      fetch(`/api/courses/${encodeURIComponent(courseId)}/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: user.id,
          lessonId,
          completed,
        }),
      }).catch(() => {});
    },
    [user, courseId]
  );

  const toggleLessonCompletion = (lessonId: string) => {
    markLessonCompleted(lessonId, !progress[lessonId]);
  };

  const handleQuickClassPdfUpload = async (file: File | undefined) => {
    if (!file || !courseId || !currentLesson) return;
    setQuickPdfUploading(true);
    setQuickPdfFeedback(null);
    try {
      const upRes = await fetch('/api/courses/upload-material', {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/pdf',
          'x-file-name': encodeURIComponent(file.name),
        },
        body: file,
      });
      const upData = await upRes.json().catch(() => ({}));
      if (!upRes.ok || !upData.fileUrl) {
        throw new Error(upData.error || 'PDF আপলোড ব্যর্থ হয়েছে।');
      }

      const currRes = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/admin-curriculum`
      );
      const currData = await currRes.json();
      const nextMat = {
        id: `mat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        course_id: courseId,
        lesson_id: currentLesson.id,
        title:
          quickPdfTitle.trim() ||
          file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' '),
        file_url: upData.fileUrl,
        source: 'upload' as const,
        mime_type: 'application/pdf',
        created_at: new Date().toISOString(),
      };

      const saveRes = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/curriculum`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subjects: currData.subjects || [],
            chapters: currData.chapters || [],
            lessons: currData.lessons || [],
            materials: [...(currData.materials || []), nextMat],
          }),
        }
      );
      if (!saveRes.ok) throw new Error('কারিকুলামে PDF সংরক্ষণ করা যায়নি।');

      setQuickPdfTitle('');
      setShowQuickPdfUpload(false);
      setQuickPdfFeedback(`"${nextMat.title}" ক্লাস নোট PDF যোগ করা হয়েছে!`);
      setTimeout(() => setQuickPdfFeedback(null), 3500);
      await checkEnrollmentAndFetchData();
    } catch (err: any) {
      setQuickPdfFeedback(err?.message || 'PDF আপলোড করা যায়নি।');
    } finally {
      setQuickPdfUploading(false);
    }
  };

  if (loading || authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center">
        <Loader2 className="w-10 h-10 text-blue-600 animate-spin" />
      </div>
    );
  }

  // Strict Locked Course View (Hides videos, PDFs, exams & merit on EXPIRED / REFUNDED / REVOKED / NOT_ENROLLED)
  if (!isEnrolled) {
    const isExpired = accessMeta.status === 'EXPIRED';
    const isRefunded = accessMeta.status === 'REFUNDED';
    const isRevoked = accessMeta.status === 'REVOKED';

    const lockHeading = isExpired
      ? 'এই কোর্সটির মেয়াদ শেষ হয়েছে'
      : isRefunded
      ? 'এই কোর্সটির পেমেন্ট রিফান্ড করা হয়েছে'
      : isRevoked
      ? 'এই কোর্সের অ্যাক্সেস বাতিল করা হয়েছে'
      : 'কোর্সটিতে এনরোল করুন';

    const lockBadgeText = isExpired
      ? 'মেয়াদোত্তীর্ণ · Access Expired'
      : isRefunded
      ? 'রিফান্ডকৃত · Order Refunded'
      : isRevoked
      ? 'অ্যাক্সেস বাতিল · Access Revoked'
      : 'Enrolled Students Only';

    const lockDescription = isExpired
      ? `"${course?.title}" কোর্সটির নির্ধারিত অ্যাক্সেস সময়সীমা${
          accessMeta.expiresAt ? ` (${formatBengaliDate(accessMeta.expiresAt)})` : ''
        } শেষ হয়ে গেছে। ভিডিও লেকচার ও লেকচার PDF দেখতে পুনরায় এনরোল করুন।`
      : isRefunded
      ? `"${course?.title}" কোর্সটির পেমেন্ট রিফান্ড হওয়ায় ভিডিও ক্লাস, পরীক্ষা এবং লেকচার PDF অ্যাক্সেস স্বয়ংক্রিয়ভাবে বন্ধ করা হয়েছে।${
          accessMeta.revocationReason ? ` কারণ: ${accessMeta.revocationReason}` : ''
        }`
      : isRevoked
      ? `"${course?.title}" কোর্সটিতে আপনার অ্যাক্সেস বাতিল করা হয়েছে।${
          accessMeta.revocationReason ? ` কারণ: ${accessMeta.revocationReason}` : ''
        }`
      : `"${course?.title}" কোর্সের সকল ক্লাস, লেকচার PDF এবং লাইভ পরীক্ষা পেতে bKash, Nagad, ATM বা Bank-এর মাধ্যমে পেমেন্ট সম্পন্ন করুন (সাথে সাথে অটো আনলক হবে)।`;

    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
        <Navbar />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-xl w-full bg-white dark:bg-slate-900 p-10 md:p-12 rounded-3xl shadow-sm border border-slate-200 dark:border-slate-800 text-center">
            <div
              className={`w-20 h-20 rounded-2xl flex items-center justify-center mx-auto mb-6 text-white ${
                isRefunded || isRevoked
                  ? 'bg-red-600'
                  : isExpired
                  ? 'bg-amber-600'
                  : 'bg-slate-900 dark:bg-blue-600'
              }`}
            >
              {isRefunded || isRevoked ? (
                <ShieldAlert className="w-9 h-9 text-white" />
              ) : isExpired ? (
                <Clock className="w-9 h-9 text-white" />
              ) : (
                <Lock className="w-9 h-9 text-blue-400 dark:text-white" />
              )}
            </div>

            <p
              className={`text-xs font-bold mb-3 ${
                isRefunded || isRevoked
                  ? 'text-red-600 dark:text-red-400'
                  : isExpired
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-blue-600 dark:text-blue-400'
              }`}
            >
              {lockBadgeText}
            </p>

            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight mb-3">
              {lockHeading}
            </h2>

            <p className="text-slate-600 dark:text-slate-300 text-sm md:text-base max-w-md mx-auto leading-relaxed mb-5">
              {lockDescription}
            </p>

            {course && parseCoursePriceValue(course.price) > 0 && (
              <div className="mb-6">
                <CoursePriceDisplay
                  price={course.price}
                  originalPrice={course.originalPrice}
                  discountPercent={course.discountPercent}
                  courseType={course.courseType}
                  variant="detail"
                />
              </div>
            )}

            {lockedClassCount > 0 && (
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-7 flex items-center justify-center gap-2">
                <Lock className="w-3.5 h-3.5 text-amber-600" />
                {lockedClassCount} টি প্রাইভেট ক্লাস ও লেকচার শিট লক করা আছে
              </p>
            )}

            <div className="space-y-3">
              <button
                onClick={handleEnroll}
                disabled={enrolling}
                className="w-full bg-blue-600 text-white py-4 px-6 rounded-xl font-bold text-sm hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {enrolling ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isExpired || isRefunded || isRevoked ? (
                  <>
                    <RotateCcw className="w-4 h-4" />
                    <span>পুনরায় এনরোল করুন / Re-enroll</span>
                  </>
                ) : (
                  <>
                    <span>
                      {user ? 'পেমেন্ট ও এনরোল করুন (bKash / Nagad / ATM / Bank)' : 'Sign In & Enroll Now'}
                    </span>
                    <ChevronRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <button
                onClick={() => navigate('/dashboard/courses')}
                className="w-full bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 py-3.5 px-6 rounded-xl font-semibold text-sm hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors border border-slate-200 dark:border-slate-700"
              >
                আমার কোর্সসমূহ (My Courses)
              </button>
            </div>

            <div className="mt-8 pt-6 border-t border-slate-100 dark:border-slate-800 flex items-center justify-center gap-2 text-slate-500 dark:text-slate-400 text-xs font-medium">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>অটোমেটিক অ্যাক্সেস কন্ট্রোল · অ্যাডমিন অনুমোদনের প্রয়োজন নেই</span>
            </div>
          </div>
        </main>
        <Footer />
        <StudentAuthModal isOpen={isAuthOpen} onClose={() => setIsAuthOpen(false)} />
        {course && (
          <PaymentModal
            isOpen={isPaymentModalOpen}
            onClose={() => setIsPaymentModalOpen(false)}
            course={{
              id: course.id,
              title: course.title,
              price: course.price || '0',
              accessDurationDays: course.accessDurationDays,
            }}
            onSuccess={async () => {
              setIsPaymentModalOpen(false);
              await checkEnrollmentAndFetchData();
            }}
          />
        )}
      </div>
    );
  }

  const completedCount = Object.values(progress).filter(Boolean).length;
  const completionPct =
    lessons.length > 0 ? Math.round((completedCount / lessons.length) * 100) : 0;

  const selectedSubject = displaySubjects.find((s) => s.id === selectedSubjectId) || null;
  const selectedChapter =
    chaptersInSelectedSubject.find((c) => c.id === selectedChapterId) || null;

  const currentIdxInChapter = currentLesson
    ? lessonsInSelectedChapter.findIndex((l) => l.id === currentLesson.id)
    : -1;
  const nextLessonInChapter =
    currentIdxInChapter >= 0 && currentIdxInChapter + 1 < lessonsInSelectedChapter.length
      ? lessonsInSelectedChapter[currentIdxInChapter + 1]
      : null;

  const currentLessonPdfs = currentLesson
    ? materials.filter((m) => m.lesson_id === currentLesson.id)
    : [];
  const generalCoursePdfs = materials.filter((m) => !m.lesson_id);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <Navbar />

      <main className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        {/* Course Header & Progress Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => navigate('/dashboard/courses')}
              className="p-2.5 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors shrink-0"
              aria-label="Back to my courses"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
                  {course?.title}
                </h1>
                {accessMeta.expiresAt && (
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 whitespace-nowrap">
                    মেয়াদ: {formatBengaliDate(accessMeta.expiresAt)}
                  </span>
                )}
              </div>
              <p className="text-slate-500 dark:text-slate-400 text-xs font-medium mt-0.5 tabular-nums">
                {displaySubjects.length} বিষয় · {lessons.length} টি ক্লাস · অগ্রগতি{' '}
                {completionPct}%
              </p>
            </div>
          </div>

          {/* Separate Section Switcher: Class Section | Exam Section | EXTRA | Performance & Merit */}
          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl self-start md:self-auto">
            <button
              type="button"
              onClick={() => setActiveSection('CLASSES')}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'CLASSES'
                  ? 'bg-slate-900 dark:bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Video className="w-4 h-4" />
              <span>ক্লাস সেকশন</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('EXAMS')}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'EXAMS'
                  ? 'bg-slate-900 dark:bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <ClipboardCheck className="w-4 h-4" />
              <span>পরীক্ষা সেকশন</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('EXTRA')}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                activeSection === 'EXTRA'
                  ? 'bg-amber-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <FolderOpen className="w-4 h-4" />
              <span>EXTRA ({extras.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('PERFORMANCE')}
              className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'PERFORMANCE'
                  ? 'bg-slate-900 dark:bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              <span>পারফরম্যান্স ও মেরিট</span>
            </button>
          </div>
        </div>

        {/* Dedicated Course Entrance Portal Cards: Subject -> Chapter -> Class | Exam Portal | EXTRA Folder */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={() => setActiveSection('CLASSES')}
            className={`text-left p-5 rounded-2xl border transition-all flex items-center justify-between gap-4 ${
              activeSection === 'CLASSES'
                ? 'bg-gradient-to-r from-blue-600 to-indigo-700 border-blue-500 text-white shadow-lg shadow-blue-500/20'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white hover:border-blue-500'
            }`}
          >
            <div className="flex items-center gap-4 min-w-0">
              <div
                className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
                  activeSection === 'CLASSES'
                    ? 'bg-white/15 text-white'
                    : 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400'
                }`}
              >
                <BookMarked className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <p
                  className={`text-[10px] font-black uppercase tracking-widest ${
                    activeSection === 'CLASSES' ? 'text-blue-100' : 'text-blue-600 dark:text-blue-400'
                  }`}
                >
                  Subject → Chapter → Class
                </p>
                <h2 className="text-base sm:text-lg font-extrabold truncate">
                  বিষয়, অধ্যায় ও ক্লাস রুম
                </h2>
                <p
                  className={`text-xs mt-0.5 truncate tabular-nums ${
                    activeSection === 'CLASSES' ? 'text-blue-100/90' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {displaySubjects.length} বিষয় · {chapters.length} অধ্যায় · {lessons.length} ক্লাস
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => setActiveSection('EXAMS')}
            className={`text-left p-5 rounded-2xl border transition-all flex items-center justify-between gap-4 ${
              activeSection === 'EXAMS'
                ? 'bg-gradient-to-r from-indigo-600 to-violet-700 border-indigo-500 text-white shadow-lg shadow-indigo-500/20'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white hover:border-indigo-500'
            }`}
          >
            <div className="flex items-center gap-4 min-w-0">
              <div
                className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
                  activeSection === 'EXAMS'
                    ? 'bg-white/15 text-white'
                    : 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400'
                }`}
              >
                <ClipboardCheck className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <p
                  className={`text-[10px] font-black uppercase tracking-widest ${
                    activeSection === 'EXAMS' ? 'text-indigo-100' : 'text-indigo-600 dark:text-indigo-400'
                  }`}
                >
                  Dedicated Exam Portal
                </p>
                <h2 className="text-base sm:text-lg font-extrabold truncate">
                  লাইভ ও প্র্যাকটিস পরীক্ষা
                </h2>
                <p
                  className={`text-xs mt-0.5 truncate ${
                    activeSection === 'EXAMS' ? 'text-indigo-100/90' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  ২০০+ MCQ পরীক্ষা ও তাৎক্ষণিক ফলাফল
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => setActiveSection('EXTRA')}
            className={`text-left p-5 rounded-2xl border transition-all flex items-center justify-between gap-4 ${
              activeSection === 'EXTRA'
                ? 'bg-gradient-to-r from-amber-500 to-orange-600 border-amber-500 text-white shadow-lg shadow-amber-500/20'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white hover:border-amber-500'
            }`}
          >
            <div className="flex items-center gap-4 min-w-0">
              <div
                className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
                  activeSection === 'EXTRA'
                    ? 'bg-white/15 text-white'
                    : 'bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400'
                }`}
              >
                <FolderOpen className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <p
                  className={`text-[10px] font-black uppercase tracking-widest ${
                    activeSection === 'EXTRA' ? 'text-amber-100' : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  Course Folder
                </p>
                <h2 className="text-base sm:text-lg font-extrabold truncate">
                  EXTRA
                </h2>
                <p
                  className={`text-xs mt-0.5 truncate tabular-nums ${
                    activeSection === 'EXTRA' ? 'text-amber-100/90' : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {extras.length} টি অতিরিক্ত কনটেন্ট ও রিসোর্স
                </p>
              </div>
            </div>
            <ChevronRight className="w-5 h-5 shrink-0" />
          </button>
        </div>

        {/* Private Course Group Link & Auto-Generated OTP Panel */}
        {groupAccess && user && (
          <div className="rounded-2xl border border-blue-200/80 dark:border-blue-900/60 bg-white dark:bg-slate-900 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowGroupPanel((prev) => !prev)}
              className="w-full px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
            >
              <div className="flex flex-wrap items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                    প্রাইভেট FB / Telegram গ্রুপ ও ভেরিফিকেশন OTP
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    আপনার OTP: <span className="font-mono font-extrabold text-blue-600 dark:text-blue-400">{groupAccess.groupJoinCode || '------'}</span> · স্ট্যাটাস:{' '}
                    {groupAccess.groupVerificationStatus === 'APPROVED'
                      ? 'অনুমোদিত (Verified)'
                      : groupAccess.groupVerificationStatus === 'SUBMITTED'
                      ? 'যাচাইয়ের অপেক্ষায়'
                      : 'ভেরিফিকেশন বাকি'}
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400 shrink-0">
                <span>{showGroupPanel ? 'বন্ধ করুন' : 'গ্রুপ ও OTP খুলুন'}</span>
                <ChevronDown
                  className={`w-4 h-4 transition-transform ${showGroupPanel ? 'rotate-180' : ''}`}
                />
              </span>
            </button>

            {showGroupPanel && (
              <div className="px-5 pb-5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <CourseGroupAccessCard
                  userId={user.id}
                  compact
                  access={groupAccess}
                  onUpdated={(patch) =>
                    setGroupAccess((prev) => (prev ? { ...prev, ...patch } : prev))
                  }
                />
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            SECTION 1: CLASS SECTION (Course -> Subject -> Chapter -> Class)
           ============================================================ */}
        {activeSection === 'CLASSES' && (
          <div className="space-y-6">
            {/* Breadcrumb Navigation */}
            <nav
              aria-label="Course hierarchy breadcrumb"
              className="flex flex-wrap items-center gap-2 bg-white dark:bg-slate-900 px-4 py-3 rounded-2xl border border-slate-200 dark:border-slate-800 text-xs font-bold"
            >
              <button
                type="button"
                onClick={() => {
                  setSelectedSubjectId(null);
                  setSelectedChapterId(null);
                  setCurrentLesson(null);
                }}
                className={`flex items-center gap-1.5 transition-colors ${
                  !selectedSubjectId
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <BookMarked className="w-3.5 h-3.5" />
                <span>বিষয়সমূহ (Subjects)</span>
              </button>

              {selectedSubject && (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedChapterId(null);
                      setCurrentLesson(null);
                    }}
                    className={`transition-colors ${
                      selectedSubjectId && !selectedChapterId
                        ? 'text-blue-600 dark:text-blue-400'
                        : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {selectedSubject.title}
                  </button>
                </>
              )}

              {selectedChapter && (
                <>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-blue-600 dark:text-blue-400">
                    {selectedChapter.title}
                  </span>
                </>
              )}
            </nav>

            {/* LEVEL 1: SUBJECTS GRID (Never shows classes directly on course open!) */}
            {!selectedSubjectId && (
              <div className="space-y-4">
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                    প্রথমে বিষয় নির্বাচন করুন (Select a Subject)
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5">
                    বিষয়ে ক্লিক করলে ওই বিষয়ের অধ্যায়সমূহ এবং অধ্যায়ে ক্লিক করলে ক্লাস ও নোট PDF দেখতে পাবেন।
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {displaySubjects.map((sub, idx) => {
                    const stats = getSubjectStats(sub.id);
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => {
                          setSelectedSubjectId(sub.id);
                          setSelectedChapterId(null);
                          setCurrentLesson(null);
                        }}
                        className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 hover:border-blue-500 dark:hover:border-blue-500 hover:shadow-md transition-all group flex flex-col justify-between gap-5"
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="w-11 h-11 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center font-extrabold text-sm tabular-nums">
                              {String(idx + 1).padStart(2, '0')}
                            </div>
                            <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all" />
                          </div>
                          <div>
                            <h3 className="text-lg font-extrabold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                              {sub.title}
                            </h3>
                            {sub.description && (
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                {sub.description}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center gap-3 text-xs font-bold text-slate-600 dark:text-slate-400 tabular-nums">
                          <span>{stats.chapterCount} অধ্যায়</span>
                          <span aria-hidden="true">&middot;</span>
                          <span>{stats.lessonCount} ক্লাস</span>
                          {stats.pdfCount > 0 && (
                            <>
                              <span aria-hidden="true">&middot;</span>
                              <span className="text-blue-600 dark:text-blue-400">
                                {stats.pdfCount} PDF
                              </span>
                            </>
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {/* Always-present EXTRA Folder inside every course */}
                  <button
                    type="button"
                    onClick={() => setActiveSection('EXTRA')}
                    className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/70 p-6 hover:border-amber-500 dark:hover:border-amber-500 hover:shadow-md transition-all group flex flex-col justify-between gap-5"
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="w-11 h-11 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center font-extrabold text-sm">
                          <FolderOpen className="w-5 h-5" />
                        </div>
                        <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-amber-600 group-hover:translate-x-0.5 transition-all" />
                      </div>
                      <div>
                        <h3 className="text-lg font-extrabold text-slate-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">
                          EXTRA
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          অতিরিক্ত সল্যুশন ক্লাস, সাজেশন PDF, লিংক ও বিশেষ নোটস
                        </p>
                      </div>
                    </div>

                    <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center gap-3 text-xs font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                      <span>{extras.length} টি আইটেম</span>
                    </div>
                  </button>
                </div>

                {/* Course-wide General Materials & Progress Summary */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 pt-2">
                  <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-200 mb-2 tabular-nums">
                      <span>কোর্স অগ্রগতি (Course Progress)</span>
                      <span>{completionPct}%</span>
                    </div>
                    <div className="w-full bg-slate-100 dark:bg-slate-800 h-2 rounded-full overflow-hidden mb-4">
                      <div
                        className="h-full bg-blue-600 transition-all duration-500"
                        style={{ width: `${completionPct}%` }}
                      />
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      মোট {lessons.length} টি ক্লাসের মধ্যে {completedCount} টি সম্পন্ন হয়েছে।
                    </p>
                  </div>

                  {generalCoursePdfs.length > 0 && (
                    <div className="lg:col-span-2 bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
                      <div className="flex items-center justify-between">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                          <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                          কোর্সের সাধারণ লেকচার PDF ({generalCoursePdfs.length} টি)
                        </h3>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {generalCoursePdfs.map((mat) => (
                          <a
                            key={mat.id}
                            href={mat.downloadUrl || '#'}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-blue-400 bg-slate-50/50 dark:bg-slate-800/50 transition-colors"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                                <FileText className="w-4 h-4" />
                              </div>
                              <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                {mat.title}
                              </span>
                            </div>
                            <Download className="w-4 h-4 text-slate-400 shrink-0" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* LEVEL 2: CHAPTERS GRID FOR SELECTED SUBJECT */}
            {selectedSubjectId && !selectedChapterId && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                      {selectedSubject?.title} — অধ্যায়সমূহ (Chapters)
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-0.5">
                      যেকোনো একটি অধ্যায় নির্বাচন করে সেই অধ্যায়ের ক্লাস ও নোট PDF দেখুন।
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedSubjectId(null)}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 self-start"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    সব বিষয়ে ফিরে যান
                  </button>
                </div>

                {chaptersInSelectedSubject.length === 0 ? (
                  <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-12 text-center">
                    <FolderOpen className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
                    <p className="font-bold text-slate-600 dark:text-slate-300">
                      এই বিষয়ে এখনো কোনো অধ্যায় বা ক্লাস যোগ করা হয়নি।
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {chaptersInSelectedSubject.map((ch, idx) => {
                      const chLessons = getChapterLessons(ch.id);
                      const chLessonIds = new Set(chLessons.map((l) => l.id));
                      const chCompleted = chLessons.filter((l) => progress[l.id]).length;
                      const chPdfs = materials.filter(
                        (m) => m.lesson_id && chLessonIds.has(m.lesson_id)
                      ).length;

                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => openChapter(ch.id)}
                          className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 hover:border-blue-500 dark:hover:border-blue-500 hover:shadow-md transition-all group flex flex-col justify-between gap-4"
                        >
                          <div className="space-y-3">
                            <div className="flex items-center justify-between">
                              <span className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-extrabold tabular-nums">
                                অধ্যায় {idx + 1}
                              </span>
                              <ChevronRight className="w-5 h-5 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all" />
                            </div>
                            <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                              {ch.title}
                            </h3>
                          </div>

                          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs font-bold text-slate-600 dark:text-slate-400 tabular-nums">
                            <span>
                              {chLessons.length} টি ক্লাস
                              {chPdfs > 0 ? ` · ${chPdfs} PDF` : ''}
                            </span>
                            <span className="text-emerald-600 dark:text-emerald-400">
                              {chCompleted}/{chLessons.length} সম্পন্ন
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* LEVEL 3: CHAPTER'S CLASSES + VIDEO PLAYER + CLASS NOTE PDFs */}
            {selectedSubjectId && selectedChapterId && (
              <div className="space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
                      {selectedChapter?.title}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {selectedSubject?.title} · {lessonsInSelectedChapter.length} টি ক্লাস
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedChapterId(null);
                        setCurrentLesson(null);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      অধ্যায়সমূহে ফিরুন
                    </button>

                    {nextLessonInChapter && (
                      <button
                        onClick={() => setCurrentLesson(nextLessonInChapter)}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors whitespace-nowrap"
                      >
                        পরবর্তী ক্লাস <SkipForward className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
                  {/* Main Video Player + Class Note PDFs */}
                  <div className="lg:col-span-2 space-y-5">
                    <CourseVideoPlayer
                      lesson={currentLesson}
                      userId={user?.id}
                      nextLesson={nextLessonInChapter}
                      isCompleted={
                        currentLesson ? Boolean(progress[currentLesson.id]) : false
                      }
                      onSelectNextLesson={() => {
                        if (nextLessonInChapter) setCurrentLesson(nextLessonInChapter);
                      }}
                      onAutoComplete={(lessonId) => markLessonCompleted(lessonId, true)}
                    />

                    {/* Lesson Details Card */}
                    <div className="bg-white dark:bg-slate-900 p-6 sm:p-8 rounded-2xl border border-slate-200 dark:border-slate-800">
                      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                        <div>
                          <h3 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight mb-1.5">
                            {currentLesson?.title || 'Select a class'}
                          </h3>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-medium tabular-nums">
                            <span>Duration: {currentLesson?.duration || '15:00'}</span>
                            <span aria-hidden="true">&middot;</span>
                            <span>
                              Class {currentIdxInChapter >= 0 ? currentIdxInChapter + 1 : 1}{' '}
                              of {lessonsInSelectedChapter.length}
                            </span>
                          </div>
                          {currentLesson?.notes && (
                            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                              {currentLesson.notes}
                            </p>
                          )}
                        </div>

                        {currentLesson && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setPlayerSidebarTab('STUDY_BUDDY')}
                              className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl font-semibold text-xs bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors whitespace-nowrap"
                            >
                              <Sparkles className="w-4 h-4" />
                              Ask AI Study Buddy
                            </button>
                            <button
                              onClick={() => toggleLessonCompletion(currentLesson.id)}
                              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-semibold text-xs transition-colors whitespace-nowrap ${
                                progress[currentLesson.id]
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-slate-900 dark:bg-blue-600 text-white hover:bg-slate-800'
                              }`}
                            >
                              {progress[currentLesson.id] ? (
                                <>
                                  <CheckCircle className="w-4 h-4" /> Completed
                                </>
                              ) : (
                                <>
                                  <Plus className="w-4 h-4" /> Mark as Complete
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Class Note PDFs Section (specific to active class + general course PDFs) */}
                    <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                          <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                          ক্লাস নোট ও লেকচার PDF
                        </h3>

                        {isAdmin && currentLesson && (
                          <button
                            type="button"
                            onClick={() => setShowQuickPdfUpload((v) => !v)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-xs font-bold"
                          >
                            <Upload className="w-3.5 h-3.5" />
                            ক্লাস নোট PDF আপলোড করুন
                          </button>
                        )}
                      </div>

                      {quickPdfFeedback && (
                        <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                          {quickPdfFeedback}
                        </p>
                      )}

                      {isAdmin && showQuickPdfUpload && currentLesson && (
                        <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2.5">
                          <input
                            type="text"
                            value={quickPdfTitle}
                            onChange={(e) => setQuickPdfTitle(e.target.value)}
                            placeholder="ক্লাস নোট PDF এর শিরোনাম..."
                            className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white rounded-lg text-xs font-semibold outline-none"
                          />
                          <label className="flex items-center justify-center gap-2 border-2 border-dashed border-blue-300 dark:border-blue-700 bg-white dark:bg-slate-900 rounded-lg py-2.5 px-4 cursor-pointer text-xs font-bold text-blue-600 dark:text-blue-400">
                            {quickPdfUploading ? (
                              <>
                                <Loader2 className="w-4 h-4 animate-spin" />
                                <span>আপলোড হচ্ছে...</span>
                              </>
                            ) : (
                              <>
                                <Upload className="w-4 h-4" />
                                <span>এই ক্লাসের জন্য PDF ফাইল সিলেক্ট করুন (.pdf)</span>
                              </>
                            )}
                            <input
                              type="file"
                              accept=".pdf,application/pdf"
                              className="hidden"
                              disabled={quickPdfUploading}
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                e.target.value = '';
                                handleQuickClassPdfUpload(f);
                              }}
                            />
                          </label>
                        </div>
                      )}

                      {currentLessonPdfs.length === 0 && generalCoursePdfs.length === 0 ? (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          এই ক্লাসের সাথে এখনো কোনো PDF নোট যুক্ত করা হয়নি।
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {[...currentLessonPdfs, ...generalCoursePdfs].map((mat) => (
                            <a
                              key={mat.id}
                              href={mat.downloadUrl || '#'}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center justify-between gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-blue-400 bg-slate-50/50 dark:bg-slate-800/50 transition-colors"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                                  <FileText className="w-4 h-4" />
                                </div>
                                <div className="min-w-0">
                                  <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                                    {mat.title}
                                  </p>
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {mat.lesson_id === currentLesson?.id
                                      ? 'এই ক্লাসের নোট PDF'
                                      : 'কোর্স লেকচার শিট'}
                                  </p>
                                </div>
                              </div>
                              <Download className="w-4 h-4 text-slate-400 shrink-0" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right Sidebar: Playlist | AI Study Buddy */}
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-1.5 p-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl">
                      <button
                        type="button"
                        onClick={() => setPlayerSidebarTab('PLAYLIST')}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                          playerSidebarTab === 'PLAYLIST'
                            ? 'bg-slate-900 dark:bg-blue-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" />
                        <span>ক্লাস তালিকা ({lessonsInSelectedChapter.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPlayerSidebarTab('STUDY_BUDDY')}
                        className={`py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                          playerSidebarTab === 'STUDY_BUDDY'
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>AI Study Buddy</span>
                      </button>
                    </div>

                    {playerSidebarTab === 'STUDY_BUDDY' && user && courseId ? (
                      <StudyBuddyChat
                        courseId={courseId}
                        userId={user.id}
                        courseTitle={course?.title || 'Course'}
                        subjectTitle={selectedSubject?.title}
                        chapterTitle={selectedChapter?.title}
                        lessonId={currentLesson?.id}
                        lessonTitle={currentLesson?.title}
                        lessonDuration={currentLesson?.duration}
                        lessonNotes={currentLesson?.notes}
                        materialTitles={currentLessonPdfs.map((m) => m.title)}
                      />
                    ) : (
                    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[650px]">
                      <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                        <h3 className="font-bold text-slate-900 dark:text-white text-sm truncate">
                          {selectedChapter?.title}
                        </h3>
                        <span className="text-xs font-medium text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                          {lessonsInSelectedChapter.length} টি ক্লাস
                        </span>
                      </div>

                      <div className="flex-1 overflow-y-auto p-4 space-y-2">
                        {lessonsInSelectedChapter.map((lesson, idx) => {
                          const active = currentLesson?.id === lesson.id;
                          const isMissing = lesson.fileExists === false;
                          const hasPdf = materials.some((m) => m.lesson_id === lesson.id);

                          return (
                            <button
                              key={lesson.id}
                              onClick={() => setCurrentLesson(lesson)}
                              className={`w-full flex items-start gap-3 p-3.5 rounded-xl transition-colors border text-left ${
                                active
                                  ? 'bg-blue-600 border-blue-600 text-white'
                                  : 'bg-white dark:bg-slate-800/60 border-slate-100 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 text-slate-800 dark:text-slate-100'
                              }`}
                            >
                              <div
                                className={`mt-0.5 shrink-0 w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs tabular-nums ${
                                  active
                                    ? 'bg-white/20 text-white'
                                    : 'bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {idx + 1}
                              </div>
                              <div className="flex-1 min-w-0">
                                <h4 className="font-semibold text-sm leading-snug truncate">
                                  {lesson.title}
                                </h4>
                                <p
                                  className={`text-xs mt-0.5 tabular-nums ${
                                    active
                                      ? 'text-white/80'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {lesson.duration}
                                  {hasPdf ? ' · PDF Note' : ''}
                                  {isMissing ? ' · File Missing' : ''}
                                </p>
                              </div>
                              <div
                                className={`shrink-0 mt-0.5 ${
                                  active
                                    ? 'text-white'
                                    : isMissing
                                    ? 'text-amber-500'
                                    : progress[lesson.id]
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-slate-300 dark:text-slate-600'
                                }`}
                              >
                                {isMissing ? (
                                  <AlertTriangle className="w-4 h-4" />
                                ) : progress[lesson.id] || active ? (
                                  <CheckCircle2 className="w-4 h-4" />
                                ) : (
                                  <PlayCircle className="w-4 h-4" />
                                )}
                              </div>
                            </button>
                          );
                        })}

                        {lessonsInSelectedChapter.length === 0 && (
                          <p className="text-center py-10 text-slate-400 text-sm">
                            এই অধ্যায়ে এখনো কোনো ক্লাস নেই।
                          </p>
                        )}
                      </div>
                    </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            SECTION 2: EXAM SECTION (Live & Practice)
           ============================================================ */}
        {activeSection === 'EXAMS' && user && courseId && (
          <CourseExamSection
            courseId={courseId}
            user={user}
            subjectMap={subjectNameMap}
            initialExamId={examIdParam}
            onOpenMeritBoard={() => setActiveSection('PERFORMANCE')}
          />
        )}

        {/* ============================================================
            SECTION 2.5: EXTRA FOLDER (Inside Every Course)
           ============================================================ */}
        {activeSection === 'EXTRA' && (() => {
          const extraVideos = extras.filter((item) => item.type === 'video');
          const extraPdfs = extras.filter((item) => item.type === 'pdf');
          const extraLinks = extras.filter((item) => item.type === 'link');
          const extraNotes = extras.filter((item) => item.type === 'note');
          const activeVideoItem =
            selectedExtraVideo && extraVideos.some((v) => v.id === selectedExtraVideo.id)
              ? selectedExtraVideo
              : extraVideos[0] || null;
          const activePlayerLesson: PlayerLesson | null = activeVideoItem
            ? {
                id: activeVideoItem.id,
                title: activeVideoItem.title,
                videoUrl: activeVideoItem.streamUrl || activeVideoItem.url || '',
                video_source: activeVideoItem.video_source,
                mimeType: activeVideoItem.mimeType || activeVideoItem.mime_type,
                duration: activeVideoItem.duration || '10:00',
                notes: activeVideoItem.description,
                order_index: 1,
                fileExists: activeVideoItem.fileExists,
              }
            : null;

          return (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-12 h-12 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <FolderOpen className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white truncate">
                      EXTRA ফোল্ডার — {course?.title}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                      {extraVideos.length} ভিডিও · {extraPdfs.length} PDF · {extraLinks.length} লিংক ·{' '}
                      {extraNotes.length} নোট
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSection('CLASSES')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold self-start sm:self-auto whitespace-nowrap shrink-0"
                >
                  <ArrowLeft className="w-4 h-4" />
                  ক্লাস সেকশনে ফিরুন
                </button>
              </div>

              {extras.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-14 text-center space-y-2">
                  <FolderOpen className="w-12 h-12 text-amber-400/70 mx-auto" />
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    EXTRA ফোল্ডারটি বর্তমানে খালি আছে
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    এই কোর্সের জন্য অতিরিক্ত ক্লাস ভিডিও, সাজেশন PDF, গুরুত্বপূর্ণ লিংক বা নোট যুক্ত করা হলে এখানেই দেখতে পাবেন।
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  {/* Extra Videos */}
                  {extraVideos.length > 0 && (
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                      <div className="lg:col-span-2 space-y-4">
                        <CourseVideoPlayer
                          lesson={activePlayerLesson}
                          userId={user?.id}
                        />
                        {activeVideoItem && (
                          <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800">
                            <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">
                              {activeVideoItem.title}
                            </h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                              EXTRA Video · {activeVideoItem.duration || '10:00'}
                            </p>
                            {activeVideoItem.description && (
                              <p className="text-sm text-slate-600 dark:text-slate-300 mt-3 leading-relaxed">
                                {activeVideoItem.description}
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                          <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                            <Film className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                            অতিরিক্ত ভিডিও ({extraVideos.length})
                          </h3>
                        </div>
                        <div className="p-3 space-y-2 max-h-[500px] overflow-y-auto">
                          {extraVideos.map((vid, idx) => {
                            const isActive = activeVideoItem?.id === vid.id;
                            return (
                              <button
                                key={vid.id}
                                type="button"
                                onClick={() => setSelectedExtraVideo(vid)}
                                className={`w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-colors ${
                                  isActive
                                    ? 'bg-amber-600 border-amber-600 text-white'
                                    : 'bg-slate-50/70 dark:bg-slate-800/60 border-slate-100 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:border-amber-400'
                                }`}
                              >
                                <span
                                  className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 tabular-nums ${
                                    isActive
                                      ? 'bg-white/20 text-white'
                                      : 'bg-white dark:bg-slate-700 text-slate-600 dark:text-slate-200'
                                  }`}
                                >
                                  {idx + 1}
                                </span>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-bold truncate">{vid.title}</p>
                                  <p
                                    className={`text-xs mt-0.5 tabular-nums ${
                                      isActive ? 'text-white/80' : 'text-slate-500 dark:text-slate-400'
                                    }`}
                                  >
                                    {vid.duration || '10:00'}
                                  </p>
                                </div>
                                <PlayCircle className="w-4 h-4 shrink-0" />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Extra PDFs */}
                  {extraPdfs.length > 0 && (
                    <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        EXTRA PDF ও সাজেশন শিট ({extraPdfs.length} টি)
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {extraPdfs.map((pdf) => (
                          <a
                            key={pdf.id}
                            href={pdf.downloadUrl || pdf.url || '#'}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-amber-500 bg-slate-50/50 dark:bg-slate-800/50 transition-colors"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-9 h-9 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                                <FileText className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                  {pdf.title}
                                </p>
                                {pdf.description && (
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                    {pdf.description}
                                  </p>
                                )}
                              </div>
                            </div>
                            <Download className="w-4 h-4 text-slate-400 shrink-0" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Extra Links */}
                  {extraLinks.length > 0 && (
                    <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <ExternalLink className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        গুরুত্বপূর্ণ লিংক ({extraLinks.length} টি)
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {extraLinks.map((lnk) => (
                          <a
                            key={lnk.id}
                            href={lnk.url || '#'}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-amber-500 bg-slate-50/50 dark:bg-slate-800/50 transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                {lnk.title}
                              </p>
                              {lnk.description && (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                  {lnk.description}
                                </p>
                              )}
                            </div>
                            <ExternalLink className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Extra Notes */}
                  {extraNotes.length > 0 && (
                    <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
                      <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <StickyNote className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        বিশেষ নোট ও নির্দেশনা ({extraNotes.length} টি)
                      </h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {extraNotes.map((note) => (
                          <div
                            key={note.id}
                            className="p-5 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/20 space-y-2"
                          >
                            <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">
                              {note.title}
                            </h4>
                            {note.description && (
                              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">
                                {note.description}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* ============================================================
            SECTION 3: PERFORMANCE & AUTOMATIC LIVE MERIT BOARD
           ============================================================ */}
        {activeSection === 'PERFORMANCE' && user && courseId && (
          <CoursePerformanceSection
            courseId={courseId}
            userId={user.id}
            subjectMap={subjectNameMap}
          />
        )}
      </main>

      <Footer />

      {course && (
        <PaymentModal
          isOpen={isPaymentModalOpen}
          onClose={() => setIsPaymentModalOpen(false)}
          course={{
            id: course.id,
            title: course.title,
            price: course.price || '0',
            accessDurationDays: course.accessDurationDays,
          }}
          onSuccess={async () => {
            setIsPaymentModalOpen(false);
            await checkEnrollmentAndFetchData();
          }}
        />
      )}
    </div>
  );
}
