import express, { type NextFunction, type Request, type Response } from 'express';
import {
  type AdminRole,
  approveAdminEmail,
  blockAdminEmail,
  checkLoginRateLimit,
  clearFailedLoginAttempts,
  createEmailOtpChallenge,
  getAdminEmailRole,
  getPrimarySuperAdminEmail,
  hashPassword,
  isAdminEmailApproved,
  isAdminEmailBlocked,
  isInitialSetupRequired,
  isSmtpConfigured,
  loadAdminAuthConfig,
  maskEmail,
  normalizeEmail,
  recordBlockedAdminAttempt,
  recordFailedLoginAttempt,
  removeAdminEmailEntry,
  resendEmailOtpChallenge,
  revokeAdminSessionToken,
  saveAdminAuthConfig,
  signAdminSessionToken,
  updateAdminEmailRole,
  verifyAdminCredentials,
  verifyAdminSessionToken,
  verifyEmailOtpChallenge,
} from './authStore.ts';
import { toPublicStudentUser, verifyStudentQrTokenAndLookup } from '../students/authStore.ts';
import { getCourseFromCatalog, getUserEnrollments } from '../payments/store.ts';

const ADMIN_COOKIE_NAME = 'uop_admin_token';

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function extractAdminToken(req: Request): string | null {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[ADMIN_COOKIE_NAME] || null;
}

function isSameOriginMutation(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || '')
    .split(',')[0]
    .trim();
  if (!host) return false;
  try {
    const parsedOrigin = new URL(String(origin));
    return parsedOrigin.host === host;
  } catch {
    return false;
  }
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = String(req.headers.authorization || '');
  const hasBearer = authHeader.startsWith('Bearer ') && authHeader.slice(7).trim().length > 0;

  if (!hasBearer && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    if (!isSameOriginMutation(req)) {
      return res.status(403).json({ error: 'Cross-origin mutation blocked' });
    }
  }

  const token = extractAdminToken(req);
  const session = verifyAdminSessionToken(token);
  if (!session) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }
  if (!isAdminEmailApproved(session.email) || isAdminEmailBlocked(session.email)) {
    return res.status(403).json({
      error: 'এই ইমেইলটির অ্যাডমিন অ্যাক্সেস ব্লক বা বাতিল করা হয়েছে।',
      blocked: true,
    });
  }
  (req as any).adminSession = session;
  return next();
}

export function requireFullAdminAuth(req: Request, res: Response, next: NextFunction) {
  return requireAdminAuth(req, res, () => {
    const session = (req as any).adminSession;
    if (!session || session.role !== 'FULL_ADMIN') {
      return res.status(403).json({
        error: 'এই অংশে প্রবেশের অনুমতি নেই। আপনার অ্যাকাউন্ট শুধুমাত্র QR Scanner ব্যবহারের জন্য অনুমোদিত।',
        roleRestricted: true,
      });
    }
    return next();
  });
}

function setAdminSessionCookie(res: Response, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(
      token
    )}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=43200`
  );
}

function clearAdminSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
  );
}

export function createAdminAuthRouter() {
  const router = express.Router();

  // Status check (whether first-run setup is needed + masked primary email)
  router.get('/status', (_req: Request, res: Response) => {
    const cfg = loadAdminAuthConfig();
    const effectiveEmail = getPrimarySuperAdminEmail(cfg);
    res.setHeader('Cache-Control', 'no-store, private');
    return res.json({
      setupRequired: isInitialSetupRequired(),
      emailVerificationEnabled: cfg.emailVerificationEnabled,
      smtpConfigured: isSmtpConfigured(),
      maskedEmail: maskEmail(effectiveEmail),
      usernameHint: process.env.ADMIN_USERNAME?.trim() || cfg.username,
      approvedCount: cfg.approvedEmails.length,
    });
  });

  // Restore session silently from Authorization Bearer or HttpOnly cookie
  router.get('/session', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, private');
    const token = extractAdminToken(req);
    const session = verifyAdminSessionToken(token);
    if (!session || !token) {
      return res.json({ authenticated: false, admin: null, token: null });
    }
    const cfg = loadAdminAuthConfig();
    return res.json({
      authenticated: true,
      token,
      admin: {
        id: 'admin-01',
        username: session.username,
        email: session.email,
        name: session.name,
        role: session.role,
        emailVerificationEnabled: cfg.emailVerificationEnabled,
        smtpConfigured: isSmtpConfigured(),
      },
    });
  });

  // One-time first-run admin credential claim (locked forever once claimed or env passcode set)
  router.post('/setup', async (req: Request, res: Response) => {
    try {
      if (!isInitialSetupRequired()) {
        return res.status(403).json({
          error: 'Admin credentials are already configured.',
        });
      }

      const username = String(req.body?.username || 'admin').trim();
      const adminEmail = normalizeEmail(req.body?.adminEmail);
      const password = String(req.body?.password || '');

      if (!username || username.length < 3) {
        return res.status(400).json({ error: 'Admin username must be at least 3 characters.' });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
        return res.status(400).json({ error: 'Please provide a valid verification email address.' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      }

      const prev = loadAdminAuthConfig();
      const nextCfg = {
        ...prev,
        username,
        passwordHash: hashPassword(password),
        adminEmail,
        approvedEmails: Array.from(new Set([...prev.approvedEmails, adminEmail])),
        blockedEmails: prev.blockedEmails.filter((e) => e !== adminEmail),
        emailVerificationEnabled: true,
        updatedAt: new Date().toISOString(),
      };
      saveAdminAuthConfig(nextCfg);

      const challenge = await createEmailOtpChallenge(username, adminEmail);
      return res.json({
        setupCompleted: true,
        requiresEmailVerification: true,
        ...challenge,
      });
    } catch (err) {
      console.error('[Admin Setup Error]', err);
      return res.status(500).json({ error: 'Failed to initialize admin security.' });
    }
  });

  // Step 1: Verify approved email allowlist FIRST (immediate block for unapproved emails), then credentials -> OTP
  router.post('/login', async (req: Request, res: Response) => {
    try {
      const clientIp = req.ip || 'unknown';
      const rate = checkLoginRateLimit(clientIp);
      if (!rate.allowed) {
        return res.status(429).json({
          error: `অনেকবার ভুল চেষ্টার কারণে সাময়িকভাবে ব্লক করা হয়েছে। ${rate.retryAfterSec} সেকেন্ড পর চেষ্টা করুন।`,
        });
      }

      if (isInitialSetupRequired()) {
        return res.status(400).json({
          error: 'Initial admin security setup is required first.',
          setupRequired: true,
        });
      }

      const email = normalizeEmail(req.body?.email);
      const username = String(req.body?.username || '').trim();
      const password = String(req.body?.password || '');

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({
          error: 'অনুগ্রহ করে অনুমোদিত অ্যাডমিন ইমেইল ঠিকানা লিখুন।',
        });
      }

      // STRICT ALLOWLIST GATE: Immediately block & log any email not explicitly approved by Admin
      if (isAdminEmailBlocked(email) || !isAdminEmailApproved(email)) {
        recordBlockedAdminAttempt(
          email,
          username || 'unknown',
          clientIp,
          'Unapproved email attempted admin entrance'
        );
        return res.status(403).json({
          blocked: true,
          approvalRequired: true,
          error:
            'এই ইমেইলটি অ্যাডমিন কর্তৃক অনুমোদিত নয়। অ্যাডমিন অনুমোদন না দেওয়া পর্যন্ত আপনার অ্যাক্সেস সাথে সাথে ব্লক করা হয়েছে।',
        });
      }

      if (!verifyAdminCredentials(username, password)) {
        recordFailedLoginAttempt(clientIp);
        return res.status(401).json({
          error: 'Invalid Admin ID or Key Code.',
        });
      }

      clearFailedLoginAttempts(clientIp);
      const cfg = loadAdminAuthConfig();

      if (!cfg.emailVerificationEnabled) {
        const { token, session } = signAdminSessionToken(username, email);
        setAdminSessionCookie(res, token);
        return res.json({
          authenticated: true,
          requiresEmailVerification: false,
          token,
          admin: {
            id: 'admin-01',
            username: session.username,
            email: session.email,
            name: session.name,
            role: session.role,
          },
        });
      }

      const challenge = await createEmailOtpChallenge(username, email);
      return res.json({
        authenticated: false,
        requiresEmailVerification: true,
        ...challenge,
      });
    } catch (err) {
      console.error('[Admin Login Error]', err);
      return res.status(500).json({ error: 'Failed to verify credentials or send email code.' });
    }
  });

  // Step 2: Verify 6-digit Email OTP -> issue server-signed admin token
  router.post('/verify-email', (req: Request, res: Response) => {
    const challengeId = String(req.body?.challengeId || '').trim();
    const code = String(req.body?.code || '').trim();

    if (!challengeId || !code) {
      return res
        .status(400)
        .json({ error: 'Challenge ID and 6-digit verification code are required.' });
    }

    const result = verifyEmailOtpChallenge(challengeId, code);
    if ('error' in result) {
      return res.status(401).json({ error: result.error });
    }

    if (!isAdminEmailApproved(result.email) || isAdminEmailBlocked(result.email)) {
      return res.status(403).json({
        blocked: true,
        error: 'এই ইমেইলটি অ্যাডমিন কর্তৃক অনুমোদিত নয় বা ব্লক করা হয়েছে।',
      });
    }

    const { token, session } = signAdminSessionToken(result.username, result.email);
    setAdminSessionCookie(res, token);
    res.setHeader('Cache-Control', 'no-store, private');
    return res.json({
      authenticated: true,
      token,
      admin: {
        id: 'admin-01',
        username: session.username,
        email: session.email,
        name: session.name,
        role: session.role,
      },
    });
  });

  // Resend 6-digit Email OTP
  router.post('/resend-otp', async (req: Request, res: Response) => {
    try {
      const challengeId = String(req.body?.challengeId || '').trim();
      if (!challengeId) {
        return res.status(400).json({ error: 'challengeId is required' });
      }
      const outcome = await resendEmailOtpChallenge(challengeId);
      if (!outcome.ok) {
        return res.status(429).json({ error: outcome.error });
      }
      return res.json(outcome);
    } catch (err) {
      console.error('[Admin Resend OTP Error]', err);
      return res.status(500).json({ error: 'Failed to resend verification email.' });
    }
  });

  // Logout
  router.post('/logout', (req: Request, res: Response) => {
    const token = extractAdminToken(req);
    revokeAdminSessionToken(token);
    clearAdminSessionCookie(res);
    return res.json({ loggedOut: true });
  });

  // Student ID Card QR Code Verification (Accessible to both FULL_ADMIN & QR_SCANNER roles)
  router.post('/qr/verify', requireAdminAuth, (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, private');
    const rawQr = String(req.body?.qrPayload || req.body?.token || '').trim();
    if (!rawQr) {
      return res.status(400).json({ valid: false, error: 'QR কোড ডেটা পাওয়া যায়নি।' });
    }

    const result = verifyStudentQrTokenAndLookup(rawQr);
    if (!result.ok) {
      const status = 'code' in result && result.code === 'NOT_FOUND' ? 404 : 400;
      return res.status(status).json({
        valid: false,
        code: 'code' in result ? result.code : 'INVALID_FORMAT',
        error: 'error' in result ? result.error : 'QR কোড যাচাই করা যায়নি।',
      });
    }

    const publicStudent = toPublicStudentUser(result.student);
    const activeEnrollments = getUserEnrollments(result.student.id).map((enr) => {
      const course = getCourseFromCatalog(enr.courseId);
      return {
        courseId: enr.courseId,
        courseTitle: course?.title || enr.courseId,
        enrolledAt: enr.enrolledAt,
        expiresAt: enr.expiresAt,
      };
    });

    return res.json({
      valid: true,
      student: publicStudent,
      enrollments: activeEnrollments,
      verifiedAt: new Date().toISOString(),
    });
  });

  // Access Control Allowlist & Blocked Attempts (Protected - FULL_ADMIN ONLY)
  router.get('/access-control', requireFullAdminAuth, (_req: Request, res: Response) => {
    const cfg = loadAdminAuthConfig();
    res.setHeader('Cache-Control', 'no-store, private');
    return res.json({
      primaryEmail: getPrimarySuperAdminEmail(cfg),
      approvedEmails: cfg.approvedEmails,
      adminRoles: cfg.adminRoles || {},
      blockedEmails: cfg.blockedEmails,
      accessRequests: cfg.accessRequests,
    });
  });

  router.post('/approve-email', requireFullAdminAuth, (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email);
    const role: AdminRole = req.body?.role === 'QR_SCANNER' ? 'QR_SCANNER' : 'FULL_ADMIN';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'সঠিক ইমেইল ঠিকানা দিন।' });
    }
    const updated = approveAdminEmail(email, role);
    return res.json({
      approved: true,
      primaryEmail: getPrimarySuperAdminEmail(updated),
      approvedEmails: updated.approvedEmails,
      adminRoles: updated.adminRoles || {},
      blockedEmails: updated.blockedEmails,
      accessRequests: updated.accessRequests,
    });
  });

  router.patch('/access-role', requireFullAdminAuth, (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email);
    const role: AdminRole = req.body?.role === 'QR_SCANNER' ? 'QR_SCANNER' : 'FULL_ADMIN';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'সঠিক ইমেইল ঠিকানা দিন।' });
    }
    const outcome = updateAdminEmailRole(email, role);
    if (!outcome.ok || !outcome.config) {
      return res.status(400).json({ error: outcome.error || 'রোল পরিবর্তন করা যায়নি।' });
    }
    return res.json({
      updated: true,
      primaryEmail: getPrimarySuperAdminEmail(outcome.config),
      approvedEmails: outcome.config.approvedEmails,
      adminRoles: outcome.config.adminRoles || {},
      blockedEmails: outcome.config.blockedEmails,
      accessRequests: outcome.config.accessRequests,
    });
  });

  router.post('/block-email', requireFullAdminAuth, (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'সঠিক ইমেইল ঠিকানা দিন।' });
    }
    const outcome = blockAdminEmail(email);
    if (!outcome.ok || !outcome.config) {
      return res.status(400).json({ error: outcome.error || 'ব্লক করা যায়নি।' });
    }
    return res.json({
      blocked: true,
      primaryEmail: getPrimarySuperAdminEmail(outcome.config),
      approvedEmails: outcome.config.approvedEmails,
      adminRoles: outcome.config.adminRoles || {},
      blockedEmails: outcome.config.blockedEmails,
      accessRequests: outcome.config.accessRequests,
    });
  });

  router.delete('/access-email', requireFullAdminAuth, (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email || req.query?.email);
    if (!email) {
      return res.status(400).json({ error: 'email is required' });
    }
    const outcome = removeAdminEmailEntry(email);
    if (!outcome.ok || !outcome.config) {
      return res.status(400).json({ error: outcome.error || 'রিমুভ করা যায়নি।' });
    }
    return res.json({
      removed: true,
      primaryEmail: getPrimarySuperAdminEmail(outcome.config),
      approvedEmails: outcome.config.approvedEmails,
      adminRoles: outcome.config.adminRoles || {},
      blockedEmails: outcome.config.blockedEmails,
      accessRequests: outcome.config.accessRequests,
    });
  });

  // Update Admin Security Settings (Admin ID, verification email, 2FA toggle, password)
  router.post('/update-security', requireFullAdminAuth, (req: Request, res: Response) => {
    const cfg = loadAdminAuthConfig();
    const {
      newUsername,
      adminEmail,
      emailVerificationEnabled,
      currentPassword,
      newPassword,
    } = req.body || {};

    const session = (req as any).adminSession;
    const wantsUsernameChange =
      typeof newUsername === 'string' &&
      newUsername.trim().length > 0 &&
      newUsername.trim() !== cfg.username;
    const wantsPasswordChange =
      typeof newPassword === 'string' && newPassword.trim().length > 0;

    if (wantsUsernameChange && newUsername.trim().length < 3) {
      return res.status(400).json({ error: 'অ্যাডমিন আইডি (Admin ID) কমপক্ষে ৩ অক্ষরের হতে হবে।' });
    }
    if (wantsPasswordChange && newPassword.trim().length < 8) {
      return res.status(400).json({ error: 'নতুন পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে।' });
    }

    if (wantsUsernameChange || wantsPasswordChange) {
      if (!verifyAdminCredentials(session.username, String(currentPassword || ''))) {
        return res.status(403).json({ error: 'বর্তমান পাসওয়ার্ড (Current Password) সঠিক নয়।' });
      }
    }

    const nextUsername = wantsUsernameChange ? newUsername.trim() : cfg.username;
    const nextPasswordHash = wantsPasswordChange
      ? hashPassword(newPassword.trim())
      : cfg.passwordHash;

    let nextEmail = cfg.adminEmail;
    let nextApproved = [...cfg.approvedEmails];
    let nextBlocked = [...cfg.blockedEmails];
    if (typeof adminEmail === 'string' && adminEmail.trim()) {
      const cleanEmail = normalizeEmail(adminEmail);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ error: 'Invalid admin email address.' });
      }
      nextEmail = cleanEmail;
      nextApproved = Array.from(new Set([...nextApproved, cleanEmail]));
      nextBlocked = nextBlocked.filter((e) => e !== cleanEmail);
    }

    const updated = {
      ...cfg,
      username: nextUsername,
      adminEmail: nextEmail,
      approvedEmails: nextApproved,
      blockedEmails: nextBlocked,
      passwordHash: nextPasswordHash,
      emailVerificationEnabled:
        typeof emailVerificationEnabled === 'boolean'
          ? emailVerificationEnabled
          : cfg.emailVerificationEnabled,
      updatedAt: new Date().toISOString(),
    };
    saveAdminAuthConfig(updated);

    const { token: refreshedToken } = signAdminSessionToken(
      updated.username,
      session.email || updated.adminEmail
    );
    setAdminSessionCookie(res, refreshedToken);
    const activeEmail = session.email || updated.adminEmail;

    return res.json({
      saved: true,
      adminUsername: updated.username,
      adminEmail: updated.adminEmail,
      maskedEmail: maskEmail(updated.adminEmail),
      emailVerificationEnabled: updated.emailVerificationEnabled,
      smtpConfigured: isSmtpConfigured(),
      approvedEmails: updated.approvedEmails,
      blockedEmails: updated.blockedEmails,
      token: refreshedToken,
      admin: {
        id: 'admin-01',
        username: updated.username,
        email: activeEmail,
        name: 'Admin Panel',
        role: getAdminEmailRole(activeEmail, updated),
      },
    });
  });

  return router;
}
