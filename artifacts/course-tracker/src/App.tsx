import { projectLabel as formatProjectLabel, projectPlanForModule, projectSchedule } from '../../api-server/src/lib/project-plan';
import { createPortal } from 'react-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  ApiError,
  customFetch,
  getGetCurrentUserQueryKey,
  getListAllAssessmentsQueryKey,
  getListAllAttendanceQueryKey,
  getListStudentsQueryKey,
  getListTeacherStudentsQueryKey,
  getListTeachersQueryKey,
  useCreateTeacher,
  useDeleteTeacher,
  useGetAdminSummary,
  useGetCurrentUser,
  useListAllAssessments,
  useListAllAttendance,
  useListStudents,
  useListTeacherStudents,
  useListTeachers,
  useLogin,
  useLogout,
  useUpdateTeacher,
  useUpdateAdminPassword,
  setRoleHintGetter,
  type CurrentUser,
  type Module,
  type Role,
  type Student,
  type Teacher,
} from '@workspace/api-client-react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  Box,
  Calendar,
  CalendarCheck2,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  FileText,
  GitBranch,
  GraduationCap,
  Image as ImageIcon,
  Key,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Archive,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  UserRound,
  Users,
  FolderOpen,
  X,
  Link as LinkIcon,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import zedkingLogo from './assets/zedking-logo.png';
import hascLogo from './assets/hasc logo.jpg';
import { Link, Redirect, Route, Switch, useLocation, useParams, Router as WouterRouter } from 'wouter';
import { ErrorBoundary } from '@/components/error-boundary';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { validateStudentEmail } from '@/lib/email-validation';
import { LOGIN_THEMES, type LoginThemeKey } from './login-themes';
import { supabase, verifyAdminPassword } from './lib/supabase';
import { PANEL_THEME_LABELS, themeForBranch, type PanelTheme } from './themes';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status < 500) } },
});
const modules: Module[] = ['ai', 'dm', 'sm'];

// Each role has its own session cookie, so admin, module owner and student can be
// signed in side by side. Which one the API resolves depends on this hint, derived
// from the page you are on.
function workspaceRole(pathname: string): Role | null {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const path = (base && pathname.startsWith(base) ? pathname.slice(base.length) : pathname) || '/';
  if (path.startsWith('/student')) return 'student';
  if (path.startsWith('/teacher')) return 'teacher';
  if (path.startsWith('/branch')) return 'branch';
  if (path === '/admin' || path.startsWith('/admin/')) {
    // Under /admin, only the fixed admin routes belong to the admin desk; everything
    // else (a module panel key like /admin/ai or /admin/seo) is a module owner route.
    const segment = path.split('/')[2] ?? '';
    if (segment === '' || KNOWN_ADMIN_SEGMENTS.has(segment)) return 'admin';
    return 'teacher';
  }
  // A bare /<segment> is now a login-code page (/<code>) — never a module key or branch
  // name — so it resolves neutrally: /auth/me returns whichever session already exists.
  // The entry page carries the student sign-in form, so resolve it as the student
  // workspace — otherwise /auth/me falls back to whichever session happens to exist.
  if (path === '/') return 'student';
  return null;
}

// Fixed admin routes under /admin. Anything else under /admin is a module panel key.
const KNOWN_ADMIN_SEGMENTS = new Set([
  'dashboard', 'module', 'settings', 'panel-logins', 'students',
  'announcements', 'documents', 'branch', 'branches', 'login',
]);

setRoleHintGetter(() => (typeof window === 'undefined' ? null : workspaceRole(window.location.pathname)));

// The cached "who am I" has to be per workspace too, or navigating from the admin
// desk into a module panel would reuse the admin answer.
function currentUserQueryKey(role: Role | null) {
  return [...getGetCurrentUserQueryKey(), role ?? 'any'];
}

function useCurrentUser(explicitRole?: Role) {
  const [location] = useLocation();
  const role = explicitRole ?? workspaceRole(location);
  return useGetCurrentUser({
    query: { queryKey: currentUserQueryKey(role), retry: false, staleTime: 30_000 },
    request: { responseType: 'json', ...(role ? { headers: { 'x-ct-role': role } } : {}) },
  });
}

function loginErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) return 'Too many sign-in attempts. Please wait a moment and retry.';
    if (error.status === 400 || error.status === 401 || error.status === 403) {
      const data = error.data as { error?: unknown } | null;
      if (typeof data?.error === 'string') return data.error;
    }
  }
  return 'The server could not complete sign-in. Please check your connection and try again shortly.';
}

async function finishSignIn(user: CurrentUser, navigate: (path: string) => void) {
  const key = currentUserQueryKey(user.role);
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData(key, user);
  navigate(dashboardPath(user.role));
}
const moduleNames: Record<Module, string> = { ai: 'AI', dm: 'Digital marketing', sm: 'Social media' };
const moduleShort: Record<Module, string> = { ai: 'AI', dm: 'DM', sm: 'SM' };
const roleRoutes: Record<Role, string> = { admin: '/admin/dashboard', teacher: '/teacher', student: '/student', branch: '/branch' };
function dashboardPath(role: Role | null | undefined): string {
  return role ? roleRoutes[role] : '/';
}

// --- Shareable login codes -------------------------------------------------------
// Branch and module login pages open ONLY at /<login_code>; /<branch name> and
// /<module key> no longer open anything. A code is 4-24 chars of lowercase letters,
// digits and dashes, is unique across branches AND modules together, and is never one
// of the reserved route words. Resolution goes through the Supabase `resolve_login_code`
// function first, then falls back to the API so local dev works too.
const LOGIN_CODE_RE = /^[a-z0-9-]{4,24}$/;
const LOGIN_CODE_RESERVED = new Set([
  'admin', 'student', 'teacher', 'branch', 'login', 'logout', 'signup', 'signin',
  'register', 'api', 'assets', 'static', 'dashboard', 'module', 'modules', 'settings',
  'documents', 'announcements', 'students', 'panel-logins', 'branches', 'project',
  'profile', 'attendance', 'assessment', 'reports', 'report', 'home', 'catalog', 'healthz',
]);
const LOGIN_CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomLoginCode(length = 8): string {
  for (;;) {
    const values = crypto.getRandomValues(new Uint32Array(length));
    const code = Array.from(values, (v) => LOGIN_CODE_ALPHABET[v % LOGIN_CODE_ALPHABET.length]).join('');
    if (!LOGIN_CODE_RESERVED.has(code)) return code;
  }
}

function loginCodeError(code: string | null | undefined): string {
  const clean = (code ?? '').trim().toLowerCase();
  if (!clean) return 'Enter a login code.';
  if (!LOGIN_CODE_RE.test(clean)) return 'Use 4-24 lowercase letters, numbers or dashes.';
  if (LOGIN_CODE_RESERVED.has(clean)) return 'That code is reserved. Choose another.';
  return '';
}

function loginPageUrl(code: string | null | undefined): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  return `${window.location.origin}${base}/${(code ?? '').trim().toLowerCase()}`;
}

type ResolvedLoginCode = { type: 'branch' | 'module'; id: string; name: string; branchName: string | null; logoUrl: string | null };

async function resolveLoginCode(rawCode: string | null | undefined): Promise<ResolvedLoginCode | null> {
  const code = (rawCode ?? '').trim().toLowerCase();
  if (!LOGIN_CODE_RE.test(code) && !['ai', 'dm', 'sm'].includes(code)) return null;
  // The app database is the source of truth for which code belongs to which desk, so ask
  // the API first. Supabase is only the fallback for a deployment where the API is not
  // reachable; letting it answer first caused module links to open the branch login page
  // when its copy of the catalog was out of date.
  try {
    const res = await fetch(`/api/login-code/${encodeURIComponent(code)}`, { signal: AbortSignal.timeout(45_000) });
    if (res.status === 404) return null;
    if (res.ok) {
      const row = (await res.json()) as ResolvedLoginCode;
      if (row && (row.type === 'branch' || row.type === 'module')) return row;
    }
  } catch {
    // Fall through to Supabase.
  }
  // Fallback: the SECURITY DEFINER function (no table has to be public).
  try {
    const { data, error } = await supabase.rpc('resolve_login_code', { code }).abortSignal(AbortSignal.timeout(10_000));
    if (!error && data) {
      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
      if (row && (row.type === 'branch' || row.type === 'module')) {
        return {
          type: row.type as 'branch' | 'module',
          id: String(row.id ?? ''),
          name: typeof row.name === 'string' ? row.name : '',
          branchName: typeof row.branch_name === 'string' ? row.branch_name : null,
          logoUrl: typeof row.logo_url === 'string' ? row.logo_url : null,
        };
      }
    }
  } catch {
    // ignore
  }
  throw new Error('The sign-in link could not be checked. Please try again.');
}

// Shown for an unknown code (or an old name-based URL). Reveals nothing about what the
// code might have been.
function PageDoesNotExist() {
  return <div className="grid min-h-[100dvh] place-items-center p-6"><div className="text-center"><p className="font-mono-ui text-xs uppercase tracking-wider text-primary">404</p><h1 className="mt-2 font-display text-4xl font-bold">This page does not exist</h1><p className="mt-2 text-sm text-muted-foreground">Check the link, or ask the institute for the current login link.</p><Link href="/" className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-primary" data-testid="link-not-found-home">Return home <ArrowRight size={15} /></Link></div></div>;
}

// Reused by every admin form that creates or edits a branch/module.
function LoginCodeField({ value, onChange, testId }: { value: string | null | undefined; onChange: (next: string) => void; testId?: string }) {
  const safeValue = value ?? '';
  const error = loginCodeError(safeValue);
  return <label className="grid gap-1.5 text-sm font-medium">Login code
    <span className="flex items-center gap-2">
      <Input value={safeValue} onChange={(e) => onChange(e.target.value.toLowerCase().replace(/\s+/g, '-'))} placeholder="Enter login code" maxLength={24} autoComplete="off" spellCheck={false} className="font-mono" data-testid={testId} />
      <Button type="button" variant="outline" size="sm" onClick={() => onChange(randomLoginCode())} className="shrink-0" data-testid={testId ? `${testId}-generate` : undefined}><RefreshCw size={14} /> Generate new</Button>
    </span>
    {safeValue.trim() !== '' && error && <span className="text-xs text-destructive" data-testid={testId ? `${testId}-error` : undefined}>{error}</span>}
  </label>;
}

// The admin-facing "open / copy" controls, kept together in one small box. The code is
// shown as plain text; "Open login page" is a real button that opens the link in a new
// tab; "Copy link" copies the full URL and confirms. For branches, also shows
// "Open student login" and "Copy student link" for the student portal.
function LoginLinkActions({ code, testId, fullWidth }: { code: string | null | undefined; testId?: string; fullWidth?: boolean }) {
  const [copied, setCopied] = useState(false);
  const safeCode = (code ?? '').trim();
  const url = loginPageUrl(safeCode);
  const copy = () => {
    const done = () => { setCopied(true); window.setTimeout(() => setCopied(false), 1800); };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(() => undefined);
    } else {
      const el = document.createElement('textarea');
      el.value = url; document.body.appendChild(el); el.select();
      try { document.execCommand('copy'); done(); } finally { document.body.removeChild(el); }
    }
  };
  return <div className={`${fullWidth ? 'flex w-full' : 'inline-flex max-w-full'} flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5`} data-testid={testId ? `box-login-link-${testId}` : undefined}>
    <span className="font-mono text-xs font-semibold text-foreground" data-testid={testId ? `text-login-code-${testId}` : undefined}>/{safeCode}</span>
    <Button asChild variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" data-testid={testId ? `link-open-login-${testId}` : undefined}>
      <a href={`/${safeCode}`} target="_blank" rel="noreferrer"><ExternalLink size={12} /> Open login page</a>
    </Button>
    <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={copy} data-testid={testId ? `button-copy-login-${testId}` : undefined}>{copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy link</>}</Button>
  </div>;
}

const adminModules: { key: Module; number: number; name: string; tagline: string; branchId: number }[] = [
  { key: 'ai', number: 1, name: 'Artificial Intelligence', tagline: 'Automation, forecasting, and AI-driven insight across your portfolio.', branchId: 1 },
  { key: 'dm', number: 2, name: 'Digital Marketing', tagline: 'Campaigns, reach, and conversions measured in one calm view.', branchId: 1 },
  { key: 'sm', number: 3, name: 'Social Media', tagline: 'Presence, engagement, and community growth at a glance.', branchId: 1 },
];

// Branches and their modules are defined by the admin panel, not hard-coded. The
// catalog is loaded once for the whole app; while it is loading (or if the call
// fails) the static three-module default above keeps every screen working.
type BranchSummary = { id: number; name: string; logoUrl?: string | null; modules: { id: string; name: string }[]; username?: string | null; plainPassword?: string | null };

const catalogTaglines: Record<string, string> = {
  ai: 'Automation, forecasting, and AI-driven insight across your portfolio.',
  dm: 'Campaigns, reach, and conversions measured in one calm view.',
  sm: 'Presence, engagement, and community growth at a glance.',
};

let branchCatalog: BranchSummary[] | null = null;
let branchCatalogPromise: Promise<void> | null = null;
const branchCatalogListeners = new Set<() => void>();

function loadBranchCatalog(): Promise<void> {
  if (branchCatalogPromise) return branchCatalogPromise;
  branchCatalogPromise = fetch('/api/catalog/branches', { signal: AbortSignal.timeout(60_000) })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (Array.isArray(data)) {
        branchCatalog = data as BranchSummary[];
        // Keep the flat name maps in step so labels resolve for new modules, and a
        // rename replaces the old label everywhere (moduleNames must always track the
        // catalog, not just fill gaps once).
        for (const branch of branchCatalog) {
          for (const mod of branch.modules) {
            moduleNames[mod.id] = mod.name;
            if (!moduleShort[mod.id]) moduleShort[mod.id] = mod.id.toUpperCase().slice(0, 6);
          }
        }
        branchCatalogListeners.forEach((fn) => fn());
      }
    })
    .catch(() => undefined)
    .finally(() => { if (!branchCatalog) branchCatalogPromise = null; });
  return branchCatalogPromise;
}

function refreshBranchCatalog(): Promise<void> {
  branchCatalogPromise = null;
  return loadBranchCatalog();
}

function useBranches(): BranchSummary[] | null {
  const [, bump] = useState(0);
  useEffect(() => {
    let alive = true;
    const listener = () => { if (alive) bump((v) => v + 1); };
    branchCatalogListeners.add(listener);
    void loadBranchCatalog();
    return () => { alive = false; branchCatalogListeners.delete(listener); };
  }, []);
  return branchCatalog;
}

function useCatalogModules(): typeof adminModules {
  const branches = useBranches();
  if (!branches) return adminModules;
  const metas: typeof adminModules = [];
  for (const branch of branches) {
    // Module numbers are local to the branch (1..n), never global — another branch's
    // module must not renumber this one. Zedking stays ai=1, dm=2, sm=3 no matter how
    // many branches exist.
    let number = 0;
    for (const mod of branch.modules) {
      number += 1;
      metas.push({
        key: mod.id,
        number,
        name: mod.name,
        tagline: catalogTaglines[mod.id] ?? `Part of the ${branch.name} branch.`,
        branchId: branch.id,
      });
    }
  }
  return metas.length ? metas : adminModules;
}

// Which of the four panel themes a signed-in user gets, plus the label for the badge.
// The theme is decided by ROLE and — for a module owner — by the BRANCH that owns their
// module, never by the module: every module in one branch shares a single theme. A branch
// owner reads the branch straight off their own display name; a module owner's branch comes
// from the catalog. See src/themes.ts for the tokens.
function usePanelTheme(user?: CurrentUser | null): { theme: PanelTheme; label: string } {
  const branches = useBranches();
  if (!user) return { theme: 'student', label: PANEL_THEME_LABELS.student };
  if (user.role === 'admin') return { theme: 'admin', label: PANEL_THEME_LABELS.admin };
  if (user.role === 'student') return { theme: 'student', label: PANEL_THEME_LABELS.student };
  if (user.role === 'branch') {
    const name = user.displayName || PANEL_THEME_LABELS.branch;
    return { theme: themeForBranch(name), label: name };
  }
  // Module teachers/desks use their own distinct purple theme so they look different
  // from the branch they belong to.
  return { theme: 'module', label: 'Module desk' };
}

// The panel title shown at the top-left of the header, so several panels open in different
// tabs are instantly distinguishable. `short` is the mobile form; `tab` is the browser tab
// title. Everything here is read from data the app already holds for the signed-in user —
// the branch and module catalog plus the session's own display name — so no new request is
// made. A teacher's branch comes from the module's branch in the catalog; a student's name
// is their session display name.
function usePanelTitle(user: CurrentUser): { title: string; short: string; tab: string } {
  const catalog = useCatalogModules();
  const branches = useBranches();
  if (user.role === 'admin') {
    return { title: 'Admin Panel', short: 'Admin Panel', tab: 'Admin Panel | Course Tracker' };
  }
  if (user.role === 'student') {
    const name = user.displayName?.trim();
    return { title: name ? `Student Panel · ${name}` : 'Student Panel', short: 'Student Panel', tab: 'Student Panel | Course Tracker' };
  }
  if (user.role === 'branch') {
    const name = user.displayName?.trim() || 'Branch';
    return { title: `${name} · Branch`, short: `${name} · Branch`, tab: `${name} | Course Tracker` };
  }
  const branchName = branches?.find((b) => b.modules.some((m) => m.id === user.module))?.name || 'Branch';
  const moduleName = catalog.find((m) => m.key === user.module)?.name || moduleShort[user.module ?? ''] || 'Module';
  return {
    title: `${branchName} · Teacher · ${moduleName}`,
    short: `${branchName} · Teacher`,
    tab: `${branchName} · ${moduleName} | Course Tracker`,
  };
}

// The course PDFs students read. They live in the database, not in the repo, because
// staff replace them from the portal: the file is uploaded once and every module desk,
// the admin and the student then read the same row. One file per (module, kind), so an
// upload silently retires the previous one.
const documentKinds = ['syllabus', 'project_plan', 'project_guidelines'] as const;
type DocumentKind = (typeof documentKinds)[number];
type CourseDocument = {
  module: Module;
  kind: DocumentKind;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedByName: string | null;
  updatedAt: string;
};

const documentLabels: Record<DocumentKind, { label: string; detail: string }> = {
  syllabus: { label: 'Syllabus', detail: 'The six-month course outline (PDF)' },
  project_plan: { label: 'Project plan', detail: 'What you build, month by month (PDF)' },
  project_guidelines: { label: 'Project guidelines', detail: 'How your work is marked and what to submit (PDF)' },
};

const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

function fileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// Downloads go through the caller's own role prefix so the session cookie resolves;
// a plain <a> cannot send the x-ct-role header, and the path is what the API falls
// back to. Cache-busted because staff replace a file in place under the same URL.
function documentHref(scope: 'admin' | 'teacher' | 'student' | 'branch', doc: CourseDocument): string {
  return `/api/${scope}/documents/${doc.module}/${doc.kind}/file?v=${encodeURIComponent(doc.updatedAt)}`;
}

function useCourseDocuments(scope: 'admin' | 'teacher' | 'student' | 'branch') {
  const [docs, setDocs] = useState<CourseDocument[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [token, setToken] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    fetch(`/api/${scope}/documents`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!alive) return; if (ok) setDocs(data as CourseDocument[]); else setFailed(true); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [scope, token]);
  return { docs, failed, refresh: () => setToken((v) => v + 1) };
}

// One row per document. Opens in a new tab so the student keeps their place in the portal.
function DocLink({ scope, kind, doc, className }: { scope: 'admin' | 'teacher' | 'student' | 'branch'; kind: DocumentKind; doc?: CourseDocument; className?: string }) {
  const meta = documentLabels[kind];
  if (!doc) {
    return <div className={`flex items-center gap-3 rounded-lg border border-dashed border-border px-4 py-3 text-muted-foreground ${className ?? ''}`} data-testid={`doc-${kind}-pending`}>
      <FileText size={18} className="shrink-0" />
      <div className="min-w-0"><p className="text-sm font-semibold">{meta.label}</p><p className="text-xs">Not uploaded yet — it will appear here once the institute adds it.</p></div>
    </div>;
  }
  return <a href={documentHref(scope, doc)} target="_blank" rel="noreferrer" className={`flex items-center gap-3 rounded-lg border border-border bg-background px-4 py-3 transition-colors hover:border-accent hover:bg-accent/10 ${className ?? ''}`} data-testid={`doc-${kind}-${doc.module}`}>
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-accent/20 text-primary"><FileText size={17} /></span>
    <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{meta.label}</p><p className="text-xs text-muted-foreground">{meta.detail}</p></div>
    <ArrowRight size={16} className="shrink-0 text-primary" />
  </a>;
}

function initials(name = 'CourseTracker') {
  return name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase();
}

// The institute wordmark with the product name under it. Stacked rather than side by
// side because the artwork is a ~4:1 lockup — setting "Course Tracker" beside it would
// run off a 256px sidebar and squash the logo to fit. The rule and the tracked caps
// tie the two together and match the label style used across the app.
//
// The artwork is dark blue, red and black on a transparent background, which would all
// but vanish on the navy sidebar — hence the white plate wherever `dark` is set.
// Tinting or inverting it instead would wreck the brand colours.
//
// Sizing is deliberate. The asset is 576x144 — exactly 3x the 192px box `dark` draws it
// in — so a 1x screen gets a clean 3:1 reduction and a 3x phone is pixel-for-pixel. The
// width is what is pinned, not the height: the strapline under "Zed-King" is only a few
// pixels tall once scaled, and that is the first thing to turn to mush if the box is
// sized loosely or the browser is left to downscale the full-size original.
function Logo({ dark = false }: { dark?: boolean; showText?: boolean }) {
  return (
    <Link href="/" className="flex w-fit flex-col items-center gap-1.5 self-start" data-testid="link-logo">
      <img
        src={zedkingLogo}
        alt="Zed-King Group of Institutions"
        width={576}
        height={144}
        className={`h-auto ${dark ? 'w-48 rounded-md bg-white p-2' : 'w-32'}`}
      />
      <span className={`flex w-full items-center gap-2 ${dark ? 'text-accent' : 'text-primary'}`}>
        <span className={`h-px flex-1 ${dark ? 'bg-accent/30' : 'bg-primary/20'}`} />
        <span className="font-mono-ui text-[10px] font-semibold uppercase tracking-[0.26em] whitespace-nowrap">Course Tracker</span>
        <span className={`h-px flex-1 ${dark ? 'bg-accent/30' : 'bg-primary/20'}`} />
      </span>
    </Link>
  );
}

function LoadingScreen({ label = 'Preparing your workspace' }: { label?: string }) {
  return (
    <div className="app-noise grid min-h-[100dvh] place-items-center bg-background p-6">
      <div className="w-full max-w-xs space-y-4">
        <div className="h-10 w-36 animate-pulse rounded-lg bg-muted" />
        <div className="h-3 w-56 animate-pulse rounded bg-muted" />
        <div className="h-2 w-full animate-pulse rounded bg-muted" />
        <p className="font-mono-ui text-[11px] uppercase tracking-[0.18em] text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

function ErrorState({ retry }: { retry?: () => void }) {
  return (
    <div className="rounded-xl border border-destructive/25 bg-destructive/5 p-6 text-center" data-testid="state-error">
      <p className="font-display text-lg font-semibold">The record room is quiet.</p>
      <p className="mt-1 text-sm text-muted-foreground">We could not load this view. Try again in a moment.</p>
      {retry && <Button variant="outline" className="mt-4" onClick={retry} data-testid="button-retry"><RefreshCw /> Retry</Button>}
    </div>
  );
}

function ConnectionError({ retry }: { retry: () => void }) {
  return <div className="grid min-h-[100dvh] place-items-center p-6"><div className="w-full max-w-md"><ErrorState retry={retry} /></div></div>;
}

function EmptyState({ title, detail, icon: Icon = ClipboardCheck }: { title: string; detail: string; icon?: typeof ClipboardCheck }) {
  return (
    <div className="grid min-h-48 place-items-center rounded-xl border border-dashed border-border bg-card/55 p-8 text-center" data-testid="state-empty">
      <div><span className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-accent/20 text-primary"><Icon size={18} /></span><p className="mt-3 font-display font-semibold">{title}</p><p className="mx-auto mt-1 max-w-xs text-sm text-muted-foreground">{detail}</p></div>
    </div>
  );
}

function Field({ label, ...props }: { label: string } & React.ComponentProps<typeof Input>) {
  return <label className="grid gap-1.5 text-sm font-medium">{label}<Input {...props} /></label>;
}

function PasswordField({ label, toggleTestId, ...props }: { label: string; toggleTestId?: string } & React.ComponentProps<typeof Input>) {
  const [show, setShow] = useState(false);
  return <div className="relative">
    <Field label={label} {...props} type={show ? 'text' : 'password'} className="pr-9" />
    <button type="button" onClick={() => setShow((v) => !v)} className="absolute right-2 top-[34px] rounded p-1 text-muted-foreground hover:text-foreground" tabIndex={-1} aria-label={show ? 'Hide password' : 'Show password'} data-testid={toggleTestId}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
  </div>;
}

function AuthField({ label, icon: Icon, ...props }: { label: string; icon: typeof Users } & React.ComponentProps<'input'>) {
  return (
    <label className="block">
      <span className="auth-label">{label}</span>
      <span className="auth-control">
        <Icon size={18} className="auth-control-icon" aria-hidden="true" />
        <input {...props} className="auth-input" />
      </span>
    </label>
  );
}

function AuthPasswordField({ label, toggleTestId, ...props }: { label: string; toggleTestId?: string } & React.ComponentProps<'input'>) {
  const [show, setShow] = useState(false);
  return (
    <label className="block">
      <span className="auth-label">{label}</span>
      <span className="auth-control">
        <Lock size={18} className="auth-control-icon" aria-hidden="true" />
        <input {...props} type={show ? 'text' : 'password'} className="auth-input" style={{ paddingRight: 44 }} />
        <button type="button" onClick={() => setShow((v) => !v)} className="auth-eye" tabIndex={-1} aria-label={show ? 'Hide password' : 'Show password'} data-testid={toggleTestId}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
      </span>
    </label>
  );
}

// ONE shared layout for all four sign-in screens. The page sets only the theme
// key (and, for a module desk, the branch's module names for the artwork);
// colours, badge, illustration, heading and subtitle all come from
// src/login-themes.ts.
function AuthShell({ theme, moduleNames, currentIndex, heading, subtitle, badgeText, badgeIcon, brandLogo, children }: { theme: LoginThemeKey; moduleNames?: string[]; currentIndex?: number; heading?: string; subtitle?: string; badgeText?: string; badgeIcon?: typeof Box; brandLogo?: string; children: ReactNode }) {
  const t = LOGIN_THEMES[theme];
  const Illustration = t.Illustration;
  const BadgeIcon = badgeIcon ?? t.badgeIcon;
  const badge = badgeText ?? t.badgeText;
  const style = { background: t.gradient, '--auth-accent': t.accent, '--auth-pale': t.pale } as React.CSSProperties;
  return (
    <div className="auth-shell" style={style}>
      <span className="auth-shell-circle auth-shell-circle-1" aria-hidden="true" />
      <span className="auth-shell-circle auth-shell-circle-2" aria-hidden="true" />
      <span className="auth-shell-circle auth-shell-circle-3" aria-hidden="true" />
      <div className="auth-inner">
        <div className={`auth-art auth-art-${theme}`} aria-hidden="true"><Illustration moduleNames={moduleNames} currentIndex={currentIndex} /></div>
        <div className="auth-card">
          <img src={brandLogo ?? zedkingLogo} alt={brandLogo ? 'HASC' : 'Zed-Kyng'} className={`auth-logo ${brandLogo ? 'auth-logo-branch' : ''}`} />
          <p className="auth-tracker">COURSE TRACKER</p>
          <span className="auth-badge" style={{ background: t.pillTint, color: t.pillText }}><BadgeIcon size={15} aria-hidden="true" />{badge}</span>
          <h1 className="auth-heading">{heading ?? t.heading}</h1>
          <p className="auth-subtitle">{subtitle ?? t.subtitle}</p>
          <div className="auth-form">{children}</div>
        </div>
      </div>
    </div>
  );
}

type NavChild = { href: string; label: string; icon: typeof Users };
type NavItem = NavChild & { children?: NavChild[] };

function Shell({ user, children }: { user: CurrentUser; children: ReactNode }) {
  const [location, setLocation] = useLocation();
  const logout = useLogout();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openItem, setOpenItem] = useState('');
  const { theme } = usePanelTheme(user);
  const panel = usePanelTitle(user);
  // Unread notices: the sidebar item carries a count until the announcements page is opened.
  // `seen` is a timestamp in localStorage, so the badge is about "new since I last looked",
  // not a read receipt the server has to track.
  const [unreadNotices, setUnreadNotices] = useState(0);
  const announcementsHref = user.role === 'admin' ? '/admin/announcements' : user.role === 'teacher' ? '/teacher/announcements' : user.role === 'branch' ? '/branch/announcements' : '/student/announcements';
  const announcementsApi = `/api${announcementsHref}`;
  const seenKey = `ct_notices_seen_${user.role}_${user.displayName ?? ''}`;
  const onAnnouncements = location.startsWith(announcementsHref);
  useEffect(() => {
    let alive = true;
    const load = () => {
      const seen = Number(window.localStorage.getItem(seenKey) ?? 0);
      void fetch(announcementsApi)
        .then(async (res) => (res.ok ? (await res.json()) as Announcement[] : null))
        .then((rows) => {
          if (!alive || !rows) return;
          const count = rows.filter((row) => {
            if (user.role !== 'student' && !row.published) return false;
            const stamp = Date.parse(row.published ? row.publishedAt ?? row.createdAt : row.createdAt);
            return Number.isFinite(stamp) && stamp > seen;
          }).length;
          setUnreadNotices(count);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [announcementsApi, seenKey, user.role]);
  useEffect(() => {
    if (!onAnnouncements) return;
    window.localStorage.setItem(seenKey, String(Date.now()));
    setUnreadNotices(0);
  }, [onAnnouncements, seenKey]);
  useEffect(() => {
    document.title = panel.tab;
    return () => { document.title = 'Course Tracker'; };
  }, [panel.tab]);
    const nav: NavItem[] = user.role === 'admin'
  ? [
      { href: '/admin/dashboard', label: 'Admin dashboard', icon: LayoutDashboard },
      { href: '/admin/branches', label: 'Branches', icon: GitBranch },
      { href: '/admin/students/enrolled', label: 'Student list', icon: UserCheck },
      { href: '/admin/announcements', label: 'Announcements', icon: Megaphone },
      { href: '/admin/documents', label: 'Course files', icon: FileText },
    ]
  : user.role === 'teacher'
    ? [
        { href: `/admin/${user.module ?? 'ai'}`, label: 'Module desk', icon: ClipboardCheck },
        { href: '/teacher/add-student', label: 'Add student', icon: Users, children: [{ href: '/teacher/students', label: 'Student list', icon: UserCheck }] },
        { href: '/teacher/attendance', label: 'Mark Attendance', icon: CalendarCheck2 },
        { href: '/teacher/assessment', label: 'Mark Assessment', icon: ClipboardCheck },
        { href: '/teacher/announcements', label: 'Announcements', icon: Megaphone },
        { href: '/teacher/documents', label: 'Course files', icon: FileText },
      ]
    : user.role === 'branch'
      ? [
          { href: '/branch', label: `${user.displayName || 'Branch'} dashboard`, icon: LayoutDashboard },
          { href: '/branch/add-student', label: 'Add student', icon: Users, children: [{ href: '/branch/students', label: 'Student list', icon: UserCheck }] },
          { href: '/branch/documents', label: 'Course files', icon: FileText },
          { href: '/branch/announcements', label: 'Announcements', icon: Megaphone },
        ]
      : [
        { href: '/student/profile', label: 'My profile', icon: UserRound },
        { href: '/student', label: 'My progress', icon: BarChart3 },
        { href: '/student/modules', label: 'Module information', icon: BookOpen },
        { href: '/student/project', label: 'Project', icon: ClipboardCheck },
        { href: '/student/announcements', label: 'Announcements', icon: Megaphone },
      ];
  const signOut = () => {
    const finish = (destination: string) => {
      queryClient.clear();
      setLocation(destination);
    };
    if (user.role === 'admin') {
      logout.mutate(undefined, { onSettled: () => finish('/admin') });
    } else {
      logout.mutate(undefined, { onSettled: () => finish(user.role === 'teacher' ? `/admin/${user.module ?? 'ai'}` : '/') });
    }
  };
  return <div data-theme={theme} className="app-noise min-h-[100dvh] bg-background">
    <aside className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col overflow-y-auto bg-sidebar p-5 text-sidebar-foreground transition-transform duration-200 lg:translate-x-0 ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}>
      <div className="flex items-center justify-between"><Logo dark /><button className="rounded-md p-2 lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close navigation" data-testid="button-close-menu"><X size={18} /></button></div>
      <div className="mt-12"><p className="font-mono-ui text-[10px] uppercase tracking-[0.22em] text-sidebar-foreground/45">Workspace</p><nav className="mt-3 grid gap-1">{nav.map((item) => {
         const childOpen = openItem === item.href || location === item.href || (item.children?.some((child) => location.startsWith(child.href)) ?? false);
         return <div key={item.href} onMouseEnter={() => setOpenItem(item.href)} onMouseLeave={() => setOpenItem((v) => (v === item.href ? '' : v))} onFocus={() => setOpenItem(item.href)} onBlur={() => setOpenItem((v) => (v === item.href ? '' : v))}>
           <Link href={item.href} onClick={() => setMobileOpen(false)} className="flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-semibold transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground" data-testid={`link-nav-${user.role}`}><item.icon size={17} /><span className="flex-1">{item.label}</span>{item.href.endsWith('/announcements') && unreadNotices > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-extrabold text-primary" data-testid="badge-unread-announcements">{unreadNotices > 9 ? '9+' : unreadNotices}</span>}</Link>
           {item.children && childOpen && <div className="mt-1 grid gap-1 pl-6">{item.children.map((child) => <Link key={child.href} href={child.href} onClick={() => setMobileOpen(false)} className="flex items-center gap-2.5 rounded-lg bg-sidebar-accent px-3 py-2 text-sm font-semibold text-sidebar-accent-foreground ring-1 ring-sidebar-border transition-colors hover:bg-accent hover:text-primary" data-testid={`link-subnav-${user.role}`}><child.icon size={15} />{child.label}</Link>)}</div>}
         </div>;
        })}</nav></div>
        <div className="mt-auto rounded-xl border border-sidebar-border bg-sidebar-accent/50 p-3">
         {user.role === 'admin' && <Link href="/admin/settings" onClick={() => setMobileOpen(false)} className="mb-3 flex items-center gap-2 rounded-lg bg-sidebar-accent px-3 py-2 text-sm font-semibold text-sidebar-accent-foreground ring-1 ring-sidebar-border transition-colors hover:bg-accent hover:text-primary" data-testid="link-admin-settings"><Settings size={15} /> Settings</Link>}
         <div className="flex items-center gap-3"><span className="grid h-9 w-9 place-items-center rounded-full bg-accent text-xs font-bold text-primary">{user.role === 'admin' ? 'A' : initials(user.displayName)}</span><div className="min-w-0"><p className="truncate text-sm font-semibold" data-testid="text-current-user">{user.role === 'admin' ? 'Admin' : user.displayName}</p>{user.role === 'teacher' && user.module && <p className="font-mono-ui text-[10px] uppercase tracking-wider text-sidebar-foreground/55" data-testid="text-current-module">{moduleShort[user.module]}</p>}</div></div>
         <button onClick={signOut} className="mt-4 flex w-full items-center gap-2 rounded-md px-1 text-xs text-sidebar-foreground/55 hover:text-accent" data-testid="button-logout"><LogOut size={14} /> Sign out</button>
       </div>
    </aside>
    {mobileOpen && <button className="fixed inset-0 z-30 bg-primary/30 lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close menu overlay" data-testid="button-overlay-menu" />}
    <div className="lg:pl-64"><header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-border/70 bg-background/90 px-5 backdrop-blur sm:px-8"><div className="flex min-w-0 items-center gap-3"><button className="relative rounded-md p-2 hover:bg-muted lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open navigation" data-testid="button-open-menu"><Menu size={20} />{unreadNotices > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-destructive ring-2 ring-background" />}</button><div className="hidden sm:block lg:hidden"><Logo /></div><span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-accent px-3 py-1 font-mono-ui text-[10px] font-bold uppercase tracking-[0.14em] text-accent-foreground" data-testid="badge-panel-title" title={panel.title}><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /><span className="hidden truncate sm:inline">{panel.title}</span><span className="truncate sm:hidden">{panel.short}</span></span></div><div className="ml-auto flex shrink-0 items-center gap-3"><span className="hidden font-mono-ui text-[10px] uppercase tracking-[0.16em] text-muted-foreground sm:block">Institute desk / 01</span><span className="h-2 w-2 rounded-full bg-accent" title="Workspace connected" /></div></header><main className="mx-auto max-w-[1500px] p-5 sm:p-8">{children}</main></div>
  </div>;
}

function PageHeader({ kicker, title, detail, action }: { kicker: ReactNode; title: string; detail: string; action?: ReactNode }) {
  // Responsive by default: on a phone the header stacks (title above the action) so
  // neither the heading nor the button ever gets squeezed off the right edge, and
  // the detail wraps instead of being clipped by a fixed max-width.
  return <div className="mb-8 flex flex-col gap-4 border-b border-border/70 pb-6 sm:flex-row sm:items-end sm:justify-between">
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => window.history.back()} className="-ml-1 grid h-8 w-8 shrink-0 place-items-center rounded-md border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground" title="Back" aria-label="Back" data-testid="button-page-back"><ChevronLeft size={16} /></button>
        <p className="font-mono-ui text-[10px] uppercase tracking-[0.22em] text-primary">{kicker}</p>
      </div>
      <h1 className="mt-2 font-display text-3xl font-bold leading-tight tracking-tight sm:text-4xl lg:text-5xl" data-testid="text-page-title">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{detail}</p>
    </div>
    {action && <div className="min-w-0 max-w-full sm:ml-auto [&>*]:flex-wrap [&>*]:justify-start sm:[&>*]:justify-end">{action}</div>}
  </div>;
}

function StatCard({ label, value, detail, icon: Icon, accent = false }: { label: string; value: string | number; detail: string; icon: typeof Users; accent?: boolean }) {
  return <div className={`rounded-xl border p-5 ${accent ? 'border-accent/40 bg-accent/15' : 'border-border bg-card'}`}><div className="flex items-center justify-between"><span className={`grid h-9 w-9 place-items-center rounded-lg ${accent ? 'bg-accent text-primary' : 'bg-muted text-primary'}`}><Icon size={17} /></span><span className="font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span></div><p className="mt-7 font-display text-4xl font-bold" data-testid={`stat-${label.toLowerCase().replaceAll(' ', '-')}`}>{value}</p><p className="mt-1 text-xs text-muted-foreground">{detail}</p></div>;
}

type AdminBranch = {
  id: number;
  name: string;
  username: string | null;
  plainPassword: string | null;
  loginCode: string;
  modules: { id: string; name: string; loginCode: string }[];
};

function AdminModulesPage() {
  const branches = useBranches();
  return <>
    <PageHeader kicker="Admin / branches" title="Branches." detail="Each branch runs its own modules. Open a branch to see its modules and reset its desk login." />
    <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      {branches == null
        ? [1, 2].map((i) => <div key={i} className="h-44 animate-pulse rounded-xl bg-muted" />)
        : branches.map((branch, index) => (
          <Link key={branch.id} href={`/admin/branch/${branch.id}`} className="group relative overflow-hidden rounded-xl border border-border bg-card p-5 transition hover:border-accent/60" data-testid={`card-branch-${branch.id}`}>
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-accent via-primary/30 to-transparent" />
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Branch</p>
                <h2 className="mt-1 font-display text-2xl font-bold leading-tight">{branch.name}</h2>
              </div>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-muted font-mono-ui text-xs font-bold text-primary">{String(index + 1).padStart(2, '0')}</span>
            </div>
            <div className="mt-4 flex items-center justify-between">
              <span className="rounded-full bg-muted px-3 py-1 font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">{branch.modules.length} module{branch.modules.length === 1 ? '' : 's'}</span>
              <ArrowRight size={16} className="text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-primary" />
            </div>
          </Link>
        ))}
      {branches != null && branches.length === 0 && <p className="md:col-span-2 xl:col-span-3 rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">           No branches yet — create one below.</p>}
    </div>
  </>;
}

function AdminBranchesPage() {
  const [branches, setBranches] = useState<AdminBranch[] | null>(null);
  const loadAdminBranches = () => {
    fetch('/api/admin/branches')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (Array.isArray(data)) setBranches(data as AdminBranch[]); })
      .catch(() => undefined);
  };
  useEffect(() => { loadAdminBranches(); }, []);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editUsername, setEditUsername] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editPasswordShown, setEditPasswordShown] = useState(false);
  const [editError, setEditError] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [revealedIds, setRevealedIds] = useState<number[]>([]);
  const [pendingRevealId, setPendingRevealId] = useState<number | null>(null);
  const [confirmPwd, setConfirmPwd] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [branchName, setBranchName] = useState('');
  const [branchUserId, setBranchUserId] = useState('');
  const [branchPassword, setBranchPassword] = useState('');
  const [branchPasswordShown, setBranchPasswordShown] = useState(false);
  const [branchLoginCode, setBranchLoginCode] = useState(() => randomLoginCode());
  const [editLoginCode, setEditLoginCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [warnBranch, setWarnBranch] = useState<{ id: number; name: string } | null>(null);
  const [pwdAction, setPwdAction] = useState<{ kind: 'edit-branch' | 'delete-branch'; branchId: number; name: string } | null>(null);
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdError, setPwdError] = useState('');

  const createBranch = (event: FormEvent) => {
    event.preventDefault();
    const name = branchName.trim();
    if (!name) return;
    if (branchUserId.trim() && branchPassword.length > 0 && branchPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    const codeIssue = loginCodeError(branchLoginCode);
    if (codeIssue) {
      setError(codeIssue);
      return;
    }
    setBusy(true); setError(''); setNotice('');
    fetch('/api/admin/branches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, username: branchUserId.trim() || undefined, password: branchUserId.trim() ? branchPassword : undefined, loginCode: branchLoginCode.trim() }),
    })
      .then((res) => res.json().then((data: { error?: string; id?: number }) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error(data?.error ?? 'create failed');
        setNotice(`Branch "${name}" created${branchUserId.trim() ? ` with desk login "${branchUserId.trim()}"` : ''}.`);
        setBranchName(''); setBranchUserId(''); setBranchPassword(''); setBranchLoginCode(randomLoginCode());
        void refreshBranchCatalog().then(() => loadAdminBranches());
      })
      .catch((err: Error) => setError(err.message === 'create failed' ? 'Could not create that branch.' : err.message))
      .finally(() => setBusy(false));
  };

  const requestSaveEditBranch = (branchId: number) => {
    if (!editName.trim()) {
      setEditError('Enter a name.');
      return;
    }
    if (editPassword.trim() && editPassword.length < 6) {
      setEditError('Password must be at least 6 characters.');
      return;
    }
    const codeIssue = loginCodeError(editLoginCode);
    if (codeIssue) {
      setEditError(codeIssue);
      return;
    }
    setEditError('');
    setPwdError('');
    setPwdAction({ kind: 'edit-branch', branchId, name: editName.trim() });
  };

  const saveEditBranch = async (branchId: number, adminPassword: string) => {
    setPwdBusy(true); setPwdError('');
    try {
      const res = await fetch(`/api/admin/branches/${branchId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editName.trim(), username: editUsername.trim(), loginCode: editLoginCode.trim(), password: adminPassword }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data?.error ?? 'Could not save.');
      if (editPassword.trim()) {
        const credRes = await fetch(`/api/admin/branches/${branchId}/credential`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: editPassword, adminPassword }),
        });
        const credData = (await credRes.json()) as { error?: string };
        if (!credRes.ok) throw new Error(credData?.error ?? 'Could not update password.');
      }
      setEditingId(null); setEditError('');
      setNotice('Branch updated.');
      setPwdAction(null);
      void refreshBranchCatalog().then(() => loadAdminBranches());
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setPwdBusy(false);
    }
  };

  const confirmReveal = () => {
    if (pendingRevealId === null || !confirmPwd) return;
    setConfirmBusy(true); setConfirmError('');
    void fetch('/api/admin/account/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: confirmPwd }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('The admin password is incorrect.');
        setRevealedIds((ids) => (ids.includes(pendingRevealId) ? ids : [...ids, pendingRevealId!]));
        setPendingRevealId(null); setConfirmPwd('');
      })
      .catch((err: Error) => setConfirmError(err instanceof Error ? err.message : 'The admin password is incorrect.'))
      .finally(() => setConfirmBusy(false));
  };

  const deleteBranch = (branchId: number, adminPassword: string) => {
    setPwdBusy(true); setPwdError('');
    fetch(`/api/admin/branches/${branchId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: adminPassword }),
    })
      .then((res) => (res.ok ? undefined : res.json().then((data: { error?: string }) => { throw new Error((data as { error?: string })?.error ?? 'delete failed'); })))
      .then(() => {
        setPwdAction(null);
        setNotice('Branch deleted.');
        void refreshBranchCatalog().then(() => loadAdminBranches());
      })
      .catch((err: Error) => setPwdError(err.message))
      .finally(() => setPwdBusy(false));
  };

  const confirmPassword = (password: string) => {
    if (!pwdAction) return;
    if (pwdAction.kind === 'edit-branch') saveEditBranch(pwdAction.branchId, password);
    else if (pwdAction.kind === 'delete-branch') deleteBranch(pwdAction.branchId, password);
  };

  return <>
    <PageHeader kicker="Admin / branches" title="Branches." detail="Create a branch with its desk login, then open it to manage its modules." />
    <section className="rounded-xl border border-border bg-card p-5" data-testid="card-create-branch">
      <h3 className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Create branch</h3>
      <form onSubmit={createBranch} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="grid gap-1.5 text-sm font-medium">Name
          <Input value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="Enter branch name" data-testid="input-branch-name" />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">User ID
          <Input value={branchUserId} onChange={(e) => setBranchUserId(e.target.value)} placeholder="Enter user ID" autoComplete="off" data-testid="input-branch-user-id" />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">Password
          <span className="flex items-center gap-2">
            <Input type={branchPasswordShown ? 'text' : 'password'} value={branchPassword} onChange={(e) => setBranchPassword(e.target.value)} placeholder="Min. 6 characters" autoComplete="new-password" data-testid="input-branch-password" />
            <button type="button" onClick={() => setBranchPasswordShown((v) => !v)} className="rounded p-1 text-muted-foreground hover:text-foreground" data-testid="button-toggle-branch-password">{branchPasswordShown ? <EyeOff size={15} /> : <Eye size={15} />}</button>
          </span>
        </label>
        <div className="sm:col-span-2 lg:col-span-2">
          <LoginCodeField value={branchLoginCode} onChange={setBranchLoginCode} testId="input-branch-login-code" />
        </div>
        <div className="flex items-end">
          <Button type="submit" disabled={busy || !branchName.trim() || !!loginCodeError(branchLoginCode)} data-testid="button-create-branch"><Plus size={15} /> Create branch</Button>
        </div>
      </form>
      {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-create-branch-error">{error}</p>}
      {notice && <p className="mt-3 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-create-branch-success">{notice}</p>}
    </section>

    <h3 className="mt-8 font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Existing branches</h3>
    <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {branches == null
        ? [1, 2].map((i) => <div key={i} className="h-28 animate-pulse rounded-xl bg-muted" />)
        : branches.map((branch, index) => (
          <section key={branch.id} className={`relative rounded-xl border border-border bg-card p-5 space-y-4 ${editingId === branch.id ? 'sm:col-span-2 lg:col-span-3' : ''}`} data-testid={`card-branch-${branch.id}`}>
            <div className="absolute right-3 top-3 flex items-center gap-1">
              <button type="button" onClick={() => { setEditingId(branch.id); setEditName(branch.name); setEditUsername(branch.username ?? ''); setEditLoginCode(branch.loginCode ?? ''); setEditError(''); }} className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="Edit" aria-label="Edit" data-testid={`button-edit-branch-${branch.id}`}><Pencil size={15} /></button>
              <button type="button" onClick={() => setWarnBranch({ id: branch.id, name: branch.name })} className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" title="Delete" aria-label="Delete" data-testid={`button-delete-branch-${branch.id}`}><Trash2 size={15} /></button>
            </div>
            <div className="pr-20">
              <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">{String(index + 1).padStart(2, '0')}</p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <h2 className="font-display text-2xl font-bold leading-tight truncate">{branch.name}</h2>
                <Link href={`/admin/branch/${branch.id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline" data-testid={`link-open-branch-${branch.id}`}>Open <ArrowRight size={12} /></Link>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{branch.modules.length} module{branch.modules.length === 1 ? '' : 's'} · User ID: {branch.username ?? 'not set'}</p>
              {editingId === branch.id && (
                <form onSubmit={(e) => { e.preventDefault(); requestSaveEditBranch(branch.id); }} className="mt-3 grid gap-3 rounded-lg border border-border bg-muted/40 p-4 sm:grid-cols-2" data-testid={`form-edit-branch-${branch.id}`}>
                <label className="grid gap-1 text-xs font-medium">Name
                  <Input value={editName} onChange={(e) => setEditName(e.target.value)} data-testid={`input-branch-name-${branch.id}`} />
                </label>
                <label className="grid gap-1 text-xs font-medium">User ID
                  <Input value={editUsername} onChange={(e) => setEditUsername(e.target.value)} data-testid={`input-branch-username-${branch.id}`} />
                </label>
                <div className="sm:col-span-2"><LoginCodeField value={editLoginCode} onChange={setEditLoginCode} testId={`input-branch-login-code-${branch.id}`} /></div>
                <label className="grid gap-1 text-xs font-medium sm:col-span-2">Password <span className="font-normal text-muted-foreground">(leave empty to keep the current one)</span>
                  <div className="relative">
                    <Input type={editPasswordShown ? 'text' : 'password'} value={editPassword} onChange={(e) => setEditPassword(e.target.value)} placeholder="New password" minLength={6} autoComplete="new-password" data-testid={`input-branch-password-${branch.id}`} />
                    <button type="button" onClick={() => setEditPasswordShown((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground" tabIndex={-1} data-testid={`button-toggle-branch-password-${branch.id}`}>{editPasswordShown ? <EyeOff size={14} /> : <Eye size={14} />}</button>
                  </div>
                </label>
                {editError && <p className="text-xs text-destructive sm:col-span-2" data-testid={`status-edit-branch-error-${branch.id}`}>{editError}</p>}
                <div className="flex items-center gap-2 sm:col-span-2">
                  <Button type="submit" size="sm" disabled={editBusy || !editName.trim() || !!loginCodeError(editLoginCode)} data-testid={`button-save-branch-edit-${branch.id}`}>Save</Button>
                  <button type="button" className="text-xs font-semibold text-muted-foreground hover:text-foreground" onClick={() => { setEditingId(null); setEditError(''); }}>Cancel</button>
                </div>
              </form>
            )}
            <div className="mt-4 border-t border-border/70 pt-4 space-y-2">
              <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Desk password</p>
              <p className="text-xs text-muted-foreground">
                Password: <b className="text-foreground" data-testid={`text-branch-password-${branch.id}`}>{revealedIds.includes(branch.id) ? (branch.plainPassword ?? '—') : '••••••••'}</b>{' '}
                <button type="button" onClick={() => { if (revealedIds.includes(branch.id)) { setRevealedIds((ids) => ids.filter((id) => id !== branch.id)); } else { setPendingRevealId(branch.id); setConfirmPwd(''); setConfirmError(''); } }} className="rounded p-1 align-middle text-muted-foreground hover:text-foreground" data-testid={`button-toggle-branch-password-${branch.id}`} aria-label={revealedIds.includes(branch.id) ? 'Hide password' : 'Reveal password'}>{revealedIds.includes(branch.id) ? <EyeOff size={13} /> : <Eye size={13} />}</button>
              </p>
              <LoginLinkActions code={branch.loginCode} testId={`branch-${branch.id}`} fullWidth />
            </div>
          </div>
          </section>
        ))}
      {pendingRevealId !== null && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-primary/30 p-4" data-testid="modal-admin-branch-confirm">
          <div className="w-full max-w-sm rounded-xl border border-border bg-background p-6 shadow-lg">
            <h3 className="font-display text-lg font-bold">Reveal desk password</h3>
            <p className="mt-1 text-sm text-muted-foreground">Confirm with the admin password to show this branch's desk password.</p>
            <form onSubmit={(e) => { e.preventDefault(); confirmReveal(); }} className="mt-4 grid gap-3">
              <PasswordField label="Admin password" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} autoFocus required data-testid="input-branch-admin-confirm-password" toggleTestId="button-toggle-branch-admin-confirm-pwd" />
              {confirmError && <p className="text-xs text-destructive" data-testid="status-branch-admin-confirm-error">{confirmError}</p>}
              <div className="flex items-center gap-2">
                <Button type="submit" size="sm" disabled={confirmBusy || !confirmPwd.trim()} data-testid="button-confirm-branch-reveal">Reveal</Button>
                <button type="button" className="text-xs font-semibold text-muted-foreground hover:text-foreground" onClick={() => { setPendingRevealId(null); setConfirmPwd(''); setConfirmError(''); }}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {branches != null && branches.length === 0 && <p className="md:col-span-2 lg:col-span-3 rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">No branches yet — create your first one above.</p>}
    </div>
    {warnBranch && (
      <DeleteImpactDialog
        open
        kind="branch"
        id={warnBranch.id}
        name={warnBranch.name}
        onCancel={() => setWarnBranch(null)}
        onContinue={() => {
          setPwdError('');
          setPwdAction({ kind: 'delete-branch', branchId: warnBranch.id, name: warnBranch.name });
          setWarnBranch(null);
        }}
      />
    )}
    <ConfirmAdminPassword
      open={pwdAction?.kind === 'edit-branch'}
      title="Confirm to edit this branch"
      message={`Enter your admin password to save the changes to “${pwdAction?.name ?? ''}”.`}
      confirmLabel="Save changes"
      busy={pwdBusy}
      externalError={pwdError}
      onCancel={() => { setPwdAction(null); setPwdError(''); }}
      onConfirm={confirmPassword}
    />
    <ConfirmAdminPassword
      open={pwdAction?.kind === 'delete-branch'}
      title="Confirm to delete this branch"
      message={`Enter your admin password to permanently delete “${pwdAction?.name ?? ''}”.`}
      confirmLabel="Delete branch"
      destructive
      busy={pwdBusy}
      externalError={pwdError}
      onCancel={() => { setPwdAction(null); setPwdError(''); }}
      onConfirm={confirmPassword}
    />
  </>;
}

function AdminBranchLoginCard({ branch, onChanged }: { branch: BranchSummary; onChanged: () => void }) {
  const [pwdOpen, setPwdOpen] = useState(false);
  const [newPwd, setNewPwd] = useState('');
  const [newPwdShown, setNewPwdShown] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [pendingAction, setPendingAction] = useState<null | 'reveal' | 'password' | 'reset'>(null);
  const [confirmPwd, setConfirmPwd] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [credUserId, setCredUserId] = useState('');
  const [credPassword, setCredPassword] = useState('');
  const [credShow, setCredShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const saveCredential = (event: FormEvent) => {
    event.preventDefault();
    if (!credUserId.trim() || credPassword.length < 6) {
      setError('Enter a user ID and a password of at least 6 characters.');
      return;
    }
    setBusy(true); setError(''); setNotice('');
    fetch(`/api/admin/branches/${branch.id}/credential`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: credUserId.trim(), password: credPassword }),
    })
      .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error((data as { error?: string })?.error || 'create failed');
        setNotice(`Desk login created — user ID ${credUserId.trim()}, password ${credPassword}`);
        setCredUserId(''); setCredPassword('');
        onChanged();
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  const saveNewPassword = (event: FormEvent) => {
    event.preventDefault();
    if (newPwd.trim().length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    setBusy(true); setError(''); setNotice('');
    fetch(`/api/admin/branches/${branch.id}/credential`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: newPwd }),
    })
      .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error((data as { error?: string })?.error || 'update failed');
        setNotice('Password updated.');
        setPwdOpen(false); setNewPwd('');
        onChanged();
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  const verifyAdmin = () => {
    if (!pendingAction || !confirmPwd) return;
    const action = pendingAction;
    setConfirmBusy(true); setConfirmError('');
    fetch('/api/admin/account/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: confirmPwd }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('The admin password is incorrect.');
        if (action === 'reveal') {
          setRevealed(true);
        } else if (action === 'password') {
          setPwdOpen(true); setNewPwd(''); setNewPwdShown(false);
        } else {
          const password = randomPassword();
          setBusy(true);
          fetch(`/api/admin/branches/${branch.id}/credential`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password }),
          })
            .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
            .then(({ ok }) => {
              if (!ok) throw new Error('The reset did not take. Try again.');
              setNotice(`Password reset — user ID ${branch.username ?? ''}, new password ${password}`);
              onChanged();
            })
            .catch((err: Error) => setError(err.message))
            .finally(() => setBusy(false));
        }
        setPendingAction(null); setConfirmPwd('');
      })
      .catch((err: Error) => setConfirmError(err.message))
      .finally(() => setConfirmBusy(false));
  };

  return <>
    <section className="mt-6 rounded-xl border border-border bg-card p-5" data-testid={`card-branch-login-${branch.id}`}>
      <h3 className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Branch desk login</h3>
      {branch.username ? (
        <div className="mt-3 grid gap-1.5 text-sm sm:max-w-sm">
          <p>User ID: <span className="font-bold text-foreground" data-testid={`text-branch-username-${branch.id}`}>{branch.username}</span></p>
          <p className="flex items-center gap-2">Password:
            <span className="font-bold text-foreground" data-testid={`text-branch-password-${branch.id}`}>{revealed ? (branch.plainPassword ?? '—') : '••••••••'}</span>
            <button type="button" onClick={() => { if (revealed) { setRevealed(false); } else { setConfirmPwd(''); setConfirmError(''); setPendingAction('reveal'); } }} className="rounded p-1 text-muted-foreground hover:text-foreground" data-testid={`button-toggle-branch-password-${branch.id}`}>{revealed ? <EyeOff size={15} /> : <Eye size={15} />}</button>
          </p>
          {pwdOpen ? (
            <form onSubmit={saveNewPassword} className="mt-2 flex flex-wrap items-center gap-2" data-testid={`form-change-branch-password-${branch.id}`}>
              <div className="relative flex-1">
                <Input type={newPwdShown ? 'text' : 'password'} value={newPwd} onChange={(e) => setNewPwd(e.target.value)} placeholder="New password" autoFocus data-testid={`input-new-branch-password-${branch.id}`} />
                <button type="button" onClick={() => setNewPwdShown((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground" data-testid={`button-toggle-new-branch-password-${branch.id}`}>{newPwdShown ? <EyeOff size={14} /> : <Eye size={14} />}</button>
              </div>
              <Button type="submit" size="sm" disabled={busy || !newPwd.trim()} data-testid={`button-save-new-branch-password-${branch.id}`}>Save</Button>
              <button type="button" onClick={() => { setPwdOpen(false); setNewPwd(''); }} className="text-xs font-semibold text-muted-foreground hover:text-foreground">Cancel</button>
            </form>
          ) : (
            <div className="mt-2 flex flex-wrap items-center gap-4">
              <button type="button" className="text-xs font-semibold text-primary hover:underline" onClick={() => { setConfirmPwd(''); setConfirmError(''); setPendingAction('password'); }} data-testid={`button-change-branch-password-${branch.id}`}>Change password</button>
              <button type="button" className="text-xs font-semibold text-destructive hover:underline" onClick={() => { setConfirmPwd(''); setConfirmError(''); setPendingAction('reset'); }} data-testid={`button-reset-branch-password-${branch.id}`}>Reset to random</button>
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={saveCredential} className="mt-3 grid gap-2 sm:max-w-sm" data-testid={`form-branch-credential-${branch.id}`}>
          <Input value={credUserId} onChange={(e) => setCredUserId(e.target.value)} placeholder="Enter user ID" data-testid={`input-branch-username-${branch.id}`} />
          <div className="flex items-center gap-2">
            <Input type={credShow ? 'text' : 'password'} value={credPassword} onChange={(e) => setCredPassword(e.target.value)} placeholder="Password" className="flex-1" data-testid={`input-branch-password-${branch.id}`} />
            <button type="button" onClick={() => setCredShow((v) => !v)} className="rounded p-1 text-muted-foreground hover:text-foreground" data-testid={`button-toggle-branch-password-input-${branch.id}`}>{credShow ? <EyeOff size={15} /> : <Eye size={15} />}</button>
          </div>
          <Button type="submit" size="sm" disabled={busy || !credUserId.trim() || credPassword.length < 6} data-testid={`button-save-branch-login-${branch.id}`}><Plus size={14} /> Create login</Button>
        </form>
      )}
      {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid={`status-branch-login-error-${branch.id}`}>{error}</p>}
      {notice && <p className="mt-3 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid={`status-branch-login-success-${branch.id}`}>{notice}</p>}
    </section>
    {pendingAction && (
      <div className="fixed inset-0 z-50 grid place-items-center bg-primary/30 p-4" data-testid="modal-branch-confirm">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 shadow-lg">
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Admin verification</p>
          <h3 className="mt-1 font-display text-xl font-bold">{pendingAction === 'reveal' ? 'See branch password' : pendingAction === 'password' ? 'Change branch password' : 'Reset branch password'}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{pendingAction === 'reveal' ? `Enter your admin password to see the password for ${branch.name}.` : pendingAction === 'password' ? `Enter your admin password to set a new password for ${branch.name}.` : `Enter your admin password to reset the login for ${branch.name}.`}</p>
          <form onSubmit={(e) => { e.preventDefault(); verifyAdmin(); }} className="mt-4 grid gap-3">
            <PasswordField label="Admin password" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} autoFocus required data-testid="input-branch-admin-confirm-password" toggleTestId="button-toggle-branch-admin-confirm-pwd" />
            {confirmError && <p className="text-xs text-destructive" data-testid="status-branch-admin-confirm-error">{confirmError}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => { setConfirmPwd(''); setConfirmError(''); setPendingAction(null); }} disabled={confirmBusy} data-testid="button-cancel-branch-confirm">Cancel</Button>
              <Button type="submit" size="sm" disabled={confirmBusy || !confirmPwd} data-testid="button-submit-branch-confirm">{confirmBusy ? 'Verifying…' : pendingAction === 'reset' ? 'Reset login' : 'Confirm'}</Button>
            </div>
          </form>
        </div>
      </div>
    )}
  </>;
}

function AdminBranchPage() {
  const params = useParams<{ id: string }>();
  const branchId = Number(params.id);
  const [branches, setBranches] = useState<AdminBranch[] | null>(null);
  const [moduleName, setModuleName] = useState('');
  const [moduleLoginCode, setModuleLoginCode] = useState(() => randomLoginCode());
  const [addingModule, setAddingModule] = useState(false);
  const [editingModuleId, setEditingModuleId] = useState<string | null>(null);
  const [editModuleName, setEditModuleName] = useState('');
  const [editModuleLoginCode, setEditModuleLoginCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [warnModule, setWarnModule] = useState<{ id: string; name: string } | null>(null);
  const [pwdAction, setPwdAction] = useState<{ kind: 'edit-module' | 'delete-module'; moduleId?: string; name: string } | null>(null);
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdError, setPwdError] = useState('');

  const loadBranches = () => {
    fetch('/api/admin/branches')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (Array.isArray(data)) setBranches(data as AdminBranch[]); })
      .catch(() => undefined);
  };
  useEffect(() => { loadBranches(); }, []);
  const branch = branches?.find((b) => b.id === branchId) ?? null;

  const createModule = (event: FormEvent) => {
    event.preventDefault();
    if (!moduleName.trim() || !branch) return;
    const codeIssue = loginCodeError(moduleLoginCode);
    if (codeIssue) { setError(codeIssue); return; }
    setBusy(true); setError(''); setNotice('');
    fetch('/api/admin/modules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branchId: branch.id, name: moduleName.trim(), loginCode: moduleLoginCode.trim() }),
    })
      .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error((data as { error?: string })?.error || 'create failed');
        const created = data as { name?: string; id?: string };
        setNotice(`Module "${created.name ?? moduleName.trim()}" added${created.id ? ` — desk /${created.id}` : ''}.`);
        setModuleName(''); setModuleLoginCode(randomLoginCode()); setAddingModule(false);
        void refreshBranchCatalog().then(loadBranches);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  const requestRenameModule = (moduleId: string) => (event: FormEvent) => {
    event.preventDefault();
    if (!editModuleName.trim()) return;
    const codeIssue = loginCodeError(editModuleLoginCode);
    if (codeIssue) { setError(codeIssue); return; }
    setError('');
    setPwdError('');
    setPwdAction({ kind: 'edit-module', moduleId, name: editModuleName.trim() });
  };

  const renameModule = (moduleId: string, adminPassword: string) => {
    setPwdBusy(true); setPwdError('');
    fetch(`/api/admin/modules/${encodeURIComponent(moduleId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: editModuleName.trim(), loginCode: editModuleLoginCode.trim(), password: adminPassword }),
    })
      .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error((data as { error?: string })?.error ?? 'Could not save.');
        setEditingModuleId(null);
        setNotice('Module updated.');
        setPwdAction(null);
        void refreshBranchCatalog().then(loadBranches);
      })
      .catch((err: Error) => setPwdError(err.message))
      .finally(() => setPwdBusy(false));
  };

  const deleteModule = (moduleId: string, adminPassword: string) => {
    setPwdBusy(true); setPwdError('');
    fetch(`/api/admin/modules/${encodeURIComponent(moduleId)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: adminPassword }),
    })
      .then((res) => (res.ok ? undefined : res.json().then((data: { error?: string }) => { throw new Error((data as { error?: string })?.error ?? 'delete failed'); })))
      .then(() => {
        setNotice('Module deleted.');
        setPwdAction(null);
        void refreshBranchCatalog().then(loadBranches);
      })
      .catch((err: Error) => setPwdError(err.message))
      .finally(() => setPwdBusy(false));
  };

  const confirmPassword = (password: string) => {
    if (!pwdAction) return;
    if (pwdAction.kind === 'edit-module') renameModule(pwdAction.moduleId ?? '', password);
    else if (pwdAction.kind === 'delete-module') deleteModule(pwdAction.moduleId ?? '', password);
  };

  if (branches != null && !branch) {
    return <>
      <PageHeader kicker="Admin / branches" title="Branch not found." detail="That branch does not exist." />
      <Link href="/admin/dashboard" className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-4 py-2 text-sm font-semibold text-primary hover:bg-muted" data-testid="link-back-to-branches"><ChevronLeft size={14} /> Back to branches</Link>
    </>;
  }

  return <>
    <PageHeader kicker="Admin / branches" title={branch ? branch.name : 'Branch'} detail={branch ? `${branch.modules.length} module${branch.modules.length === 1 ? '' : 's'} in this branch.` : 'Loading…'} action={branch ? <LoginLinkActions code={branch.loginCode} testId={`branch-header-${branch.id}`} /> : undefined} />
    {error && <p className="mb-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-branch-page-error">{error}</p>}
    {notice && <p className="mb-4 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-branch-page-success">{notice}</p>}
    <section className="rounded-xl border border-border bg-card p-5" data-testid={`card-branch-modules-${branch?.id ?? 'loading'}`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Modules</h3>
          <button type="button" onClick={() => { setAddingModule((v) => !v); setModuleName(''); setModuleLoginCode(randomLoginCode()); setError(''); }} className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline" data-testid="button-branch-add-module-toggle"><Plus size={13} /> Add module</button>
      </div>
      {addingModule && (
        <form onSubmit={createModule} className="mt-4 flex flex-wrap items-end gap-3" data-testid="form-add-module">
          <label className="grid gap-1.5 text-sm font-medium">Module name
            <Input value={moduleName} onChange={(e) => setModuleName(e.target.value)} placeholder="Enter module name" autoFocus className="w-64" data-testid="input-module-name" />
          </label>
          <div className="min-w-[16rem] flex-1">
            <LoginCodeField value={moduleLoginCode} onChange={setModuleLoginCode} testId="input-module-login-code" />
          </div>
          <Button type="submit" size="sm" disabled={busy || !moduleName.trim() || !!loginCodeError(moduleLoginCode)} data-testid="button-add-module-save">{busy ? 'Adding…' : 'Add module'}</Button>
          <button type="button" onClick={() => { setAddingModule(false); setModuleName(''); setModuleLoginCode(randomLoginCode()); }} className="text-xs font-semibold text-muted-foreground hover:text-foreground">Cancel</button>
        </form>
      )}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {(branch?.modules ?? []).map((mod) => (
          <div key={mod.id} className="relative flex flex-col rounded-lg border border-border bg-background p-4 transition hover:border-accent/60" data-testid={`card-branch-module-${mod.id}`}>
            <div className="absolute right-2 top-2 flex items-center gap-0.5">
              <button type="button" onClick={() => { setEditingModuleId(mod.id); setEditModuleName(mod.name); setEditModuleLoginCode(mod.loginCode ?? ''); setError(''); }} className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="Edit module" aria-label="Edit module" data-testid={`button-edit-module-${mod.id}`}><Pencil size={14} /></button>
              <button type="button" onClick={() => { setWarnModule({ id: mod.id, name: mod.name }); setEditingModuleId(null); setError(''); }} className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" title="Delete module" aria-label="Delete module" data-testid={`button-delete-module-${mod.id}`}><Trash2 size={14} /></button>
            </div>
            <span className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Module</span>
            <h3 className="mt-2 pr-12 font-display text-lg font-bold leading-tight">{mod.name}</h3>
            <div className="mt-2"><LoginLinkActions code={mod.loginCode} testId={`module-${mod.id}`} /></div>
            <Link href={branch ? `/admin/branch/${branch.id}/module/${mod.id}` : `#`} className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:border-accent hover:text-primary" data-testid={`link-open-module-${mod.id}`}>Open module <ArrowRight size={13} /></Link>
            {editingModuleId === mod.id && (
              <form onSubmit={requestRenameModule(mod.id)} className="mt-3 grid gap-2 rounded-lg border border-border bg-muted/40 p-3" data-testid={`form-edit-module-${mod.id}`}>
                <label className="grid gap-1 text-xs font-medium">Module name
                  <Input value={editModuleName} onChange={(e) => setEditModuleName(e.target.value)} data-testid={`input-module-name-${mod.id}`} />
                </label>
                <LoginCodeField value={editModuleLoginCode} onChange={setEditModuleLoginCode} testId={`input-module-login-code-${mod.id}`} />
                <div className="flex items-center gap-2">
                  <Button type="submit" size="sm" disabled={busy || !editModuleName.trim() || !!loginCodeError(editModuleLoginCode)} data-testid={`button-save-module-${mod.id}`}>Save</Button>
                  <button type="button" className="text-xs font-semibold text-muted-foreground hover:text-foreground" onClick={() => { setEditingModuleId(null); setError(''); }}>Cancel</button>
                </div>
              </form>
            )}
          </div>
        ))}
        {branch != null && branch.modules.length === 0 && <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground sm:col-span-2 xl:col-span-3">No modules yet — add the first one above.</p>}
        {branches == null && [1, 2].map((i) => <div key={i} className="h-24 animate-pulse rounded-lg bg-muted" />)}
      </div>
    </section>
    {warnModule && (
      <DeleteImpactDialog
        open
        kind="module"
        id={warnModule.id}
        name={warnModule.name}
        onCancel={() => setWarnModule(null)}
        onContinue={() => {
          setPwdError('');
          setPwdAction({ kind: 'delete-module', moduleId: warnModule.id, name: warnModule.name });
          setWarnModule(null);
        }}
      />
    )}
    <ConfirmAdminPassword
      open={pwdAction?.kind === 'edit-module'}
      title="Confirm to edit this module"
      message={`Enter your admin password to save the changes to “${pwdAction?.name ?? ''}”.`}
      confirmLabel="Save changes"
      busy={pwdBusy}
      externalError={pwdError}
      onCancel={() => { setPwdAction(null); setPwdError(''); }}
      onConfirm={confirmPassword}
    />
    <ConfirmAdminPassword
      open={pwdAction?.kind === 'delete-module'}
      title="Confirm to delete this module"
      message={`Enter your admin password to permanently delete “${pwdAction?.name ?? ''}”.`}
      confirmLabel="Delete module"
      destructive
      busy={pwdBusy}
      externalError={pwdError}
      onCancel={() => { setPwdAction(null); setPwdError(''); }}
      onConfirm={confirmPassword}
    />
  </>;
}

function AdminModuleReportPage({ branchId }: { branchId?: number }) {
  const params = useParams<{ module: string }>();
  const moduleKey = params.module as Module;
  const catalog = useCatalogModules();
  const meta = catalog.find((m) => m.key === moduleKey);
  const [monthKey, setMonthKey] = useState(() => todayIso().slice(0, 7));
  const [summary, setSummary] = useState<{ month: string; months: string[]; totalStudents: number; marked: number; expected: number; pending: number; projectsDue?: number; projectsMarked?: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const url = branchId != null
      ? `/api/admin/modules/${moduleKey}/attendance/summary?month=${monthKey}&branchId=${branchId}`
      : `/api/admin/modules/${moduleKey}/attendance/summary?month=${monthKey}`;
    fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (alive && data) setSummary(data); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [moduleKey, monthKey, branchId]);
  if (!meta) return <><PageHeader kicker="Admin / module reports" title="Module not found." detail="That module does not exist." /></>;
  const total = summary?.totalStudents ?? 0;
  const expected = summary?.expected ?? 0;
  return <>
    <PageHeader kicker={`Admin / ${moduleShort[moduleKey]} report`} title={`${meta.name}`} detail="Live status for this module — cohort size, register coverage, and how many students have their marks." action={<label className="grid gap-1.5 text-sm font-medium">Month<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={monthKey} onChange={(e) => setMonthKey(e.target.value)} data-testid="select-report-month">{(summary?.months ?? [todayIso().slice(0, 7)]).map((m) => <option key={m} value={m}>{monthNameFromKey(m)}</option>)}</select></label>} />
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><StatCard label="Students" value={total} detail="enrolled this month" icon={Users} accent /><StatCard label="Attendance marked" value={summary ? `${summary.marked}/${expected}` : '—'} detail="records captured this month" icon={CalendarCheck2} /><StatCard label="Attendance pending" value={summary?.pending ?? '—'} detail="records yet to be filled" icon={Clock} /><StatCard label="Projects marked" value={summary?.projectsDue != null ? `${summary.projectsMarked ?? 0}/${summary.projectsDue}` : '—'} detail="projects due this month" icon={ClipboardCheck} /></div>
    <section className="mt-8" data-testid="section-marks-status">
      <div className="mb-4">
        <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Marks status</p>
        <h2 className="mt-1 font-display text-2xl font-bold">Project marks</h2>
        <p className="mt-2 text-sm text-muted-foreground">Pick a month and a project to see how many students have it due then, and how many are marked.</p>
      </div>
      <ProjectMarksCard module={moduleKey} urlFor={(month) => `/api/admin/modules/${moduleKey}/assessments/month?month=${month}${branchId != null ? `&branchId=${branchId}` : ''}`} testId="card-marks-status" />
    </section>
  </>;
}

// Read-only summary. Creating, revealing, changing and deleting a module login
// all happen on the module page, gated behind the admin's own password.
function OwnerLoginCard({ m, owners }: { m: (typeof adminModules)[number]; owners: Teacher[] }) {
  return <div className="rounded-xl border border-border bg-card p-5" data-testid={`card-panel-login-${m.key}`}>
    <div className="flex items-center justify-between">
      <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">{moduleShort[m.key]} desk</p>
      <span className={`rounded-full px-2.5 py-1 font-mono-ui text-[10px] ${owners.length ? 'bg-accent/20 text-primary' : 'bg-muted text-muted-foreground'}`} data-testid={`status-owner-${m.key}`}>{owners.length ? `${owners.length} login${owners.length === 1 ? '' : 's'}` : 'No login yet'}</span>
    </div>
    <h3 className="mt-2 font-display text-xl font-bold">{moduleNames[m.key]}</h3>
    {owners.length ? (
      <div className="mt-3 grid gap-2">
        {owners.map((owner) => (
          <div key={owner.id} className="space-y-1 rounded-lg bg-muted/60 p-3 font-mono-ui text-xs" data-testid={`panel-login-${m.key}-${owner.id}`}>
            <p className="truncate font-sans text-sm font-semibold" data-testid={`text-owner-name-${m.key}-${owner.id}`}>{owner.displayName || owner.username}</p>
            <p className="truncate">User ID: <span className="font-bold text-foreground" data-testid={`text-owner-username-${m.key}-${owner.id}`}>{owner.username}</span></p>
            <p>Password: <span className="font-bold text-foreground" data-testid={`text-owner-password-${m.key}-${owner.id}`}>••••••••</span></p>
          </div>
        ))}
      </div>
    ) : (
      <p className="mt-3 text-sm text-muted-foreground">This module has no teacher login yet.</p>
    )}
    <Link href={`/admin/module/${m.key}`} className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline" data-testid={`link-manage-login-${m.key}`}>{owners.length ? 'View or edit logins' : 'Create login'} <ArrowRight size={15} /></Link>
    <p className="mt-2 text-xs text-muted-foreground">Passwords are only shown on the module page, after your admin password.</p>
  </div>;
}

function AdminPanelLoginsPage() {
  const teachers = useListTeachers();
  const catalog = useCatalogModules();
  const ownersFor = (module: Module) => (teachers.data ?? []).filter((t) => t.module === module);
  return <>
    <PageHeader kicker="Admin / panel access" title="Create panel logins yourself." detail="Logins are created from each module's own page. A module can hold several, and each owner can only open their own module desk." />
    <div className="grid gap-4 lg:grid-cols-3">{catalog.map((m) => <OwnerLoginCard key={m.key} m={m} owners={ownersFor(m.key)} />)}</div>
  </>;
}

function apiErrorMessage(err: unknown, fallback: string): string {
  const data = (err as { data?: unknown } | null)?.data;
  if (data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string') {
    return (data as { error: string }).error;
  }
  return err instanceof Error ? err.message : fallback;
}

function ModuleDetailPage({ branchId }: { branchId?: number }) {
  const params = useParams<{ module: string }>();
  const moduleKey = params.module as Module;
  const catalog = useCatalogModules();
  const meta = catalog.find((m) => m.key === moduleKey);
  const teachers = useListTeachers();
  const create = useCreateTeacher();
  const update = useUpdateTeacher();
  const remove = useDeleteTeacher();

  const [showForm, setShowForm] = useState(false);
  const [showPwd, setShowPwd] = useState(false);
  const [form, setForm] = useState({ displayName: '', username: '', password: '' });
  const [justCreated, setJustCreated] = useState<{ displayName: string; username: string; password: string } | null>(null);
  const [justCreatedShown, setJustCreatedShown] = useState(false);
  const [revealedIds, setRevealedIds] = useState<number[]>([]);
  const [pwdEditId, setPwdEditId] = useState<number | null>(null);
  const [newPwd, setNewPwd] = useState('');
  const [newPwdShown, setNewPwdShown] = useState(false);
  const [pending, setPending] = useState<{ type: 'reveal' | 'delete' | 'password'; teacher: Teacher } | null>(null);
  const [confirmPwd, setConfirmPwd] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [moduleLoginCode, setModuleLoginCode] = useState<string | null>(null);

  // The module's own login link lives on the branches payload; read it so this page can
  // offer the same "open / copy" controls as the branch screens.
  useEffect(() => {
    let alive = true;
    fetch('/api/admin/branches')
      .then((res) => (res.ok ? res.json() : []))
      .then((data: AdminBranch[]) => {
        if (!alive) return;
        const found = data.flatMap((b) => b.modules).find((m) => m.id === moduleKey);
        setModuleLoginCode(found?.loginCode ?? null);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [moduleKey]);

  // Filter teachers by branch if branchId is provided
  const moduleTeachers = (teachers.data ?? []).filter((t) => t.module === moduleKey);
  const designation = `${moduleShort[moduleKey] ?? ''} Instructor`;
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: getListTeachersQueryKey() }); };
  const closePwdEdit = () => { setPwdEditId(null); setNewPwd(''); setNewPwdShown(false); };

  // Seeing a password, changing one and deleting a login all require the admin's
  // own password, confirmed server-side (Supabase, with an admins-hash fallback).
  const verifyAdmin = () => {
    if (!pending || !confirmPwd) return;
    const target = pending.teacher;
    const action = pending.type;
    setConfirmBusy(true); setConfirmError('');
    void fetch('/api/admin/account/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: confirmPwd }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('The admin password is incorrect.');
        setError(''); setSuccess('');
        if (action === 'reveal') {
          setRevealedIds((ids) => (ids.includes(target.id) ? ids : [...ids, target.id]));
        } else if (action === 'password') {
          setPwdEditId(target.id); setNewPwd(''); setNewPwdShown(false);
        } else {
          remove.mutate({ id: target.id }, {
            onSuccess: () => {
              refresh();
              setRevealedIds((ids) => ids.filter((id) => id !== target.id));
              setPwdEditId((id) => (id === target.id ? null : id));
              setJustCreated((jc) => (jc && jc.username === target.username ? null : jc));
              setSuccess(`Login for ${target.displayName || target.username} deleted.`);
            },
            onError: (err) => setError(apiErrorMessage(err, 'Could not delete this login.')),
          });
        }
        setConfirmPwd(''); setConfirmError(''); setPending(null);
      })
      .catch((err) => setConfirmError(err instanceof Error ? err.message : 'The admin password is incorrect.'))
      .finally(() => setConfirmBusy(false));
  };

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    setError(''); setSuccess('');
    const payload = { username: form.username.trim(), password: form.password, displayName: form.displayName.trim(), module: moduleKey, branchId };
    create.mutate({ data: payload }, {
      onSuccess: () => {
        refresh();
        setJustCreated({ displayName: payload.displayName, username: payload.username, password: payload.password });
        setJustCreatedShown(false);
        setForm({ displayName: '', username: '', password: '' });
        setShowForm(false);
        setShowPwd(false);
        setSuccess('Teacher login created.');
      },
      onError: (err) => setError(apiErrorMessage(err, 'Could not create login.')),
    });
  };

  const handleChangePassword = (e: FormEvent, t: Teacher) => {
    e.preventDefault();
    setError(''); setSuccess('');
    update.mutate({ id: t.id, data: { password: newPwd } }, {
      onSuccess: () => {
        refresh();
        setRevealedIds((ids) => ids.filter((id) => id !== t.id));
        closePwdEdit();
        setSuccess(`Password updated for ${t.displayName || t.username}.`);
      },
      onError: (err) => setError(apiErrorMessage(err, 'Could not update the password.')),
    });
  };

  if (!meta) return <PageHeader kicker="Admin / module detail" title="Module not found." detail="That module does not exist." />;

  return <>
    <PageHeader kicker="Admin / module detail" title={meta.name} detail={`Manage and oversee the ${meta.name.toLowerCase()} module.`} action={moduleLoginCode ? <LoginLinkActions code={moduleLoginCode} testId={`module-detail-${moduleKey}`} /> : undefined} />
    {error && <div className="mb-4 rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive" data-testid="banner-module-error">{error}</div>}
    {success && <div className="mb-4 rounded-md bg-accent/10 px-4 py-3 text-sm text-primary" data-testid="banner-module-success">{success}</div>}

    {pending && (
      <div className="fixed inset-0 z-50 grid place-items-center bg-primary/30 p-4" data-testid="modal-admin-confirm">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 shadow-lg">
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Admin verification</p>
          <h3 className="mt-1 font-display text-xl font-bold">{pending.type === 'reveal' ? 'See teacher password' : pending.type === 'password' ? 'Change teacher password' : 'Delete teacher login'}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{pending.type === 'reveal' ? `Enter your admin password to see the password for ${pending.teacher.displayName || pending.teacher.username}.` : pending.type === 'password' ? `Enter your admin password to set a new password for ${pending.teacher.displayName || pending.teacher.username}.` : `This permanently removes the login for ${pending.teacher.displayName || pending.teacher.username}. Enter your admin password to confirm.`}</p>
          <form onSubmit={(e) => { e.preventDefault(); verifyAdmin(); }} className="mt-4 grid gap-3">
            <PasswordField label="Admin password" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} autoFocus required data-testid="input-admin-confirm-password" toggleTestId="button-toggle-admin-confirm-pwd" />
            {confirmError && <p className="text-xs text-destructive" data-testid="status-admin-confirm-error">{confirmError}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => { setConfirmPwd(''); setConfirmError(''); setPending(null); }} disabled={confirmBusy} data-testid="button-cancel-confirm">Cancel</Button>
              <Button type="submit" size="sm" variant={pending.type === 'delete' ? 'destructive' : 'default'} disabled={confirmBusy || !confirmPwd} data-testid="button-submit-confirm">{confirmBusy ? 'Verifying…' : pending.type === 'delete' ? 'Delete login' : 'Confirm'}</Button>
            </div>
          </form>
        </div>
      </div>
    )}

    <ModuleStatusSection moduleKey={moduleKey} branchId={branchId} />
  </>;
}

function ModuleStatusSection({ moduleKey, branchId }: { moduleKey: Module; branchId?: number }) {
  const [monthKey, setMonthKey] = useState(() => todayIso().slice(0, 7));
  const [summary, setSummary] = useState<{ months: string[] } | null>(null);
  useEffect(() => {
    let alive = true;
    setSummary(null);
    const url = branchId != null
      ? `/api/admin/modules/${moduleKey}/attendance/summary?month=${monthKey}&branchId=${branchId}`
      : `/api/admin/modules/${moduleKey}/attendance/summary?month=${monthKey}`;
    fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (alive && data) setSummary(data); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [moduleKey, monthKey, branchId]);



  return <section className="mt-6 rounded-xl border border-border bg-card p-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Status summary</p>
        <h2 className="mt-1 font-display text-2xl font-bold">Attendance &amp; assessment</h2>
        <p className="mt-2 max-w-md text-sm text-muted-foreground">How many students this module marked on a day — the day view follows the month pick above. Project marks: pick a month and a project below.</p>
      </div>
      <label className="grid gap-1.5 text-sm font-medium">Month<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={monthKey} onChange={(e) => setMonthKey(e.target.value)} data-testid="select-status-month">{(summary?.months ?? [todayIso().slice(0, 7)]).map((m) => <option key={m} value={m}>{monthNameFromKey(m)}</option>)}</select></label>
    </div>
    {/* The day view follows the month pick above: the same attendance card
        re-reads its date when the month switches. */}
    <div className="mt-5">
      <DayStatusCard monthKey={monthKey} moduleKey={moduleKey} scope="admin" label="Attendance" icon={CalendarCheck2} testId="status-attendance" branchId={branchId} />
    </div>
    <div className="mt-4">
      <ProjectMarksCard module={moduleKey} urlFor={(month) => `/api/admin/modules/${moduleKey}/assessments/month?month=${month}${branchId != null ? `&branchId=${branchId}` : ''}`} testId="status-assessment" />
    </div>
  </section>;
}

// One day of one module, counted four ways. Shared by the module desk and the admin
// module page so the two desks can never read different numbers for the same day.
type DayStatusName = { id: string; fullName: string };
type DayStatus = {
  date: string;
  sunday: boolean;
  event: { date: string; title: string } | null;
  classCancellation: { date: string; reason: string } | null;
  totalStudents: number;
  eligible: number;
  present: number;
  absent: number;
  leave: number;
  unmarked: number;
  presentNames?: DayStatusName[];
  absentNames?: DayStatusName[];
  leaveNames?: DayStatusName[];
  unmarkedNames?: DayStatusName[];
  assessmentMarked: number;
  assessmentPending: number;
};

function DayStatusCard({ monthKey, moduleKey, scope, label, icon: Icon, testId, wide = false, branchId }: { monthKey?: string; moduleKey: Module; scope: 'admin' | 'teacher' | 'branch'; label: string; icon: typeof Users; testId: string; wide?: boolean; branchId?: number }) {
  const [date, setDate] = useState(todayIso);
  const [status, setStatus] = useState<DayStatus | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  // When the surrounding page picks a different month, the day counter follows to the
  // start of it — the date chips stay authoritative until the month moves again.
  useEffect(() => {
    if (!monthKey) return;
    const today = todayIso();
    if (monthKey === today.slice(0, 7)) {
      setDate(today);
    } else {
      setDate(`${monthKey}-01`);
    }
  }, [monthKey]);

  useEffect(() => {
    let alive = true;
    setStatus(null);
    const url = scope === 'admin'
      ? `/api/admin/modules/${moduleKey}/day-status?date=${date}${branchId != null ? `&branchId=${branchId}` : ''}`
      : scope === 'branch'
      ? `/api/branch/modules/${moduleKey}/day-status?date=${date}`
      : `/api/teacher/day-status?date=${date}`;
    fetch(url)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (alive && ok) setStatus(data as DayStatus); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [moduleKey, scope, date, reloadToken, branchId]);

  const tiles = status == null ? [] : [
    { key: 'present', label: 'Present', value: status.present, tone: 'text-emerald-600', names: status.presentNames ?? [] },
    { key: 'absent', label: 'Absent', value: status.absent, tone: 'text-destructive', names: status.absentNames ?? [] },
    { key: 'leave', label: 'On leave', value: status.leave, tone: 'text-amber-600', names: status.leaveNames ?? [] },
    { key: 'unmarked', label: 'Not marked', value: status.unmarked, tone: 'text-muted-foreground', names: status.unmarkedNames ?? [] },
  ];

  return <div className="rounded-xl border border-border bg-card p-5" data-testid={testId}>
    <div className={wide ? 'flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between' : ''}>
      <div className={wide ? 'lg:w-64 lg:shrink-0' : ''}>
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-muted text-primary"><Icon size={17} /></span>
            <span className="font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
          </span>
        </div>
        {/* The date carries the calendar icon and is itself the picker, so there is only one
            control on the card. */}
        <div className="mt-4">
          <DatePicker value={date} onChange={setDate} testId={`${testId}-date`}>
            <span className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left transition hover:bg-muted" data-testid={`${testId}-day`}>
              <CalendarCheck2 size={15} className="shrink-0 text-muted-foreground" />
              <span className="font-display text-sm font-bold leading-tight">{longDate(date)}</span>
            </span>
          </DatePicker>
        </div>

        {status == null ? <div className="mt-4 h-16 animate-pulse rounded bg-muted" />
          : status.event != null ? <div className="mt-4 rounded-lg border border-amber-400/70 bg-amber-50 p-4" data-testid={`${testId}-event`}>
            <p className="font-mono-ui text-[10px] uppercase tracking-wider text-amber-700">Event</p>
            <p className="mt-1 font-display text-xl font-bold text-amber-900">{status.event.title}</p>
            <p className="mt-1 text-xs text-amber-800">No attendance is counted on this day for any module, and it is left out of everyone&apos;s percentage.</p>
          </div>
          : status.classCancellation != null ? <div className="mt-4 rounded-lg border border-amber-400/70 bg-amber-50 p-4" data-testid={`${testId}-class-cancelled`}>
            <p className="font-mono-ui text-[10px] uppercase tracking-wider text-amber-700">Class not held</p>
            <p className="mt-1 text-sm font-medium text-amber-900">{status.classCancellation.reason}</p>
            <p className="mt-1 text-xs text-amber-800">Attendance for this module is not counted on this day.</p>
          </div>
          : status.sunday ? <div className="mt-4 rounded-lg bg-muted/50 p-4" data-testid={`${testId}-sunday`}>
            <p className="font-display text-xl font-bold text-muted-foreground">Sunday</p>
            <p className="mt-1 text-xs text-muted-foreground">Not a teaching day, so nothing was marked and nothing is counted.</p>
          </div>
          : <div className="mt-4">
            <p className="font-display text-4xl font-bold">{status.present}<span className="text-2xl text-muted-foreground"> / {status.eligible}</span></p>
          </div>}
      </div>

      {/* Wide: the four buckets sit beside the headline, vertically centred against it
          rather than hanging off the top. */}
      {status != null && status.event == null && status.classCancellation == null && !status.sunday && <div className={wide ? 'grid flex-1 grid-cols-2 gap-2 self-center sm:grid-cols-4 lg:max-w-2xl' : 'mt-4 grid grid-cols-4 gap-2'}>
        {tiles.map((tile) => <Popover key={tile.key}>
          <PopoverTrigger asChild>
            <button type="button" className="rounded-lg bg-muted/60 px-2 py-3 text-center transition hover:bg-muted" data-testid={`${testId}-${tile.key}`}>
              <p className={`font-display text-2xl font-bold ${tile.tone}`}>{tile.value}</p>
              <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{tile.label}</p>
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-3" align="start">
            <p className="mb-2 text-xs font-semibold">{tile.label} ({tile.names.length})</p>
            {tile.names.length === 0 ? <p className="text-xs text-muted-foreground">No students.</p> : (
              <div className="max-h-56 overflow-y-auto text-xs">
                <ul className="grid gap-1.5">
                  {tile.names.map((s) => <li key={s.id} className="rounded border border-border bg-muted/30 px-2 py-1"><span className="font-medium">{s.fullName}</span> <span className="text-muted-foreground">({s.id})</span></li>)}
                </ul>
              </div>
            )}
          </PopoverContent>
        </Popover>)}
      </div>}
    </div>
  </div>;
}


// The module desk's marks card: just the Month + Project pickers (the same ones as Mark
// Assessment) and a jump to the marking page. The user cut the "up to date / past due /
// this month" summary lines that used to sit above the pickers.
function MarksStatusCard({ module }: { module?: Module | null }) {
  return <ProjectMarksCard module={module} urlFor={(month) => `/api/teacher/assessments/month?month=${month}`} markHref="/teacher/assessment" testId="card-assessments" />;
}

// The project-marks card used on the module desk and on the admin / branch module pages:
// Month + Project pickers that say how many students of that project are marked. `urlFor`
// picks the right API for the portal; `markHref` adds a "Mark now" link (teacher only).
function ProjectMarksCard({ module, urlFor, markHref, testId }: { module?: Module | null; urlFor: (month: string) => string; markHref?: string; testId: string }) {
  return <div className="rounded-xl border border-border bg-card p-5" data-testid={testId}>
    <div className="flex items-center justify-between">
      <span className="grid h-9 w-9 place-items-center rounded-lg bg-muted text-primary"><ClipboardCheck size={17} /></span>
      <span className="font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">Project marks</span>
    </div>
    <DeskProjectPicker key={module} module={module} urlFor={urlFor} />
    {markHref && <Link href={markHref} className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline" data-testid="link-mark-now">Mark now <ArrowRight size={14} /></Link>}
  </div>;
}

// The same Month + Project pickers as Mark Assessment, on the desk: pick both and it says
// how many of that project's students (due in that month) are marked and how many are left.
function DeskProjectPicker({ module, urlFor }: { module?: Module | null; urlFor: (month: string) => string }) {
  const [monthKey, setMonthKey] = useState('');
  const [cycle, setCycle] = useState<'' | number>('');
  const [months, setMonths] = useState<string[]>([]);
  const [rows, setRows] = useState<AssessmentMonthRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    setRows(null);
    const url = urlFor(monthKey || todayIso().slice(0, 7));
    fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { months: string[]; rows: AssessmentMonthRow[] } | null) => { if (alive && data) { setMonths(data.months); setRows(data.rows); } })
      .catch(() => undefined);
    return () => { alive = false; };
    // urlFor is rebuilt every render; the URL string itself is what should trigger a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlFor(monthKey || todayIso().slice(0, 7))]);
  const plan = projectPlanForModule(module);
  const selectedProject = plan.find((entry) => entry.cycle === cycle);
  const ready = monthKey !== '' && selectedProject !== undefined;
  const picked = ready && rows ? rows.filter((row) => row.cycle === cycle) : [];
  const marked = picked.filter((row) => row.marks != null).length;
  const left = picked.length - marked;
  const percent = picked.length === 0 ? 0 : Math.round((marked / picked.length) * 100);
  return <div className="mt-4 rounded-lg border border-border bg-muted/30 p-3" data-testid="desk-project-picker">
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-xs font-medium">Month
        <Select value={monthKey === '' ? undefined : monthKey} onValueChange={setMonthKey}>
          <SelectTrigger className="h-8 w-40 bg-card text-sm" data-testid="desk-select-month"><SelectValue placeholder="Select month" /></SelectTrigger>
          <SelectContent side="bottom" avoidCollisions={false} className="max-h-72">
            {(months.length > 0 ? months : [todayIso().slice(0, 7)]).map((m) => <SelectItem key={m} value={m}>{monthNameFromKey(m)}</SelectItem>)}
          </SelectContent>
        </Select>
      </label>
      <label className="grid min-w-0 max-w-full gap-1 text-xs font-medium">Project
        <Select value={cycle === '' ? undefined : String(cycle)} onValueChange={(value) => setCycle(Number(value))}>
          <SelectTrigger className="h-8 w-64 max-w-full bg-card text-sm" data-testid="desk-select-project"><SelectValue placeholder="Select project" /></SelectTrigger>
          <SelectContent side="bottom" avoidCollisions={false} className={module === 'dm' ? "max-h-72 max-w-[calc(100vw-2rem)]" : "max-h-72"}>
            {plan.map((entry) => <SelectItem key={entry.cycle} value={String(entry.cycle)}>{formatProjectLabel(entry)}</SelectItem>)}
          </SelectContent>
        </Select>
      </label>
    </div>
    {!ready ? <p className="mt-2 text-xs text-muted-foreground">Select a month and a project to see how many students are marked.</p>
      : rows == null ? <div className="mt-3 h-10 animate-pulse rounded bg-muted" />
      : picked.length === 0 ? <p className="mt-2 text-sm text-muted-foreground" data-testid="desk-project-result">No student has {formatProjectLabel(selectedProject)} due in {monthNameFromKey(monthKey)}.</p>
      : <div className="mt-3" data-testid="desk-project-result">
        <p className="text-sm font-semibold">{formatProjectLabel(selectedProject)} · {monthNameFromKey(monthKey)}: {picked.length} student{picked.length === 1 ? '' : 's'}</p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${percent}%` }} /></div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-primary"><Check size={13} /> {marked} marked</span>
          <span className={`inline-flex items-center gap-1.5 font-semibold ${left > 0 ? 'text-destructive' : 'text-muted-foreground'}`}><Clock size={13} /> {left} still to mark</span>
        </div>
      </div>}
  </div>;
}

function TeacherPage({ user }: { user: CurrentUser }) {
  const students = useListTeacherStudents();
  const [overview, setOverview] = useState<{ totalStudents: number; attendanceMarked: number; attendancePending: number; assessmentMarked: number; assessmentPending: number } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch('/api/teacher/overview').then((res) => res.json().then((data) => ({ ok: res.ok, data }))).then(({ ok, data }) => { if (alive && ok) setOverview(data as typeof overview); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const total = overview?.totalStudents ?? students.data?.length ?? 0;
  const moduleKey = (user.module ?? 'ai') as Module;
  return <>
    <PageHeader kicker={`Teacher / ${user.module ? moduleNames[user.module] : 'module desk'}`} title="Keep Your Module Updated." detail="Fill the register day by day, or open the student list to upload project marks." action={<Link href="/teacher/students" className="flex items-center gap-2 rounded-lg border border-accent/35 bg-accent/15 px-3 py-2 text-xs font-semibold text-primary hover:bg-accent/30" data-testid="link-open-student-list"><Users size={15} /> Open student list</Link>} />
    <div className="grid gap-4 lg:grid-cols-2" data-testid="module-desk-summary">
      {/* Just the number, but stretched to the same height as the card beside it — the two
          sit side by side and one being shorter read as a mistake. */}
      {/* Same layout as the marks card beside it: a titled header, then a big number that
          says what it counts. Only students still on the course are counted. */}
      <div className="rounded-xl border border-accent/40 bg-accent/15 p-5" data-testid="card-total-students">
        <div className="flex items-center justify-between">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent text-primary"><Users size={17} /></span>
          <span className="font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">Current status</span>
        </div>
        <p className="mt-5 font-display text-5xl font-bold leading-none" data-testid="text-total-students">{total}</p>
        <p className="mt-2 text-base font-semibold">Total students on the course</p>
        <p className="mt-1 text-sm text-muted-foreground">Students studying in this module right now. Passed-out and dropped-out students are not counted.</p>
        <Link href="/teacher/students" className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline" data-testid="link-desk-student-list">View student list <ArrowRight size={14} /></Link>
      </div>
      {/* Month + Project picker for project marks. */}
      <MarksStatusCard module={user.module} />
    </div>
    {/* Attendance gets the full width underneath: it is the card that moves day by day, so
        it has room for the date and all four buckets side by side. */}
    <div className="mt-4" data-testid="module-desk-attendance">
      <DayStatusCard moduleKey={moduleKey} scope="teacher" label="Attendance" icon={CalendarCheck2} testId="card-attendance" wide />
    </div>
    <p className="mt-4 text-xs text-muted-foreground">Tap the calendar on the attendance card to read a back date. Week-by-week and project-by-project detail is in the <Link href="/teacher/students" className="font-semibold text-primary hover:underline">student list</Link>.</p>
  </>;
}

const joinedOn = (value: string) => String(value ?? '').slice(0, 10);
// True when a student's last day on the course (left / completed / placed / other) falls
// before `day` (YYYY-MM-DD) — the client twin of the API's hasLeftBefore().
const leftBeforeDay = (leftOn: string | null | undefined, day: string) =>
  Boolean(leftOn) && String(leftOn).slice(0, 10) < String(day).slice(0, 10);

// ---------------------------------------------------------------- calendar grid
// The register picks a real calendar date; the API turns it into that student's own
// week number, because week 1 is the week each student joined.
const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function utcDay(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month, day));
}
// Mon = 0 … Sun = 6. Sunday is not a teaching day, so it has no attendance column.
function dayIndex(date: Date): number {
  return (date.getUTCDay() + 6) % 7;
}
function monthGrid(view: Date): (Date | null)[] {
  const year = view.getUTCFullYear();
  const month = view.getUTCMonth();
  const first = utcDay(year, month, 1);
  const lead = dayIndex(first);
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells: (Date | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d += 1) cells.push(utcDay(year, month, d));
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

// ------------------------------------------------------------- day register (page)
// Today in the viewer's own calendar. The page always opens on it, so nobody has to
// change the date or the month from one day to the next.
function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function shiftIso(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function longDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][date.getUTCDay()];
  return `${weekday}, ${date.getUTCDate()} ${MONTH_LABELS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function shortDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  return `${date.getUTCDate()} ${MONTH_LABELS[date.getUTCMonth()]}`;
}

type RegisterRow = Student & { week: number | null; eligible: boolean; present: boolean; leave: boolean; recorded: boolean; markedToday?: boolean };
type Mark = 'present' | 'absent' | 'leave';

function registerMark(row: RegisterRow): Mark | undefined {
  if (!row.eligible || !row.markedToday) return;
  return row.leave ? 'leave' : row.present ? 'present' : 'absent';
}

// A month grid behind a calendar icon, so any past day can be picked without a native
// <input type="date"> — that one renders in the browser's own locale and puts the month
// first, which is not the order this app uses anywhere else.
//
// The trigger is whatever the caller passes as children, so the calendar icon that is
// already on screen becomes the control rather than a second button appearing beside it.
// Reused by the module desk, the admin module page and the register itself.
type RegisterDayStatus = 'marked' | 'pending' | 'off';
const DAY_STATUS_RING: Record<RegisterDayStatus, string> = {
  marked: 'border-emerald-500',
  pending: 'border-red-500',
  off: 'border-amber-400',
};

// `dayStatus` (optional) rings each past day: green = attendance marked, red = still
// outstanding, yellow = no class (event or cancelled). `onMonthView` reports the month
// the grid is showing, as YYYY-MM, so the caller can load that month's statuses.
function DatePicker({ value, onChange, max, testId, children, align = 'right', dayStatus, onMonthView }: { value: string; onChange: (iso: string) => void; max?: string; testId?: string; children: ReactNode; align?: 'left' | 'right'; dayStatus?: Record<string, RegisterDayStatus>; onMonthView?: (month: string) => void }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => new Date(`${value}T00:00:00Z`));
  const limit = max ?? todayIso();

  useEffect(() => { if (open) setView(new Date(`${value}T00:00:00Z`)); }, [open, value]);
  const viewMonth = view.toISOString().slice(0, 7);
  useEffect(() => { if (open) onMonthView?.(viewMonth); }, [open, viewMonth]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!(event.target as HTMLElement | null)?.closest('[data-day-picker]')) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', escape); };
  }, [open]);

  const cells = monthGrid(view);
  const month = view.getUTCMonth();
  const move = (delta: number) => setView(new Date(Date.UTC(view.getUTCFullYear(), month + delta, 1)));

  return <div className="relative" data-day-picker>
    <button type="button" onClick={() => setOpen((v) => !v)} aria-label="Pick a date" aria-expanded={open} title="Pick a date" data-testid={testId}>
      {children}
    </button>
    {open && <div className={`absolute z-30 mt-2 w-64 rounded-xl border border-border bg-card p-3 shadow-lg ${align === 'right' ? 'right-0' : 'left-0'}`} role="dialog" aria-label="Pick a date" data-testid={testId ? `${testId}-popover` : undefined}>
      <div className="mb-2 flex items-center justify-between">
        <button type="button" onClick={() => move(-1)} className="rounded-md p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground" aria-label="Previous month"><ChevronLeft size={16} /></button>
        <p className="font-display text-sm font-bold">{MONTH_LABELS[month]} {view.getUTCFullYear()}</p>
        <button type="button" onClick={() => move(1)} className="rounded-md p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground" aria-label="Next month"><ChevronRight size={16} /></button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((label, index) => <span key={index} className="py-1 font-mono-ui text-[9px] uppercase text-muted-foreground">{label}</span>)}
        {cells.map((cell, index) => {
          if (!cell) return <span key={index} />;
          const iso = cell.toISOString().slice(0, 10);
          const future = iso > limit;
          const chosen = iso === value;
          const status = future ? undefined : dayStatus?.[iso];
          return <button
            key={index}
            type="button"
            disabled={future}
            onClick={() => { onChange(iso); setOpen(false); }}
            className={`grid place-items-center rounded-md py-0.5 text-xs transition ${chosen ? 'bg-primary font-bold text-primary-foreground' : future ? 'text-muted-foreground/40' : 'text-foreground hover:bg-muted'}`}
            title={status === 'marked' ? 'Attendance marked' : status === 'pending' ? 'Attendance not marked' : status === 'off' ? 'No class / event' : undefined}
            data-testid={`day-${iso}`}
            data-status={status}
          ><span className={`grid h-7 w-7 place-items-center rounded-full border-2 ${status ? DAY_STATUS_RING[status] : 'border-transparent'}`}>{cell.getUTCDate()}</span></button>;
        })}
      </div>
      <button type="button" onClick={() => { onChange(limit); setOpen(false); }} className="mt-2 w-full rounded-md border border-border py-1.5 text-xs font-semibold text-primary transition hover:bg-muted" data-testid={testId ? `${testId}-today` : undefined}>Back to today</button>
    </div>}
  </div>;
}

// Three checkboxes per student: P ticks green, A ticks red, L ticks amber for leave
// (which still counts as attended). A row with none ticked stays grey and is left exactly
// as it was. Everything that has been recorded before can be ticked again to fix it —
// saved days are no longer locked.
function MarkCheckboxes({ row, mark, disabled, reason, onPick }: { row: RegisterRow; mark: Mark | undefined; disabled: boolean; reason: string; onPick: (next: Mark | undefined) => void }) {
  const box = (kind: Mark, letter: string, on: string, accent: string) => {
    const checked = mark === kind;
    return <label
      className={`inline-flex select-none items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-bold transition ${disabled ? 'cursor-not-allowed border-border bg-muted/50 text-muted-foreground/60' : checked ? on : 'cursor-pointer border-border bg-muted text-muted-foreground hover:border-foreground/30'}`}
      title={disabled ? reason : `Mark ${row.fullName} ${kind}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => { event.stopPropagation(); onPick(checked ? undefined : kind); }}
        onClick={(event) => event.stopPropagation()}
        className={`h-4 w-4 ${accent} ${disabled ? '' : 'cursor-pointer'}`}
        aria-label={`${row.fullName} ${kind}`}
        data-testid={`check-${kind}-${row.id}`}
      />
      {letter}
    </label>;
  };
  return <div className="flex flex-col items-end gap-1">
    <div className="flex items-center justify-end gap-1.5">
      {box('present', 'P', 'border-emerald-600 bg-emerald-500/15 text-emerald-700', 'accent-emerald-600')}
      {box('absent', 'A', 'border-destructive bg-destructive/10 text-destructive', 'accent-red-600')}
      {box('leave', 'L', 'border-amber-500 bg-amber-500/15 text-amber-700', 'accent-amber-500')}
    </div>
    {disabled && reason && <span className="text-right text-[10px] text-muted-foreground">{reason}</span>}
  </div>;
}

// One institute-wide non-teaching day. Written once by whichever desk noticed it first and
// shown to all three, because the institute closes as a whole.
type CalendarEvent = { date: string; title: string; type: string };
type ClassCancellation = { date: string; reason: string };

function AttendanceRegisterPage({ user }: { user: CurrentUser }) {
  // `today` re-reads the clock so a tab left open overnight rolls onto the new day by
  // itself; `override` only exists for going back and fixing an earlier date.
  const [today, setToday] = useState(todayIso);
  const [override, setOverride] = useState<string | null>(null);
  useEffect(() => {
    const id = setInterval(() => setToday((v) => (todayIso() === v ? v : todayIso())), 60_000);
    return () => clearInterval(id);
  }, []);
  const date = override ?? today;

  const [rows, setRows] = useState<RegisterRow[] | null>(null);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [savingOne, setSavingOne] = useState<Record<string, boolean>>({});
  // Once a student's mark is saved for this day, the row shows the badge + an edit
  // (pencil) icon instead of the checkboxes. Clicking it unlocks the row so a wrong
  // mark can be corrected and saved again — the same `saveOne` call does the update.
  const [editingOne, setEditingOne] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  // The institute-wide non-teaching days. An event on the date being shown replaces the
  // register: there is nothing to mark, and the day must not be counted against anybody.
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const [eventTitle, setEventTitle] = useState('');
  const [eventBusy, setEventBusy] = useState(false);
  const [eventError, setEventError] = useState('');
  const [classCancellation, setClassCancellation] = useState<ClassCancellation | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');
  const [cancellationBusy, setCancellationBusy] = useState(false);
  const [cancellationError, setCancellationError] = useState('');

  useEffect(() => {
    let alive = true;
    fetch(`/api/teacher/events?from=${date}&to=${date}`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!alive) return;
        const found = ok ? (data as CalendarEvent[])[0] ?? null : null;
        setEvent(found);
        setEventTitle(found?.title ?? '');
      })
      .catch(() => { if (alive) setEvent(null); });
    return () => { alive = false; };
  }, [date, reloadToken]);

  useEffect(() => {
    let alive = true;
    fetch(`/api/teacher/attendance/class-cancellation?date=${date}`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!alive || !ok) return;
        const found = data as ClassCancellation | null;
        setClassCancellation(found);
        setCancellationReason(found?.reason ?? '');
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [date, reloadToken]);

  const saveEvent = () => {
    if (!eventTitle.trim()) { setEventError('Say what the event was, e.g. PTM or Diwali holiday.'); return; }
    setEventBusy(true); setEventError('');
    fetch('/api/teacher/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, title: eventTitle }),
    })
      .then((res) => res.json().then((data) => ({ ok: res.ok, status: res.status, data })))
      .then(({ ok, status, data }) => {
        if (ok) { setEvent(data as CalendarEvent); setReloadToken((v) => v + 1); return; }
        // A 404 means the server has not been redeployed with this route yet, which is not
        // something the user can fix by retyping the title.
        setEventError(status === 404
          ? 'The server does not have the event feature yet — it needs to be redeployed. Nothing was saved.'
          : ((data as { error?: string }).error) ?? `Could not save that event (error ${status}).`);
      })
      .catch(() => setEventError('Could not reach the server to save that event.'))
      .finally(() => setEventBusy(false));
  };

  const clearEvent = () => {
    setEventBusy(true); setEventError('');
    fetch(`/api/teacher/events/${date}`, { method: 'DELETE' })
      .then((res) => { if (res.ok) { setEvent(null); setEventTitle(''); setReloadToken((v) => v + 1); } else setEventError('Could not remove that event.'); })
      .catch(() => setEventError('Could not remove that event.'))
      .finally(() => setEventBusy(false));
  };

  const saveClassCancellation = () => {
    const reason = cancellationReason.trim();
    if (!reason) { setCancellationError("Write why this module's class was not held."); return; }
    setCancellationBusy(true); setCancellationError('');
    fetch('/api/teacher/attendance/class-cancellation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, reason }),
    })
      .then((res) => res.json().then((data) => ({ ok: res.ok, status: res.status, data })))
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error((data as { error?: string }).error ?? `Could not save this reason (error ${status}).`);
        setClassCancellation(data as ClassCancellation);
        setReloadToken((v) => v + 1);
      })
      .catch((error) => setCancellationError(error instanceof Error ? error.message : 'Could not save this reason.'))
      .finally(() => setCancellationBusy(false));
  };

  const clearClassCancellation = () => {
    setCancellationBusy(true); setCancellationError('');
    fetch(`/api/teacher/attendance/class-cancellation/${date}`, { method: 'DELETE' })
      .then((res) => { if (!res.ok) throw new Error('Could not remove this cancellation.'); setClassCancellation(null); setCancellationReason(''); setReloadToken((v) => v + 1); })
      .catch((error) => setCancellationError(error instanceof Error ? error.message : 'Could not remove this cancellation.'))
      .finally(() => setCancellationBusy(false));
  };

  useEffect(() => {
    let alive = true;
    setRows(null);
    fetch(`/api/teacher/attendance/day?date=${date}`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!alive) return;
        if (!ok) { setError('Could not open the register for this date.'); setRows([]); return; }
        const list = data as RegisterRow[];
        setRows(list);
        setEditingOne({});
        setMarks(Object.fromEntries(list.flatMap((row) => {
          const mark = registerMark(row);
          return mark ? [[row.id, mark]] : [];
        })));
      })
      .catch(() => { if (alive) { setError('Could not open the register for this date.'); setRows([]); } });
    return () => { alive = false; };
  }, [date, reloadToken]);

  useEffect(() => { setError(''); setNotice(''); }, [date]);

  // Circles on the date picker: the month on screen is loaded when the grid opens or
  // moves, and re-read after every save / event change (reloadToken).
  const [pickerMonth, setPickerMonth] = useState(() => date.slice(0, 7));
  const [dayStatus, setDayStatus] = useState<Record<string, RegisterDayStatus>>({});
  useEffect(() => {
    let alive = true;
    fetch(`/api/teacher/attendance/month-status?month=${pickerMonth}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { days?: Record<string, RegisterDayStatus> } | null) => { if (alive) setDayStatus(data?.days ?? {}); })
      .catch(() => { if (alive) setDayStatus({}); });
    return () => { alive = false; };
  }, [pickerMonth, reloadToken]);

  const sunday = dayIndex(new Date(`${date}T00:00:00Z`)) > 5;
  const all = rows ?? [];
  const eligible = all.filter((row) => row.eligible);
  const query = search.trim().toLowerCase();
  const shown = all.filter((row) => studentMatches(row, query));
  const presentIds = eligible.filter((row) => marks[row.id] === 'present').map((row) => row.id);
  const absentIds = eligible.filter((row) => marks[row.id] === 'absent').map((row) => row.id);
  const leaveIds = eligible.filter((row) => marks[row.id] === 'leave').map((row) => row.id);
  const touchedIds = presentIds.length + absentIds.length + leaveIds.length;
  const untouched = eligible.length - touchedIds;

  const editable = shown.filter((row) => row.eligible && (!row.markedToday || editingOne[row.id]));
  const markable = sunday ? 0 : editable.length;
  const setAll = (mark: Mark | undefined) => setMarks((v) => {
    const next = { ...v };
    for (const row of editable) {
      if (mark) next[row.id] = mark;
      else delete next[row.id];
    }
    return next;
  });

  const changes = eligible.filter((row) => marks[row.id] && marks[row.id] !== registerMark(row));
  const save = () => {
    if (!changes.length) { setError('Mark at least one student P, A or L before saving.'); return; }
    const idsFor = (mark: Mark) => changes.filter((row) => marks[row.id] === mark).map((row) => row.id);
    setSaving(true); setError(''); setNotice('');
    fetch('/api/teacher/attendance/day', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, present: idsFor('present'), absent: idsFor('absent'), leave: idsFor('leave') }),
    })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error('save failed');
        const body = data as { saved: number; skipped?: number };
        setNotice(`Saved ${body.saved} mark(s) for ${longDate(date)}. ${untouched} left blank.`);
        setReloadToken((v) => v + 1);
      })
      .catch(() => setError('Could not save the register. Try again.'))
      .finally(() => setSaving(false));
  };

  const saveOne = async (studentId: string, mark: Mark) => {
    const row = rows?.find((r) => r.id === studentId);
    if (!row || !row.eligible || saving || savingOne[studentId]) return;
    setSavingOne((v) => ({ ...v, [studentId]: true }));
    setError(''); setNotice('');
    try {
      const res = await fetch('/api/teacher/attendance/student', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, studentId, mark }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError((data as { error?: string }).error || 'Could not save.');
        return;
      }
      setEditingOne((v) => { const { [studentId]: _drop, ...rest } = v; return rest; });
      setReloadToken((v) => v + 1);
      setNotice(`Saved for ${row.fullName}.`);
    } catch { setError('Could not save. Try again.'); }
    finally { setSavingOne((v) => { const { [studentId]: _drop, ...rest } = v; return rest; }); }
  };

  return <>
    <PageHeader
      kicker={`Teacher / ${user.module ? moduleNames[user.module] : 'module desk'}`}
      title="Mark Attendance"
      detail=""
      action={<div className="flex items-center justify-end gap-2"><Button type="button" onClick={save} disabled={saving || rows == null || sunday || event != null || classCancellation != null || !changes.length || Object.values(savingOne).some(Boolean)} data-testid="button-save-register">{saving ? 'Saving…' : <><Check size={15} /> Save attendance</>}</Button><MonthlyStudentAttendancePanel onSaved={() => setReloadToken((v) => v + 1)} moduleId={user.module ?? ''} moduleLabel={user.module ? (moduleNames[user.module] ?? user.module) : 'module'} students={all} /></div>}
    />

    <section className="mb-5 flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        {/* The icon that was already on this date panel is the picker. Clicking it opens the
            month grid — no second button sitting beside it. */}
        <DatePicker value={date} onChange={(iso) => setOverride(iso === today ? null : iso)} testId="register-date-picker" align="left" dayStatus={dayStatus} onMonthView={setPickerMonth}>
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent text-primary transition hover:opacity-80" data-testid="register-date-icon"><CalendarCheck2 size={19} /></span>
        </DatePicker>
        <div>
          <p className="font-display text-lg font-bold leading-tight" data-testid="text-register-date">{longDate(date)}</p>
          <p className="font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">{override ? 'Earlier date · tap the calendar to change' : 'Today · updates on its own'}</p>
        </div>
        {/* The event sits beside the date, so anyone opening the register for that day reads
            what it was without having to open the event box. */}
        {event && <span className="ml-2 rounded-full border border-amber-400/70 bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800" data-testid="text-register-event-chip">{event.title}</span>}
      </div>
      <div className="flex items-center gap-1.5">
        <button type="button" onClick={() => setOverride(shiftIso(date, -1))} className="rounded-md p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground" aria-label="Previous day" data-testid="button-prev-day"><ChevronLeft size={16} /></button>
        <button type="button" onClick={() => setOverride(shiftIso(date, 1))} disabled={date >= today} className="rounded-md p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-40" aria-label="Next day" data-testid="button-next-day"><ChevronRight size={16} /></button>
        {override && <Button type="button" size="sm" variant="outline" onClick={() => setOverride(null)} data-testid="button-back-to-today">Back to today</Button>}
      </div>
    </section>

    {sunday && <p className="mb-5 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground" data-testid="status-sunday">Sunday is not a teaching day, so nothing can be recorded against it. The date still moves on to tomorrow by itself.</p>}

    {/* An event replaces the register for the day. Saying it here is the whole point: the
        day then counts for nobody in any module, instead of showing up as an absence. */}
    <div className="mb-5 grid gap-3 lg:grid-cols-2">
      <section className={`rounded-lg border p-3 ${event ? 'border-amber-400/60 bg-amber-50/60' : 'border-border bg-card'}`} data-testid="panel-event">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Event on this day</p>
          {event && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={clearEvent} disabled={eventBusy} data-testid="button-clear-event">Remove</Button>}
        </div>
        {event && <p className="mt-1 text-sm font-semibold text-amber-800" data-testid="text-event-title">{event.title}</p>}
        <div className="mt-2 flex gap-2">
          <Input
            className="h-9"
            placeholder={event ? 'Change event title' : 'Enter event title'}
            value={eventTitle}
            onChange={(e) => setEventTitle(e.target.value)}
            disabled={sunday || eventBusy}
            data-testid="input-event-title"
            aria-label="Event title"
          />
          <Button type="button" size="sm" className="shrink-0" onClick={saveEvent} disabled={sunday || eventBusy || eventTitle.trim() === ''} data-testid="button-save-event">
            {eventBusy ? 'Saving…' : event ? 'Update' : 'Mark event'}
          </Button>
        </div>
        {eventError && <p className="mt-1.5 text-xs text-destructive" data-testid="status-event-error">{eventError}</p>}
      </section>

      {event == null ? (
        <section className={`rounded-lg border p-3 ${classCancellation ? 'border-amber-400/60 bg-amber-50/60' : 'border-border bg-card'}`} data-testid="panel-class-cancellation">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">This module&apos;s class</p>
            {classCancellation && <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={clearClassCancellation} disabled={cancellationBusy} data-testid="button-clear-class-cancellation">Remove</Button>}
          </div>
          {classCancellation && <p className="mt-1 text-sm font-medium text-amber-900" data-testid="text-class-cancellation">Class not held: {classCancellation.reason}</p>}
          <div className="mt-2 flex gap-2">
            <Input
              className="h-9"
              placeholder="Enter why the class was not held"
              value={cancellationReason}
              onChange={(e) => setCancellationReason(e.target.value)}
              maxLength={1000}
              disabled={sunday || cancellationBusy}
              data-testid="input-class-cancellation-reason"
              aria-label="Reason this module's class was not held"
            />
            <Button type="button" size="sm" className="shrink-0" onClick={saveClassCancellation} disabled={sunday || cancellationBusy || !cancellationReason.trim()} data-testid="button-save-class-cancellation">
              {cancellationBusy ? 'Saving…' : classCancellation ? 'Update' : 'Class not held'}
            </Button>
          </div>
          {cancellationError && <p className="mt-1.5 text-xs text-destructive" data-testid="status-class-cancellation-error">{cancellationError}</p>}
        </section>
      ) : (
        <section className="rounded-lg border border-amber-400/60 bg-amber-50/60 p-3" data-testid="status-event-day">
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-800">Event active</p>
          <p className="mt-1 text-sm text-amber-900"><strong>{event.title}</strong> — attendance not taken for any module.</p>
        </section>
      )}
    </div>

    {classCancellation && event == null && rows != null && <p className="mb-5 rounded-lg border border-amber-400/60 bg-amber-50/60 px-3 py-2 text-sm text-amber-900" data-testid="status-class-cancelled-day">Class not held: <strong>{classCancellation.reason}</strong>. No attendance counted for this module today.</p>}


    {!sunday && event == null && rows != null && all.length > 0 && eligible.length === 0 && <p className="mb-5 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive" data-testid="status-none-eligible">
      Nobody can be marked on {longDate(date)} — every student&apos;s joining date is later than this, so their course has not started yet. Each row below shows the date it opens from.
    </p>}

    {/* The search box and the table are hidden while an event stands, so there is nothing to
        fill in and no Save button to press. */}
    {event == null && classCancellation == null && <>
    <div className="mb-5 flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative w-full sm:max-w-md">
        <Search className="absolute left-3 top-2.5 text-muted-foreground" size={15} />
        <Input className="pl-9" placeholder="Search by name, student ID, contact number or email" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="input-search-register" />
      </div>
      <span className="text-xs text-muted-foreground">{shown.length} student{shown.length === 1 ? '' : 's'} shown</span>
    </div>

    <section className="rounded-xl border border-border bg-card p-5">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-2xl font-bold">All students</h2>
        <p className="text-xs text-muted-foreground" data-testid="text-register-tally"><strong className="text-emerald-600">{presentIds.length} present</strong> · <strong className="text-destructive">{absentIds.length} absent</strong> · <strong className="text-amber-600">{leaveIds.length} on leave</strong> · {untouched} not marked</p>
      </div>
      {rows == null ? <div className="space-y-3">{[1, 2, 3, 4].map((i) => <div key={i} className="h-14 animate-pulse rounded-md bg-muted" />)}</div>
        : shown.length === 0 ? <EmptyState title="No matching students" detail={all.length === 0 ? 'Nobody is enrolled yet.' : 'Try a name, student ID, contact number or email.'} icon={UserRound} />
        : <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm" data-testid="table-register">
            <thead>
              <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-2 pr-2 font-semibold">#</th>
                <th className="py-2 pr-2 font-semibold">Student ID</th>
                <th className="py-2 pr-2 font-semibold">Name</th>
                <th className="py-2 pr-2 font-semibold">Father&apos;s name</th>
                <th className="py-2 text-right font-semibold">
                  <span className="mr-2 align-middle">Attendance</span>
                  <span className="inline-flex items-center gap-1">
                    <button type="button" onClick={() => setAll('present')} disabled={saving || sunday || markable === 0} className="rounded-full border border-border px-2 py-0.5 text-[10px] font-bold transition hover:border-emerald-600 hover:text-emerald-700 disabled:opacity-40" data-testid="button-all-present">All P</button>
                    <button type="button" onClick={() => setAll('absent')} disabled={saving || sunday || markable === 0} className="rounded-full border border-border px-2 py-0.5 text-[10px] font-bold transition hover:border-destructive hover:text-destructive disabled:opacity-40" data-testid="button-all-absent">All A</button>
                    <button type="button" onClick={() => setAll('leave')} disabled={saving || sunday || markable === 0} className="rounded-full border border-border px-2 py-0.5 text-[10px] font-bold transition hover:border-amber-500 hover:text-amber-700 disabled:opacity-40" data-testid="button-all-leave">All L</button>
                    <button type="button" onClick={() => setAll(undefined)} disabled={saving || sunday || markable === 0} className="rounded-full border border-border px-2 py-0.5 text-[10px] font-bold transition hover:border-foreground/40 hover:text-foreground disabled:opacity-40" data-testid="button-clear-marks">Clear</button>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row, index) => {
                const reason = sunday ? 'Sunday — off day' : !row.eligible ? `Joins ${joinedOn(row.dateOfJoining)}` : '';
                return <tr key={row.id} className="border-b border-border/60 last:border-0 hover:bg-muted/40" data-testid={`row-register-${row.id}`}>
                  <td className="py-2.5 pr-2 text-muted-foreground">{index + 1}</td>
                  <td className="py-2.5 pr-2 font-mono-ui text-xs font-semibold text-muted-foreground">{row.id}</td>
                  <td className="py-2.5 pr-2 font-medium">{row.fullName}</td>
                  <td className="py-2.5 pr-2 text-muted-foreground">{row.fathersName}</td>
<td className="py-2.5 text-right">
                     {row.markedToday && !editingOne[row.id] ? (
                       <div className="flex items-center justify-end gap-2">
                         <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${marks[row.id] === 'present' ? 'border-emerald-600 bg-emerald-500/15 text-emerald-700' : marks[row.id] === 'absent' ? 'border-destructive bg-destructive/10 text-destructive' : 'border-amber-500 bg-amber-500/15 text-amber-700'}`}>
                           {marks[row.id] === 'present' ? 'P' : marks[row.id] === 'absent' ? 'A' : 'L'}
                         </span>
                         <span className="text-[10px] text-muted-foreground">saved</span>
                         <button type="button" onClick={() => setEditingOne((v) => ({ ...v, [row.id]: true }))} className="rounded-md p-1 text-muted-foreground transition hover:bg-muted hover:text-foreground" aria-label={`Edit ${row.fullName}'s attendance mark`} data-testid={`button-edit-one-${row.id}`} title="Edit mark">
                           <Pencil size={15} />
                         </button>
                       </div>
                     ) : (
                       <div className="flex items-center justify-end gap-2">
                         <MarkCheckboxes row={row} mark={marks[row.id]} disabled={saving || sunday || !row.eligible || savingOne[row.id]} reason={reason} onPick={(next) => setMarks((v) => {
                           if (!next) { const { [row.id]: _drop, ...rest } = v; return rest; }
                           return { ...v, [row.id]: next };
                         })} />
                         {marks[row.id] && !sunday && row.eligible && !savingOne[row.id] && (
                           <Button type="button" size="sm" onClick={() => saveOne(row.id, marks[row.id]!)} disabled={saving || savingOne[row.id]} data-testid={`button-save-one-${row.id}`}>
                             {savingOne[row.id] ? 'Saving…' : 'Save'}
                           </Button>
                         )}
                       </div>
                     )}
                   </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>}
      {error && <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-register-error">{error}</p>}
      {notice && <p className="mt-4 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-register-success">{notice}</p>}
    </section>
    </>}
  </>;
}

interface MonthAttendanceCell { present: boolean; leave: boolean; locked: boolean; }
interface MonthAttendanceModule { module: string; moduleName: string; dates: Record<string, { week: number; day: string }>; weeks: Record<string, Record<string, MonthAttendanceCell>>; eventDates: string[]; cancelledDates?: Array<{ date: string; reason: string }> }
interface MonthAttendancePayload { student: { id: string; fullName: string; dateOfJoining: string }; modules: MonthAttendanceModule[]; }

function MonthlyStudentAttendancePanel({
  onSaved,
  moduleId,
  moduleLabel,
  students,
}: {
  moduleId: string;
  moduleLabel: string;
  onSaved: () => void;
  students: Array<{ id: string; fullName: string; fathersName?: string; dateOfJoining: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [month, setMonth] = useState(() => todayIso().slice(0, 7));
  const [data, setData] = useState<MonthAttendancePayload | null>(null);
  const [draft, setDraft] = useState<Record<string, Mark>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [overwriteLocked, setOverwriteLocked] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // The student roster is a snapshot of who was enrolled on or before the chosen
  // month. Switching months re-filters the same list — a teacher marking November must
  // not see students who enrolled in December, and the register for an earlier month
  // keeps the students who were there at the time.
  const roster = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const monthEnd = y && m ? new Date(Date.UTC(y, m, 0)) : null;
    return students.filter((s) => !monthEnd || s.dateOfJoining.slice(0, 10) <= monthEnd.toISOString().slice(0, 10));
  }, [students, month]);

  const resetState = () => {
    setQuery('');
    setSelectedId('');
    setData(null);
    setDraft({});
    setOverwriteLocked(false);
    setError('');
    setNotice('');
  };

const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return roster.filter((s) =>
      s.id.toLowerCase().includes(q) ||
      s.fullName.toLowerCase().includes(q) ||
      (s.fathersName ?? '').toLowerCase().includes(q)
    ).slice(0, 12);
  }, [query, roster]);

  const selected = roster.find((s) => s.id === selectedId) ?? null;
  const mod = data?.modules.find((m) => m.module === moduleId) ?? null;
  // If the selected student drops out of the roster when the month changes, clear the
  // selection rather than showing a ghost row from an earlier month.
  useEffect(() => {
    if (selectedId && !roster.find((s) => s.id === selectedId)) {
      setSelectedId('');
      setData(null);
      setDraft({});
      setNotice('');
      setError('');
    }
  }, [roster, selectedId]);
  const cancelledMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of mod?.cancelledDates ?? []) map.set(c.date, c.reason);
    return map;
  }, [mod]);

  const load = async (studentId = selectedId, monthValue = month) => {
    if (!studentId || !monthValue) { setError('Select a student and a month.'); return; }
    setLoading(true); setError('');
    setNotice('');
    setData(null); setDraft({}); setOverwriteLocked(false);
    try {
      const res = await fetch(`/api/teacher/attendance/student-month?studentId=${encodeURIComponent(studentId)}&month=${encodeURIComponent(monthValue)}`, { credentials: 'same-origin' });
      const text = await res.text();
      let json: any = {};
      try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
      if (!res.ok) {
        setError(json?.error || `Could not load monthly attendance (${res.status}).`);
        setData(null);
        return;
      }
      const payload = json as MonthAttendancePayload;
      if (payload.student.id !== studentId || !payload.modules.some((m) => m.module === moduleId)) {
        setError('Could not match the student and module for this register.');
        return;
      }
      setData(payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load monthly attendance.');
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  const isFuture = (date: string) => date > todayIso();
  const isBlocked = (date: string) => !mod?.dates[date] || isFuture(date) || mod.eventDates.includes(date) || cancelledMap.has(date);
  const savedMark = (date: string): Mark | undefined => {
    const slot = mod?.dates[date];
    const cell = slot && mod?.weeks[String(slot.week)]?.[date];
    if (!cell) return;
    if (cell.leave) return 'leave';
    if (cell.present) return 'present';
    return cell.locked ? 'absent' : undefined;
  };
  const isLocked = (date: string) => savedMark(date) !== undefined;
  // The draft contains only teacher selections. A blank day has no mark to submit.
  const records = Object.entries(draft)
    .filter(([date, mark]) => !isBlocked(date) && (!isLocked(date) || overwriteLocked) && mark !== savedMark(date))
    .map(([date, mark]) => ({ date, mark }));

  const setMark = (date: string, mark: Mark) => {
    if (isBlocked(date) || (isLocked(date) && !overwriteLocked)) return;
    setDraft((d) => {
      const next = { ...d };
      if (next[date] === mark) delete next[date];
      else next[date] = mark;
      return next;
    });
  };

  const fillAll = (mark: Mark) => {
    if (!mod) return;
    setDraft((d) => {
      const next = { ...d };
      for (const date of Object.keys(mod.dates)) {
        if (isBlocked(date) || (isLocked(date) && !overwriteLocked)) continue;
        next[date] = mark;
      }
      return next;
    });
    setNotice(`Filled ${overwriteLocked ? 'unlocked/event-safe' : 'unlocked'} teaching days as ${mark === 'present' ? 'Present' : mark === 'absent' ? 'Absent' : 'Leave'}. Review the calendar, then click Save Month.`);
  };

  const saveMonth = async () => {
    if (!selectedId || !mod || !records.length || saving || loading) return;
    setSaving(true); setError(''); setNotice('');
    try {
      const res = await fetch('/api/teacher/attendance/student-month-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: selectedId, records, unlockLocked: overwriteLocked }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(json.saved) || !Array.isArray(json.skipped)) { setError(json?.error ?? 'Could not save monthly attendance.'); return; }
      const saved = json.saved.length;
      const skipped = json.skipped.length;
      await load(selectedId, month);
      setNotice(skipped ? `Saved ${saved} day(s) for ${moduleLabel}. ${skipped} skipped (locked/event/class not held/invalid).` : `Saved ${saved} day(s) for ${moduleLabel}.`);
      if (saved > 0) onSaved();
    } catch {
      setError('Could not save monthly attendance. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const calendarCells = useMemo(() => {
    if (!mod || !month) return [];
    const [y, m] = month.split('-').map(Number);
    if (!y || !m) return [];
    const first = new Date(y, m - 1, 1);
    const lastDay = new Date(y, m, 0).getDate();
    const startOffset = (first.getDay() + 6) % 7; // Mon=0
    const cells: Array<{ date?: string; dayNum?: number }> = [];
    for (let i = 0; i < startOffset; i++) cells.push({});
    for (let d = 1; d <= lastDay; d++) {
      const date = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ date, dayNum: d });
    }
    while (cells.length % 7 !== 0) cells.push({});
    return cells;
  }, [mod, month]);

  const markBtn = (date: string, mark: Mark, label: string) => {
    const active = (draft[date] ?? savedMark(date)) === mark;
    const disabled = saving || isBlocked(date) || (isLocked(date) && !overwriteLocked);
    const activeStyle = mark === 'present'
      ? 'border-emerald-600 bg-emerald-500/15 text-emerald-700'
      : mark === 'absent'
        ? 'border-destructive bg-destructive/10 text-destructive'
        : 'border-amber-500 bg-amber-500/15 text-amber-700';
    return (
      <button
        key={mark}
        type="button"
        disabled={disabled}
        onClick={() => setMark(date, mark)}
        className={`h-6 w-6 rounded border text-[10px] font-bold disabled:cursor-not-allowed disabled:opacity-40 ${active ? activeStyle : 'border-border bg-card text-muted-foreground hover:bg-muted'}`}
        title={mark}
      >{label}</button>
    );
  };

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)} data-testid="button-open-monthly-attendance">
        <Calendar size={15} /> Monthly Attendance
      </Button>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) { setError(''); setNotice(''); } }}>
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Monthly Attendance</DialogTitle>
            <DialogDescription />
          </DialogHeader>

          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_180px_auto_auto] md:items-end">
            <div className="grid gap-1.5">
              <label className="text-sm font-medium" htmlFor="monthly-student-search">Search student</label>
              <Input id="monthly-student-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, student ID, father's name" data-testid="input-monthly-student-search" />
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm font-medium" htmlFor="monthly-month">Month</label>
              <Input id="monthly-month" type="month" value={month} disabled={loading || saving} onChange={(e) => { setMonth(e.target.value); setData(null); setDraft({}); setOverwriteLocked(false); setNotice(''); }} data-testid="input-monthly-month" />
            </div>
            <Button type="button" variant="outline" onClick={() => load(selectedId, month)} disabled={!selectedId || !month || loading || saving} data-testid="button-load-monthly-attendance">{loading ? 'Loading…' : 'Load'}</Button>
            <Button type="button" onClick={saveMonth} disabled={loading || saving || !records.length} data-testid="button-save-monthly-attendance"><Check size={14} /> {saving ? 'Saving…' : 'Save Month'}</Button>
          </div>

          {query.trim() && (
            <div className="rounded-lg border border-border bg-muted/20 p-2">
              {matches.length === 0 ? <p className="text-sm text-muted-foreground">No matching student.</p> : (
                <div className="flex max-h-24 flex-wrap gap-2 overflow-y-auto">
                  {matches.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      disabled={loading || saving} onClick={() => { setSelectedId(s.id); setData(null); setDraft({}); setOverwriteLocked(false); setNotice(''); setError(''); setQuery(''); }}
                      className={`rounded-full border px-2.5 py-1 text-xs ${selectedId === s.id ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card hover:bg-muted'}`}
                      data-testid={`monthly-student-${s.id}`}
                    >
                      <span className="font-semibold">{s.fullName}</span> <span className="text-muted-foreground">({s.id})</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {selected && <p className="text-sm">Selected: <strong>{selected.fullName}</strong> ({selected.id}) · {moduleLabel}</p>}

          {data && mod && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold">Fill days:</span>
                  <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => fillAll('present')}>All P</Button>
                  <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => fillAll('absent')}>All A</Button>
                  <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => fillAll('leave')}>All L</Button>
                </div>
                <Button type="button" size="sm" variant={overwriteLocked ? 'default' : 'outline'} disabled={saving} onClick={() => {
                  if (overwriteLocked) setDraft((d) => Object.fromEntries(Object.entries(d).filter(([date]) => !isLocked(date))));
                  setOverwriteLocked(!overwriteLocked);
                }} data-testid="button-monthly-unlock">
                  {overwriteLocked ? 'Unlock: On' : 'Unlock'}
                </Button>
              </div>

              <div className="overflow-x-auto rounded-lg border border-border">
                <div className="grid min-w-[560px] grid-cols-7 border-b border-border bg-muted/30 text-center text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="px-1 py-1.5">{d}</div>)}
                </div>
                <div className="grid min-w-[560px] grid-cols-7">
                  {calendarCells.map((cell, idx) => {
                    if (!cell.date || !cell.dayNum) return <div key={idx} className="min-h-[96px] border-b border-r border-border/50 bg-muted/10 p-2" />;
                    const date = cell.date;
                    const teachable = Boolean(mod.dates[date]);
                    const eventDay = mod.eventDates.includes(date);
                    const cancelledReason = cancelledMap.get(date);
                    const locked = isLocked(date);
                    const mark = draft[date] ?? savedMark(date);
                    return (
                      <div key={date} className={`min-h-[72px] border-b border-r border-border/50 p-1.5 ${!teachable ? 'bg-muted/10' : eventDay ? 'bg-amber-50/70' : cancelledReason ? 'bg-slate-100/80' : ''}`}>
                        <div className="mb-0.5 flex items-center justify-between gap-1">
                          <span className="text-[11px] font-semibold">{cell.dayNum}</span>
                          {locked && teachable && !isBlocked(date) && <span className="text-[9px] text-muted-foreground">{overwriteLocked ? 'unlock' : 'locked'}</span>}
                        </div>
                        {!teachable ? <span className="text-[10px] text-muted-foreground/60">—</span>
                          : eventDay ? <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">Event</span>
                          : cancelledReason ? <span className="block rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700" title={cancelledReason}>Class not held</span>
                          : isFuture(date) ? <span className="text-[10px] text-muted-foreground/70">Upcoming</span>
                          : (
                            <div className="flex flex-wrap gap-1">
                              {markBtn(date, 'present', 'P')}
                              {markBtn(date, 'absent', 'A')}
                              {markBtn(date, 'leave', 'L')}
                            </div>
                          )}
                        {teachable && !eventDay && !cancelledReason && !isFuture(date) && (
                          <div className="mt-1 text-[10px] text-muted-foreground">
                            {mark === 'present' ? 'Present' : mark === 'leave' ? 'Leave' : mark === 'absent' ? 'Absent' : 'Pending'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              <p className="text-xs text-muted-foreground">Only the dates you mark are saved for <strong>{moduleLabel}</strong>. Click a draft mark again to clear it. Blank days stay pending.</p>
            </>
          )}

          {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-monthly-attendance-error">{error}</p>}
          {notice && <p className="rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-monthly-attendance-success">{notice}</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Avatar({ photo, name, size = 34, testId, placeholderTestId }: { photo?: string | null; name: string; size?: number; testId?: string; placeholderTestId?: string }) {
  return photo
    ? <img src={photo} alt={name} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} data-testid={testId} />
    : <span className="grid shrink-0 place-items-center rounded-full bg-muted font-bold text-muted-foreground" style={{ width: size, height: size, fontSize: size * 0.34 }} data-testid={placeholderTestId}>{initials(name)}</span>;
}

function StudentAvatar({ student, size = 34 }: { student: Student; size?: number }) {
  return <Avatar photo={student.photo} name={student.fullName} size={size} testId={`photo-${student.id}`} placeholderTestId={`photo-placeholder-${student.id}`} />;
}

// Read-only on purpose: the list reports what has been recorded, and the marking
// itself happens on the module desk (attendance) and the student record (marks).
function StatusIcon({ ok, kind, studentId, pending = 0 }: { ok: boolean; kind: 'attendance' | 'marks'; studentId: string; pending?: number }) {
  const Icon = kind === 'attendance' ? CalendarCheck2 : ClipboardCheck;
  const label = kind === 'attendance'
    ? (ok ? "Today's attendance is done" : "Today's attendance is pending")
    : (ok ? 'Marks up to date' : `${pending} project${pending === 1 ? '' : 's'} pending as of today`);
  return <span
    title={label}
    aria-label={label}
    role="img"
    className={`grid h-9 w-9 place-items-center rounded-full ${ok ? 'bg-emerald-500/15 text-emerald-600' : 'bg-destructive/10 text-destructive'}`}
    data-testid={`status-${kind}-${studentId}`}
  ><Icon size={17} /></span>;
}

type RowStatus = { attendance: boolean; marks: boolean; attendancePending: number; marksPending: number };

// Keep one row per student. Only the optional course status note wraps.
function StudentTable({ students, action, actionLabel = 'Actions', statusFor, onRowClick, testIdPrefix }: { students: Student[]; action: (student: Student) => ReactNode; actionLabel?: ReactNode; statusFor?: (student: Student) => RowStatus; onRowClick?: (student: Student) => void; testIdPrefix: string }) {
  return <div className="overflow-x-auto">
    <table className="w-full min-w-[1420px] text-left text-sm">
      <thead className="border-b border-border text-xs font-semibold text-muted-foreground">
        <tr>
          <th className="whitespace-nowrap pb-4 pr-4">#</th>
          <th className="whitespace-nowrap pb-4 pr-4">Student ID</th>
          <th className="whitespace-nowrap pb-4 pr-4">Photo</th>
          <th className="whitespace-nowrap pb-4 pr-4">Name</th>
          <th className="whitespace-nowrap pb-4 pr-4">Father&apos;s name</th>
          <th className="whitespace-nowrap pb-4 pr-4">Course</th>
          <th className="whitespace-nowrap pb-4 pr-4">Joined</th>
          <th className="whitespace-nowrap pb-4 pr-4">Contact</th>
          <th className="whitespace-nowrap pb-4 pr-4">Email</th>
          {statusFor && <th className="whitespace-nowrap pb-4 pr-4 text-center">Attendance</th>}
          {statusFor && <th className="whitespace-nowrap pb-4 pr-4 text-center">Marks</th>}
          <th className="whitespace-nowrap pb-4 pl-4 text-right">{actionLabel}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-border">
        {students.map((student, index) => <tr key={student.id} onClick={onRowClick ? () => onRowClick(student) : undefined} className={`align-middle ${onRowClick ? 'group cursor-pointer hover:bg-muted/30' : 'hover:bg-muted/30'}`} data-testid={`${testIdPrefix}-${student.id}`}>
          <td className="whitespace-nowrap py-6 pr-4 text-xs text-muted-foreground">{index + 1}</td>
          <td className="whitespace-nowrap py-6 pr-4 font-mono-ui text-xs text-muted-foreground">{student.id}</td>
          <td className="whitespace-nowrap py-6 pr-4"><StudentAvatar student={student} /></td>
          <StudentNameCell student={student} />
          <td className="whitespace-nowrap py-6 pr-4 text-xs text-muted-foreground">{student.fathersName}</td>
          <td className="whitespace-nowrap py-6 pr-4 text-xs text-muted-foreground">{student.course}</td>
          <td className="whitespace-nowrap py-6 pr-4 font-mono-ui text-xs text-muted-foreground">{joinedOn(student.dateOfJoining)}</td>
          <td className="whitespace-nowrap py-6 pr-4 text-xs text-muted-foreground">{student.contactNumber}</td>
          <td className="whitespace-nowrap py-6 pr-4 text-xs text-muted-foreground">{student.email}</td>
          {/* A student who has left owes no more attendance: show when they left instead. */}
          {statusFor && <td className="whitespace-nowrap py-6 pr-4"><div className="flex justify-center">{student.leftOn && student.leftOn < todayIso()
            ? <span className="text-[11px] font-medium text-muted-foreground" data-testid={`status-left-${student.id}`}>{courseStatusBadge(student.leftReason).label} {student.leftOn}</span>
            : <StatusIcon ok={statusFor(student).attendance} pending={statusFor(student).attendancePending} kind="attendance" studentId={student.id} />}</div></td>}
          {statusFor && <td className="whitespace-nowrap py-6 pr-4"><div className="flex justify-center"><StatusIcon ok={statusFor(student).marks} pending={statusFor(student).marksPending} kind="marks" studentId={student.id} /></div></td>}
          <td className="whitespace-nowrap py-6 pl-4 text-right"><div className="flex items-center justify-end gap-1.5">{action(student)}</div></td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function studentMatches(student: Student, query: string): boolean {
  if (!query) return true;
  return [student.id, student.fullName, student.fathersName, student.course, joinedOn(student.dateOfJoining), student.contactNumber, student.email]
    .some((value) => String(value ?? '').toLowerCase().includes(query));
}

function StudentSearchBar({ value, onChange, count, testId }: { value: string; onChange: (v: string) => void; count: number; testId: string }) {
  return <div className="mb-5 flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
    <div className="relative w-full sm:max-w-md">
      <Search className="absolute left-3 top-2.5 text-muted-foreground" size={15} />
      <Input className="pl-9" placeholder="Search by name, student ID, contact number or email" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} />
    </div>
    <span className="text-xs text-muted-foreground">{count} student{count === 1 ? '' : 's'} shown</span>
  </div>;
}

function RemarkPanel({ student, base, onClose, onSaved }: { student: Student; base: string; onClose: () => void; onSaved: (next: Student) => void }) {
  const [remark, setRemark] = useState(student.remark ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = () => {
    setSaving(true); setError('');
    fetch(`${base}/${encodeURIComponent(student.id)}/remark`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remark }) })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!ok) throw new Error('save failed'); onSaved(data as Student); onClose(); })
      .catch(() => setError('We could not save that remark. Try again.'))
      .finally(() => setSaving(false));
  };
  return <PanelShell title={student.fullName} subtitle={`${student.id} · remark`} onClose={onClose} testId="panel-remark">
    <label className="grid gap-1.5 text-sm font-medium">Remark
      <Textarea rows={5} placeholder="Type anything you want kept against this student" value={remark} onChange={(e) => setRemark(e.target.value)} data-testid="input-remark" />
    </label>
    <p className="mt-2 text-xs text-muted-foreground">Only the admin and module owners can see this. Clear the box to remove it.</p>
    {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
    <div className="mt-5 flex justify-end gap-2">
      <Button type="button" variant="outline" onClick={onClose} data-testid="button-cancel-remark">Cancel</Button>
      <Button type="button" onClick={save} disabled={saving} data-testid="button-save-remark">{saving ? 'Saving…' : 'Save remark'}</Button>
    </div>
  </PanelShell>;
}

// Delete and remark work the same on both portals, so the buttons live in one place.
function RecordActions({ student, base, onRemark, onDeleted }: { student: Student; base: string; onRemark: () => void; onDeleted: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const remove = () => {
    if (!window.confirm(`Delete ${student.fullName}'s record ${student.id}? Their attendance and marks will be removed too.`)) return;
    setDeleting(true);
    fetch(`${base}/${encodeURIComponent(student.id)}`, { method: 'DELETE' })
      .then((res) => { if (!res.ok) throw new Error('delete failed'); onDeleted(); })
      .catch(() => window.alert('We could not delete that record. Try again.'))
      .finally(() => setDeleting(false));
  };
  return <>
    <button type="button" onClick={(e) => { e.stopPropagation(); onRemark(); }} className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${student.remark ? 'bg-accent/25 text-primary hover:bg-accent/40' : 'bg-muted text-muted-foreground hover:bg-muted/70'}`} title={student.remark ?? 'Add a remark'} data-testid={`button-remark-${student.id}`}>{student.remark ? 'Remark ✓' : 'Remark'}</button>
    <button type="button" onClick={(e) => { e.stopPropagation(); remove(); }} disabled={deleting} className="rounded-md p-2 text-muted-foreground transition hover:bg-muted hover:text-destructive" data-testid={`button-delete-${student.id}`} aria-label={`Delete ${student.fullName}`}><Trash2 size={15} /></button>
  </>;
}

type StatusPayload = { attendance: string[]; assessment: string[]; pendingAttendance: Record<string, number>; pendingMarks: Record<string, number> };

// Both are measured against the current date. Attendance is green once today has been
// marked and goes red again tomorrow; marks are green while every project due by today
// has been uploaded. The module desk asks about its own module, the admin about all three.
function useStudentStatus(url: string, refreshToken: number) {
  const [state, setState] = useState<StatusPayload>({ attendance: [], assessment: [], pendingAttendance: {}, pendingMarks: {} });
  useEffect(() => {
    let alive = true;
    fetch(url).then((res) => res.json().then((data) => ({ ok: res.ok, data }))).then(({ ok, data }) => {
      if (alive && ok) setState(data as StatusPayload);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [url, refreshToken]);
  return (student: Student): RowStatus => ({
    attendance: state.attendance.includes(student.id),
    marks: state.assessment.includes(student.id),
    attendancePending: state.pendingAttendance[student.id] ?? 0,
    marksPending: state.pendingMarks[student.id] ?? 0,
  });
}

function TeacherStudentListPage({ user }: { user: CurrentUser }) {
  const students = useListTeacherStudents();
  const [, setLocation] = useLocation();
  const [search, setSearch] = useState('');
  const [remarkFor, setRemarkFor] = useState<Student | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const statusFor = useStudentStatus('/api/teacher/overview/students', refreshToken);

  const refresh = () => {
    setRefreshToken((v) => v + 1);
    // Keeps the module desk and the admin module report honest on their next read.
    queryClient.invalidateQueries({ queryKey: getListTeacherStudentsQueryKey() });
    void students.refetch();
  };

  const query = search.trim().toLowerCase();
  const rows = (students.data ?? []).filter((student) => studentMatches(student, query));

  return <>
    <PageHeader kicker={`Teacher / ${user.module ? moduleNames[user.module] : 'module desk'}`} title="Student list" detail="Open a student to see their full record and upload project marks. Attendance is marked from the module desk." />
    <StudentSearchBar value={search} onChange={setSearch} count={rows.length} testId="input-search-teacher-students" />
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="mb-5 font-display text-2xl font-bold">All students</h2>
      {students.isError ? <ErrorState retry={() => students.refetch()} />
        : students.isLoading ? <div className="space-y-3">{[1, 2, 3, 4].map((i) => <div key={i} className="h-14 animate-pulse rounded-md bg-muted" />)}</div>
        : rows.length === 0 ? <EmptyState title="No matching students" detail="Try a name, student ID, contact number or email." icon={UserRound} />
        : <StudentTable students={rows} testIdPrefix="row-teacher-student" statusFor={statusFor} onRowClick={(student) => setLocation(`/teacher/students/${student.id}`)} action={(student) => (
            <RecordActions student={student} base="/api/teacher/students" onRemark={() => setRemarkFor(student)} onDeleted={refresh} />
          )} />}
    </section>
    {remarkFor && <RemarkPanel student={remarkFor} base="/api/teacher/students" onClose={() => setRemarkFor(null)} onSaved={refresh} />}
  </>;
}

// `project` is the visible number. `cycle` is the stored key for marks and submissions.
type ProjectMark = { project: number; cycle: number; start?: string; due?: string; marks: number | null; feedback: string | null; projectName: string | null; projectLink: string | null };
// One row of GET /teacher/assessments/month: a student's project due in that month.
type AssessmentMonthRow = { studentId: string; fullName: string; fathersName: string | null; dateOfJoining: string | null; cycle: number; start: string; due: string; marks: number | null; feedback: string | null; projectName: string | null; submittedName: string | null; projectLink: string | null };

// Short "4 Oct" label for a YYYY-MM-DD day.
function shortDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTH_LABELS[d.getUTCMonth()]?.slice(0, 3)}`;
}

// "5 Oct – 19 Oct" for a project window.
function projectWindow(slot: { start?: string; due?: string }): string {
  return slot.start && slot.due ? `${shortDay(slot.start)} – ${shortDay(slot.due)}` : '';
}
type ReportModule = { module: Module; present: number; absent: number; leave?: number; total: number; percentage: number; recorded: boolean; presentDates?: string[]; absentDates?: string[]; leaveDates?: string[]; cancelledClasses?: { date: string; reason: string }[]; projects: ProjectMark[] };
type ReportMonth = { month: number; start: string | null; end: string | null; assessmentOnly?: boolean; present: number; absent: number; leave?: number; total: number; percentage: number; recorded: boolean; presentDates?: string[]; absentDates?: string[]; leaveDates?: string[]; events?: { date: string; title: string }[]; modules: ReportModule[] };
type StudentReport = {
  joinedOn: string | null;
  courseStart: string | null;
  courseEnd: string | null;
  leftOn?: string | null;
  overall: { present: number; absent: number; total: number; percentage: number };
  months: ReportMonth[];
};

function percentTone(value: number): string {
  if (value >= 75) return 'text-primary';
  if (value >= 50) return 'text-foreground';
  return 'text-destructive';
}

// Which course month a student is sitting in right now. The API sends each month's real
// first and last day, and those days are already admission-anchored, so the month holding
// today is the answer — no date maths here. Before the course starts or after it ends
// there is no such month, so fall back to the first month that has records.
function courseMonthFor(report: StudentReport, today: string): number {
  const live = report.months.find((m) => m.start && m.end && m.start <= today && today <= m.end);
  if (live) return live.month;
  // A course that is over — finished, or cut short when the student left — opens on its
  // last month, where it ended, rather than jumping back to month 1.
  const last = report.months[report.months.length - 1];
  if (last?.end && today > last.end) return last.month;
  return report.months.find((m) => m.recorded)?.month ?? 1;
}

// The same question asked without a loaded report, which is what the marks form has —
// only a joining date. The course is six calendar months starting with the joining month,
// so today sits in month N where N is how many calendar-month boundaries have passed.
// One rule has to match the API exactly: Sunday is never a teaching day, so someone who
// enrols on the last Sunday of a month starts their course on the 1st of the next month
// instead of having an empty month 1. Mirror that here or the two disagree by a month.
function monthForJoining(dateOfJoining: string, today: string): number {
  const joined = new Date(`${dateOfJoining}T00:00:00Z`);
  const now = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(joined.getTime()) || Number.isNaN(now.getTime())) return 1;
  let anchor = joined;
  while (anchor.getUTCDay() === 0) {
    anchor = new Date(anchor.getTime() + 86_400_000);
    if (anchor.getUTCMonth() !== joined.getUTCMonth() || anchor.getUTCFullYear() !== joined.getUTCFullYear()) break;
  }
  const month = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12
    + (now.getUTCMonth() - anchor.getUTCMonth()) + 1;
  return Math.min(6, Math.max(1, month));
}

// The API sends each month's real first and last day; month 1 starts on the
// admission date rather than the 1st, and every later month runs a whole calendar month.
function monthRange(entry: ReportMonth): string {
  if (!entry.start || !entry.end) return '';
  const label = (iso: string) => {
    const d = new Date(`${iso}T00:00:00Z`);
    return `${d.getUTCDate()} ${MONTH_LABELS[d.getUTCMonth()]?.slice(0, 3)}`;
  };
  return `${label(entry.start)} – ${label(entry.end)}`;
}

// Months are named by their calendar month in the report. Each student's slices already
// line up with real calendar months — that is item 12's rule — so "Month N" can simply be
// the name of the month that slice covers. The slices themselves do not change, only
// how they are labelled.
function calendarMonthName(start: string | null, fallback: string): string {
  if (!start) return fallback;
  const d = new Date(`${start}T00:00:00Z`);
  return `${MONTH_LABELS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function monthNameFromKey(monthKey: string): string {
  const d = new Date(`${monthKey}-01T00:00:00Z`);
  return `${MONTH_LABELS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// moduleFilter narrows the whole report to one module, so a module owner sees their
// own attendance and their own project marks instead of all three modules at once.
function MonthlyProgress({ report, compact = false, moduleFilter, classTestsUrl = '/api/student/class-tests' }: { report: StudentReport; compact?: boolean; moduleFilter?: Module | null; classTestsUrl?: string }) {
  // The month shown is the one the student is actually in: the course month that holds
  // today, read off the real start/end dates the API sends. Opening the page mid course
  // therefore lands on the live month rather than month 1; a course that has not started
  // or has already finished falls back to the first month with records.
  const [month, setMonth] = useState(() => courseMonthFor(report, todayIso()));
  const assessmentMonth = report.months.find((m) => m.month === month) ?? report.months[0];
  const attendanceMonths = report.months.filter((m) => !m.assessmentOnly);
  const selected = assessmentMonth?.assessmentOnly ? attendanceMonths.at(-1) : assessmentMonth;
  if (!assessmentMonth || !selected) return null;
  const range = monthRange(selected);
  const shownModules = moduleFilter ? selected.modules.filter((item) => item.module === moduleFilter) : selected.modules;
  const assessmentModules = moduleFilter ? assessmentMonth.modules.filter((item) => item.module === moduleFilter) : assessmentMonth.modules;
  // With a filter on, the headline tiles count that module's days rather than the
  // "present for anything that day" total.
  const scoped = moduleFilter ? shownModules[0] : null;
  const present = scoped ? scoped.present : selected.present;
  const absent = scoped ? scoped.absent : selected.absent;
  const leave = scoped ? (scoped.leave ?? 0) : (selected.leave ?? 0);
  const total = scoped ? scoped.total : selected.total;
  const percentage = scoped ? scoped.percentage : selected.percentage;
  const presentDates = scoped ? (scoped.presentDates ?? []) : (selected.presentDates ?? []);
  const absentDates = scoped ? (scoped.absentDates ?? []) : (selected.absentDates ?? []);
  const leaveDates = scoped ? (scoped.leaveDates ?? []) : (selected.leaveDates ?? []);
const scopeLabel = moduleFilter ? moduleNames[moduleFilter] : null;
  const eventCount = selected.events?.length ?? 0;
  // Class tests are separate from the project plan, so they live on their own
  // page. The icon next to the month picker opens that page from anywhere in the
  // student record, so a student never has to hunt for it in the navigation.
  const [classTestsOpen, setClassTestsOpen] = useState(false);

  const DateCount = ({ label, value, dates, tone, testId }: { label: string; value: number; dates: string[]; tone: string; testId: string }) => (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="rounded-lg border border-border p-4 text-left transition hover:bg-muted/40" data-testid={testId}>
          <p className="text-xs font-medium text-muted-foreground">{label} <span className="ml-1 text-[10px]">(dates)</span></p>
          <p className={`mt-1 font-display text-3xl font-bold ${tone}`}>{value}</p>
          <p className="text-xs text-muted-foreground">of {total} days</p>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3" align="start">
        <p className="mb-2 text-xs font-semibold">{label} dates ({dates.length})</p>
        {dates.length === 0 ? <p className="text-xs text-muted-foreground">No dates.</p> : (
          <div className="max-h-48 overflow-y-auto text-xs"><div className="flex flex-wrap gap-1.5">{dates.map((d) => <span key={d} className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono-ui">{d}</span>)}</div></div>
        )}
      </PopoverContent>
    </Popover>
  );

  const InlineDates = ({ label, value, dates, tone }: { label: string; value: number; dates: string[]; tone?: string }) => (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={`underline decoration-dotted underline-offset-2 hover:text-foreground ${tone ?? ''}`}>{value} {label}</button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3" align="end">
        <p className="mb-2 text-xs font-semibold">{label} dates ({dates.length})</p>
        {dates.length === 0 ? <p className="text-xs text-muted-foreground">No dates.</p> : (
          <div className="max-h-48 overflow-y-auto text-xs"><div className="flex flex-wrap gap-1.5">{dates.map((d) => <span key={d} className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono-ui">{d}</span>)}</div></div>
        )}
      </PopoverContent>
    </Popover>
  );

  return <>
    <section className={`rounded-xl border border-border bg-card ${compact ? 'p-4' : 'p-5'}`}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-primary">Attendance{scopeLabel ? ` · ${scopeLabel}` : ''}</p>
          <h2 className={`mt-1 font-display font-bold ${compact ? 'text-xl' : 'text-2xl'}`}>Monthly report</h2>
          {range && <p className="mt-1 text-xs text-muted-foreground">{calendarMonthName(selected.start, `Month ${selected.month}`)} · {range}{report.joinedOn ? ` · admitted ${report.joinedOn}` : ''}</p>}
        </div>
        <label className="grid gap-1.5 text-sm font-medium">Month
          <select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={selected.month} onChange={(e) => setMonth(Number(e.target.value))} data-testid="select-report-month">
            {attendanceMonths.map((m) => <option key={m.month} value={m.month}>{calendarMonthName(m.start, `Month ${m.month}`)}{m.recorded ? '' : ' — no records'}</option>)}
          </select>
        </label>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-accent/40 bg-accent/15 p-4" data-testid="tile-month-percentage">
          <p className="text-xs font-medium text-muted-foreground">This month</p>
          <p className={`mt-1 font-display text-3xl font-bold ${percentTone(percentage)}`}>{percentage}%</p>
          <p className="text-xs text-muted-foreground">of {total} days</p>
        </div>
        <DateCount label="Present" value={present} dates={presentDates} tone="text-primary" testId="tile-month-present" />
        <DateCount label="Absent" value={absent} dates={absentDates} tone="text-destructive" testId="tile-month-absent" />
        <DateCount label="Leave" value={leave} dates={leaveDates} tone="text-amber-600" testId="tile-month-leave" />
      </div>

      <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-accent transition-all duration-500" style={{ width: `${Math.min(100, percentage)}%` }} /></div>

      <div className="mt-4 grid gap-2">
        {shownModules.map((item) => <div key={item.module} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2.5 text-sm" data-testid={`row-month-module-${item.module}`}>
          <span className="font-semibold">{moduleNames[item.module]}</span>
          <span className="text-xs text-muted-foreground">
            <InlineDates label="present" value={item.present} dates={item.presentDates ?? []} /> · <InlineDates label="absent" value={item.absent} dates={item.absentDates ?? []} tone="text-destructive" /> · <InlineDates label="leave" value={item.leave ?? 0} dates={item.leaveDates ?? []} tone="text-amber-700" /> · <span className={`font-semibold ${percentTone(item.percentage)}`}>{item.percentage}%</span>
          </span>
        </div>)}
      </div>

      <p className="mt-3 text-xs text-muted-foreground">{calendarMonthName(selected.start, `Month ${selected.month}`)} has <strong className="text-foreground">{total}</strong> teaching days{range ? ` (${range})` : ''}{scopeLabel ? ` for ${scopeLabel}` : ''}. Sundays are off{eventCount > 0 ? `, and ${eventCount} event day${eventCount === 1 ? '' : 's'} excluded` : ''}.</p>
      {/* Name each event day, so a shorter denominator is never a mystery. */}
      {eventCount > 0 && <ul className="mt-2 flex flex-wrap gap-2" data-testid="list-month-events">
        {selected.events?.map((ev) => <li key={ev.date} className="rounded-full border border-amber-400/70 bg-amber-100 px-2.5 py-1 text-[11px] font-medium text-amber-800">{shortDate(ev.date)} · {ev.title}</li>)}
      </ul>}
      {shownModules.some((item) => item.cancelledClasses?.length) && <div className="mt-3 grid gap-2" data-testid="list-month-cancelled-classes">
        {shownModules.flatMap((item) => (item.cancelledClasses ?? []).map((cancelled) => (
          <p key={`${item.module}-${cancelled.date}`} className="rounded-lg border border-amber-400/50 bg-amber-50/60 px-3 py-2 text-xs text-amber-900">
            {moduleNames[item.module]} class not held on {shortDate(cancelled.date)}: {cancelled.reason}
          </p>
        )))}
      </div>}
    </section>

    <section className={`mt-6 rounded-xl border border-border bg-card ${compact ? 'p-4' : 'p-5'}`}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-primary">Assessments{scopeLabel ? ` · ${scopeLabel}` : ''}</p>
          <h2 className={`mt-1 font-display font-bold ${compact ? 'text-xl' : 'text-2xl'}`}>Project marks — {calendarMonthName(assessmentMonth.start, `Month ${assessmentMonth.month}`)}</h2>
          <p className="mt-1 text-xs text-muted-foreground">Projects are listed by the end of their submission window.</p>
        </div>
        <div className="flex items-center gap-2">
          {/* Same height, one line: the "Month N" options already say what the box is. */}
          <Button type="button" size="sm" variant="outline" className="h-9 text-sm" onClick={() => setClassTestsOpen(true)} data-testid="button-open-student-class-tests" title="Class tests"><FileText size={15} /> Class tests</Button>
          <select aria-label="Month" className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={assessmentMonth.month} onChange={(e) => setMonth(Number(e.target.value))} data-testid="select-marks-month">
            {report.months.map((m) => <option key={m.month} value={m.month}>{calendarMonthName(m.start, `Month ${m.month}`)}</option>)}
          </select>
        </div>
      </div>
      <div className={`mt-5 grid gap-3 ${compact || scoped ? '' : 'lg:grid-cols-3'}`}>
        {assessmentModules.map((item) => <div key={item.module} className="min-w-0 rounded-lg border border-border p-4" data-testid={`card-marks-${item.module}`}>
          <p className="font-semibold">{moduleNames[item.module]}</p>
          <div className="mt-3 grid gap-2">
            {item.projects.length === 0 && <p className="text-xs text-muted-foreground" data-testid={`no-projects-${item.module}`}>No project falls due this month.</p>}
            {item.projects.map((project) => <div key={project.project} className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between gap-2 text-sm">
              <span className="min-w-0 text-muted-foreground">Project {project.project}{project.due ? <span className="ml-1 text-xs">· {projectWindow(project)}</span> : null}{project.projectName ? <span className={`block text-xs font-medium text-foreground ${item.module === 'dm' ? 'break-words' : 'truncate'}`}>{project.projectName}</span> : null}</span>
              <div className="flex items-center gap-2">
                {project.marks == null
                  ? <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">Not marked</span>
                  : <span className={`rounded-md px-2 py-1 font-mono-ui text-xs font-medium ${project.marks >= 70 ? 'bg-accent/25 text-primary' : 'bg-destructive/10 text-destructive'}`} data-testid={`marks-${item.module}-${project.project}`}>{project.marks}/100</span>}
                {project.projectLink && (
<a href={project.projectLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-primary hover:underline" data-testid={`project-link-${item.module}-${project.project}`}>
                    <ExternalLink size={12} /> Uploaded
                  </a>
                )}
              </div>
            </div>)}
            {/* One line per project, wrapped anywhere: a long feedback with no spaces used to
                run straight off the card and across the screen. */}
            {item.projects.filter((project) => project.feedback).map((project) => <div key={`fb-${project.project}`} className="mt-1 border-t border-border/60 pt-2" data-testid={`feedback-${item.module}-${project.project}`}>
              <p className="text-xs font-semibold text-foreground">Project {project.project} Feedback:</p>
              <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere]">{project.feedback}</p>
            </div>)}
          </div>
        </div>)}
      </div>
    </section>

      <Dialog open={classTestsOpen} onOpenChange={setClassTestsOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Class tests</DialogTitle>
            <DialogDescription>Pick a module to see the tests held on it and the marks uploaded for each one.</DialogDescription>
          </DialogHeader>
<StudentClassTestsPicker url={classTestsUrl} />
        </DialogContent>
      </Dialog>
    </>;
  }

function useStudentReport(url: string) {
  const [report, setReport] = useState<StudentReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch(url)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!alive) return; if (ok) setReport(data as StudentReport); else setFailed(true); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [url]);
  return { report, failed };
}

function StudentProgressSection({ base, moduleFilter }: { base: string; moduleFilter?: Module | null }) {
  const { report, failed } = useStudentReport(`${base}/report`);
  if (failed) return null;
  if (!report) return <div className="mt-6 h-40 animate-pulse rounded-xl bg-muted" />;
  return <div className="mt-6"><MonthlyProgress report={report} compact moduleFilter={moduleFilter} classTestsUrl={`${base}/class-tests`} /></div>;
}

// ------------------------------------------------------------------ announcements
type Announcement = {
  id: number;
  module: Module;
  studentId?: string | null;
  title: string;
  body: string;
  authorName: string | null;
  published: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  image: string | null;
};

// One image per notice — upload or paste on the compose form. Rendered inside the
// notice when it is opened. Sized small on purpose: it rides in the same JSON
// response as the rest of the announcements list.
function readImageAsDataUrl(file: File, onDone: (dataUrl: string) => void, onError: (message: string) => void) {
  if (file.size > 2_500_000) { onError('That image is over 2.5 MB — keep it a smaller one, like a phone poster.'); return; }
  const reader = new FileReader();
  reader.onerror = () => onError('We could not read that file. Try another image file.');
  reader.onload = () => onDone(reader.result as string);
  reader.readAsDataURL(file);
}

function announcementImageFile(event: React.DragEvent<HTMLElement> | React.ClipboardEvent<HTMLElement> | React.ChangeEvent<HTMLInputElement>): File | null {
  if ('clipboardData' in event) {
    for (const item of event.clipboardData?.items ?? []) {
      if (item.type.startsWith('image/')) return item.getAsFile();
    }
    return null;
  }
  if ('dataTransfer' in event) {
    for (const file of event.dataTransfer.files ?? []) {
      if (file.type.startsWith('image/')) return file;
    }
    return null;
  }
  const files = event.target.files;
  return files && files[0] && files[0].type.startsWith('image/') ? files[0] : files?.[0] ?? null;
}

function noticeDate(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getDate()} ${MONTH_LABELS[date.getMonth()]} ${date.getFullYear()}`;
}

// A notice is a title until you ask for it. With three modules posting into the same
// portal, an expanded list buried each notice in the last one's body, so the row shows
// the headline and opens on click.
function NoticeRow({ notice, children, editing, busy, onSave, onCancel }: {
  notice: Announcement;
  children?: ReactNode;
  editing?: boolean;
  busy?: boolean;
  onSave?: (next: { title: string; body: string; image: string | null }) => void;
  onCancel?: () => void;
}) {
  const [openDialog, setOpenDialog] = useState(false);
  const [title, setTitle] = useState(notice.title);
  const [body, setBody] = useState(notice.body);
  const [image, setImage] = useState<string | null>(notice.image ?? null);

  // Reopening the editor must start from what is stored, not from a half-typed
  // draft the staff member abandoned last time.
  useEffect(() => {
    if (editing) { setTitle(notice.title); setBody(notice.body); setImage(notice.image ?? null); }
  }, [editing, notice.title, notice.body, notice.image]);

  const expanded = !!editing;

  // The whole card (and its arrow) opens the notice in a centered dialog on the same
  // screen. Clicks on a real button of their own (publish/edit/delete, upload) still
  // do their own job.
  const toggleFromArticle = (e: React.MouseEvent<HTMLElement>) => {
    if (editing) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, select, textarea, label')) return;
    setOpenDialog((v) => !v);
  };

  const pickImage = (file: File | null) => {
    if (!file) return;
    readImageAsDataUrl(file, (dataUrl) => setImage(dataUrl), () => {});
  };

  const autoBody = (notice.authorName ?? '').startsWith('Auto:');
  const auto = autoBody;
  const displayBody = (notice.body || '')
    .split('\n')
    .filter((line) => !line.includes('/api/student/documents/'))
    .join('\n')
    .replace(/Project Plan: open it with the Project Plan button below\.?/gi, '')
    .replace(/Project Guidelines: open them with the Project Guidelines button below\.?/gi, '')
    .replace(/^\s*\n+/, '')
    .trim();

  return <article className={`group relative rounded-2xl border border-border bg-card shadow-sm transition-shadow ${!editing ? 'cursor-pointer hover:border-primary/30 hover:shadow-lg' : ''}`} onClick={toggleFromArticle} data-testid={`notice-${notice.id}`}>
    <div className={`h-1 w-full ${notice.published ? 'bg-gradient-to-r from-primary via-primary/60 to-accent' : 'bg-gradient-to-r from-amber-400 via-amber-300 to-transparent'}`} />
    <div className="flex flex-wrap items-start gap-2 p-4 sm:flex-nowrap sm:p-5">
      <button type="button" onClick={(e) => { e.stopPropagation(); setOpenDialog((v) => !v); }} aria-expanded={expanded || openDialog} disabled={editing} className="flex min-w-0 flex-1 items-start gap-3 text-left disabled:cursor-default" data-testid={`button-toggle-notice-${notice.id}`}>
        <span className={`mt-0.5 grid h-10 w-10 shrink-0 place-items-center rounded-xl ${notice.published ? 'bg-accent text-primary' : 'bg-amber-100 text-amber-700'}`}>
          {auto ? <Sparkles size={18} /> : <Megaphone size={17} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="block font-display text-lg font-bold leading-snug group-hover:text-primary">{notice.title || 'Untitled notice'}</span>
            {auto && <span className="rounded-full border border-primary/20 bg-accent px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-accent-foreground">Auto</span>}
          </span>
          <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${notice.published ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>{notice.published ? 'Published' : 'Draft'}</span>
            <span>{notice.published ? noticeDate(notice.publishedAt) : `written ${noticeDate(notice.createdAt)}`}</span>
            {notice.authorName ? <span className="truncate">· {notice.authorName}</span> : null}
            {notice.image ? <span>· image</span> : null}
          </span>
        </span>
      </button>
      <span className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors group-hover:bg-muted group-hover:text-primary"><ChevronDown size={18} className={`transition-transform ${expanded || openDialog ? 'rotate-180' : ''}`} /></span>
      {/* On a phone the row actions drop under the title instead of pushing the card
          past the screen edge. */}
      {children && <div className="flex w-full flex-wrap items-center justify-end gap-1 sm:w-auto sm:flex-nowrap">{children}</div>}
    </div>

    {editing
      ? <div className="border-t border-border p-4" data-testid={`notice-edit-${notice.id}`}>
          <div className="grid gap-3">
            <label className="grid gap-1.5 text-sm font-medium">Title<Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} data-testid={`input-edit-title-${notice.id}`} /></label>
            <label className="grid gap-1.5 text-sm font-medium">Message<Textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} onPaste={(e) => {
              const file = announcementImageFile(e);
              if (file) { e.preventDefault(); setImage(null); readImageAsDataUrl(file, setImage, () => {}); }
            }} data-testid={`input-edit-body-${notice.id}`} /></label>
            <div className="grid gap-1.5">
              <span className="text-sm font-medium">Image (optional)</span>
              {image && <img src={image} alt="Notice attachment" className="max-h-48 rounded-lg border border-border object-contain" data-testid={`preview-edit-image-${notice.id}`} />}
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted" data-testid={`button-upload-image-edit-${notice.id}`}>
                  <ImageIcon size={14} /> {image ? 'Replace image' : 'Upload image'}
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => pickImage(e.target.files?.[0] ?? null)} />
                </label>
                {image && <button type="button" onClick={() => setImage(null)} className="rounded-md px-2 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-destructive" data-testid={`button-clear-image-edit-${notice.id}`}>Remove image</button>}
                <span className="text-[11px] text-muted-foreground">Paste a picture into the message box to attach it.</span>
              </div>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy} data-testid={`button-cancel-edit-${notice.id}`}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => onSave?.({ title, body, image })} disabled={busy} data-testid={`button-save-edit-${notice.id}`}>{busy ? 'Saving…' : 'Save changes'}</Button>
          </div>
        </div>
      : null}
    {openDialog && !editing && createPortal(
      <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-primary/50 p-4 backdrop-blur-sm sm:p-8" role="dialog" aria-modal="true" data-testid={`notice-dialog-${notice.id}`} onClick={() => setOpenDialog(false)}>
        <div className="my-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-border bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
          <div className={`px-6 py-5 ${notice.published ? 'bg-gradient-to-br from-accent via-accent/70 to-background' : 'bg-gradient-to-br from-amber-100 via-amber-50 to-background'}`}>
            <div className="flex items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3">
                <span className={`mt-0.5 grid h-11 w-11 shrink-0 place-items-center rounded-xl ${notice.published ? 'bg-primary text-primary-foreground' : 'bg-amber-500 text-white'}`}>
                  {auto ? <Sparkles size={20} /> : <Megaphone size={18} />}
                </span>
                <div className="min-w-0">
                  <h3 className="font-display text-2xl font-bold leading-snug" data-testid={`notice-dialog-title-${notice.id}`}>{notice.title || 'Notice'}</h3>
                  <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${notice.published ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>{notice.published ? 'Published' : 'Draft'}</span>
                    <span>{notice.published ? noticeDate(notice.publishedAt) : `written ${noticeDate(notice.createdAt)}`}</span>
                    {notice.authorName ? <span>· {notice.authorName}</span> : null}
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setOpenDialog(false)} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label="Close" data-testid={`button-close-notice-x-${notice.id}`}><X size={17} /></button>
            </div>
          </div>
          <div className="px-6 pb-6 pt-4">
            {displayBody && <p className="whitespace-pre-wrap text-base leading-7 text-foreground/90" data-testid={`notice-dialog-body-${notice.id}`}>{displayBody}</p>}
            {notice.image && <img src={notice.image} alt="Announcement" className="mt-4 max-h-80 rounded-lg border border-border object-contain" data-testid={`notice-dialog-image-${notice.id}`} />}
            <div className="mt-6 flex justify-end">
              <Button type="button" variant="outline" size="sm" onClick={() => setOpenDialog(false)} data-testid={`button-close-notice-${notice.id}`}>Close</Button>
            </div>
          </div>
        </div>
      </div>, document.body
    )}
  </article>;
}

// One section per module. The student portal and the admin desk pass all three; a
// module desk passes only its own, so an AI teacher never sees an empty "Social
// Media" heading for notices that are not theirs to write.
function NoticesByModule({ notices, emptyDetail, modules: visibleProp, actions, renderRow }: {
  notices: Announcement[];
  emptyDetail: string;
  modules?: typeof adminModules;
  actions?: (notice: Announcement) => ReactNode;
  renderRow?: (notice: Announcement) => ReactNode;
}) {
  const catalog = useCatalogModules();
  const visible = visibleProp ?? catalog;
  return <div className="grid gap-6">{visible.map((meta) => {
    const items = notices.filter((n) => n.module === meta.key);
    return <section key={meta.key} className="min-w-0" data-testid={`notice-group-${meta.key}`}>
      <div className="mb-3 flex items-baseline gap-2">
        <h2 className="font-display text-xl font-bold">{meta.name}</h2>
        <span className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-muted-foreground">{items.length} {items.length === 1 ? 'notice' : 'notices'}</span>
      </div>
      {items.length === 0
        ? <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground" data-testid={`notice-group-empty-${meta.key}`}>{emptyDetail}</p>
        : <div className="grid gap-3">{items.map((item) => renderRow
            ? <Fragment key={item.id}>{renderRow(item)}</Fragment>
            : <NoticeRow key={item.id} notice={item}>{actions?.(item)}</NoticeRow>)}</div>}
    </section>;
  })}</div>;
}

// One screen, three desks. A module owner writes for their own module; the admin sits
// above all three, picks the module on the way in, and can moderate anything a
// teacher wrote; a branch office writes into any of its own modules. `scope` swaps
// the API prefix and turns the module picker on.
function AnnouncementsPage({ user, scope }: { user: CurrentUser; scope: 'admin' | 'teacher' | 'branch' }) {
  const isAdmin = scope === 'admin';
  const isBranch = scope === 'branch';
  const isTeacher = scope === 'teacher';
  const base = `/api/${scope}/announcements`;
  const teacherStudents = useListTeacherStudents(undefined, { query: { queryKey: getListTeacherStudentsQueryKey(), enabled: isTeacher } });
  const [recipientId, setRecipientId] = useState('');
  const [notices, setNotices] = useState<Announcement[] | null>(null);
  const [module, setModule] = useState<Module | null>(() => isAdmin || isBranch ? null : user.module ?? 'ai');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let alive = true;
    fetch(base)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (alive) setNotices(ok ? (data as Announcement[]) : []); })
      .catch(() => { if (alive) setNotices([]); });
    return () => { alive = false; };
  }, [base, reloadToken]);

  const refresh = () => setReloadToken((v) => v + 1);

  const create = (publish: boolean) => {
    if (!title.trim() && !body.trim() && !image) { setError('Enter a title, a message, or attach an image.'); return; }
    if ((isAdmin || isBranch) && selectedBranch == null) { setError('Choose a branch first.'); return; }
    setBusy(true); setError(''); setNotice('');
    const target = isTeacher && recipientId ? `${base}/student/${encodeURIComponent(recipientId)}` : base;
    fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isAdmin || isBranch ? { title, body, publish, image } : { title, body, publish, module, image }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('save failed');
        if (isTeacher && recipientId) {
          const saved = await res.json() as Announcement;
          if (saved.studentId !== recipientId) throw new Error('recipient mismatch');
        }
      })
      .then(() => {
        setNotice(publish
          ? recipientId ? 'Published to the selected student.' : 'Published — students can read it now.'
          : 'Saved as a draft. Students cannot see it yet.');
        setTitle(''); setBody(''); setImage(null); setRecipientId(''); refresh();
      })
      .catch(() => setError('We could not save that notice. Try again.'))
      .finally(() => setBusy(false));
  };

  const setPublished = (id: number, publish: boolean) => {
    setError(''); setNotice('');
    fetch(`${base}/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publish }),
    })
      .then((res) => { if (!res.ok) throw new Error('update failed'); setNotice(publish ? 'Published.' : 'Taken down — students can no longer see it.'); refresh(); })
      .catch(() => setError('We could not update that notice. Try again.'));
  };

  const remove = (id: number, noticeTitle: string) => {
    if (!window.confirm(`Delete the notice "${noticeTitle}"? This cannot be undone.`)) return;
    setError(''); setNotice('');
    fetch(`${base}/${id}`, { method: 'DELETE' })
      .then((res) => { if (!res.ok) throw new Error('delete failed'); setNotice('Notice deleted.'); refresh(); })
      .catch(() => setError('We could not delete that notice. Try again.'));
  };

  const saveEdit = (id: number, next: { title: string; body: string; image: string | null }) => {
    if (!next.title.trim() && !next.body.trim() && !next.image) { setError('Enter a title, a message, or attach an image.'); return; }
    setBusy(true); setError(''); setNotice('');
    fetch(`${base}/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: next.title, body: next.body, image: next.image }),
    })
      .then((res) => { if (!res.ok) throw new Error('update failed'); setNotice('Notice updated.'); setEditingId(null); refresh(); })
      .catch(() => setError('We could not save that change. Try again.'))
      .finally(() => setBusy(false));
  };

  // The teacher API already scopes to their module; this stops the UI drawing empty
  // headings for the two modules they can neither read nor write.
  const catalog = useCatalogModules();
  const branches = useBranches();
  const branchList = branches ?? [];
  const [branch, setBranch] = useState<string>('');
  const currentBranch = isBranch ? (branchList.find((b) => b.name === user.displayName) ?? null) : null;
  const selectedBranch = currentBranch ?? (branchList.find((b) => String(b.id) === branch) ?? null);
  const branchModules = catalog.filter((m) => {
    const source = currentBranch ?? selectedBranch;
    return source ? source.modules.some((mod) => mod.id === m.key) : false;
  });
  const pickableModules = isAdmin || isBranch ? branchModules : catalog;
  const hasTargetSelection = isAdmin
    ? selectedBranch != null && module != null && branchModules.some((item) => item.key === module)
    : isBranch
      ? selectedBranch != null
      : module != null;
  const shownNotices = isAdmin || isBranch
    ? hasTargetSelection ? (notices ?? []) : []
    : notices;
  const published = (shownNotices ?? []).filter((n) => n.published);
  const drafts = (shownNotices ?? []).filter((n) => !n.published);
  const visibleModules = isAdmin || isBranch
    ? hasTargetSelection ? catalog.filter((m) => (isAdmin ? m.key === module : branchModules.some((b) => b.key === m.key))) : []
    : catalog.filter((m) => m.key === (user.module ?? 'ai'));
  // A separate "view" module picker sits above the notices list. Admin picks a module
  // (or "All modules" to see every branch's notices at once); a branch desk picks one
  // of its own modules — it has nowhere else to look, so there is no "all" option; a
  // teacher is scoped to their module by the API and never sees a picker here.
  const [viewModule, setViewModule] = useState<Module | null>(null);
  const showViewPicker = isAdmin || isBranch;
  const viewModuleOptions = showViewPicker
    ? (selectedBranch != null ? branchModules : [])
    : [];
  const viewNotices = (shownNotices ?? []).filter((n) => viewModule == null ? false : n.module === viewModule);
  const viewVisible = viewModule == null ? [] : catalog.filter((m) => m.key === viewModule);

  return <>
    <PageHeader
      kicker={isAdmin ? 'Admin / announcements' : isBranch ? `Branch / ${user.displayName}` : `Teacher / ${user.module ? moduleNames[user.module] : 'module desk'}`}
      title="Announcements"
      detail={isAdmin
        ? 'Notices for the module you pick below. Write one for that module, or take down something a module owner posted.'
        : isBranch
          ? `Notices for ${user.displayName} and its modules only. Publish one and it appears on every module's students' portal straight away.`
          : `Notices for ${user.module ? moduleNames[user.module] : 'your module'} only. Publish to all students or to one selected student.`} />

    <section className="rounded-xl border border-border bg-card p-5">
      <p className="text-xs font-semibold text-primary">New notice</p>
      <h2 className="mt-1 font-display text-2xl font-bold">Write an announcement</h2>
      <div className="mt-5 grid gap-3">
        {isTeacher && <label className="grid gap-1.5 text-sm font-medium">Recipient
          <select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={recipientId} onChange={(e) => setRecipientId(e.target.value)} data-testid="select-notice-recipient">
            <option value="">All students in this module</option>
            {(teacherStudents.data ?? []).map((student) => <option key={student.id} value={student.id}>{student.fullName} ({student.id})</option>)}
          </select>
          {teacherStudents.isLoading && <span className="text-xs text-muted-foreground">Loading students…</span>}
          {teacherStudents.isError && <span className="text-xs text-destructive">Could not load individual recipients.</span>}
        </label>}
        {isAdmin && <label className="grid gap-1.5 text-sm font-medium">Branch<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={branch} disabled={branchList.length === 0} onChange={(e) => { setBranch(e.target.value); setModule(null); }} data-testid="select-notice-branch"><option value="">— Select branch —</option>{branchList.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}</select></label>}
        {isAdmin && selectedBranch != null && <label className="grid gap-1.5 text-sm font-medium">Module<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={module ?? ''} onChange={(e) => setModule(e.target.value ? e.target.value as Module : null)} data-testid="select-notice-module"><option value="">— Select module —</option>{pickableModules.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}</select></label>}
        <label className="grid gap-1.5 text-sm font-medium">Title<Input placeholder="Enter notice title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} data-testid="input-notice-title" /></label>
        <label className="grid gap-1.5 text-sm font-medium">Message<Textarea rows={5} placeholder={isAdmin ? 'Write what the students need to know' : 'Write what your students need to know'} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} onPaste={(e) => {
          const file = announcementImageFile(e);
          if (file) { e.preventDefault(); setImage(null); readImageAsDataUrl(file, setImage, setError); }
        }} data-testid="input-notice-body" /></label>
        <div className="grid gap-1.5">
          <span className="text-sm font-medium">Image (optional)</span>
          {image && <img src={image} alt="Notice attachment" className="max-h-48 rounded-lg border border-border object-contain" data-testid="preview-notice-image" />}
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs font-semibold hover:bg-muted" data-testid="button-upload-image-notice">
              <ImageIcon size={14} /> {image ? 'Replace image' : 'Upload image'}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                if (file) readImageAsDataUrl(file, setImage, setError);
              }} />
            </label>
            {image && <button type="button" onClick={() => setImage(null)} className="rounded-md px-2 py-1.5 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-destructive" data-testid="button-clear-image-notice">Remove image</button>}
            <span className="text-[11px] text-muted-foreground">Or paste a picture into the message box to attach it.</span>
          </div>
        </div>
      </div>
      {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-notice-error">{error}</p>}
      {notice && <p className="mt-3 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-notice-success">{notice}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => create(false)} disabled={busy || !hasTargetSelection} data-testid="button-save-draft">Save as draft</Button>
        <Button type="button" size="sm" onClick={() => create(true)} disabled={busy || !hasTargetSelection} data-testid="button-publish-notice">{busy ? 'Saving…' : <><Megaphone size={15} /> Publish</>}</Button>
      </div>
    </section>

    <section className="mt-8">
      <div className="mb-5">
        <h2 className="font-display text-2xl font-bold">All notices</h2>
        <p className="mt-1 text-sm text-muted-foreground">{hasTargetSelection ? `${published.length} published · ${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}. Click a title to read it; drafts stay off the student portal until you publish them.` : (isBranch ? 'Choose a branch to view notices.' : 'Choose a branch and module to view notices.')}</p>
      </div>
      {(isAdmin || isBranch) && !hasTargetSelection ? <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">Choose a branch and module to view notices.</p>
        : notices == null ? <div className="grid gap-3">{[1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />)}</div>
: <>
          {showViewPicker && <label className="mb-4 grid w-full max-w-sm gap-1.5 text-sm font-medium">Module
            <select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={viewModule ?? ''} onChange={(e) => setViewModule(e.target.value ? e.target.value as Module : null)} data-testid="select-notice-view-module">
              <option value="">{isAdmin ? '— All modules —' : '— Select a module —'}</option>
              {viewModuleOptions.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
            </select>
          </label>}
          {showViewPicker && !isAdmin && viewModule == null ? <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">Pick a module above to see its notices.</p>
            : viewModule != null && viewNotices.length === 0 ? <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">Nothing written for this module yet.</p>
            : <NoticesByModule
                notices={viewModule == null ? (shownNotices ?? []) : viewNotices}
                modules={viewModule == null ? visibleModules : viewVisible}
                emptyDetail="Nothing written for this module yet."
                renderRow={(item) => <NoticeRow
                  notice={item}
                  editing={editingId === item.id}
                  busy={busy}
                  onCancel={() => { setEditingId(null); setError(''); }}
                  onSave={(next) => saveEdit(item.id, next)}>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {isTeacher && item.studentId && <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium" title="Individual recipient">{teacherStudents.data?.find((student) => student.id === item.studentId)?.fullName ?? 'Student'} ({item.studentId})</span>}
                    <span className={`hidden rounded-full px-2.5 py-1 font-mono-ui text-[10px] uppercase sm:inline ${item.published ? 'bg-accent/20 text-primary' : 'bg-muted text-muted-foreground'}`}>{item.published ? 'Published' : 'Draft'}</span>
                    {!item.published && <Button type="button" size="sm" onClick={() => setPublished(item.id, true)} data-testid={`button-publish-${item.id}`}>Publish</Button>}
                    <Button type="button" size="sm" variant="outline" onClick={() => { setEditingId(editingId === item.id ? null : item.id); setError(''); setNotice(''); }} data-testid={`button-edit-${item.id}`}><Pencil size={14} /> Edit</Button>
                    <button type="button" onClick={() => remove(item.id, item.title)} className="rounded-md p-2 text-muted-foreground transition hover:bg-muted hover:text-destructive" aria-label={`Delete ${item.title}`} data-testid={`button-delete-notice-${item.id}`}><Trash2 size={15} /></button>
                  </div>
                </NoticeRow>} />}
        </>}
      </section>
  </>;
}

// What students see: every published notice, newest first.
function StudentAnnouncementsPage() {
  const { data: user } = useCurrentUser();
  const branches = useBranches();
  const catalog = useCatalogModules();
  const [notices, setNotices] = useState<Announcement[] | null>(null);
  const [failed, setFailed] = useState(false);
  const branchId = user?.branchId ?? branches?.find((branch) => branch.name === 'Zedking')?.id;
  const branchModules = branchId == null ? [] : catalog.filter((module) => module.branchId === branchId);

  const load = () => {
    setFailed(false);
    fetch('/api/student/announcements')
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (ok) setNotices(data as Announcement[]); else setFailed(true); })
      .catch(() => setFailed(true));
  };
  useEffect(() => { load(); }, []);

  const [viewModule, setViewModule] = useState<Module | null>(null);
  const viewNotices = viewModule == null || notices == null ? [] : notices.filter((n) => n.module === viewModule);
  return <>
    <PageHeader kicker="Student / announcements" title="Announcements" detail="Pick a module below to see the notices published for it. Click a title to read the whole notice." />
    {failed ? <ErrorState retry={load} />
      : notices == null || user == null || branches == null ? <div className="grid gap-4">{[1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />)}</div>
      : branchModules.length === 0 ? <EmptyState title="No modules yet" detail="Your branch has no modules to show." icon={BookOpen} />
      : <>
        <label className="grid w-full max-w-sm gap-1.5 text-sm font-medium">Module
          <select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={viewModule ?? ''} onChange={(e) => setViewModule(e.target.value ? e.target.value as Module : null)} data-testid="select-student-notice-module">
            <option value="">— Select a module —</option>
            {branchModules.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
          </select>
        </label>
        {viewModule == null ? <p className="mt-6 text-sm text-muted-foreground">Choose a module to see its notices.</p>
          : viewNotices.length === 0 ? <p className="mt-6 text-sm text-muted-foreground">No announcements from this module yet.</p>
          : <NoticesByModule notices={viewNotices} modules={catalog.filter((m) => m.key === viewModule)} emptyDetail="No announcements from this module yet." />}
      </>}
  </>;
}

type StudentProfile = { fullName: string; fathersName: string; course: string; address: string | null; contactNumber: string; email: string; photo: string | null };

// Read-only by design. The six fields come straight from the student's record, so
// whatever staff save on the Add student / student record screens shows up here.
function StudentProfilePage({ user }: { user: CurrentUser }) {
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [failed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    fetch('/api/student/profile')
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (ok) setProfile(data as StudentProfile); else setFailed(true); })
      .catch(() => setFailed(true));
  };
  useEffect(() => { load(); }, []);

  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  if (failed) return <><PageHeader kicker="Student / my profile" title="My profile" detail="We could not open your details." /><ErrorState retry={load} /></>;
  if (!profile) return <LoadingScreen label="Opening your profile" />;

  const uploadPhoto = (file: File | undefined) => {
    if (!file) return;
    setPhotoError(''); setPhotoBusy(true);
    readSquarePhoto(file)
      .then((photo) => fetch('/api/student/photo', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photo }) }))
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!ok) throw new Error('upload failed'); setProfile((v) => (v ? { ...v, photo: (data as { photo: string | null }).photo } : v)); })
      .catch(() => setPhotoError('We could not upload that image. Try a PNG or JPEG under 1.5 MB.'))
      .finally(() => { setPhotoBusy(false); if (fileRef.current) fileRef.current.value = ''; });
  };

  const rows: Array<[string, string]> = [
    ['Name', profile.fullName],
    ["Father's name", profile.fathersName],
    ['Course', profile.course],
    ['Address', profile.address || '—'],
    ['Contact no.', profile.contactNumber],
    ['Email', profile.email],
  ];

  return <>
    <PageHeader kicker="Student / my profile" title="My profile" detail="The details your institute holds for you. Your photo is the one detail you can change yourself — tap the camera on it. For anything else, ask your institute." action={<div className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2"><Avatar photo={profile.photo} name={profile.fullName} size={32} testId="header-profile-photo" /><span className="text-xs font-semibold">{user.studentId ?? 'Student'}</span></div>} />
    <section className="rounded-xl border border-border bg-card p-5">
      <p className="text-xs font-semibold text-primary">Your record</p>
      <h2 className="mt-1 font-display text-2xl font-bold">Basic details</h2>
      <div className="mt-5 flex items-center gap-4 border-b border-border/70 pb-5">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={photoBusy}
          className="group relative shrink-0 cursor-pointer rounded-full disabled:cursor-wait"
          title={profile.photo ? 'Change your photo' : 'Add your photo'}
          data-testid="button-change-my-photo"
        >
          <Avatar photo={profile.photo} name={profile.fullName} size={88} testId="profile-photo" placeholderTestId="profile-photo-placeholder" />
          <span className="absolute -bottom-0.5 -right-0.5 grid h-8 w-8 place-items-center rounded-full border-2 border-card bg-primary text-primary-foreground shadow-sm transition group-hover:scale-105" data-testid="span-photo-camera">
            <Camera size={15} />
          </span>
        </button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => uploadPhoto(e.target.files?.[0])} data-testid="input-my-photo" />
        <div className="min-w-0">
          <p className="truncate font-display text-xl font-bold">{profile.fullName}</p>
          <p className="font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">{user.studentId ?? 'Student'}</p>
          <p className="mt-1 text-xs text-muted-foreground">{photoBusy ? 'Uploading your photo…' : profile.photo ? 'Tap the camera to change your photo.' : 'Tap the camera to add your photo.'}</p>
          {photoError && <p className="mt-1 text-xs text-destructive" data-testid="status-my-photo-error">{photoError}</p>}
        </div>
      </div>
      <dl className="mt-2 grid gap-0 sm:grid-cols-2">{rows.map(([label, value]) => <div key={label} className="border-b border-border/70 py-4 pr-4" data-testid={`profile-${label.toLowerCase().replaceAll(' ', '-').replaceAll('.', '')}`}>
        <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
        <dd className="mt-1 break-words text-sm font-semibold">{value}</dd>
      </div>)}</dl>
    </section>
  </>;
}

// Student project page — per module: left column has Project Plan (open) + Project Guidelines (open),
function StudentProjectPage() {
  const { data: user } = useCurrentUser();
  const { docs, failed } = useCourseDocuments('student');
  const catalog = useCatalogModules();
  const [submissions, setSubmissions] = useState<Record<string, Record<number, { projectName: string; projectLink: string; submittedAt: string; marks: number | null }>>>({});

  // Filter modules to only those in the student's branch
  const myModules = user?.branchId
    ? catalog.filter((m) => m.branchId === user.branchId)
    : [];

  const find = (module: Module, kind: DocumentKind) => docs?.find((d) => d.module === module && d.kind === kind);

  // Fetch student's project submissions on mount
  useEffect(() => {
    if (!user?.studentId) return;
    fetch('/api/student/project-submissions')
      .then((res) => res.json())
      .then((data) => {
        const subs: Record<string, Record<number, { projectName: string; projectLink: string; submittedAt: string; marks: number | null }>> = {};
        for (const row of data) {
          if (!subs[row.module]) subs[row.module] = {};
          subs[row.module][row.cycle] = {
            projectName: row.projectName,
            projectLink: row.projectLink,
            submittedAt: row.submittedAt,
            marks: row.marks ?? null,
          };
        }
        setSubmissions(subs);
      })
      .catch(() => undefined);
  }, [user?.studentId]);

  const [openDialog, setOpenDialog] = useState<{ module: Module; cycle: number } | null>(null);
  const [dialogName, setDialogName] = useState('');
  const [dialogLink, setDialogLink] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [dialogSaving, setDialogSaving] = useState(false);
  const [viewUploadedModule, setViewUploadedModule] = useState<Module | null>(null);

  const openUploadDialog = (module: Module, cycle: number) => {
    setOpenDialog({ module, cycle });
    setDialogName('');
    setDialogLink('');
    setDialogError('');
  };

  const closeUploadDialog = () => {
    setOpenDialog(null);
    setDialogName('');
    setDialogLink('');
    setDialogError('');
  };

  const toggleUploaded = (module: Module) => {
    setViewUploadedModule(viewUploadedModule === module ? null : module);
  };

  const deleteProject = (module: Module, cycle: number) => {
    const sub = submissions[module]?.[cycle];
    // A graded project is frozen on the server (409), so do not even offer the dialog.
    if (!sub || sub.marks != null) return;
    setDeleteConfirm({ module, cycle, name: sub.projectName });
    setDeletePwd('');
    setDeleteError('');
  };

  const handleSaveSubmission = async () => {
    if (!openDialog) return;
    const { module, cycle } = openDialog;
    const name = dialogName.trim();
    const link = dialogLink.trim();

    if (!name) { setDialogError('Give your project a name.'); return; }
    if (name.length > 100) { setDialogError('Name must be 100 characters or less.'); return; }
    if (!link) { setDialogError('Enter the link to your project.'); return; }
    if (link.length > 500) { setDialogError('Link must be 500 characters or less.'); return; }
    if (!/^https?:\/\//i.test(link)) { setDialogError('Link must start with http:// or https://'); return; }

    setDialogSaving(true);
    setDialogError('');
    try {
      const res = await fetch('/api/student/project-submission', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ module, cycle, projectName: name, projectLink: link }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save');
      setSubmissions((prev) => {
        const next = { ...prev };
        if (!next[module]) next[module] = {};
        next[module][cycle] = { projectName: data.projectName, projectLink: data.projectLink, submittedAt: data.submittedAt, marks: data.marks };
        return next;
      });
      closeUploadDialog();
    } catch (e: unknown) {
      setDialogError(e instanceof Error ? e.message : 'Failed to save project');
    } finally {
      setDialogSaving(false);
    }
  };

  const { report: scheduleReport } = useStudentReport('/api/student/monthly');
  const getProjectOptions = (module: Module) => {
    const schedule = projectSchedule(module, scheduleReport?.joinedOn ?? null, scheduleReport?.leftOn);
    return projectPlanForModule(module).map((entry) => {
      const slot = schedule.find(({ cycle }) => cycle === entry.cycle);
      return { ...entry, start: slot?.start, due: slot?.due };
    });
  };
  const getProjectLabel = ({ project, name, start, due }: ReturnType<typeof getProjectOptions>[number]) => {
    const window = start && due ? ` · ${projectWindow({ start, due })}` : '';
    return `Project ${project}${window}${name ? ` (${name})` : ''}`;
  };
  const currentCycle = (module: Module) => {
    const today = todayIso();
    const options = getProjectOptions(module);
    return (options.find(({ start, due }) => start && due && start <= today && today <= due)
      ?? options.find(({ start, due }) => start && due && today < start)
      ?? options[options.length - 1]).cycle;
  };
  const projectOptions = openDialog ? getProjectOptions(openDialog.module) : [];
  const [deleteConfirm, setDeleteConfirm] = useState<{ module: Module; cycle: number; name: string } | null>(null);
  const [deletePwd, setDeletePwd] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const confirmDeleteProject = () => {
    if (!deleteConfirm) return;
    setDeleteBusy(true); setDeleteError('');
    void fetch('/api/student/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: deletePwd }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('The password is incorrect.');
        // module + cycle ride in the query string too: a DELETE body can be dropped by the
        // proxy in front of the API, which left the server with nothing to delete.
        const qs = new URLSearchParams({ module: deleteConfirm.module, cycle: String(deleteConfirm.cycle) });
        return fetch(`/api/student/project-submission?${qs.toString()}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ module: deleteConfirm.module, cycle: deleteConfirm.cycle }),
        });
      })
      .then(async (res) => {
        if (!res.ok) {
          // Show the server's reason (e.g. "already marked") instead of a bare failure.
          const data = await res.json().catch(() => null) as { error?: string } | null;
          throw new Error(data?.error || 'Failed to delete project');
        }
        setSubmissions((prev) => {
          const next = { ...prev };
          if (next[deleteConfirm!.module]) {
            delete next[deleteConfirm!.module][deleteConfirm!.cycle];
            if (Object.keys(next[deleteConfirm!.module]).length === 0) delete next[deleteConfirm!.module];
          }
          return next;
        });
        setDeleteConfirm(null);
        setDeletePwd('');
      })
      .catch((err) => setDeleteError(err instanceof Error ? err.message : 'Could not delete project.'))
      .finally(() => setDeleteBusy(false));
  };

  return (
    <>
      <PageHeader kicker="Student / project" title="My Projects" detail="View project plans, guidelines, and upload your project links." />
      {failed ? (
        <ErrorState />
      ) : myModules.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">
          You are not enrolled in any modules yet.
        </div>
      ) : (
        <div className="space-y-6">
          {myModules.map((meta) => {
            const moduleSubs = submissions[meta.key] || {};
            const submittedCycles = Object.keys(moduleSubs).map(Number).sort((a, b) => a - b);
            return (
              <section key={meta.key} className="rounded-xl border border-border bg-card p-5" data-testid={`project-module-${meta.key}`}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Archive size={18} className="text-primary" />
                    <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Module {meta.number}</p>
                    <h2 className="mt-0 font-display text-xl font-bold">{meta.name}</h2>
                  </div>
                  <Button size="sm" onClick={() => toggleUploaded(meta.key)} data-testid={`button-view-uploaded-${meta.key}`}>
Uploaded Projects
                  </Button>
                </div>

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  {/* LEFT COLUMN: Project Plan + Guidelines stacked */}
                  <div className="space-y-4">
                    <div className="rounded-lg border border-border bg-background p-4" data-testid={`project-plan-${meta.key}`}>
                      <DocLink scope="student" kind="project_plan" doc={find(meta.key, 'project_plan')} className="w-full" />
                    </div>
                    <div className="rounded-lg border border-border bg-background p-4" data-testid={`project-guidelines-${meta.key}`}>
                      <DocLink scope="student" kind="project_guidelines" doc={find(meta.key, 'project_guidelines')} className="w-full" />
                    </div>
                  </div>

                  {/* RIGHT COLUMN: Upload Project box */}
                  <div className="rounded-lg border border-border bg-muted/40 p-4 flex flex-col gap-4">
                    <div className="flex items-center gap-2">
                      <LinkIcon size={18} className="text-primary" />
                      <span className="font-medium text-sm">Upload Project</span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Select which project, give it a name, and paste its link — a website, a game, a Drive or GitHub file, any platform works.
                    </p>
                    <Button variant="default" size="default" onClick={() => openUploadDialog(meta.key, currentCycle(meta.key))} className="w-full" disabled={dialogSaving}>
                      {dialogSaving ? 'Opening…' : 'Upload Project'}
                    </Button>
                  </div>
            </div>
            </section>
          )
        })
      }
      </div>
      )}

      {/* Upload Project Dialog */}
      <Dialog open={openDialog !== null} onOpenChange={(open) => !open && closeUploadDialog()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Upload Project</DialogTitle>
            <DialogDescription>
              Select which of your {projectOptions.length} projects this is, give it a name, and paste the link.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="space-y-1.5">
              <label htmlFor="project-cycle" className="text-sm font-medium">Project</label>
              <Select value={openDialog ? String(openDialog.cycle) : ''} onValueChange={(v) => openDialog && setOpenDialog({ ...openDialog, cycle: Number(v) })}>
                <SelectTrigger id="project-cycle">
                  <SelectValue placeholder="Select project" />
                </SelectTrigger>
                <SelectContent className={openDialog?.module === 'dm' ? 'max-w-[calc(100vw-2rem)]' : undefined}>
                  {projectOptions.map((option) => (
                    <SelectItem key={option.cycle} value={String(option.cycle)}>
                      {getProjectLabel(option)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="project-name" className="text-sm font-medium">Project Name</label>
              <Input
                id="project-name"
                value={dialogName}
                onChange={(e) => setDialogName(e.target.value)}
                placeholder="Enter project name"
                maxLength={100}
                disabled={dialogSaving}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="project-link" className="text-sm font-medium">Project Link</label>
              <Input
                id="project-link"
                type="text"
                value={dialogLink}
                onChange={(e) => setDialogLink(e.target.value)}
                placeholder="https://..."
                maxLength={500}
                disabled={dialogSaving}
              />
              {dialogError && <p className="text-sm text-destructive" role="alert">{dialogError}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeUploadDialog} disabled={dialogSaving}>
              Cancel
            </Button>
            <Button onClick={handleSaveSubmission} disabled={dialogSaving}>
              {dialogSaving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete project confirmation modal */}
      <Dialog open={deleteConfirm !== null} onOpenChange={(open) => !open && setDeleteConfirm(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete Project</DialogTitle>
            <DialogDescription>
              Enter your student password to confirm deletion of “{deleteConfirm?.name}”.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <PasswordField label="Student password" value={deletePwd} onChange={(e) => setDeletePwd(e.target.value)} autoFocus required data-testid="input-student-delete-password" toggleTestId="button-toggle-student-delete-pwd" />
            {deleteError && <p className="text-xs text-destructive" role="alert">{deleteError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteConfirm(null)} disabled={deleteBusy}>
              Cancel
            </Button>
            <Button onClick={confirmDeleteProject} disabled={deleteBusy || !deletePwd}>
              {deleteBusy ? 'Verifying…' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* View Uploaded Projects Dialog */}
      <Dialog open={viewUploadedModule !== null} onOpenChange={(open) => !open && setViewUploadedModule(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Uploaded Projects — {viewUploadedModule ? moduleNames[viewUploadedModule] : ''}</DialogTitle>
            <DialogDescription>
              Your submitted project links for {viewUploadedModule ? moduleNames[viewUploadedModule] : ''}.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            {(() => {
              const moduleSubs = viewUploadedModule ? submissions[viewUploadedModule] || {} : {};
              const submittedCycles = Object.keys(moduleSubs).map(Number).sort((a, b) => a - b);
              if (submittedCycles.length === 0) {
                return <p className="text-sm text-muted-foreground text-center py-8">No projects uploaded yet.</p>;
              }
              return (
                <div className="grid gap-3">
                  {submittedCycles.map((c) => {
                    const option = viewUploadedModule && getProjectOptions(viewUploadedModule).find(({ cycle }) => cycle === c);
                    const projectLabel = option ? getProjectLabel(option) : `Project ${c} (previous plan)`;
                    const sub = moduleSubs[c];
                    const isGraded = sub.marks != null;
                    const linkUrl = sub.projectLink || '';
                    const isVideo = /(youtu\.be\/|youtube\.com\/|vimeo\.com\/|\.mp4|\.mov|\.avi|\.webm)/i.test(linkUrl);
                    return (
                      <article key={c} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-lg border border-border bg-background p-4">
                        <div className="min-w-0 flex-[1_1_15rem] space-y-1">
                          <h3 className="break-words text-sm font-semibold">{projectLabel}</h3>
                          <p className="break-words text-sm">{sub.projectName}</p>
                          <p className="text-xs text-muted-foreground">Student ID {user?.studentId ?? '-'}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {isGraded && <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">Graded</span>}
                          {isVideo && <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">Video</span>}
                          <Button asChild variant="outline" size="sm">
                            <a href={sub.projectLink} target="_blank" rel="noopener noreferrer">
                              Open Link <ExternalLink size={12} />
                            </a>
                          </Button>
                          {!isGraded && (
                            <Button variant="outline" size="sm" onClick={() => deleteProject(viewUploadedModule!, c)} aria-label={`Delete ${sub.projectName}`} data-testid={`delete-view-project-${viewUploadedModule}-${c}`}>
                              <Trash2 size={12} />
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              );
            })()}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setViewUploadedModule(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function StudentModulesPage() {
  const { data: user } = useCurrentUser();
  const branches = useBranches();
  const { docs, failed } = useCourseDocuments('student');
  const catalog = useCatalogModules();
  const branchId = user?.branchId ?? branches?.find((branch) => branch.name === 'Zedking')?.id;
  const myModules = branchId == null ? [] : catalog.filter((module) => module.branchId === branchId);
  const find = (module: Module) => docs?.find((d) => d.module === module && d.kind === 'syllabus');
  return <>
    <PageHeader kicker="Student / module information" title="Module information" detail="What your branch's modules cover. Open a syllabus to read it in full." />
    {failed ? <ErrorState />
      : docs == null || user == null || branches == null || branchId == null ? <div className="grid gap-4">{[1, 2, 3].map((i) => <div key={i} className="h-40 animate-pulse rounded-xl bg-muted" />)}</div>
      : myModules.length === 0 ? <EmptyState title="No modules yet" detail="Your branch has no modules to show." icon={BookOpen} />
      : <div className="grid gap-4">{myModules.map((meta) => (
          <section key={meta.key} className="rounded-xl border border-border bg-card p-5" data-testid={`module-info-${meta.key}`}>
            <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Module {meta.number}</p>
            <h2 className="mt-1 font-display text-2xl font-bold">{meta.name}</h2>
            <p className="mt-2 text-sm text-muted-foreground">{meta.tagline}</p>
            <div className="mt-4"><DocLink scope="student" kind="syllabus" doc={find(meta.key)} /></div>
          </section>
        ))}</div>}
  </>;
}

// Where staff replace the course PDFs. Upload overwrites whatever that slot held, so
// "delete the old one and put the new one up" is a single action; Remove is there for
// taking a file down without a replacement ready.
function DocumentSlot({ scope, module, kind, doc, onChanged, onError, onNotice }: {
  scope: 'admin' | 'teacher' | 'branch';
  module: Module;
  kind: DocumentKind;
  doc?: CourseDocument;
  onChanged: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const meta = documentLabels[kind];
  const [busy, setBusy] = useState(false);
  const inputId = `upload-${module}-${kind}`;

  const upload = (file: File) => {
    if (!/\.pdf$/i.test(file.name)) { onError('Only PDF files can be uploaded.'); return; }
    if (file.size > MAX_DOCUMENT_BYTES) { onError(`That PDF is ${fileSize(file.size)}. The limit is 8 MB.`); return; }
    setBusy(true); onError(''); onNotice('');
    const reader = new FileReader();
    reader.onerror = () => { setBusy(false); onError('That file could not be read. Try again.'); };
    reader.onload = () => {
      const body = scope === 'admin' || scope === 'branch'
        ? { module, kind, fileName: file.name, content: reader.result }
        : { kind, fileName: file.name, content: reader.result };
      fetch(`/api/${scope}/documents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
        .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
        .then(({ ok, data }) => {
          if (!ok) throw new Error((data as { error?: string })?.error || 'upload failed');
          onNotice(doc ? `${meta.label} replaced — students see the new file now.` : `${meta.label} uploaded — students can read it now.`);
          onChanged();
        })
        .catch((err: Error) => onError(err.message === 'upload failed' ? 'We could not upload that file. Try again.' : err.message))
        .finally(() => setBusy(false));
    };
    reader.readAsDataURL(file);
  };

  const remove = () => {
    if (!doc) return;
    if (!window.confirm(`Remove the ${meta.label.toLowerCase()} for ${moduleNames[module]}? Students will stop seeing it straight away.`)) return;
    onError(''); onNotice('');
    const url = scope === 'teacher' ? `/api/teacher/documents/${kind}` : `/api/${scope}/documents/${module}/${kind}`;
    fetch(url, { method: 'DELETE' })
      .then((res) => { if (!res.ok) throw new Error('delete failed'); onNotice(`${meta.label} removed.`); onChanged(); })
      .catch(() => onError('We could not remove that file. Try again.'));
  };

  return <div className="rounded-lg border border-border bg-background p-4" data-testid={`doc-slot-${module}-${kind}`}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-md ${doc ? 'bg-accent/20 text-primary' : 'bg-muted text-muted-foreground'}`}><FileText size={17} /></span>
        <div className="min-w-0">
          <p className="text-sm font-semibold">{meta.label}</p>
          {doc
            ? <p className="mt-0.5 break-all text-xs text-muted-foreground">{doc.fileName} · {fileSize(doc.sizeBytes)} · updated {noticeDate(doc.updatedAt)}{doc.uploadedByName ? ` by ${doc.uploadedByName}` : ''}</p>
            : <p className="mt-0.5 text-xs text-muted-foreground">Nothing uploaded — students see "not uploaded yet".</p>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {doc && <a href={documentHref(scope, doc)} target="_blank" rel="noreferrer" className="rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold transition hover:bg-muted" data-testid={`button-view-${module}-${kind}`}>View</a>}
        <label htmlFor={inputId} className={`cursor-pointer rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${busy ? 'pointer-events-none opacity-60' : ''} bg-primary text-primary-foreground hover:opacity-90`} data-testid={`button-upload-${module}-${kind}`}>
          {busy ? 'Uploading…' : doc ? 'Replace' : 'Upload'}
        </label>
        <input
          id={inputId}
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          disabled={busy}
          onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) upload(file); }}
          data-testid={`input-upload-${module}-${kind}`} />
        {doc && <button type="button" onClick={remove} className="rounded-md p-2 text-muted-foreground transition hover:bg-muted hover:text-destructive" aria-label={`Remove ${meta.label}`} data-testid={`button-remove-${module}-${kind}`}><Trash2 size={15} /></button>}
      </div>
    </div>
  </div>;
}

// Admin manages all three modules; a module desk only ever sees its own; a branch
// office sees the files of its own modules.
function CourseDocumentsPage({ user, scope }: { user: CurrentUser; scope: 'admin' | 'teacher' | 'branch' }) {
  const { docs, failed, refresh } = useCourseDocuments(scope);
  const catalog = useCatalogModules();
  const isAdmin = scope === 'admin';
  const isBranch = scope === 'branch';
  const branches = useBranches();
  const branchList = branches ?? [];
  const [branch, setBranch] = useState<string>('');
  const currentBranch = isBranch ? (branchList.find((b) => b.name === user.displayName) ?? null) : null;
  const selectedBranch = currentBranch ?? (branchList.find((b) => String(b.id) === branch) ?? null);
  const branchModules = catalog.filter((m) => {
    const source = currentBranch ?? selectedBranch;
    return source ? source.modules.some((mod) => mod.id === m.key) : false;
  });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const visible = scope === 'branch'
    ? branchModules.map((m, i) => ({ ...m, number: i + 1 }))
    : scope === 'admin' ? branchModules
    : catalog.filter((m) => m.key === (user.module ?? 'ai'));
  const find = (module: Module, kind: DocumentKind) => docs?.find((d) => d.module === module && d.kind === kind);

  return <>
    <PageHeader
      kicker={scope === 'admin' ? 'Admin / course files' : scope === 'branch' ? `Branch / ${user.displayName}` : `Teacher / ${user.module ? moduleNames[user.module] : 'module desk'}`}
      title="Course files"
      detail={scope === 'admin'
        ? 'The syllabus and project PDFs students read. Uploading a file replaces the one already there, so the old version disappears from the student portal at the same moment.'
        : 'The syllabus and project PDFs your students read. Uploading a file replaces the one already there — the old version comes down straight away.'} />

    {isAdmin && branchList.length > 0 && <label className="mb-4 grid w-72 gap-1.5 text-sm font-medium">Branch<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={branch} onChange={(e) => setBranch(e.target.value)} data-testid="select-documents-branch"><option value="">— Select branch —</option>{branchList.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}</select></label>}

    {error && <p className="mb-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-documents-error">{error}</p>}
    {notice && <p className="mb-4 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-documents-success">{notice}</p>}

    {failed ? <ErrorState retry={refresh} />
      : docs == null ? <div className="grid gap-4">{[1, 2, 3].map((i) => <div key={i} className="h-60 animate-pulse rounded-xl bg-muted" />)}</div>
      : isAdmin && !selectedBranch ? <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">Choose a branch above to see its course files.</p>
      : visible.length === 0 ? <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">No modules available for this branch yet.</p>
      : <div className="grid gap-4">{visible.map((meta) => (
          <section key={meta.key} className="rounded-xl border border-border bg-card p-5" data-testid={`documents-${meta.key}`}>
            <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Module {meta.number}</p>
            <h2 className="mt-1 font-display text-2xl font-bold">{meta.name}</h2>
            <div className="mt-4 grid gap-2.5">{documentKinds.map((kind) => (
              <DocumentSlot key={kind} scope={scope} module={meta.key} kind={kind} doc={find(meta.key, kind)} onChanged={refresh} onError={setError} onNotice={setNotice} />
            ))}</div>
          </section>
        ))}</div>}

    <p className="mt-6 flex items-center gap-2 text-xs text-muted-foreground"><Upload size={14} /> PDF only, up to 8 MB per file.</p>
  </>;
}

function StudentPage({ user }: { user: CurrentUser }) {
  const { report, failed } = useStudentReport('/api/student/monthly');
  return <>
    <PageHeader kicker="Student / personal record" title={`Hello, ${user.displayName.split(' ')[0]}.`} detail="Your attendance month by month and project marks for each module." action={<div className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2"><span className="grid h-8 w-8 place-items-center rounded-full bg-accent font-bold text-primary">{initials(user.displayName)}</span><span className="text-xs font-semibold">{user.studentId ?? 'Student'}</span></div>} />
    {failed ? <ErrorState />
      : !report ? <div className="grid gap-4"><div className="h-40 animate-pulse rounded-xl bg-muted" /><div className="h-64 animate-pulse rounded-xl bg-muted" /></div>
      : <>
        <div className="mb-6 grid gap-4 sm:grid-cols-2">
          <StatCard label="Total teaching days" value={report.overall.total} detail={report.courseStart && report.courseEnd ? `${report.courseStart} to ${report.courseEnd} · Sundays off` : 'across your six months'} icon={BookOpen} />
          <StatCard label="Present / absent" value={`${report.overall.present} / ${report.overall.absent}`} detail={`${report.overall.percentage}% overall, updated as each month is uploaded`} icon={CalendarCheck2} accent />
        </div>
        <MonthlyProgress report={report} />
</>}
  </>;
}

// Module picker used inside the "Class tests" dialog that the icon next to the month
// picker opens. Fetches the student's own tests, asks for a module, then renders that
// module's tests as expandable date tiles.
function StudentClassTestsPicker({ url = '/api/student/class-tests' }: { url?: string }) {
  const [tests, setTests] = useState<{ module: string; tests: { id: number; date: string; title: string; marks: number | null; feedback: string | null }[] }[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedModule, setSelectedModule] = useState<string>('');
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetch(url)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!alive) return;
        const groups = ok && Array.isArray(data) ? data : null;
        setTests(groups);
        // With a single module (a module owner's copy of the record) there is nothing to
        // choose, so open straight onto it.
        if (groups && groups.length === 1) setSelectedModule(groups[0].module);
      })
      .catch(() => { if (alive) setTests(null); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [url]);
  const groups = tests ?? [];
  const selected = groups.find((g) => g.module === selectedModule);
  const moduleTests = selected?.tests ?? [];
  const marked = moduleTests.filter((t) => t.marks != null).length;
  return <div className="space-y-4">
    {loading ? <div className="space-y-3">{[1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-lg bg-muted" />)}</div>
      : groups.length === 0 ? <p className="text-sm text-muted-foreground">No tests have been held on these modules yet.</p>
      : <>
        <label className="grid gap-1.5 text-sm font-medium">Module
          <select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={selectedModule} onChange={(e) => setSelectedModule(e.target.value)} data-testid="select-student-class-tests-module">
            <option value="">— Select a module —</option>
            {groups.map((g) => <option key={g.module} value={g.module}>{moduleNames[g.module as Module] ?? g.module}</option>)}
          </select>
        </label>
        {selectedModule === '' ? <p className="text-sm text-muted-foreground">Choose a module to see its tests.</p>
          : moduleTests.length === 0 ? <p className="text-sm text-muted-foreground">No tests have been held on this module yet.</p>
          : <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border p-3" data-testid="tile-student-class-tests-held"><p className="text-xs font-medium text-muted-foreground">Tests held</p><p className="mt-1 font-display text-2xl font-bold">{moduleTests.length}</p></div>
              <div className="rounded-lg border border-border p-3" data-testid="tile-student-class-tests-marked"><p className="text-xs font-medium text-muted-foreground">Marked</p><p className="mt-1 font-display text-2xl font-bold">{marked}</p><p className="text-xs text-muted-foreground">{moduleTests.length ? `${Math.round((marked / moduleTests.length) * 100)}% scored` : 'no tests yet'}</p></div>
            </div>
            <div className="max-h-[60vh] space-y-2 overflow-y-auto">
              {[...moduleTests].sort((a, b) => (a.date < b.date ? 1 : -1)).map((test) => <StudentClassTestTile key={test.id} test={test} />)}
            </div>
          </>}
      </>}
  </div>;
}

// Shared expandable date tile for a single student's class-test mark. Used both on the
// student dashboard and on the dedicated Class tests page, so the two views look the
// same. Only one tile is open at a time.
function StudentClassTestTile({ test, defaultExpanded = false }: { test: { id: number; date: string; title: string; marks: number | null; feedback: string | null }; defaultExpanded?: boolean }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  return <div className="overflow-hidden rounded-lg border border-border" data-testid={`student-class-test-tile-${test.id}`}>
    <button type="button" onClick={() => setExpanded((v) => !v)} className="flex w-full items-center justify-between gap-3 bg-card px-4 py-3 text-left hover:bg-muted/60">
      <div className="min-w-0">
        <p className="font-mono-ui text-sm font-semibold">{test.date}</p>
        <p className="truncate text-sm text-muted-foreground">{test.title}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">{test.marks == null ? 'Not marked' : 'Marked'}</span>
        <ChevronDown size={14} className={`text-muted-foreground transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </div>
    </button>
    {expanded && <div className="border-t border-border bg-card/60 px-4 py-3">
      <table className="w-full border-collapse text-left text-sm" data-testid={`table-student-class-test-marks-${test.id}`}>
        <thead>
          <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
            <th className="py-1.5 pr-3 font-semibold">Date</th>
            <th className="py-1.5 pr-3 font-semibold">Test</th>
            <th className="py-1.5 pr-3 font-semibold">Marks</th>
            <th className="py-1.5 pr-3 font-semibold">Feedback</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b border-border/40">
            <td className="py-1.5 pr-3 font-mono-ui text-xs text-muted-foreground">{test.date}</td>
            <td className="py-1.5 pr-3 font-semibold">{test.title}</td>
            <td className="py-1.5 pr-3">{test.marks == null ? <span className="text-xs text-muted-foreground">Not marked</span> : <span className="font-semibold">{test.marks}</span>}</td>
            <td className="py-1.5 pr-3 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{test.feedback ?? '—'}</td>
          </tr>
        </tbody>
      </table>
    </div>}
  </div>;
}

// Class tests page for students. Mirrors the teacher's class-test View layout — a list of
// date tiles, each expandable to show the marks uploaded for that test. The only
// difference is scope: a student sees only their own marks, never anyone else's.
// Pick a module first, then that module's tests render below it.
function StudentClassTestsPage() {
  const [tests, setTests] = useState<{ module: string; tests: { id: number; date: string; title: string; marks: number | null; feedback: string | null }[] }[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selectedModule, setSelectedModule] = useState<string>('');
  useEffect(() => {
    let alive = true;
    setLoading(true); setFailed(false);
    fetch('/api/student/class-tests')
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!alive) return; setTests(ok ? data : null); if (!ok) setFailed(true); })
      .catch(() => { if (alive) setFailed(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);
  const groups = tests ?? [];
  const moduleOptions = groups.map((g) => g.module);
  const selected = groups.find((g) => g.module === selectedModule);
  const moduleTests = selected?.tests ?? [];
  const marked = moduleTests.filter((t) => t.marks != null).length;
  return <>
    <PageHeader kicker="Student / class tests" title="Class tests" detail="Pick a module below to see the tests held on it and the marks uploaded for each one." />
    {failed ? <ErrorState retry={() => window.location.reload()} />
      : loading ? <div className="space-y-3">{[1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-lg bg-muted" />)}</div>
      : groups.length === 0 ? <EmptyState title="No class tests yet" detail="No tests have been held on your modules. Check back once your teacher has run one." icon={FileText} />
      : <>
        <label className="grid w-full max-w-sm gap-1.5 text-sm font-medium">Module
          <select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={selectedModule} onChange={(e) => setSelectedModule(e.target.value)} data-testid="select-student-class-tests-module">
            <option value="">— Select a module —</option>
            {moduleOptions.map((m) => <option key={m} value={m}>{moduleNames[m as Module] ?? m}</option>)}
          </select>
        </label>
        {selectedModule === '' ? <p className="mt-6 text-sm text-muted-foreground">Choose a module to see its tests.</p>
          : moduleTests.length === 0 ? <p className="mt-6 text-sm text-muted-foreground">No tests have been held on this module yet.</p>
          : <>
            <div className="mt-6 mb-6 grid gap-4 sm:grid-cols-2">
              <StatCard label="Tests held" value={moduleTests.length} detail={moduleNames[selectedModule as Module] ?? selectedModule} icon={FileText} />
              <StatCard label="Marked" value={marked} detail={moduleTests.length ? `${Math.round((marked / moduleTests.length) * 100)}% of tests scored` : 'no tests yet'} icon={ClipboardCheck} accent />
            </div>
            <div className="max-h-[70vh] space-y-2 overflow-y-auto">
              {[...moduleTests].sort((a, b) => (a.date < b.date ? 1 : -1)).map((test) => <StudentClassTestTile key={test.id} test={test} />)}
            </div>
          </>}
      </>}
  </>;
}

type NewStudentInput = { fullName: string; fathersName: string; course: string; admissionDate: string; dateOfJoining: string; contactNumber: string; email: string; password: string; address: string | null; guardianContact: string | null };

type StudentProfileForm = { fullName: string; fathersName: string; course: string; admissionDate: string; dateOfJoining: string; contactNumber: string; guardianContact: string; email: string; address: string };

function StudentDateField({ label, testId, value, onChange }: { label: string; testId: string; value: string; onChange: (iso: string) => void }) {
  return <label className="grid gap-1.5 text-sm font-medium">{label}
    <input type="date" className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={value} onChange={(e) => onChange(e.target.value)} required data-testid={testId} />
  </label>;
}

const enrolmentCourses = ['AI Digital Pro - 6 Months', 'AI Digital Pro - 3 Months'];

function StudentEnrolForm({ kicker, total, creating, photoBase, onCreate }: { kicker: string; total: number; creating: boolean; photoBase: string; onCreate: (data: NewStudentInput) => Promise<Student> }) {
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const emptyForm = { fullName: '', fathersName: '', course: enrolmentCourses[0], admissionDate: '', dateOfJoining: '', contactNumber: '', guardianContact: '', address: '', email: '', password: '', confirmPassword: '' };
  const [form, setForm] = useState(emptyForm);
  // The photo is held here and attached straight after the record exists, because the
  // student only gets an id once the create has gone through.
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoRef = useRef<HTMLInputElement>(null);
  const updateForm = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((v) => ({ ...v, [key]: event.target.value }));

  const pickPhoto = (file: File | undefined) => {
    if (!file) return;
    setPhotoError(''); setPhotoBusy(true);
    readSquarePhoto(file)
      .then(setPhoto)
      .catch(() => setPhotoError('We could not read that image. Try a PNG or JPEG.'))
      .finally(() => { setPhotoBusy(false); if (photoRef.current) photoRef.current.value = ''; });
  };

  const clearPhoto = () => { setPhoto(null); setPhotoError(''); if (photoRef.current) photoRef.current.value = ''; };

  const handleEnroll = (event: FormEvent) => {
    event.preventDefault();
    setNotice('');
    setError('');
    if (!form.course.trim() || !form.address.trim() || !form.guardianContact.trim()) { setError('Complete all required fields.'); return; }
    if (form.password.trim() !== form.confirmPassword.trim()) { setError('The passwords do not match.'); return; }
    if (!form.dateOfJoining) { setError('Choose the joining date — day, month and year.'); return; }
    const joining = new Date(`${form.dateOfJoining}T00:00:00Z`);
    if (Number.isNaN(joining.getTime()) || joining.toISOString().slice(0, 10) !== form.dateOfJoining) {
      setError('That joining date does not exist. Check the day against the month.');
      return;
    }
    const emailError = validateStudentEmail(form.email);
    if (emailError) { setError(emailError); return; }
    const email = form.email.trim().toLowerCase();
    const password = form.password.trim();
    if (!password) { setError('Enter a password for this student.'); return; }
    onCreate({ fullName: form.fullName.trim(), fathersName: form.fathersName.trim(), course: form.course, admissionDate: form.admissionDate, dateOfJoining: form.dateOfJoining, contactNumber: form.contactNumber.trim(), email, password, address: form.address.trim() || null, guardianContact: form.guardianContact.trim() || null })
      .then((student) => {
        if (!photo) return student;
        // A failed photo must not read as a failed enrolment — the record is already saved.
        return fetch(`${photoBase}/${encodeURIComponent(student.id)}/photo`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photo }) })
          .then((res) => { if (!res.ok) setPhotoError('The student was enrolled, but the photo did not upload. Add it from their record.'); return student; })
          .catch(() => { setPhotoError('The student was enrolled, but the photo did not upload. Add it from their record.'); return student; });
      })
      .then((student) => { setNotice(`${student.fullName} has been enrolled as ${student.id}. They sign in with ${email} and the password ${password}`); setForm(emptyForm); setPhoto(null); })
      .catch(() => setError('We could not create that student record. Check the form and try again.'));
  };

  return <><PageHeader kicker={kicker} title="Students" detail="Enroll new learners and open any record to manage their access." action={<div className="flex items-center gap-2 rounded-lg border border-accent/35 bg-accent/15 px-3 py-2 text-xs font-semibold text-primary"><Users size={15} /> {total} enrolled</div>} />
    <section className="rounded-xl border border-border bg-card p-5"><p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">New enrolment</p><h2 className="mt-1 font-display text-2xl font-bold">Add a student</h2><p className="mt-2 text-sm text-muted-foreground">The student signs in with the email and password you set here.</p>
      <div className="mt-5 flex flex-wrap items-center gap-4 rounded-lg border border-border bg-muted/30 p-4">
        {photo
          ? <img src={photo} alt="Selected student" className="h-[72px] w-[72px] shrink-0 rounded-full object-cover" data-testid="preview-new-student-photo" />
          : <span className="grid h-[72px] w-[72px] shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><UserRound size={28} /></span>}
        <div>
          <p className="text-sm font-semibold">Student photo <span className="font-normal text-muted-foreground">(optional)</span></p>
          <p className="mt-1 text-xs text-muted-foreground">Cropped to a square and shrunk before upload, so any phone photo is fine.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <input ref={photoRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => pickPhoto(e.target.files?.[0])} data-testid="input-new-student-photo" />
            <Button type="button" size="sm" variant="outline" onClick={() => photoRef.current?.click()} disabled={photoBusy} data-testid="button-choose-new-student-photo">{photoBusy ? 'Reading…' : <><Plus size={14} /> {photo ? 'Replace photo' : 'Add photo'}</>}</Button>
            {photo && <Button type="button" size="sm" variant="outline" onClick={clearPhoto} data-testid="button-clear-new-student-photo">Remove</Button>}
          </div>
        </div>
      </div>
      {photoError && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-new-student-photo-error">{photoError}</p>}
      <form onSubmit={handleEnroll} className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <div><Field label="Full name" value={form.fullName} onChange={updateForm('fullName')} minLength={2} placeholder="Enter full name" required data-testid="input-student-full-name" /></div>
        <div><Field label="Father's name" value={form.fathersName} onChange={updateForm('fathersName')} minLength={2} placeholder="Enter father's name" required data-testid="input-student-fathers-name" /></div>
        <label className="grid gap-1.5 text-sm font-medium">Course
          <select className="h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm" value={form.course} onChange={updateForm('course')} required data-testid="input-student-course">
            {enrolmentCourses.map((course) => <option key={course} value={course}>{course}</option>)}
          </select>
        </label>
        <StudentDateField label="Admission date" testId="input-student-admission-date" value={form.admissionDate} onChange={(iso) => setForm((v) => ({ ...v, admissionDate: iso }))} />
        <StudentDateField label="Joining date" testId="input-student-doj" value={form.dateOfJoining} onChange={(iso) => setForm((v) => ({ ...v, dateOfJoining: iso }))} />
        <Field label="Contact number" value={form.contactNumber} onChange={updateForm('contactNumber')} minLength={6} maxLength={12} placeholder="Enter contact number" required data-testid="input-student-contact" />
        <Field label="Parent / guardian contact" value={form.guardianContact} onChange={updateForm('guardianContact')} minLength={6} maxLength={12} placeholder="Enter parent or guardian contact" required data-testid="input-student-guardian-contact" />
        <Field label="Email address" type="email" value={form.email} onChange={updateForm('email')} placeholder="Enter email address" required data-testid="input-student-email" />
        <div className="sm:col-span-2 xl:col-span-3"><label className="grid gap-1.5 text-sm font-medium">Address<Textarea rows={2} placeholder="Enter full address" value={form.address} onChange={(ev) => setForm((v) => ({ ...v, address: ev.target.value }))} minLength={5} required data-testid="input-student-address" /></label></div>
        <PasswordField label="Password" value={form.password} onChange={updateForm('password')} minLength={6} placeholder="Enter password" required data-testid="input-student-password" toggleTestId="button-toggle-enrol-pwd" />
        <PasswordField label="Confirm password" value={form.confirmPassword} onChange={updateForm('confirmPassword')} minLength={6} placeholder="Confirm password" required data-testid="input-student-confirm-password" toggleTestId="button-toggle-enrol-confirm-pwd" />
        <div className="flex items-end gap-2"><Button type="button" variant="outline" size="sm" onClick={() => { const next = randomPassword(); setForm((v) => ({ ...v, password: next, confirmPassword: next })); }} className="h-9" data-testid="button-generate-password"><KeyRound size={14} /> Generate</Button></div>
        <div className="flex items-end sm:col-span-2 xl:col-span-3"><Button type="submit" disabled={creating} data-testid="button-save-student">{creating ? 'Enrolling…' : <><Plus size={15} /> Enroll student</>}</Button></div>
      </form>
      {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-enroll-error">{error}</p>}
      {notice && <p className="mt-3 rounded-md bg-accent/15 px-3 py-2 text-sm font-medium text-primary" data-testid="status-enroll-success">{notice}</p>}
    </section></>;
}

function TeacherAddStudentPage({ user }: { user: CurrentUser }) {
  const students = useListTeacherStudents();
  const [creating, setCreating] = useState(false);
  // Module owners post to /teacher/students; the payload mirrors the admin route exactly.
  const onCreate = (data: NewStudentInput) => {
    setCreating(true);
    return fetch('/api/teacher/students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then((res) => res.json().then((body) => ({ ok: res.ok, body })))
      .then(({ ok, body }) => {
        if (!ok) throw new Error('create failed');
        queryClient.invalidateQueries({ queryKey: getListTeacherStudentsQueryKey() });
        return body as Student;
      })
      .finally(() => setCreating(false));
  };
  return <StudentEnrolForm kicker={`Teacher / ${user.module ? moduleNames[user.module] : 'module desk'}`} total={students.data?.length ?? 0} creating={creating} photoBase="/api/teacher/students" onCreate={onCreate} />;
}

function AdminEnrolledPage() {
  const [search, setSearch] = useState('');
  const [branch, setBranch] = useState<string>('');
  const [, setLocation] = useLocation();
  const students = useListStudents(undefined, { query: { queryKey: getListStudentsQueryKey(undefined) } });
  const [remarkFor, setRemarkFor] = useState<Student | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const statusFor = useStudentStatus('/api/admin/students/status', refreshToken);
  const refresh = () => { setRefreshToken((v) => v + 1); queryClient.invalidateQueries({ queryKey: getListStudentsQueryKey() }); void students.refetch(); };
  const branches = useBranches();
  const branchList = branches ?? [];
  const zedking = branchList.find((b) => b.name === 'Zedking');
  // Same table as the module desk, so the two portals read identically.
  const query = search.trim().toLowerCase();
  const branchOf = (student: Student) => student.branchId ?? zedking?.id ?? null;
  const rows = (students.data ?? []).filter((student) =>
    (branch === '' || String(branchOf(student)) === branch)
    && studentMatches(student, query),
  );
  return <>
    <PageHeader kicker="Admin / student room" title="Student list" detail="Open a student to see their full record, photo and sign-in details." />
    {branchList.length > 0 && <label className="mb-3 grid w-72 gap-1.5 text-sm font-medium">Branch<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={branch} onChange={(e) => setBranch(e.target.value)} data-testid="select-students-branch"><option value="">— All branches —</option>{branchList.map((b) => <option key={b.id} value={String(b.id)}>{b.name}</option>)}</select></label>}
    <StudentSearchBar value={search} onChange={setSearch} count={rows.length} testId="input-search-students" />
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="mb-5 font-display text-2xl font-bold">All students</h2>
      {students.isError ? <ErrorState retry={() => students.refetch()} />
        : students.isLoading ? <div className="space-y-3">{[1, 2, 3, 4].map((i) => <div key={i} className="h-14 animate-pulse rounded-md bg-muted" />)}</div>
        : rows.length === 0 ? <EmptyState title="No matching students" detail="Try a name, student ID, contact number or email." icon={UserRound} />
        : <StudentTable students={rows} testIdPrefix="row-student" statusFor={statusFor} onRowClick={(student) => setLocation(`/admin/students/${student.id}`)} action={(student) => (
            <RecordActions student={student} base="/api/admin/students" onRemark={() => setRemarkFor(student)} onDeleted={refresh} />
          )} />}
    </section>
    {remarkFor && <RemarkPanel student={remarkFor} base="/api/admin/students" onClose={() => setRemarkFor(null)} onSaved={refresh} />}
  </>;
}

function BranchAddStudentPage() {
  const [students, setStudents] = useState<Student[] | null>(null);
  const [creating, setCreating] = useState(false);
  const load = () => {
    fetch('/api/branch/students')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (Array.isArray(data)) setStudents(data as Student[]); })
      .catch(() => undefined);
  };
  useEffect(() => { load(); }, []);
  // Branch offices post to /branch/students; the branch is taken from the session, so
  // the create always lands under this branch.
  const onCreate = (data: NewStudentInput) => {
    setCreating(true);
    return fetch('/api/branch/students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then((res) => res.json().then((body) => ({ ok: res.ok, body })))
      .then(({ ok, body }) => { if (!ok) throw new Error('create failed'); load(); return body as Student; })
      .finally(() => setCreating(false));
  };
  return <StudentEnrolForm kicker="Branch / student room" total={students?.length ?? 0} creating={creating} photoBase="/api/branch/students" onCreate={onCreate} />;
}

function BranchStudentListPage() {
  const [search, setSearch] = useState('');
  const [, setLocation] = useLocation();
  const [students, setStudents] = useState<Student[] | null>(null);
  const [remarkFor, setRemarkFor] = useState<Student | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    fetch('/api/branch/students')
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (ok) setStudents(data as Student[]); else setFailed(true); })
      .catch(() => setFailed(true));
  };
  useEffect(() => { load(); }, []);
  const statusFor = useStudentStatus('/api/branch/students/status', refreshToken);
  const refresh = () => { setRefreshToken((v) => v + 1); load(); };
  const query = search.trim().toLowerCase();
  const rows = (students ?? []).filter((s) => studentMatches(s, query));
  return <>
    <PageHeader kicker="Branch / student room" title="Student list" detail="The students enrolled in this branch. Open a student to see their full record, photo and sign-in details." />
    <StudentSearchBar value={search} onChange={setSearch} count={rows.length} testId="input-branch-student-search" />
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="mb-5 font-display text-2xl font-bold">All students</h2>
      {failed ? <ErrorState retry={load} />
        : students == null ? <div className="space-y-3">{[1, 2, 3, 4].map((i) => <div key={i} className="h-14 animate-pulse rounded-md bg-muted" />)}</div>
        : rows.length === 0 ? <EmptyState title="No matching students" detail="Try a name, student ID, contact number or email." icon={UserRound} />
        : <StudentTable students={rows} testIdPrefix="row-branch-student" statusFor={statusFor} onRowClick={(student) => setLocation(`/branch/students/${student.id}`)} action={(student) => (
            <RecordActions student={student} base="/api/branch/students" onRemark={() => setRemarkFor(student)} onDeleted={refresh} />
          )} />}
    </section>
    {remarkFor && <RemarkPanel student={remarkFor} base="/api/branch/students" onClose={() => setRemarkFor(null)} onSaved={refresh} />}
  </>;
}

// Resize in the browser so a phone photo lands as a small square instead of 4 MB.
function readSquarePhoto(file: File, size = 320): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read failed'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('decode failed'));
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const context = canvas.getContext('2d');
        if (!context) { reject(new Error('no canvas')); return; }
        const edge = Math.min(image.width, image.height);
        context.drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

const emptyProfileForm: StudentProfileForm = { fullName: '', fathersName: '', course: '', admissionDate: '', dateOfJoining: '', contactNumber: '', guardianContact: '', email: '', address: '' };

function StudentDetailPage({ scope }: { scope: 'admin' | 'teacher' | 'branch' }) {
  const params = useParams<{ id: string }>();
  const base = `/api/${scope}/students/${encodeURIComponent(params.id)}`;
  const [student, setStudent] = useState<Student | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [password, setPassword] = useState<string | null | undefined>(undefined);
  const [showPassword, setShowPassword] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [passwordForm, setPasswordForm] = useState({ password: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [remark, setRemark] = useState('');
  const [remarkSaving, setRemarkSaving] = useState(false);
  const [remarkNotice, setRemarkNotice] = useState('');
  const [remarkError, setRemarkError] = useState('');
  const [reportToken, setReportToken] = useState(0);
  const [editing, setEditing] = useState(false);
  const [profileForm, setProfileForm] = useState<StudentProfileForm>(emptyProfileForm);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileNotice, setProfileNotice] = useState('');
  const [profileError, setProfileError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const { data: viewer } = useCurrentUser();
  // A module owner sees their own module's attendance and marks; the admin sees all three.
  const moduleFilter = scope === 'teacher' ? (viewer?.module ?? null) : null;

  const load = () => {
    fetch(`${base}/detail`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (ok) { const next = data as Student; setStudent(next); setRemark(next.remark ?? ''); } else setLoadError(true); })
      .catch(() => setLoadError(true));
  };
  useEffect(load, [base]);

  const saveRemark = () => {
    setRemarkSaving(true); setRemarkError(''); setRemarkNotice('');
    fetch(`${base}/remark`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remark }) })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!ok) throw new Error('save failed'); setStudent(data as Student); setRemarkNotice('Remark saved.'); })
      .catch(() => setRemarkError('We could not save that remark. Try again.'))
      .finally(() => setRemarkSaving(false));
  };

  const revealPassword = () => {
    if (password !== undefined) { setShowPassword((v) => !v); return; }
    fetch(`${base}/credential`)
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (ok) { setPassword((data as { password: string | null }).password); setShowPassword(true); } })
      .catch(() => undefined);
  };

  const uploadPhoto = (file: File | undefined) => {
    if (!file) return;
    setPhotoError(''); setPhotoBusy(true);
    readSquarePhoto(file)
      .then((photo) => fetch(`${base}/photo`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photo }) }))
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!ok) throw new Error('upload failed'); setStudent(data as Student); })
      .catch(() => setPhotoError('We could not upload that image. Try a PNG or JPEG.'))
      .finally(() => { setPhotoBusy(false); if (fileRef.current) fileRef.current.value = ''; });
  };

  const removePhoto = () => {
    setPhotoError(''); setPhotoBusy(true);
    fetch(`${base}/photo`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photo: null }) })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => { if (!ok) throw new Error('remove failed'); setStudent(data as Student); })
      .catch(() => setPhotoError('We could not remove that photo. Try again.'))
      .finally(() => setPhotoBusy(false));
  };

  const handlePassword = (event: FormEvent) => {
    event.preventDefault();
    setNotice(''); setError('');
    if (passwordForm.password !== passwordForm.confirmPassword) { setError('The passwords do not match.'); return; }
    setSaving(true);
    fetch(`${base}/password`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: passwordForm.password }) })
      .then((res) => { if (!res.ok) throw new Error('save failed'); setNotice('Password updated.'); setPasswordForm({ password: '', confirmPassword: '' }); setPassword(passwordForm.password); })
      .catch(() => setError('We could not update that password. Try again.'))
      .finally(() => setSaving(false));
  };

  const openEdit = () => {
    setProfileError(''); setProfileNotice('');
    setProfileForm({
      fullName: student?.fullName ?? '',
      fathersName: student?.fathersName ?? '',
      course: student?.course ?? '',
      admissionDate: joinedOn(student?.admissionDate ?? student?.dateOfJoining ?? ''),
      dateOfJoining: joinedOn(student?.dateOfJoining ?? ''),
      contactNumber: student?.contactNumber ?? '',
      guardianContact: student?.guardianContact ?? '',
      email: student?.email ?? '',
      address: student?.address ?? '',
    });
    setEditing(true);
  };

  const cancelEdit = () => { setEditing(false); setProfileError(''); setProfileNotice(''); setProfileForm(emptyProfileForm); };

  const saveProfile = (event: FormEvent) => {
    event.preventDefault();
    setProfileError(''); setProfileNotice('');
    if (!profileForm.course.trim() || !profileForm.address.trim() || !profileForm.guardianContact.trim()) { setProfileError('Complete all required fields.'); return; }
    if (!profileForm.dateOfJoining) { setProfileError('Choose the joining date.'); return; }
    const joining = new Date(`${profileForm.dateOfJoining}T00:00:00Z`);
    if (Number.isNaN(joining.getTime()) || joining.toISOString().slice(0, 10) !== profileForm.dateOfJoining) { setProfileError('That joining date does not exist. Check the day against the month.'); return; }
    const emailError = validateStudentEmail(profileForm.email);
    if (emailError) { setProfileError(emailError); return; }
    setProfileSaving(true);
    fetch(base, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fullName: profileForm.fullName.trim(), fathersName: profileForm.fathersName.trim(), course: profileForm.course, admissionDate: profileForm.admissionDate, dateOfJoining: profileForm.dateOfJoining, contactNumber: profileForm.contactNumber.trim(), email: profileForm.email.trim().toLowerCase(), address: profileForm.address.trim() || null, guardianContact: profileForm.guardianContact.trim() || null }) })
      .then((res) => res.json().then((body) => ({ ok: res.ok, status: res.status, body })))
      .then(({ ok, status, body }) => {
        if (!ok) { if (status === 409) throw new Error('An account with this email already exists.'); throw new Error('save failed'); }
        setStudent(body as Student);
        setEditing(false);
        setProfileForm(emptyProfileForm);
        setProfileNotice('Profile updated.');
        setReportToken((v) => v + 1);
      })
      .catch((err) => setProfileError(err instanceof Error && err.message === 'An account with this email already exists.' ? err.message : 'We could not save those details. Try again.'))
      .finally(() => setProfileSaving(false));
  };

  const backHref = scope === 'admin' ? '/admin/students/enrolled' : scope === 'branch' ? '/branch/students' : '/teacher/students';
  const recordKicker = scope === 'admin' ? 'Admin' : scope === 'branch' ? 'Branch' : 'Teacher';
  if (loadError) return <><PageHeader kicker={`${recordKicker} / student record`} title="Student record" detail="We could not open this record." /><ErrorState retry={load} /></>;
  if (!student) return <LoadingScreen label="Opening student record" />;

  const rows: Array<[string, string]> = [
    ['Student ID', student.id],
    ['Full name', student.fullName],
    ["Father's name", student.fathersName],
    ['Course', student.course],
    ['Admission date', joinedOn(student.admissionDate ?? student.dateOfJoining)],
    ['Joining date', joinedOn(student.dateOfJoining)],
    ['Contact number', student.contactNumber],
    ['Parent / guardian contact', student.guardianContact || '—'],
    ['Email', student.email],
    ['Address', student.address || '—'],
    ['Registered on', joinedOn(student.registrationDate)],
  ];

  return <>
    <Link href={backHref} className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground hover:text-foreground" data-testid="link-back-students"><ChevronLeft size={16} /> Back to student list</Link>
    <PageHeader kicker={`${recordKicker} / student record`} title={student.fullName} detail="The full record, the photo, and the sign-in details for this learner." action={<div className="flex items-center gap-3">{!editing && <Button type="button" size="sm" variant="outline" onClick={openEdit} data-testid="button-edit-student-profile"><Pencil size={14} /> Edit profile</Button>}<StudentAvatar student={student} size={48} /></div>} />
    <div className="grid gap-6 xl:grid-cols-[1.35fr_1fr]">
      <div className="grid gap-6">
      <section className="rounded-xl border border-border bg-card p-5">
        <p className="text-xs font-semibold text-primary">Student record</p>
        <div className="mt-1 flex items-start justify-between gap-3">
          <h2 className="font-display text-2xl font-bold">Complete information</h2>
        </div>
        {editing ? <form onSubmit={saveProfile} className="mt-6 grid gap-3 sm:grid-cols-2" data-testid="form-edit-student-profile">
          <Field label="Full name" value={profileForm.fullName} onChange={(e) => setProfileForm((v) => ({ ...v, fullName: e.target.value }))} minLength={2} required data-testid="input-edit-full-name" />
          <Field label="Father&apos;s name" value={profileForm.fathersName} onChange={(e) => setProfileForm((v) => ({ ...v, fathersName: e.target.value }))} minLength={2} required data-testid="input-edit-fathers-name" />
          <Field label="Course" value={profileForm.course} onChange={(e) => setProfileForm((v) => ({ ...v, course: e.target.value }))} minLength={2} placeholder="Enter course name" required data-testid="input-edit-course" />
          <StudentDateField label="Admission date" testId="input-edit-admission-date" value={profileForm.admissionDate} onChange={(iso) => setProfileForm((v) => ({ ...v, admissionDate: iso }))} />
          <StudentDateField label="Joining date" testId="input-student-doj" value={profileForm.dateOfJoining} onChange={(iso) => setProfileForm((v) => ({ ...v, dateOfJoining: iso }))} />
          <Field label="Contact number" value={profileForm.contactNumber} onChange={(e) => setProfileForm((v) => ({ ...v, contactNumber: e.target.value }))} minLength={6} maxLength={12} required data-testid="input-edit-contact" />
          <Field label="Parent / guardian contact" value={profileForm.guardianContact} onChange={(e) => setProfileForm((v) => ({ ...v, guardianContact: e.target.value }))} minLength={6} maxLength={12} placeholder="Enter parent or guardian contact" required data-testid="input-edit-guardian-contact" />
          <div className="sm:col-span-2"><Field label="Email address" type="email" value={profileForm.email} onChange={(e) => setProfileForm((v) => ({ ...v, email: e.target.value }))} required data-testid="input-edit-email" /></div>
          <div className="sm:col-span-2"><label className="grid gap-1.5 text-sm font-medium">Address<Textarea rows={2} placeholder="Enter full address" value={profileForm.address} onChange={(ev) => setProfileForm((v) => ({ ...v, address: ev.target.value }))} minLength={5} required data-testid="input-edit-address" /></label></div>
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={profileSaving} data-testid="button-save-student-profile">{profileSaving ? 'Saving…' : 'Save changes'}</Button>
            <Button type="button" size="sm" variant="outline" onClick={cancelEdit} disabled={profileSaving} data-testid="button-cancel-student-profile">Cancel</Button>
          </div>
        </form> : <dl className="mt-6 grid gap-0 sm:grid-cols-2">{rows.map(([label, value]) => <div key={label} className="border-b border-border/70 py-4 pr-4" data-testid={`detail-${label.toLowerCase().replaceAll(' ', '-')}`}>
          <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
          <dd className="mt-1 break-words text-sm font-semibold">{value}</dd>
        </div>)}</dl>}
        {profileError && <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-profile-error">{profileError}</p>}
        {profileNotice && <p className="mt-4 rounded-md bg-accent/15 px-3 py-2 text-sm font-medium text-primary" data-testid="status-profile-success">{profileNotice}</p>}
      </section>

      {/* The report is the only panel here now. Marks are entered from Mark Assessment in
          the sidebar, one project across the whole roster. */}
      <section className="rounded-xl border border-border bg-card p-5">
        <p className="text-xs font-semibold text-primary">Attendance</p>
        <h2 className="mt-1 font-display text-2xl font-bold">Mark Attendance</h2>
        <StudentProgressSection key={reportToken} base={base} moduleFilter={moduleFilter} />
      </section>
      </div>

      {/* self-start so the card is only as tall as its content. It used to stretch to the
          left column and leave a blank box under the remark. */}
      <div className="grid gap-6 self-start">
        <section className="rounded-xl border border-border bg-card p-5">
          <p className="text-xs font-semibold text-primary">Account</p>
          <h2 className="mt-1 font-display text-2xl font-bold">Photo &amp; password</h2>
          <div className="mt-5 flex items-center gap-4">
            <StudentAvatar student={student} size={72} />
            <div className="flex flex-wrap gap-2">
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => uploadPhoto(e.target.files?.[0])} data-testid="input-student-photo" />
              <Button type="button" size="sm" onClick={() => fileRef.current?.click()} disabled={photoBusy} data-testid="button-upload-photo">{photoBusy ? 'Uploading…' : <><Plus size={14} /> {student.photo ? 'Replace photo' : 'Upload photo'}</>}</Button>
              {student.photo && <Button type="button" size="sm" variant="outline" onClick={removePhoto} disabled={photoBusy} data-testid="button-remove-photo">Remove</Button>}
            </div>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Cropped to a square and shrunk before upload, so any phone photo is fine.</p>
          {photoError && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-photo-error">{photoError}</p>}

          <div className="mt-6 border-t border-border pt-5">
          <p className="text-xs font-semibold text-primary">Sign-in details</p>
          <h3 className="mt-1 font-display text-xl font-bold">Password</h3>
          <p className="mt-2 text-sm text-muted-foreground">The password this student signs in with.</p>
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
            <span className="min-w-0 flex-1 truncate font-mono-ui text-sm" data-testid="text-student-password">
              {password === undefined ? '••••••••' : password === null ? <span className="text-muted-foreground">Not stored — set a new one below</span> : showPassword ? password : '••••••••'}
            </span>
            <button type="button" onClick={revealPassword} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label={showPassword ? 'Hide password' : 'Show password'} data-testid="button-reveal-student-password">{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button>
          </div>
          <form onSubmit={handlePassword} className="mt-5 grid gap-3">
            <PasswordField label="New password" value={passwordForm.password} onChange={(e) => setPasswordForm((v) => ({ ...v, password: e.target.value }))} minLength={6} required data-testid="input-new-student-password" toggleTestId="button-toggle-new-student-pwd" />
            <PasswordField label="Confirm new password" value={passwordForm.confirmPassword} onChange={(e) => setPasswordForm((v) => ({ ...v, confirmPassword: e.target.value }))} minLength={6} required data-testid="input-confirm-new-student-password" toggleTestId="button-toggle-confirm-student-pwd" />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" type="button" onClick={() => { const next = randomPassword(); setPasswordForm({ password: next, confirmPassword: next }); }} data-testid="button-generate-password"><KeyRound size={14} /> Generate</Button>
              <Button type="submit" size="sm" className="ml-auto" disabled={saving} data-testid="button-update-student-password">{saving ? 'Updating…' : 'Update password'}</Button>
            </div>
          </form>
          {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-password-error">{error}</p>}
          {notice && <p className="mt-3 rounded-md bg-accent/15 px-3 py-2 text-sm font-medium text-primary" data-testid="status-password-success">{notice}</p>}
          </div>

          <div className="mt-6 border-t border-border pt-5">
            <p className="text-xs font-semibold text-primary">Notes</p>
            <h3 className="mt-1 font-display text-xl font-bold">Remark</h3>
            <p className="mt-2 text-sm text-muted-foreground">Only the admin and module owners can see this. Clear the box to remove it.</p>
            <Textarea className="mt-4" rows={4} placeholder="Type anything you want kept against this student" value={remark} onChange={(ev) => setRemark(ev.target.value)} data-testid="input-remark" />
            <div className="mt-3 flex justify-end">
              <Button type="button" size="sm" onClick={saveRemark} disabled={remarkSaving} data-testid="button-save-remark">{remarkSaving ? 'Saving…' : 'Save remark'}</Button>
            </div>
            {remarkError && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-remark-error">{remarkError}</p>}
            {remarkNotice && <p className="mt-3 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-remark-success">{remarkNotice}</p>}
          </div>
          <LeftCourseSection student={student} base={base} onSaved={(next) => { setStudent(next); setReportToken((t) => t + 1); }} />
        </section>
      </div>
    </div>
  </>;
}

// The API saves the status and optional note together in left_reason.
const LEFT_REASONS = ['Course Complete', 'Job Placement', 'Internship', 'Other'] as const;
const statusSeparator = ' — ';
// Keep the combined reason within the API's 300-character limit even if the status changes.
const statusNoteLimit = 300 - Math.max(...LEFT_REASONS.map((label) => label.length)) - statusSeparator.length;

function courseStatusBadge(reason: string | null | undefined) {
  const stored = reason?.trim() ?? '';
  const splitAt = stored.indexOf(statusSeparator);
  const status = (splitAt < 0 ? stored : stored.slice(0, splitAt)).trim().toLowerCase();
  const note = splitAt < 0 ? '' : stored.slice(splitAt + statusSeparator.length).trim();
  switch (status) {
    case 'course complete':
    case 'completed course':
    case 'passout':
      return { label: 'Course Complete', tone: 'bg-emerald-500/15 text-emerald-700', note };
    case 'job placement':
    case 'job placement done':
      return { label: 'Job Placement', tone: 'bg-sky-500/15 text-sky-700', note };
    case 'internship':
      return { label: 'Internship', tone: 'bg-violet-500/15 text-violet-700', note };
    case 'other':
      return { label: 'Other', tone: 'bg-muted text-muted-foreground', note };
    default:
      return { label: 'Left', tone: 'bg-amber-500/15 text-amber-700', note };
  }
}

function StudentNameCell({ student }: { student: Student }) {
  const status = student.leftOn ? courseStatusBadge(student.leftReason) : null;
  return <td className="whitespace-nowrap py-6 pr-4">
    <span className="font-semibold group-hover:text-primary">{student.fullName}</span>
    {status && <span
      className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${status.tone}`}
      title={`Last day ${student.leftOn}`}
      data-testid={`badge-left-${student.id}`}
    >{status.label}</span>}
    {status?.note && <p className="mt-1 max-w-xs whitespace-normal break-words text-xs text-muted-foreground" data-testid={`left-note-${student.id}`}>{status.note}</p>}
  </td>;
}

function LeftCourseSection({ student, base, onSaved }: { student: Student; base: string; onSaved: (next: Student) => void }) {
  const leftOn = student.leftOn ?? null;
  const status = courseStatusBadge(student.leftReason);
  const [reason, setReason] = useState<(typeof LEFT_REASONS)[number] | ''>('');
  const [note, setNote] = useState('');
  const [lastDay, setLastDay] = useState(todayIso);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = (body: { leftOn: string | null; reason?: string }) => {
    setBusy(true); setError('');
    fetch(`${base}/left`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) { setError((data as { error?: string })?.error ?? 'Could not save. Try again.'); return; }
        onSaved(data as Student); setConfirming(false); setReason(''); setNote('');
      })
      .catch(() => setError('Could not save. Try again.'))
      .finally(() => setBusy(false));
  };
  const fullReason = note.trim() ? `${reason}${statusSeparator}${note.trim()}` : reason;
  const joined = String(student.dateOfJoining ?? '').slice(0, 10);

  return <div className="mt-6 border-t border-border pt-5" data-testid="section-left-course">
    <p className="text-xs font-semibold text-primary">Student record</p>
    <h3 className="mt-1 font-display text-xl font-bold">Course status</h3>
    {leftOn ? <>
      <p className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" data-testid="status-left-course">
        <span className={`mr-2 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${status.tone}`}>{status.label}</span>
        <strong>Last day {leftOn}</strong>
        {status.note && <span className="mt-1 block break-words">{status.note}</span>}
        <span className="mt-1 block text-xs text-muted-foreground">Attendance and projects are kept up to this day. After it the student no longer appears in the attendance register, Mark Assessment or the desk counts.</span>
      </p>
      <div className="mt-3 flex justify-end">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => send({ leftOn: null })} data-testid="button-undo-left">{busy ? 'Saving…' : 'Undo — back on the course'}</Button>
      </div>
    </> : <>
      <p className="mt-2 text-sm text-muted-foreground">Choose a status and the last day on the course. Attendance and projects stay saved through that day. After it, the student leaves the attendance register and project lists.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-sm font-medium">Status
          <Select value={reason === '' ? undefined : reason} onValueChange={(value) => setReason(value as (typeof LEFT_REASONS)[number])}>
            <SelectTrigger className="h-9 bg-card" data-testid="select-left-reason"><SelectValue placeholder="Select status" /></SelectTrigger>
            <SelectContent side="bottom" avoidCollisions={false}>
              {LEFT_REASONS.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
        <label className="grid gap-1.5 text-sm font-medium">Last day on the course
          <Input type="date" className="h-9" value={lastDay} min={joined || undefined} onChange={(e) => setLastDay(e.target.value)} data-testid="input-left-date" />
        </label>
      </div>
      <Input className="mt-3" placeholder="Note (optional)" maxLength={statusNoteLimit} value={note} onChange={(e) => setNote(e.target.value)} data-testid="input-left-note" />
      {!confirming
        ? <div className="mt-3 flex justify-end">
          <Button type="button" size="sm" variant="destructive" disabled={reason === '' || !lastDay} onClick={() => setConfirming(true)} data-testid="button-mark-left">Save status</Button>
        </div>
        : <div className="mt-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm" data-testid="confirm-left">
          <p>Set <strong>{student.fullName}</strong> to <strong>{fullReason}</strong> with last day <strong>{lastDay}</strong>? Data up to that day stays; after it they leave the attendance register and project lists. You can undo this later.</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
            <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => send({ leftOn: lastDay, reason: fullReason })} data-testid="button-confirm-left">{busy ? 'Saving…' : 'Yes, save'}</Button>
          </div>
        </div>}
    </>}
    {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-left-error">{error}</p>}
  </div>;
}

function PanelShell({ title, subtitle, onClose, testId, children }: { title: string; subtitle: string; onClose: () => void; testId: string; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-primary/40 p-4 backdrop-blur-sm sm:p-8" role="dialog" aria-modal="true" data-testid={testId}>
    <button type="button" className="fixed inset-0 -z-10 cursor-default" onClick={onClose} aria-label="Close panel" tabIndex={-1} />
    <div className="w-full max-w-lg rounded-2xl border border-border bg-card p-5 shadow-2xl sm:p-6">
      <div className="mb-5 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate font-display text-xl font-bold leading-tight">{title}</h2>
          <p className="font-mono-ui text-[10px] uppercase tracking-wider text-muted-foreground">{subtitle}</p>
        </div>
        <button type="button" onClick={onClose} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close" data-testid="button-close-panel"><X size={18} /></button>
      </div>
      {children}
    </div>
  </div>;
}

// Shared gate in front of a sensitive branch/module change (edit or delete). It verifies
// the admin's own password on the client through a throwaway Supabase client — so the
// live session is never replaced or signed out — and hands the entered password back to
// the caller, which also sends it to the API so the server can re-check it before acting.
// The password lives only in local state for the lifetime of the dialog.
//
// Attempts are counted in module scope, not component state, so closing and reopening the
// dialog cannot reset the tally: five wrong tries in a row close the dialog and lock any
// further attempt for 60 seconds.
const ADMIN_PASSWORD_MAX_ATTEMPTS = 5;
const ADMIN_PASSWORD_LOCK_MS = 60_000;
let adminPasswordFailures = 0;
let adminPasswordLockUntil = 0;

function ConfirmAdminPassword({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  destructive,
  busy,
  externalError,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  externalError?: string;
  onCancel: () => void;
  onConfirm: (password: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    setPassword('');
    setError('');
    setChecking(false);
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open]);

  if (!open) return null;

  const remaining = Math.max(0, Math.ceil((adminPasswordLockUntil - now) / 1000));
  const locked = remaining > 0;
  const shown = Boolean(busy) || checking;

  const submit = async () => {
    if (locked || shown) return;
    if (!password) {
      setError('Enter your admin password.');
      return;
    }
    setChecking(true);
    setError('');
    const ok = await verifyAdminPassword(password);
    if (ok) {
      adminPasswordFailures = 0;
      adminPasswordLockUntil = 0;
      setChecking(false);
      onConfirm(password);
      return;
    }
    adminPasswordFailures += 1;
    setChecking(false);
    if (adminPasswordFailures >= ADMIN_PASSWORD_MAX_ATTEMPTS) {
      adminPasswordFailures = 0;
      adminPasswordLockUntil = Date.now() + ADMIN_PASSWORD_LOCK_MS;
      onCancel();
      return;
    }
    setError('Incorrect password.');
  };

  return (
    <PanelShell title={title} subtitle="Admin confirmation" onClose={onCancel} testId="panel-confirm-admin-password">
      <div className="text-sm text-muted-foreground" data-testid="text-confirm-admin-password-message">{message}</div>
      {locked ? (
        <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive" data-testid="status-admin-password-locked">
          Too many incorrect attempts. Try again in {remaining}s.
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="mt-4 grid gap-3"
        >
          <PasswordField
            label="Admin password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoFocus
            required
            autoComplete="current-password"
            data-testid="input-confirm-admin-password"
            toggleTestId="button-toggle-confirm-admin-password"
          />
          {(error || externalError) && (
            <p className="text-xs text-destructive" data-testid="status-confirm-admin-password-error">{error || externalError}</p>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={shown} data-testid="button-cancel-confirm-admin-password">
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              variant={destructive ? 'destructive' : 'default'}
              disabled={shown || !password}
              data-testid="button-submit-confirm-admin-password"
            >
              {shown ? 'Verifying…' : confirmLabel}
            </Button>
          </div>
        </form>
      )}
    </PanelShell>
  );
}

// The warning that comes first on a delete: it lists what will be removed (with real
// counts from the delete-impact endpoint) and refuses to continue until the admin types
// the exact branch/module name. Only then does it hand off to the password gate.
type DeleteImpact = {
  type: 'branch' | 'module';
  name: string;
  modules?: number;
  students?: number;
  teachers?: number;
  attendance: number;
  assessments: number;
  documents?: number;
};

function DeleteImpactDialog({
  open,
  kind,
  id,
  name,
  onCancel,
  onContinue,
}: {
  open: boolean;
  kind: 'branch' | 'module';
  id: number | string;
  name: string;
  onCancel: () => void;
  onContinue: () => void;
}) {
  const [impact, setImpact] = useState<DeleteImpact | null>(null);
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (!open) return;
    setTyped('');
    setImpact(null);
    const url =
      kind === 'branch'
        ? `/api/admin/branches/${id}/delete-impact`
        : `/api/admin/modules/${encodeURIComponent(String(id))}/delete-impact`;
    let alive = true;
    fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (alive && data) setImpact(data as DeleteImpact);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, kind, id]);

  if (!open) return null;

  const matches = typed.trim() === name;
  const lines: string[] = [];
  if (impact) {
    if (kind === 'branch') {
      lines.push(`${impact.modules ?? 0} module${(impact.modules ?? 0) === 1 ? '' : 's'}`);
      lines.push(`${impact.students ?? 0} student record${(impact.students ?? 0) === 1 ? '' : 's'} kept, unassigned from this branch`);
    } else if (impact.teachers) {
      lines.push(`${impact.teachers} teacher login${impact.teachers === 1 ? '' : 's'}`);
    }
    lines.push(`${impact.attendance} attendance row${impact.attendance === 1 ? '' : 's'}`);
    lines.push(`${impact.assessments} assessment row${impact.assessments === 1 ? '' : 's'}`);
    if (kind === 'module' && impact.documents) {
      lines.push(`${impact.documents} course file${impact.documents === 1 ? '' : 's'}`);
    }
  }

  return (
    <PanelShell
      title={`Delete ${kind === 'branch' ? 'branch' : 'module'} “${name}”?`}
      subtitle="This cannot be undone"
      onClose={onCancel}
      testId="panel-delete-impact"
    >
      <div className="grid gap-3 text-sm text-muted-foreground">
        <p>Deleting <span className="font-semibold text-foreground">{name}</span> will remove:</p>
        {impact ? (
          <ul className="list-disc space-y-1 pl-5" data-testid="list-delete-impact">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : (
          <p>Loading what will be removed…</p>
        )}
        <label className="grid gap-1.5">
          <span className="text-xs font-medium text-foreground">
            Type <span className="font-semibold">{name}</span> to confirm
          </span>
          <Input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoFocus
            data-testid="input-delete-confirm-name"
          />
        </label>
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel} data-testid="button-cancel-delete-impact">
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={!matches}
            onClick={onContinue}
            data-testid="button-continue-delete-impact"
          >
            Continue
          </Button>
        </div>
      </div>
    </PanelShell>
  );
}

function AdminSettingsPage() {
  const { data: adminUser } = useCurrentUser();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  // The server verifies the current password against Supabase before setting the new
  // one — same account the admin signs in with, so both sides stay in sync.
  const handlePassword = async (event: FormEvent) => {
    event.preventDefault();
    setNotice(''); setError('');
    if (form.next !== form.confirm) { setError('The new passwords do not match.'); return; }
    if (form.next.length < 8) { setError('Use at least 8 characters for the new password.'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/admin/account/password', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: form.current, newPassword: form.next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as { error?: string }).error ?? 'We could not update the password. Try again.');
      }
      setForm({ current: '', next: '', confirm: '' });
      setNotice('Admin password updated. Use it the next time you sign in.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'We could not update the password. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return <>
    <PageHeader kicker="Admin / settings" title="Settings" detail="Account security for the admin sign-in." action={<div className="flex items-center gap-2 rounded-lg border border-accent/35 bg-accent/15 px-3 py-2 text-xs font-semibold text-primary"><ShieldCheck size={15} /> Admin only</div>} />
    <div className="grid gap-6">
      <section className="max-w-xl rounded-xl border border-border bg-card p-5">
        <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Account security</p>
        <h2 className="mt-1 font-display text-2xl font-bold">Reset admin password</h2>
        <p className="mt-2 text-sm text-muted-foreground">This changes the password you sign in with{adminUser?.email ? ` (${adminUser.email})` : ''}. Enter the current one to confirm it is you.</p>
        <form onSubmit={handlePassword} className="mt-5 grid gap-3">
          <PasswordField label="Current password" value={form.current} onChange={(e) => setForm((v) => ({ ...v, current: e.target.value }))} autoComplete="current-password" required data-testid="input-admin-current-password" toggleTestId="button-toggle-current-pwd" />
          <PasswordField label="New password" value={form.next} onChange={(e) => setForm((v) => ({ ...v, next: e.target.value }))} minLength={8} autoComplete="new-password" required data-testid="input-admin-new-password" toggleTestId="button-toggle-new-pwd" />
          <PasswordField label="Confirm new password" value={form.confirm} onChange={(e) => setForm((v) => ({ ...v, confirm: e.target.value }))} minLength={8} autoComplete="new-password" required data-testid="input-admin-confirm-new-password" toggleTestId="button-toggle-confirm-pwd" />
          <div className="flex justify-end"><Button type="submit" disabled={busy} data-testid="button-update-admin-password">{busy ? 'Updating…' : <><KeyRound size={15} /> Update password</>}</Button></div>
        </form>
        {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-admin-password-error">{error}</p>}
        {notice && <p className="mt-3 rounded-md bg-accent/15 px-3 py-2 text-sm font-medium text-primary" data-testid="status-admin-password-success">{notice}</p>}
      </section>

    </div>
  </>;
}

function randomPassword(length = 10) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$%';
  const values = crypto.getRandomValues(new Uint32Array(length));
  return Array.from(values, (value) => chars[value % chars.length]).join('');
}

function Home() {
  const { data: user } = useCurrentUser();
  const login = useLogin({ request: { responseType: 'json' } });
  const [, setLocation] = useLocation();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { if (user?.role === 'student') setLocation('/student'); else if (user?.role === 'branch') setLocation('/branch'); }, [user, setLocation]);
  const handleSignIn = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    login.mutate({ data: { role: 'student', identifier, password } }, {
      onSuccess: (signInUser) => finishSignIn(signInUser, setLocation),
      onError: (err) => setError(loginErrorMessage(err)),
    });
  };
  return <AuthShell theme="student">
    <form onSubmit={handleSignIn}>
      <AuthField label="Login ID (email)" icon={UserRound} type="email" value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder={LOGIN_THEMES.student.idPlaceholder} autoComplete="email" required data-testid="input-home-student-identifier" />
      <AuthPasswordField label="Password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={LOGIN_THEMES.student.passwordPlaceholder} autoComplete="current-password" required data-testid="input-home-student-password" toggleTestId="button-toggle-home-student-pwd" />
      {error && <p className="auth-error" data-testid="status-home-error">{error}</p>}
      <button type="submit" className="auth-button" disabled={login.isPending} data-testid="button-home-student-login">{login.isPending ? 'Signing in…' : LOGIN_THEMES.student.buttonLabel} <ArrowRight size={18} /></button>
    </form>
  </AuthShell>;
}

function AdminLoginPage() {
  const [, setLocation] = useLocation();
  const { data: localAdmin } = useCurrentUser();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({ email: '', password: '' });

  useEffect(() => { if (localAdmin?.role === 'admin') setLocation('/admin/dashboard'); }, [localAdmin, setLocation]);

  const handleSignIn = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const me = await customFetch<CurrentUser>('/api/auth/admin/local', {
        method: 'POST',
        responseType: 'json',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.email.trim(), password: form.password }),
      });
      await finishSignIn(me, setLocation);
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return <AuthShell theme="admin">
    <form onSubmit={handleSignIn}>
      <AuthField label="Email" icon={UserRound} type="email" value={form.email} onChange={(e) => setForm((v) => ({ ...v, email: e.target.value }))} placeholder={LOGIN_THEMES.admin.idPlaceholder} autoComplete="email" required data-testid="input-admin-identifier" />
      <AuthPasswordField label="Password" value={form.password} onChange={(e) => setForm((v) => ({ ...v, password: e.target.value }))} placeholder={LOGIN_THEMES.admin.passwordPlaceholder} autoComplete="current-password" required data-testid="input-admin-password" toggleTestId="button-toggle-admin-pwd" />
      {error && <p className="auth-error" data-testid="status-auth-error">{error}</p>}
      <button type="submit" className="auth-button" disabled={loading} data-testid="button-submit-auth">{loading ? 'Signing in…' : LOGIN_THEMES.admin.buttonLabel} <ArrowRight size={18} /></button>
    </form>
  </AuthShell>;
}

function StudentAuthPage() {
  const [, setLocation] = useLocation();
  const login = useLogin({ request: { responseType: 'json' } });
  const [message, setMessage] = useState('');
  const [signInForm, setSignInForm] = useState({ identifier: '', password: '' });
  const branchCode = new URLSearchParams(window.location.search).get('branch');
  const [branchLogin, setBranchLogin] = useState<{ status: 'idle' | 'loading' | 'ready' | 'missing' | 'error'; branchName: string | null }>(() =>
    branchCode ? { status: 'loading', branchName: null } : { status: 'idle', branchName: null },
  );

  useEffect(() => {
    if (!branchCode) {
      setBranchLogin({ status: 'idle', branchName: null });
      return;
    }
    let alive = true;
    setBranchLogin({ status: 'loading', branchName: null });
    void resolveLoginCode(branchCode).then((branch) => {
      if (!alive) return;
      setBranchLogin(branch?.type === 'branch'
        ? { status: 'ready', branchName: branch.name }
        : { status: 'missing', branchName: null });
    }).catch(() => { if (alive) setBranchLogin({ status: 'error', branchName: null }); });
    return () => { alive = false; };
  }, [branchCode]);

  const handleSignIn = (event: FormEvent) => {
    event.preventDefault();
    setMessage('');
    login.mutate({ data: { role: 'student', identifier: signInForm.identifier, password: signInForm.password } }, {
      onSuccess: (user) => finishSignIn(user, setLocation),
      onError: (err) => setMessage(loginErrorMessage(err)),
    });
  };

  if (branchLogin.status === 'loading') return <LoadingScreen label="Opening student sign in" />;
  if (branchLogin.status === 'error') return <ConnectionError retry={() => window.location.reload()} />;
  if (branchLogin.status === 'missing') return <PageDoesNotExist />;
  const brandLogo = branchLogin.branchName && branchLogin.branchName.trim().toLowerCase() !== 'zedking' ? hascLogo : undefined;

  return <AuthShell theme="student" brandLogo={brandLogo}>
    <form onSubmit={handleSignIn}>
      <AuthField label="Email" icon={UserRound} type="email" value={signInForm.identifier} onChange={(e) => setSignInForm({ ...signInForm, identifier: e.target.value })} placeholder={LOGIN_THEMES.student.idPlaceholder} autoComplete="email" required data-testid="input-student-identifier" />
      <AuthPasswordField label="Password" value={signInForm.password} onChange={(e) => setSignInForm({ ...signInForm, password: e.target.value })} placeholder={LOGIN_THEMES.student.passwordPlaceholder} autoComplete="current-password" required data-testid="input-student-password" toggleTestId="button-toggle-student-pwd" />
      {message && <p className="auth-error" data-testid="status-auth-error">{message}</p>}
      <button type="submit" className="auth-button" disabled={login.isPending} data-testid="button-submit-auth">{login.isPending ? 'Signing in…' : LOGIN_THEMES.student.buttonLabel} <ArrowRight size={18} /></button>
    </form>
  </AuthShell>;
}


function Protected({ role, children }: { role: Role; children: ReactNode }) {
  const { data: user, isLoading, error, refetch } = useCurrentUser(role);
  const signedOut = error instanceof ApiError && error.status === 401;
  const unavailable = Boolean(error) && !signedOut;
  const [, setLocation] = useLocation();
  useEffect(() => {
    if (!isLoading && !unavailable && (signedOut || !user || user.role !== role)) setLocation(role === 'admin' ? '/admin' : '/');
  }, [isLoading, unavailable, signedOut, user, role, setLocation]);
  if (isLoading) return <LoadingScreen label="Opening your workspace" />;
  if (unavailable && !user) return <ConnectionError retry={() => void refetch()} />;
  if (signedOut || !user || user.role !== role) return <LoadingScreen label="Returning to sign in" />;
  return <Shell user={user}>{children}</Shell>;
}

function BranchLoginPage({ branch }: { branch: { id: number; name: string; username?: string | null } }) {
  const [, setLocation] = useLocation();
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Use Zedking theme for Zedking branch, otherwise branch theme — matches panel
  const loginTheme = branch.name.trim().toLowerCase() === 'zedking' ? 'zedking' : 'branch';
  const handleSignIn = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    customFetch<CurrentUser>('/api/auth/login', {
      method: 'POST',
      responseType: 'json',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'branch', identifier: userId.trim(), password }),
    })
      .then((data) => finishSignIn(data, setLocation))
      .catch((err: unknown) => setError(loginErrorMessage(err)))
      .finally(() => setLoading(false));
  };
  if (branch) {
    return <AuthShell theme={loginTheme as LoginThemeKey}>
      <form onSubmit={handleSignIn}>
        <AuthField label="User ID" icon={UserRound} type="text" value={userId} onChange={(e) => setUserId(e.target.value)} placeholder={LOGIN_THEMES[loginTheme as LoginThemeKey].idPlaceholder} autoComplete="username" required data-testid="input-branch-login-username" />
        <AuthPasswordField label="Password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={LOGIN_THEMES[loginTheme as LoginThemeKey].passwordPlaceholder} autoComplete="current-password" required data-testid="input-branch-login-password" toggleTestId="button-toggle-branch-login-pwd" />
        {error && <p className="auth-error" data-testid="status-branch-login-error">{error}</p>}
        <button type="submit" className="auth-button" disabled={loading} data-testid="button-submit-branch-login">{loading ? 'Signing in…' : LOGIN_THEMES[loginTheme as LoginThemeKey].buttonLabel} <ArrowRight size={18} /></button>
      </form>
    </AuthShell>;
  }
  return <AuthShell theme={loginTheme as LoginThemeKey} heading="Branch desk not found." subtitle="That page isn’t one of the branches this institute runs. Check the spelling, or contact the institute admin.">
    <Link href="/" className="auth-button" data-testid="link-branch-missing-home">Back to home</Link>
  </AuthShell>;
}

// The branch desk reads its own modules straight from the server (scoped by the
// session's branchId), not from a name match against the catalog. The dashboard and
// the course-files page share this so both always show the same branch's modules.
function useBranchOverview() {
  const [overview, setOverview] = useState<BranchOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [token, setToken] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    fetch('/api/branch/overview')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (alive && data) setOverview(data as BranchOverview); else if (alive) setFailed(true); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [token]);
  return { overview, failed, reload: () => setToken((v) => v + 1) };
}

type BranchOverview = {
  branchName: string;
  totalStudents: number;
  attendanceMarked: number;
  attendancePending: number;
  assessmentMarked: number;
  assessmentPending: number;
  modules: { id: string; name: string; loginCode: string; attendanceMarked: number; assessmentMarked: number }[];
};

function BranchPage() {
  const { overview, failed, reload } = useBranchOverview();
  const [addingModule, setAddingModule] = useState(false);
  const [moduleName, setModuleName] = useState('');
  const [moduleLoginCode, setModuleLoginCode] = useState(() => randomLoginCode());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editingModuleId, setEditingModuleId] = useState<string | null>(null);
  const [editModuleName, setEditModuleName] = useState('');
  const [editModuleLoginCode, setEditModuleLoginCode] = useState('');
  const [pwdAction, setPwdAction] = useState<{ kind: 'edit-module' | 'delete-module'; moduleId: string; name: string } | null>(null);
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdError, setPwdError] = useState('');
  const [pwdPassword, setPwdPassword] = useState('');
  const isZedking = overview?.branchName?.trim().toLowerCase() === 'zedking';

  const createModule = (event: FormEvent) => {
    event.preventDefault();
    if (!moduleName.trim()) return;
    setBusy(true); setError(''); setNotice('');
    fetch('/api/branch/modules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: moduleName.trim(), loginCode: moduleLoginCode.trim() }),
    })
      .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error((data as { error?: string })?.error || 'Could not add the module.');
        const created = data as { name?: string; id?: string };
        setNotice(`Module "${created.name ?? moduleName.trim()}" added${created.id ? ` — desk /${created.id}` : ''}.`);
        setModuleName(''); setModuleLoginCode(randomLoginCode()); setAddingModule(false);
        void refreshBranchCatalog().then(reload);
      })
      .catch((err: Error) => setError(err.message))
      .finally(() => setBusy(false));
  };

  const confirmBranchPassword = (password: string) => {
    if (!pwdAction) return;
    setPwdBusy(true); setPwdError('');
    void fetch('/api/branch/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('The branch password is incorrect.');
        if (pwdAction.kind === 'edit-module') {
          setError(''); setNotice('');
          void fetch(`/api/branch/modules/${encodeURIComponent(pwdAction.moduleId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: editModuleName.trim(), loginCode: editModuleLoginCode.trim(), branchPassword: password }),
          })
            .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
            .then(({ ok, data }) => {
              if (!ok) throw new Error((data as { error?: string })?.error ?? 'Could not save.');
              setEditingModuleId(null);
              setPwdAction(null);
              setNotice('Module updated.');
              void refreshBranchCatalog().then(reload);
            })
            .catch((err) => setPwdError(err instanceof Error ? err.message : 'Could not save.'))
            .finally(() => setPwdBusy(false));
        } else if (pwdAction.kind === 'delete-module') {
          void fetch(`/api/branch/modules/${encodeURIComponent(pwdAction.moduleId)}`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ branchPassword: password }),
          })
            .then(async (res) => {
              if (!res.ok) {
                const d = await res.json();
                throw new Error((d as { error?: string })?.error ?? 'delete failed');
              }
            })
            .then(() => {
              setNotice('Module deleted.');
              setPwdAction(null);
              void refreshBranchCatalog().then(reload);
            })
            .catch((err) => setPwdError(err instanceof Error ? err.message : 'Could not delete module.'))
            .finally(() => setPwdBusy(false));
        }
        setPwdError(''); setPwdBusy(false); setPwdAction(null);
      })
      .catch((err) => setPwdError(err instanceof Error ? err.message : 'The branch password is incorrect.'))
      .finally(() => { if (pwdAction) setPwdBusy(false); });
  };

  const requestEditModule = (moduleId: string, name: string, loginCode: string) => {
    if (isZedking) {
      setEditModuleName(name);
      setEditModuleLoginCode(loginCode ?? '');
      setPwdAction({ kind: 'edit-module', moduleId, name });
      return;
    }
    setEditingModuleId(moduleId);
    setEditModuleName(name);
    setEditModuleLoginCode(loginCode ?? '');
    setError('');
  };

  const saveEditModule = (moduleId: string) => {
    setError(''); setNotice('');
    void fetch(`/api/branch/modules/${encodeURIComponent(moduleId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: editModuleName.trim(), loginCode: editModuleLoginCode.trim() }),
    })
      .then((res) => res.json().then((data: { error?: string }) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!ok) throw new Error((data as { error?: string })?.error ?? 'Could not save.');
        setEditingModuleId(null);
        setNotice('Module updated.');
        void refreshBranchCatalog().then(reload);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not save.'));
  };

  const deleteModule = (moduleId: string) => {
    if (isZedking) {
      const mod = (overview?.modules ?? []).find((m) => m.id === moduleId);
      setPwdAction({ kind: 'delete-module', moduleId, name: mod?.name ?? '' });
      return;
    }
    setError(''); setNotice('');
    void fetch(`/api/branch/modules/${encodeURIComponent(moduleId)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) {
          const d = await res.json();
          throw new Error((d as { error?: string })?.error ?? 'delete failed');
        }
      })
      .then(() => {
        setNotice('Module deleted.');
        void refreshBranchCatalog().then(reload);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not delete module.'));
  };

  return <>
    <PageHeader kicker="Branch desk" title={overview?.branchName ?? 'Branch desk'} detail="The course modules this branch runs. Click a module to manage instructors, attendance, and marks." />
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-bold">Modules</h2>
        {!addingModule && <Button size="sm" onClick={() => { setAddingModule(true); setModuleName(''); setError(''); }} data-testid="button-branch-add-module-toggle"><Plus size={15} /> Add module</Button>}
      </div>
      {error && <p className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-branch-add-error">{error}</p>}
      {notice && <p className="mt-3 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-branch-add-success">{notice}</p>}
      {addingModule && (
        <form onSubmit={createModule} className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4" data-testid="form-add-module">
          <label className="grid gap-1.5 text-sm font-medium">Module name
            <Input value={moduleName} onChange={(e) => setModuleName(e.target.value)} placeholder="Enter module name" autoFocus className="w-64" data-testid="input-module-name" />
          </label>
          <div className="min-w-[16rem] flex-1">
            <LoginCodeField value={moduleLoginCode} onChange={setModuleLoginCode} testId="input-module-login-code" />
          </div>
          <div className="ml-auto flex gap-2">
            <Button type="submit" size="sm" disabled={busy || !moduleName.trim() || !!loginCodeError(moduleLoginCode)} data-testid="button-add-module-save">{busy ? 'Adding…' : 'Add module'}</Button>
            <button type="button" onClick={() => { setAddingModule(false); setModuleName(''); setModuleLoginCode(randomLoginCode()); }} className="text-xs font-semibold text-muted-foreground hover:text-foreground">Cancel</button>
          </div>
        </form>
      )}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {overview == null && !failed && [1, 2, 3].map((i) => <div key={i} className="h-44 animate-pulse rounded-xl bg-card" />)}
        {(overview?.modules ?? []).map((mod) => (
          <div key={mod.id} className="relative flex flex-col rounded-lg border border-border bg-background p-4 transition hover:border-accent/60" data-testid={`card-branch-module-${mod.id}`}>
            <span className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Module</span>
            <h3 className="mt-2 pr-12 font-display text-lg font-bold leading-tight">{mod.name}</h3>
            <div className="mt-2"><LoginLinkActions code={mod.loginCode ?? ''} testId={`module-${mod.id}`} /></div>
            <Link href={`/branch/module/${mod.id}`} className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:border-accent hover:text-primary" data-testid={`link-open-module-${mod.id}`}>Open module <ArrowRight size={13} /></Link>
            <div className="absolute right-2 top-2 flex items-center gap-0.5">
              <button type="button" onClick={() => requestEditModule(mod.id, mod.name, mod.loginCode ?? '')} className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground" title="Edit module" aria-label="Edit module" data-testid={`button-edit-branch-module-${mod.id}`}><Pencil size={14} /></button>
              <button type="button" onClick={() => deleteModule(mod.id)} className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive" title="Delete module" aria-label="Delete module" data-testid={`button-delete-branch-module-${mod.id}`}><Trash2 size={14} /></button>
            </div>
            {editingModuleId === mod.id && !isZedking && (
              <form onSubmit={(e) => { e.preventDefault(); saveEditModule(mod.id); }} className="mt-3 grid gap-2 rounded-lg border border-border bg-muted/40 p-3" data-testid={`form-edit-branch-module-${mod.id}`}>
                <label className="grid gap-1 text-xs font-medium">Module name
                  <Input value={editModuleName} onChange={(e) => setEditModuleName(e.target.value)} data-testid={`input-branch-module-name-${mod.id}`} />
                </label>
                <LoginCodeField value={editModuleLoginCode} onChange={setEditModuleLoginCode} testId={`input-branch-module-login-code-${mod.id}`} />
                <div className="flex items-center gap-2">
                  <Button type="submit" size="sm" disabled={busy || !editModuleName.trim() || !!loginCodeError(editModuleLoginCode)} data-testid={`button-save-branch-module-${mod.id}`}>Save</Button>
                  <button type="button" className="text-xs font-semibold text-muted-foreground hover:text-foreground" onClick={() => { setEditingModuleId(null); setError(''); }}>Cancel</button>
                </div>
              </form>
            )}
          </div>
        ))}
        {overview != null && overview.modules.length === 0 && <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground md:col-span-3">No modules in this branch yet — add the first one above.</p>}
      </div>
    </section>
    {failed && <p className="mt-8 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-branch-error">Could not load the branch.</p>}

    {pwdAction && (
      <div className="fixed inset-0 z-50 grid place-items-center bg-primary/30 p-4" data-testid="modal-branch-module-confirm">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 shadow-lg">
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Branch verification</p>
          <h3 className="mt-1 font-display text-xl font-bold">{pwdAction.kind === 'edit-module' ? 'Edit module' : 'Delete module'}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{pwdAction.kind === 'edit-module' ? `Enter your branch password to save changes to “${pwdAction.name}”.` : `This permanently removes the module “${pwdAction.name}”. Enter your branch password to confirm.`}</p>
          <form onSubmit={(e) => { e.preventDefault(); confirmBranchPassword(pwdPassword); }} className="mt-4 grid gap-3">
            <PasswordField label="Branch password" value={pwdPassword} onChange={(e) => setPwdPassword(e.target.value)} autoFocus required data-testid="input-branch-module-confirm-password" toggleTestId="button-toggle-branch-module-confirm-pwd" />
            {pwdError && <p className="text-xs text-destructive" data-testid="status-branch-module-confirm-error">{pwdError}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => { setPwdPassword(''); setPwdError(''); setPwdAction(null); }} disabled={pwdBusy} data-testid="button-cancel-branch-module-confirm">Cancel</Button>
              <Button type="submit" size="sm" variant={pwdAction.kind === 'delete-module' ? 'destructive' : 'default'} disabled={pwdBusy || !pwdPassword} data-testid="button-submit-branch-module-confirm">{pwdBusy ? 'Verifying…' : pwdAction.kind === 'delete-module' ? 'Delete module' : 'Save changes'}</Button>
            </div>
          </form>
        </div>
      </div>
    )}
  </>;
}

function BranchModuleDetailPage() {
  const params = useParams<{ module: string }>();
  const moduleKey = params.module as Module;
  const catalog = useCatalogModules();
  const meta = catalog.find((m) => m.key === moduleKey);
  const { overview } = useBranchOverview();
  const branchModuleIds = overview?.modules.map((m) => m.id) ?? [];
  const [moduleTeachers, setModuleTeachers] = useState<Teacher[]>([]);
  const [teachersLoading, setTeachersLoading] = useState(true);
  const [teachersError, setTeachersError] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [showPwd, setShowPwd] = useState(false);
  const [form, setForm] = useState({ displayName: '', username: '', password: '' });
  const [justCreated, setJustCreated] = useState<{ id: number; displayName: string; username: string; password: string } | null>(null);
  const [justCreatedShown, setJustCreatedShown] = useState(false);
  const [revealedIds, setRevealedIds] = useState<number[]>([]);
  const [pwdEditId, setPwdEditId] = useState<number | null>(null);
  const [newPwd, setNewPwd] = useState('');
  const [newPwdShown, setNewPwdShown] = useState(false);
  const [editLogin, setEditLogin] = useState<{ teacher: Teacher; displayName: string; username: string; password: string } | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [createLoading, setCreateLoading] = useState(false);
  const [confirmPwd, setConfirmPwd] = useState('');
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [pending, setPending] = useState<{ type: 'reveal' | 'delete' | 'password' | 'create' | 'edit'; teacher?: Teacher } | null>(null);
  const isZedking = overview?.branchName?.trim().toLowerCase() === 'zedking';

  const designation = `${moduleShort[moduleKey] ?? ''} Instructor`;

  const loadTeachers = async () => {
    setTeachersLoading(true);
    setTeachersError(null);
    try {
      const res = await fetch(`/api/branch/modules/${moduleKey}/teachers`);
      if (!res.ok) throw new Error('Failed to load teachers');
      const data = await res.json();
      setModuleTeachers(data as Teacher[]);
    } catch (e) {
      setTeachersError(e instanceof Error ? e.message : 'Failed to load teachers');
    } finally {
      setTeachersLoading(false);
    }
  };

  useEffect(() => { loadTeachers(); }, [moduleKey]);

  const refresh = () => { loadTeachers(); };
  const closePwdEdit = () => { setPwdEditId(null); setNewPwd(''); setNewPwdShown(false); };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setSuccess('');
    setCreateLoading(true);
    const payload = { username: form.username.trim(), password: form.password, displayName: form.displayName.trim() };
    try {
      const res = await fetch(`/api/branch/modules/${moduleKey}/teachers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Failed to create login');
      const teacher = await res.json() as Teacher;
      setJustCreated({ id: teacher.id, displayName: teacher.displayName, username: teacher.username, password: form.password });
      setJustCreatedShown(false);
      setForm({ displayName: '', username: '', password: '' });
      setShowForm(false);
      setShowPwd(false);
      refresh();
      setSuccess('Teacher login created.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create login.');
    } finally {
      setCreateLoading(false);
    }
  };

  const handleReveal = (teacher: Teacher) => {
    if (isZedking) { setPending({ type: 'reveal', teacher }); return; }
    setRevealedIds((v) => [...v, teacher.id]);
  };

  const handleChangePassword = async (e: React.FormEvent, teacher: Teacher) => {
    e.preventDefault();
    if (newPwd.length < 6) return;
    try {
      const res = await fetch(`/api/branch/modules/${moduleKey}/teachers/${teacher.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: newPwd }),
      });
      if (!res.ok) throw new Error('Failed to update password');
      closePwdEdit();
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update password.');
    }
  };

  const handleDelete = async (teacher: Teacher) => {
    try {
      const res = await fetch(`/api/branch/modules/${moduleKey}/teachers/${teacher.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error('Failed to delete login');
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete login.');
    }
  };

  const saveEditedLogin = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editLogin || editSaving) return;
    const { teacher, password } = editLogin;
    const displayName = editLogin.displayName.trim();
    const username = editLogin.username.trim();
    const updates = {
      displayName: displayName === teacher.displayName ? undefined : displayName,
      username: username === teacher.username ? undefined : username,
      password: password || undefined,
    };
    if (updates.displayName === undefined && updates.username === undefined && !updates.password) {
      setEditError('Change at least one field.');
      return;
    }
    if ((updates.displayName !== undefined && displayName.length < 2) || (updates.username !== undefined && username.length < 3)) {
      setEditError('Enter a name with at least 2 characters and a user ID with at least 3 characters.');
      return;
    }
    setEditSaving(true);
    setEditError('');
    try {
      const res = await fetch(`/api/branch/modules/${moduleKey}/teachers/${teacher.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null) as { error?: string } | null;
        throw new Error(data?.error ?? 'Could not update teacher login.');
      }
      const saved = await res.json() as Teacher;
      setModuleTeachers((teachers) => teachers.map((t) => t.id === saved.id ? saved : t));
      if (justCreated?.id === saved.id) {
        setJustCreated({ id: saved.id, displayName: saved.displayName, username: saved.username, password: password || justCreated.password });
        if (password) setJustCreatedShown(false);
      }
      if (password) setRevealedIds((ids) => ids.filter((id) => id !== saved.id));
      setSuccess(`Login for ${saved.displayName || saved.username} updated.`);
      setEditLogin(null);
    } catch (e) {
      setEditError(e instanceof Error ? e.message : 'Could not update teacher login.');
    } finally {
      setEditSaving(false);
    }
  };

  const verifyBranchPassword = () => {
    if (!pending || !confirmPwd) return;
    setConfirmBusy(true); setConfirmError('');
    void fetch('/api/branch/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: confirmPwd }),
    })
      .then((res) => {
        if (!res.ok) throw new Error('The branch password is incorrect.');
        setError(''); setSuccess('');
        if (pending.type === 'reveal' && pending.teacher) {
          const t = pending.teacher;
          setRevealedIds((ids) => (ids.includes(t.id) ? ids : [...ids, t.id]));
        } else if (pending.type === 'password' && pending.teacher) {
          const t = pending.teacher;
          setPwdEditId(t.id); setNewPwd(''); setNewPwdShown(false);
        } else if (pending.type === 'edit' && pending.teacher) {
          const teacher = pending.teacher;
          closePwdEdit();
          setEditError('');
          setEditLogin({ teacher, displayName: teacher.displayName, username: teacher.username, password: '' });
        } else if (pending.type === 'delete' && pending.teacher) {
          const t = pending.teacher;
          fetch(`/api/branch/modules/${moduleKey}/teachers/${t.id}`, {
            method: 'DELETE',
          })
            .then((res) => {
              if (!res.ok) throw new Error('Failed to delete login');
              refresh();
              setRevealedIds((ids) => ids.filter((id) => id !== t.id));
              setPwdEditId((id) => (id === t.id ? null : id));
              setSuccess(`Login for ${t.displayName || t.username} deleted.`);
            })
            .catch((err) => setError(err instanceof Error ? err.message : 'Could not delete login.'))
            .finally(() => { setConfirmPwd(''); setConfirmError(''); setPending(null); setConfirmBusy(false); });
          return;
        } else if (pending.type === 'create') {
          setForm({ displayName: '', username: '', password: '' });
          setShowForm(true);
          setShowPwd(false);
        }
        setConfirmPwd(''); setConfirmError(''); setPending(null);
      })
      .catch((err) => setConfirmError(err instanceof Error ? err.message : 'The branch password is incorrect.'))
      .finally(() => { if (pending?.type !== 'delete') setConfirmBusy(false); });
  };

  if (overview != null && !branchModuleIds.includes(moduleKey)) {
    return <><PageHeader kicker="Branch / module" title="Access denied." detail="This module does not belong to your branch." /></>;
  }
  if (!meta) return <><PageHeader kicker="Branch / module" title="Module not found." detail="That module does not exist." /></>;

  const pendingTeacherName = pending?.teacher?.displayName || pending?.teacher?.username;

  return <>
    <PageHeader kicker="Branch / module detail" title={meta.name} detail={`Manage and oversee the ${meta.name.toLowerCase()} module.`} />
    {error && <div className="mb-4 rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive" data-testid="banner-module-error">{error}</div>}
    {success && <div className="mb-4 rounded-md bg-accent/10 px-4 py-3 text-sm text-primary" data-testid="banner-module-success">{success}</div>}

    {/* Profiles only — no credentials here. Those live in the login section below. */}
    <section className="rounded-xl border border-border bg-card p-6" data-testid="teacher-profile-block">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Module team</p>
          <h2 className="mt-1 font-display text-2xl font-bold">Instructors</h2>
          <p className="mt-2 max-w-md text-sm text-muted-foreground">Who teaches the {moduleShort[moduleKey]} module.</p>
        </div>
        <span className="rounded-full bg-muted px-2.5 py-1 font-mono-ui text-[10px] text-muted-foreground" data-testid="count-module-teachers">{moduleTeachers.length} instructor{moduleTeachers.length === 1 ? '' : 's'}</span>
      </div>
      {teachersLoading ? (
        <div className="mt-5 grid gap-3 sm:grid-cols-2">{[1, 2].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-muted" />)}</div>
      ) : moduleTeachers.length === 0 ? (
        <div className="mt-5"><EmptyState title="Not assigned yet" detail="Create the first login for this module below." icon={GraduationCap} /></div>
      ) : (
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {moduleTeachers.map((t) => {
            const name = t.displayName || t.username;
            return <div key={t.id} className="flex items-center gap-4 rounded-xl border border-border p-4" data-testid={`row-module-teacher-${t.id}`}>
              <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-accent font-display text-lg font-bold text-primary">{initials(name)}</span>
              <div className="min-w-0">
                <p className="truncate text-sm"><span className="text-muted-foreground">Name: </span><span className="font-display text-lg font-bold" data-testid={`text-teacher-name-${t.id}`}>{name}</span></p>
                <p className="mt-0.5 truncate text-sm"><span className="text-muted-foreground">Designation: </span><span className="font-semibold text-primary" data-testid={`text-teacher-designation-${t.id}`}>{designation}</span></p>
              </div>
            </div>;
          })}
        </div>
      )}
    </section>

    <section className="mt-6 rounded-xl border border-border bg-card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Login access</p>
          <h2 className="mt-1 font-display text-2xl font-bold">Teacher logins</h2>
          <p className="mt-2 max-w-md text-sm text-muted-foreground">Pick any name, user ID and password. The login lets the teacher sign in to their module desk.</p>
        </div>
        {!showForm && <Button onClick={() => { if (isZedking) { setPending({ type: 'create' }); } else { setForm({ displayName: '', username: '', password: '' }); setShowForm(true); setShowPwd(false); } }} data-testid="button-create-login"><Plus size={16} /> Create Login</Button>}
      </div>

      {showForm && (
        <form onSubmit={handleCreate} className="mt-5 grid max-w-lg gap-4 border-t border-border pt-5" data-testid="form-create-login">
          <Field label="Name" value={form.displayName} onChange={(e) => setForm((v) => ({ ...v, displayName: e.target.value }))} placeholder="Enter name" minLength={2} required data-testid="input-login-name" />
          <Field label="User ID" value={form.username} onChange={(e) => setForm((v) => ({ ...v, username: e.target.value }))} placeholder="Enter user ID" minLength={3} required data-testid="input-login-username" />
          <div className="relative">
            <Field label="Password" type={showPwd ? 'text' : 'password'} value={form.password} onChange={(e) => setForm((v) => ({ ...v, password: e.target.value }))} minLength={6} required data-testid="input-login-password" />
            <button type="button" onClick={() => setShowPwd((v) => !v)} className="absolute right-2 top-[34px] rounded p-1 text-muted-foreground hover:text-foreground" tabIndex={-1} data-testid="button-toggle-pwd">
              {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">Designation is set automatically: <span className="font-semibold text-primary">{designation}</span></p>
          <div className="flex gap-2">
            <Button type="submit" disabled={createLoading} data-testid="button-submit-login">{createLoading ? 'Saving…' : 'Create Login'}</Button>
            <Button type="button" variant="outline" onClick={() => { setShowForm(false); setForm({ displayName: '', username: '', password: '' }); setShowPwd(false); }} data-testid="button-cancel-login">Cancel</Button>
          </div>
        </form>
      )}

      {justCreated && (
        <div className="mt-5 rounded-lg border border-accent/50 bg-accent/10 p-4" data-testid="banner-created-creds">
          <div className="flex items-start justify-between gap-3">
            <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Login created — save these details now</p>
            <button type="button" onClick={() => { setJustCreated(null); setJustCreatedShown(false); }} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Dismiss" data-testid="button-dismiss-created"><X size={14} /></button>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            <div className="text-sm"><span className="text-muted-foreground">Name: </span><span className="font-semibold" data-testid="created-name">{justCreated.displayName}</span></div>
            <div className="truncate text-sm"><span className="text-muted-foreground">User ID: </span><span className="font-mono-ui font-semibold" data-testid="created-username">{justCreated.username}</span></div>
            <div className="flex items-center gap-2 text-sm"><span className="text-muted-foreground">Password: </span>
              <span className="font-mono-ui font-semibold" data-testid="created-password">{justCreatedShown ? justCreated.password : '••••••••'}</span>
              <button type="button" onClick={() => setJustCreatedShown((v) => !v)} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label={justCreatedShown ? 'Hide password' : 'See password'} data-testid="button-eye-created">{justCreatedShown ? <EyeOff size={15} /> : <Eye size={15} />}</button>
            </div>
          </div>
        </div>
      )}

      {!teachersLoading && moduleTeachers.length > 0 && (
        <div className="mt-5 grid gap-3 border-t border-border pt-5">
          {moduleTeachers.map((t) => {
            const isRevealed = revealedIds.includes(t.id);
            const name = t.displayName || t.username;
            return <div key={t.id} className="rounded-xl border border-border p-4" data-testid={`row-module-login-${t.id}`}>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                <p className="min-w-[8rem] truncate text-sm font-semibold" data-testid={`text-login-owner-${t.id}`}>{name}</p>
                <p className="truncate font-mono-ui text-xs"><span className="text-muted-foreground">User ID: </span><span className="font-bold text-foreground" data-testid={`text-teacher-username-${t.id}`}>{t.username}</span></p>
                <p className="flex items-center gap-2 font-mono-ui text-xs"><span className="text-muted-foreground">Password: </span>
                  <span className="font-bold text-foreground" data-testid={`text-teacher-password-${t.id}`}>{isRevealed ? (t.plainPassword ?? '—') : '••••••••'}</span>
                  <button type="button" onClick={() => { if (isRevealed) { setRevealedIds((ids) => ids.filter((id) => id !== t.id)); return; } handleReveal(t); }} className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label={isRevealed ? 'Hide password' : 'See password'} data-testid={`button-eye-teacher-${t.id}`}>{isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}</button>
                </p>
                <div className="ml-auto flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => { if (isZedking) { setPending({ type: 'password', teacher: t }); } else { if (pwdEditId === t.id) { closePwdEdit(); return; } setPwdEditId(t.id); setNewPwd(''); setNewPwdShown(false); } }} data-testid={`button-change-password-${t.id}`}><KeyRound size={14} /> Change password</Button>
                  {isZedking && <Button type="button" variant="outline" size="icon" className="h-9 w-9" title="Edit teacher login" aria-label={`Edit login for ${name}`} onClick={() => setPending({ type: 'edit', teacher: t })} data-testid={`button-edit-teacher-${t.id}`}><Pencil size={14} /></Button>}
                  <Button variant="outline" size="sm" onClick={() => { if (isZedking) { setPending({ type: 'delete', teacher: t }); } else { handleDelete(t); } }} data-testid={`button-delete-teacher-${t.id}`}><Trash2 size={14} /> Delete</Button>
                </div>
              </div>

              {pwdEditId === t.id && (
                <form onSubmit={(e) => handleChangePassword(e, t)} className="mt-4 grid max-w-sm gap-3 border-t border-border pt-4" data-testid={`form-change-password-${t.id}`}>
                  <div className="relative">
                    <Field label="New password" type={newPwdShown ? 'text' : 'password'} value={newPwd} onChange={(e) => setNewPwd(e.target.value)} minLength={6} autoFocus required data-testid={`input-new-password-${t.id}`} />
                    <button type="button" onClick={() => setNewPwdShown((v) => !v)} className="absolute right-2 top-[34px] rounded p-1 text-muted-foreground hover:text-foreground" tabIndex={-1} data-testid={`button-toggle-new-password-${t.id}`}>
                      {newPwdShown ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" disabled={createLoading || newPwd.length < 6} data-testid={`button-save-password-${t.id}`}>{createLoading ? 'Saving…' : 'Save password'}</Button>
                    <Button type="button" size="sm" variant="outline" onClick={closePwdEdit} data-testid={`button-cancel-password-${t.id}`}>Cancel</Button>
                  </div>
                </form>
              )}
            </div>;
          })}
        </div>
      )}
    </section>

    <BranchModuleStatusSection moduleKey={moduleKey} />

    <Dialog open={editLogin != null} onOpenChange={(open) => { if (!open && !editSaving) setEditLogin(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit teacher login</DialogTitle>
          <DialogDescription>Leave the new password blank to keep the current password.</DialogDescription>
        </DialogHeader>
        {editLogin && <form onSubmit={saveEditedLogin} className="grid gap-4" data-testid="form-edit-teacher-login">
          <Field label="Name" value={editLogin.displayName} onChange={(e) => setEditLogin({ ...editLogin, displayName: e.target.value })} required minLength={2} disabled={editSaving} data-testid="input-edit-teacher-name" />
          <Field label="User ID" value={editLogin.username} onChange={(e) => setEditLogin({ ...editLogin, username: e.target.value })} required minLength={3} disabled={editSaving} data-testid="input-edit-teacher-username" />
          <PasswordField label="New password (optional)" value={editLogin.password} onChange={(e) => setEditLogin({ ...editLogin, password: e.target.value })} minLength={6} autoComplete="new-password" disabled={editSaving} data-testid="input-edit-teacher-password" />
          {editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={editSaving} onClick={() => setEditLogin(null)}>Cancel</Button>
            <Button type="submit" disabled={editSaving} data-testid="button-save-teacher-edit">{editSaving ? 'Saving…' : 'Save changes'}</Button>
          </DialogFooter>
        </form>}
      </DialogContent>
    </Dialog>

    {pending && (
      <div className="fixed inset-0 z-50 grid place-items-center bg-primary/30 p-4" data-testid="modal-branch-confirm">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 shadow-lg">
          <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Branch verification</p>
          <h3 className="mt-1 font-display text-xl font-bold">{{ reveal: 'See teacher password', password: 'Change teacher password', delete: 'Delete teacher login', create: 'Create teacher login', edit: 'Edit teacher login' }[pending.type]}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{{
            reveal: `Enter your branch password to see the password for ${pendingTeacherName}.`,
            password: `Enter your branch password to set a new password for ${pendingTeacherName}.`,
            delete: `This permanently removes the login for ${pendingTeacherName}. Enter your branch password to confirm.`,
            create: 'Enter your branch password to create a new teacher login.',
            edit: `Enter your branch password to edit the login for ${pendingTeacherName}.`,
          }[pending.type]}</p>
          <form onSubmit={(e) => { e.preventDefault(); verifyBranchPassword(); }} className="mt-4 grid gap-3">
            <PasswordField label="Branch password" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} autoFocus required data-testid="input-branch-confirm-password" toggleTestId="button-toggle-branch-confirm-pwd" />
            {confirmError && <p className="text-xs text-destructive" data-testid="status-branch-confirm-error">{confirmError}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => { setConfirmPwd(''); setConfirmError(''); setPending(null); }} disabled={confirmBusy} data-testid="button-cancel-branch-confirm">Cancel</Button>
              <Button type="submit" size="sm" variant={pending.type === 'delete' ? 'destructive' : 'default'} disabled={confirmBusy || !confirmPwd} data-testid="button-submit-branch-confirm">{confirmBusy ? 'Verifying…' : pending.type === 'delete' ? 'Delete login' : pending.type === 'create' ? 'Create login' : 'Confirm'}</Button>
            </div>
          </form>
        </div>
      </div>
    )}
  </>;
}

function BranchModuleStatusSection({ moduleKey }: { moduleKey: Module }) {
  const [monthKey, setMonthKey] = useState(() => todayIso().slice(0, 7));
  const [summary, setSummary] = useState<{ months: string[] } | null>(null);
  useEffect(() => {
    let alive = true;
    setSummary(null);
    fetch(`/api/branch/modules/${moduleKey}/attendance/summary?month=${monthKey}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (alive && data) setSummary(data); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [moduleKey, monthKey]);



  return <section className="mt-6 rounded-xl border border-border bg-card p-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Status summary</p>
        <h2 className="mt-1 font-display text-2xl font-bold">Attendance &amp; assessment</h2>
        <p className="mt-2 max-w-md text-sm text-muted-foreground">How many students this module marked on a day — the day view follows the month pick above. Project marks: pick a month and a project below.</p>
      </div>
      <label className="grid gap-1.5 text-sm font-medium">Month<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={monthKey} onChange={(e) => setMonthKey(e.target.value)} data-testid="select-status-month">{(summary?.months ?? [todayIso().slice(0, 7)]).map((m) => <option key={m} value={m}>{monthNameFromKey(m)}</option>)}</select></label>
    </div>
    <div className="mt-5">
      <DayStatusCard monthKey={monthKey} moduleKey={moduleKey} scope="branch" label="Attendance" icon={CalendarCheck2} testId="status-attendance" />
    </div>
    <div className="mt-4">
      <ProjectMarksCard module={moduleKey} urlFor={(month) => `/api/branch/modules/${moduleKey}/assessments/month?month=${month}`} testId="status-assessment" />
    </div>
  </section>;
}

function BranchModuleReportPage() {
  const params = useParams<{ module: string }>();
  const moduleKey = params.module as Module;
  const catalog = useCatalogModules();
  const meta = catalog.find((m) => m.key === moduleKey);
  const { overview } = useBranchOverview();
  const branchModuleIds = overview?.modules.map((m) => m.id) ?? [];
  // Hooks first, checks after: returning early before these hooks made React see more
  // hooks on the render after the branch overview loaded ("Rendered more hooks…").
  const [monthKey, setMonthKey] = useState(() => todayIso().slice(0, 7));
  const [summary, setSummary] = useState<{ month: string; months: string[]; totalStudents: number; marked: number; expected: number; pending: number; projectsDue?: number; projectsMarked?: number } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`/api/branch/modules/${moduleKey}/attendance/summary?month=${monthKey}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (alive && data) setSummary(data); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [moduleKey, monthKey]);

  if (!branchModuleIds.includes(moduleKey)) {
    return <><PageHeader kicker="Branch / module report" title="Access denied." detail="This module does not belong to your branch." /></>;
  }
  if (!meta) return <><PageHeader kicker="Branch / module report" title="Module not found." detail="That module does not exist." /></>;
  const total = summary?.totalStudents ?? 0;
  const expected = summary?.expected ?? 0;
  return <>
    <PageHeader kicker={`Branch / ${moduleShort[moduleKey]} report`} title={`${meta.name}`} detail="Live status for this module — cohort size, register coverage, and how many students have their marks." action={<label className="grid gap-1.5 text-sm font-medium">Month<select className="h-9 rounded-md border border-input bg-card px-3 text-sm" value={monthKey} onChange={(e) => setMonthKey(e.target.value)} data-testid="select-report-month">{(summary?.months ?? [todayIso().slice(0, 7)]).map((m) => <option key={m} value={m}>{monthNameFromKey(m)}</option>)}</select></label>} />
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"><StatCard label="Students" value={total} detail="enrolled this month" icon={Users} accent /><StatCard label="Attendance marked" value={summary ? `${summary.marked}/${expected}` : '—'} detail="records captured this month" icon={CalendarCheck2} /><StatCard label="Attendance pending" value={summary?.pending ?? '—'} detail="records yet to be filled" icon={Clock} /><StatCard label="Projects marked" value={summary?.projectsDue != null ? `${summary.projectsMarked ?? 0}/${summary.projectsDue}` : '—'} detail="projects due this month" icon={ClipboardCheck} /></div>
    <section className="mt-8" data-testid="section-marks-status">
      <div className="mb-4">
        <p className="font-mono-ui text-[10px] uppercase tracking-[0.18em] text-primary">Marks status</p>
        <h2 className="mt-1 font-display text-2xl font-bold">Project marks</h2>
        <p className="mt-2 text-sm text-muted-foreground">Pick a month and a project to see how many students have it due then, and how many are marked.</p>
      </div>
      <ProjectMarksCard module={moduleKey} urlFor={(month) => `/api/branch/modules/${moduleKey}/assessments/month?month=${month}`} testId="card-marks-status" />
    </section>
  </>;
}

function BranchModuleRoute() {
  const { data: user } = useCurrentUser();
  return user ? <BranchModuleDetailPage /> : null;
}

function BranchModuleReportRoute() {
  const { data: user } = useCurrentUser();
  return user ? <BranchModuleReportPage /> : null;
}

function Router() {
  const [pathname] = useLocation();
  // A route change resets the scroll: staying where you were (say, halfway down a
  // long student list) would make the opened detail screen start in the middle.
  useEffect(() => { window.scrollTo({ top: 0, left: 0 }); }, [pathname]);
  return <ErrorBoundary resetKey={pathname}><Switch><Route path="/" component={Home} /><Route path="/admin" component={AdminLoginPage} /><Route path="/admin/login" component={AdminLoginPage} /><Route path="/student/login" component={StudentAuthPage} /><Route path="/admin/dashboard"><Protected role="admin"><AdminModulesPage /></Protected></Route><Route path="/admin/dashboard/:module"><Protected role="admin"><AdminModuleReportPage /></Protected></Route><Route path="/admin/branch/:branchId/module/:module"><Protected role="admin"><AdminBranchModuleRoute /></Protected></Route><Route path="/admin/branch/:branchId/module/:module/report"><Protected role="admin"><AdminBranchModuleReportRoute /></Protected></Route><Route path="/admin/module/:module"><Protected role="admin"><ModuleDetailPage /></Protected></Route><Route path="/admin/settings"><Protected role="admin"><AdminSettingsPage /></Protected></Route><Route path="/admin/panel-logins"><Protected role="admin"><AdminPanelLoginsPage /></Protected></Route><Route path="/admin/students"><Protected role="admin"><Redirect to="/admin/students/enrolled" replace /></Protected></Route><Route path="/admin/students/enrolled"><Protected role="admin"><AdminEnrolledPage /></Protected></Route><Route path="/admin/students/:id"><Protected role="admin"><StudentDetailPage scope="admin" /></Protected></Route><Route path="/admin/announcements"><Protected role="admin"><AdminAnnouncementsFromRoute /></Protected></Route><Route path="/admin/documents"><Protected role="admin"><AdminDocumentsFromRoute /></Protected></Route><Route path="/admin/branches"><Protected role="admin"><AdminBranchesPage /></Protected></Route><Route path="/admin/branch/:id"><Protected role="admin"><AdminBranchPage /></Protected></Route><Route path="/admin/:panel"><ModulePanelRoute /></Route><Route path="/teacher/add-student"><Protected role="teacher"><TeacherAddStudentFromRoute /></Protected></Route><Route path="/teacher/attendance"><Protected role="teacher"><TeacherAttendanceFromRoute /></Protected></Route><Route path="/teacher/assessment"><Protected role="teacher"><TeacherAssessmentFromRoute /></Protected></Route><Route path="/teacher/announcements"><Protected role="teacher"><TeacherAnnouncementsFromRoute /></Protected></Route><Route path="/teacher/documents"><Protected role="teacher"><TeacherDocumentsFromRoute /></Protected></Route><Route path="/teacher/students"><Protected role="teacher"><TeacherStudentListFromRoute /></Protected></Route><Route path="/teacher/students/:id"><Protected role="teacher"><StudentDetailPage scope="teacher" /></Protected></Route><Route path="/teacher"><Protected role="teacher"><TeacherPageFromRoute /></Protected></Route><Route path="/student/profile"><Protected role="student"><StudentProfileFromRoute /></Protected></Route><Route path="/student/modules"><Protected role="student"><StudentModulesPage /></Protected></Route><Route path="/student/project"><Protected role="student"><StudentProjectPage /></Protected></Route><Route path="/student/announcements"><Protected role="student"><StudentAnnouncementsPage /></Protected></Route><Route path="/student/class-tests"><Protected role="student"><StudentClassTestsFromRoute /></Protected></Route><Route path="/student"><Protected role="student"><StudentPageFromRoute /></Protected></Route><Route path="/branch/module/:module/report"><Protected role="branch"><BranchModuleReportRoute /></Protected></Route><Route path="/branch/module/:module"><Protected role="branch"><BranchModuleRoute /></Protected></Route><Route path="/branch/add-student"><Protected role="branch"><BranchAddStudentPage /></Protected></Route><Route path="/branch/students/:id"><Protected role="branch"><StudentDetailPage scope="branch" /></Protected></Route><Route path="/branch/students"><Protected role="branch"><BranchStudentListPage /></Protected></Route><Route path="/branch/documents"><Protected role="branch"><BranchDocumentsFromRoute /></Protected></Route><Route path="/branch/announcements"><Protected role="branch"><BranchAnnouncementsFromRoute /></Protected></Route><Route path="/branch"><Protected role="branch"><BranchPage /></Protected></Route><Route path="/:code"><LoginCodeRoute /></Route><Route component={() => <div className="grid min-h-[100dvh] place-items-center p-6"><div className="text-center"><p className="font-mono-ui text-xs uppercase tracking-wider text-primary">404</p><h1 className="mt-2 font-display text-4xl font-bold">Page not found</h1><Link href="/" className="mt-5 inline-flex text-sm font-semibold text-primary" data-testid="link-not-found-home">Return home <ArrowRight size={15} /></Link></div></div>} /></Switch></ErrorBoundary>;
}

function TeacherAddStudentFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <TeacherAddStudentPage user={user} /> : null;
}

function TeacherAnnouncementsFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <AnnouncementsPage user={user} scope="teacher" /> : null;
}

function AdminAnnouncementsFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <AnnouncementsPage user={user} scope="admin" /> : null;
}

function AdminDocumentsFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <CourseDocumentsPage user={user} scope="admin" /> : null;
}

function TeacherDocumentsFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <CourseDocumentsPage user={user} scope="teacher" /> : null;
}

function BranchAnnouncementsFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <AnnouncementsPage user={user} scope="branch" /> : null;
}

function BranchDocumentsFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <CourseDocumentsPage user={user} scope="branch" /> : null;
}

function TeacherAttendanceFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <AttendanceRegisterPage user={user} /> : null;
}

type TeacherClassTest = {
  id: number;
  date: string;
  title: string;
  marks: { studentId: string; studentName: string; marks: number | null; feedback: string | null; notApplicable?: boolean; enteredAt: string | null }[];
};

function teacherClassTestsQuery(module: CurrentUser['module'], date: string) {
  return {
    queryKey: ['/api/teacher/class-tests', module, date] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<TeacherClassTest[]> => {
      const res = await fetch(`/api/teacher/class-tests?date=${encodeURIComponent(date)}`, { signal });
      if (!res.ok) throw new Error('Could not load class tests.');
      return res.json();
    },
  };
}

// Marks for one project, for every student on the module roster at once. The single-student

// form still lives on the record; this is the pass you make when you have a class full of
// marks to enter and do not want to open twenty records to do it.
function AssessmentRegisterPage({ user }: { user: CurrentUser }) {
  const students = useListTeacherStudents();
  // A calendar month, not "Month N": each row is one student's project that falls due in
  // it, off that student's own joining date. Rows are keyed `${studentId}:${cycle}`
  // because one long month can hold two or three projects of the same student.
  // Both pickers start empty ("Select month" / "Select project"); nothing is listed until
  // both are chosen.
  const [monthKey, setMonthKey] = useState('');
  const [monthMonths, setMonthMonths] = useState<string[]>([]);
  const [monthRows, setMonthRows] = useState<AssessmentMonthRow[]>([]);
  // The project number to list; '' = not chosen yet, 0 = every project due that month.
  const [projectFilter, setProjectFilter] = useState<'' | number>('');
  // Upload filter: only the students who have / have not uploaded their project link.
  const [uploadFilter, setUploadFilter] = useState<'all' | 'uploaded' | 'not-uploaded'>('all');
  const [rows, setRows] = useState<Record<string, { marks: string; feedback: string }>>({});
  // Rows are always typeable — a locked grid just looks broken. `saved` only records that a
  // row has been written, which is what puts the Edit button back on it.
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const marksBox = useRef<Record<string, HTMLInputElement | null>>({});
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Class tests are separate from the twelve project cycles: the teacher picks a real
  // date, gives the test a title, and uploads marks against every student for that
  // test. The button lives next to "Open student list" on this page.
  const [classTestOpen, setClassTestOpen] = useState(false);
  const [classTestTitle, setClassTestTitle] = useState('');
  const [classTestDate, setClassTestDate] = useState(todayIso());
  // `na` = the student did not sit this test (e.g. joined after the topic was taught); the
  // test is then left out of their report instead of reading as "not marked".
  const [classTestMarks, setClassTestMarks] = useState<Record<string, { marks: string; feedback: string; na?: boolean }>>({});
  const [classTestSaving, setClassTestSaving] = useState(false);
  const [classTestError, setClassTestError] = useState('');
  const [classTestNotice, setClassTestNotice] = useState('');
  const [classTestViewOpen, setClassTestViewOpen] = useState(false);
  const [classTestViewDate, setClassTestViewDate] = useState('');
  const [classTestToDelete, setClassTestToDelete] = useState<Pick<TeacherClassTest, 'id' | 'date' | 'title'> | null>(null);
  const [classTestDeleting, setClassTestDeleting] = useState(false);
  const [classTestDeleteError, setClassTestDeleteError] = useState('');
  const classTestsForEntry = useQuery({ ...teacherClassTestsQuery(user.module, classTestDate), enabled: classTestOpen && !!classTestDate });
  const classTestsForView = useQuery({ ...teacherClassTestsQuery(user.module, classTestViewDate), enabled: classTestViewOpen && !!classTestViewDate });
  const classTestsOnDate = classTestsForEntry.data ?? [];
  // Tapping a test expands its per-student marks list. Only one open at a time.
  const [expandedTestId, setExpandedTestId] = useState<number | null>(null);
  // Which bucket the open test shows: marked, N/A, or absent/leave/not marked.
  const [testViewFilter, setTestViewFilter] = useState<'marked' | 'na' | 'absent'>('marked');
  // Search inside the marks-entry table so a teacher does not have to scroll past the
  // whole roster to reach one student. The View list is unaffected.
  const [classTestSearch, setClassTestSearch] = useState('');

  const load = useCallback(async (target: string) => {
    setLoading(true); setError('');
    try {
      const res = await fetch(`/api/teacher/assessments/month?month=${target}`);
      const data = res.ok ? await res.json() as { month: string; months: string[]; rows: AssessmentMonthRow[] } : null;
      if (data == null) { setError('Could not load this month.'); return; }
      const next: Record<string, { marks: string; feedback: string }> = {};
      const nextSaved: Record<string, boolean> = {};
      for (const record of data.rows) {
        const key = `${record.studentId}:${record.cycle}`;
        next[key] = { marks: record.marks == null ? '' : String(record.marks), feedback: record.feedback ?? '' };
        if (record.marks != null || (record.feedback ?? '').trim() !== '') nextSaved[key] = true;
      }
      setMonthRows(data.rows);
      setMonthMonths(data.months);
      setRows(next);
      setSaved(nextSaved);
    } catch { setError('Could not load this month.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    setNotice('');
    void load(monthKey || todayIso().slice(0, 7));
  }, [monthKey, load]);

  const isAi = user.module === 'ai';
  const isDigitalMarketing = user.module === 'dm';
  const projectPlan = projectPlanForModule(user.module);
  const allProjects = projectPlan.map((entry) => ({
    cycle: entry.cycle,
    label: formatProjectLabel(entry),
  }));
  const previousProject = isDigitalMarketing ? projectPlanForModule(user.module, true).at(-1) : undefined;
  const labelForCycle = (cycle: number) =>
    allProjects.find((project) => project.cycle === cycle)?.label
    ?? (previousProject?.cycle === cycle ? formatProjectLabel(previousProject) : `Project ${cycle}`);
  const durationNote = isDigitalMarketing
    ? "Projects 1–10 run for 15 days. Project 11 runs for 30 days."
    : isAi ? "Projects 4 and 5 run for 30 days. Other projects run for 15 days." : "Every project runs 15 days from the student's joining date.";

  const all = students.data ?? [];
  const query = search.trim().toLowerCase();
  const ready = monthKey !== '' && projectFilter !== '';
  const projectRows = !ready ? []
    : projectFilter === 0 ? [...monthRows].sort((a, b) => a.cycle - b.cycle || a.fullName.localeCompare(b.fullName))
    : monthRows.filter((row) => row.cycle === projectFilter);
  const projectLabel = projectFilter === 0 ? 'All projects' : projectFilter === '' ? '' : labelForCycle(projectFilter);
  const uploadedCount = projectRows.filter((row) => !!row.projectLink).length;
  const notUploadedCount = projectRows.length - uploadedCount;
  const uploadRows = uploadFilter === 'all' ? projectRows
    : projectRows.filter((row) => (uploadFilter === 'uploaded') === !!row.projectLink);
  const shownRows = query === ''
    ? uploadRows
    : uploadRows.filter((row) => {
      const student = all.find((s) => s.id === row.studentId);
      return student ? studentMatches(student, query) : row.fullName.toLowerCase().includes(query) || row.studentId.toLowerCase().includes(query);
    });
  const draft = (key: string) => rows[key] ?? { marks: '', feedback: '' };
  const rowFor = (key: string) => monthRows.find((row) => `${row.studentId}:${row.cycle}` === key);

  const saveOne = async (key: string) => {
    const target = rowFor(key);
    if (!target) return;
    const row = draft(key);
    setSaving(key); setError(''); setNotice('');
    try {
      const res = await fetch('/api/teacher/assessments/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cycle: target.cycle, records: [{ studentId: target.studentId, marks: row.marks === '' ? null : Number(row.marks), feedback: row.feedback }] }),
      });
      if (!res.ok) { setError('Could not save those marks. Try again.'); return; }
      setSaved((v) => ({ ...v, [key]: true }));
      setNotice(`Saved for ${target.fullName} (${target.studentId}) — ${labelForCycle(target.cycle)}.`);
    } catch { setError('Could not save those marks. Try again.'); }
    finally { setSaving(''); }
  };

const [deleteTarget, setDeleteTarget] = useState<{ key: string; label: string } | null>(null);
  const [deletingId, setDeletingId] = useState('');
  // The eye button beside each feedback box opens the whole text read-only: the single-line
  // input cuts long feedback off, and scrolling inside it was the only way to read it.
  const [feedbackTarget, setFeedbackTarget] = useState<{ key: string; label: string } | null>(null);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const { key, label } = deleteTarget;
    const target = rowFor(key);
    if (!target) return;
    setDeletingId(key); setSaving(key); setError(''); setNotice('');
    try {
      const res = await fetch('/api/teacher/assessments', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: target.studentId, cycle: target.cycle }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data?.error ?? 'Could not delete those marks.');
        return;
      }
      setRows((v) => ({ ...v, [key]: { marks: '', feedback: '' } }));
      setSaved((v) => ({ ...v, [key]: false }));
      setDeleteTarget(null);
      setNotice(`Deleted marks for ${label}.`);
    } catch { setError('Could not delete those marks. Try again.'); }
finally { setDeletingId(''); setSaving(''); }
  };

  const saveClassTest = async () => {
    if (!classTestTitle.trim() || !classTestDate) { setClassTestError('Choose a test date and give it a title.'); return; }
    setClassTestSaving(true); setClassTestError(''); setClassTestNotice('');
    try {
      const records = classTestRoster.map((student) => {
        const row = classTestMarks[student.id] ?? { marks: '', feedback: '' };
        if (row.na) return { studentId: student.id, marks: null, feedback: null, notApplicable: true };
        return { studentId: student.id, marks: row.marks === '' ? null : Number(row.marks), feedback: row.feedback };
      });
      const res = await fetch('/api/teacher/class-tests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(classTestId != null ? { id: classTestId } : {}), date: classTestDate, title: classTestTitle.trim(), marks: records }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setClassTestError((data as { error?: string })?.error ?? 'Could not save those marks.'); return; }
      // The form now stands for the saved test, so a second Save updates it instead of
      // making a duplicate.
      const savedId = (data as { id?: number }).id;
      if (typeof savedId === 'number') setClassTestId(savedId);
      const { queryKey } = teacherClassTestsQuery(user.module, classTestDate);
      await queryClient.cancelQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey });
      setClassTestNotice(`Saved marks for ${classTestTitle.trim()} on ${classTestDate}.`);
    } catch { setClassTestError('Could not save those marks. Try again.'); }
    finally { setClassTestSaving(false); }
  };

  const deleteClassTest = async () => {
    if (!classTestToDelete) return;
    const { id, date } = classTestToDelete;
    setClassTestDeleting(true);
    setClassTestDeleteError('');
    try {
      const res = await fetch(`/api/teacher/class-tests/${id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error('Could not delete this test.');
      const { queryKey } = teacherClassTestsQuery(user.module, date);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<TeacherClassTest[]>(queryKey, (tests) => tests?.filter((test) => test.id !== id));
      void queryClient.invalidateQueries({ queryKey });
      setExpandedTestId((current) => current === id ? null : current);
      if (classTestId === id) {
        fillClassTest(null);
        setClassTestError('');
        setClassTestNotice('');
      }
      setClassTestToDelete(null);
    } catch { setClassTestDeleteError('Could not delete this test. Try again.'); }
    finally { setClassTestDeleting(false); }
  };

  // A day can hold several tests (different groups sit different papers). Picking a
  // date lists the tests already saved on it; the form starts as a NEW test, and
  // choosing a saved one from the Test select fills in its title, marks, feedback and
  // N/A so it can be corrected without retyping everyone.
  const [classTestId, setClassTestId] = useState<number | null>(null);
  const fillClassTest = useCallback((test: TeacherClassTest | null) => {
    if (!test) { setClassTestId(null); setClassTestTitle(''); setClassTestMarks({}); return; }
    const next: Record<string, { marks: string; feedback: string; na?: boolean }> = {};
    for (const m of test.marks) next[m.studentId] = { marks: m.marks == null ? '' : String(m.marks), feedback: m.feedback ?? '', na: m.notApplicable === true };
    setClassTestId(test.id);
    setClassTestTitle(test.title);
    setClassTestMarks(next);
  }, []);
  useEffect(() => {
    if (classTestOpen) fillClassTest(null);
  }, [classTestOpen, classTestDate, fillClassTest]);

  // Search inside the class-test marks table: only the matching students render,
  // so a teacher can jump straight to one student's marks without scrolling the
  // whole roster. The View list is unaffected.
  const classTestQuery = classTestSearch.trim().toLowerCase();
  // A student whose last day (left / completed / placed / other) is before the test date
  // is not on the course for that test, so they are neither listed nor sent on save.
  // Tests they did sit (on or before their last day) still show them.
  const classTestRoster = all.filter((student) => !leftBeforeDay(student.leftOn, classTestDate));
  const classTestShown = classTestQuery === ''
    ? classTestRoster
    : classTestRoster.filter((student) => studentMatches(student, classTestQuery));

  return <>
    <PageHeader
      kicker={`Teacher / ${user.module ? moduleNames[user.module] : 'module desk'}`}
      title="Mark Assessment"
      detail="Pick a calendar month: every student whose project falls due in it is listed, with which project it is and its date range from their joining date. Type marks and feedback and press Save."
      action={<div className="flex flex-wrap items-center gap-2"><Button type="button" size="sm" variant="outline" onClick={() => setClassTestOpen(true)} data-testid="button-open-class-test"><BookOpen size={15} /> Class test</Button><Link href="/teacher/students" className="flex items-center gap-2 rounded-lg border border-accent/35 bg-accent/15 px-3 py-2 text-xs font-semibold text-primary hover:bg-accent/30" data-testid="link-assessment-student-list"><Users size={15} /> Open student list</Link></div>}
    />

    <section className="rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-end gap-4">
        <label className="grid gap-1.5 text-sm font-medium">Month
          {/* Radix select, pinned below the trigger: a native <select> flips upward when the
              page has little room underneath, which is what made this list open upwards. */}
          <Select value={monthKey === '' ? undefined : monthKey} onValueChange={(value) => setMonthKey(value)}>
            <SelectTrigger className="h-9 w-48 bg-card" data-testid="select-assessment-month"><SelectValue placeholder="Select month" /></SelectTrigger>
            <SelectContent side="bottom" avoidCollisions={false} className="max-h-72">
              {(monthMonths.length > 0 ? monthMonths : [todayIso().slice(0, 7)]).map((m) => <SelectItem key={m} value={m}>{monthNameFromKey(m)}</SelectItem>)}
            </SelectContent>
          </Select>
        </label>
        <label className="grid gap-1.5 text-sm font-medium">Project
          <Select value={projectFilter === '' ? undefined : String(projectFilter)} onValueChange={(value) => setProjectFilter(Number(value))}>
            <SelectTrigger className={isAi || isDigitalMarketing ? "h-9 w-72 max-w-[80vw] bg-card" : "h-9 w-48 bg-card"} data-testid="select-assessment-project"><SelectValue placeholder="Select project" /></SelectTrigger>
            <SelectContent side="bottom" avoidCollisions={false} className={isDigitalMarketing ? "max-h-72 max-w-[calc(100vw-2rem)]" : "max-h-72"}>
              <SelectItem value="0">All projects{monthKey !== '' ? ` (${monthRows.length})` : ''}</SelectItem>
              {allProjects.map(({ cycle, label }) => (
                <SelectItem key={cycle} value={String(cycle)}>
                  {label}{monthKey !== '' ? ` (${monthRows.filter((row) => row.cycle === cycle).length})` : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <div className="relative ml-auto w-full sm:max-w-md">
          <Search className="absolute left-3 top-2.5 text-muted-foreground" size={15} />
          <Input className="pl-9" placeholder="Search by name, student ID, contact number or email" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="input-search-assessment" />
        </div>
      </div>
      {ready && <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="filter-upload-status">
        <span className="text-xs font-medium text-muted-foreground">Upload status:</span>
        {([['all', `All (${projectRows.length})`], ['uploaded', `Uploaded (${uploadedCount})`], ['not-uploaded', `Not uploaded (${notUploadedCount})`]] as const).map(([value, label]) =>
          <Button key={value} type="button" size="sm" variant={uploadFilter === value ? 'default' : 'outline'} className="h-8" onClick={() => setUploadFilter(value)} data-testid={`button-upload-filter-${value}`}>{label}</Button>)}
      </div>}
      <p className="mt-3 text-xs text-muted-foreground">{durationNote} Projects are listed in the month they fall due. A blank marks box saves as 'not marked' — after saving you get an Edit button on that row.</p>
    </section>

    {!ready && <p className="mt-5 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground" data-testid="status-assessment-pick">Select a month and a project to see the students.</p>}

    {ready && <section className="mt-5 rounded-xl border border-border bg-card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-bold">{projectLabel} due in {monthNameFromKey(monthKey)}</h2>
        <span className="text-xs text-muted-foreground">{shownRows.length} project{shownRows.length === 1 ? '' : 's'}</span>
      </div>

      {loading ? <div className="space-y-3">{[1, 2, 3, 4].map((i) => <div key={i} className="h-14 animate-pulse rounded-md bg-muted" />)}</div>
        : shownRows.length === 0 ? <EmptyState title={projectRows.length === 0 ? (projectFilter === 0 ? 'No projects due this month' : `No ${projectLabel} due this month`) : uploadRows.length === 0 ? (uploadFilter === 'uploaded' ? 'Nobody has uploaded yet' : 'Everyone has uploaded') : 'No matching students'} detail={projectRows.length === 0 ? `Nobody's ${projectFilter === 0 ? 'project' : projectLabel} falls due in ${monthNameFromKey(monthKey)}. Try another month.` : uploadRows.length === 0 ? 'Switch the upload status filter to see the other students.' : 'Try a name, student ID, contact number or email.'} icon={UserRound} />
        : <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm" data-testid="table-assessment">
            <thead>
              <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-2 pr-3 font-semibold">#</th>
                <th className="py-2 pr-3 font-semibold">Student ID</th>
                <th className="py-2 pr-3 font-semibold">Name</th>
                <th className="py-2 pr-3 font-semibold">Project</th>
                <th className="py-2 pr-3 font-semibold">Project Link</th>
                <th className="py-2 pr-3 font-semibold">Marks</th>
                <th className="py-2 pr-3 font-semibold">Feedback</th>
                <th className="sticky right-0 z-10 bg-card py-2 pl-2 font-semibold">Action</th>
              </tr>
            </thead>
            <tbody>
              {shownRows.map((entry, index) => {
                const key = `${entry.studentId}:${entry.cycle}`;
                const student = { id: entry.studentId, fullName: entry.fullName };
                const row = draft(key);
                const isSaved = saved[key] === true;
                const setCell = (patch: Partial<{ marks: string; feedback: string }>) =>
                  setRows((v) => ({ ...v, [key]: { ...row, ...patch } }));
                const link = entry.projectLink;
                const overdue = todayIso() > entry.due;
                return <tr key={key} className="border-b border-border/60">
                  <td className="py-2 pr-3 text-muted-foreground">{index + 1}</td>
                  <td className="py-2 pr-3 font-mono-ui text-xs">{student.id}</td>
                  <td className="py-2 pr-3">
                    <Link href={`/teacher/students/${student.id}`} className="font-semibold hover:underline">{student.fullName}</Link>
                  </td>
                  <td className={`py-2 pr-3 ${isDigitalMarketing ? 'min-w-52 max-w-72' : 'whitespace-nowrap'}`} data-testid={`project-slot-${key}`}>
                    <span className="font-semibold">{labelForCycle(entry.cycle)}</span>
                    <span className="block text-xs text-muted-foreground">{projectWindow(entry)}{overdue ? "" : " · not due yet"}</span>
                  </td>
                  <td className="py-2 pr-3">
                    {link ? (
                      <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline" data-testid={`project-link-${key}`}>
                        <ExternalLink size={14} /> Uploaded
                      </a>
                    ) : (
                      <span className="text-xs text-muted-foreground">Not uploaded</span>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    <Input ref={(node) => { marksBox.current[key] = node; }} className="h-9 w-24" type="number" min={0} max={100} placeholder="Not marked" value={row.marks} onChange={(e) => setCell({ marks: e.target.value })} data-testid={`input-marks-${key}`} />
                  </td>
                  <td className="py-2 pr-3">
                    <span className="flex items-center gap-1">
                      <Input className="h-9 w-44 lg:w-56" placeholder="Short feedback" value={row.feedback} onChange={(e) => setCell({ feedback: e.target.value })} data-testid={`input-feedback-${key}`} />
                      <Button type="button" size="sm" variant="ghost" className="h-9 w-9 shrink-0 p-0" onClick={() => setFeedbackTarget({ key, label: `${student.fullName} (${student.id}) · ${labelForCycle(entry.cycle)}` })} disabled={!row.feedback.trim()} title="See the complete feedback" data-testid={`button-view-feedback-${key}`}>
                        <Eye size={15} />
                      </Button>
                    </span>
                  </td>
<td className="sticky right-0 z-10 whitespace-nowrap bg-card py-2 pl-2 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.15)]">
                     {/* Always one line: the table scrolls sideways rather than letting Delete
                         wrap under the other buttons. */}
                     <span className="flex flex-nowrap items-center gap-1">
                       <Button type="button" size="sm" onClick={() => saveOne(key)} disabled={saving === key || loading} data-testid={`button-save-marks-${key}`}>{saving === key ? 'Saving…' : isSaved ? 'Update' : 'Save'}</Button>
                       {isSaved && <>
                        <Button type="button" size="sm" variant="ghost" onClick={() => {
                          setSaved((v) => ({ ...v, [key]: false }));
                          setNotice(`Editing ${student.id} ${labelForCycle(entry.cycle)} — type the new marks and press Update.`);
                          marksBox.current[key]?.focus();
                        }} className="h-8 w-8 shrink-0 p-0" title="Edit marks" aria-label="Edit marks" data-testid={`button-edit-marks-${key}`}><Pencil size={14} /></Button>
                        <Button type="button" size="sm" variant="ghost" className="h-8 w-8 shrink-0 p-0 text-destructive hover:text-destructive" onClick={() => setDeleteTarget({ key, label: `${student.fullName} (${student.id}) · ${labelForCycle(entry.cycle)}` })} disabled={saving === key || loading || deletingId === key} data-testid={`button-delete-marks-${key}`} title="Delete saved marks">
                          <Trash2 size={14} />
                        </Button>
                      </>}
                    </span>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>}
    </section>}

    {error && <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-assessment-error">{error}</p>}
    {notice && <p className="mt-4 rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-assessment-success">{notice}</p>}

    <Dialog open={deleteTarget != null} onOpenChange={(open) => { if (!open && !deletingId) setDeleteTarget(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete saved marks?</DialogTitle>
          <DialogDescription>
            {deleteTarget ? `Delete saved marks/feedback for ${deleteTarget.label}? This cannot be undone.` : ''}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:justify-end">
          <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)} disabled={!!deletingId}>Cancel</Button>
          <Button type="button" variant="destructive" autoFocus onClick={confirmDelete} disabled={!deleteTarget || !!deletingId} data-testid="button-confirm-delete-marks">
            {deletingId ? 'Deleting…' : 'Delete'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={feedbackTarget != null} onOpenChange={(open) => { if (!open) setFeedbackTarget(null); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Feedback</DialogTitle>
          <DialogDescription>{feedbackTarget ? feedbackTarget.label : ''}</DialogDescription>
        </DialogHeader>
        {feedbackTarget && <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 p-3 text-sm [overflow-wrap:anywhere]" data-testid="text-feedback-popup">
          {draft(feedbackTarget.key).feedback || <span className="text-muted-foreground">No feedback written yet.</span>}
        </div>}
        <DialogFooter className="gap-2 sm:justify-end">
          <Button type="button" variant="outline" onClick={() => setFeedbackTarget(null)} data-testid="button-close-feedback-popup">Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={classTestOpen} onOpenChange={(v) => { if (!v) { setClassTestOpen(false); setClassTestError(''); setClassTestNotice(''); } }}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Class test</DialogTitle>
          <DialogDescription>Pick the test date and give it a title, then enter marks against every student. Tick N/A for a student who did not sit the test (e.g. a new joiner, or one who sat a different paper that day) — it is left out of their report. A day can hold several tests: pick a saved one from Test to edit it, or keep "New test".</DialogDescription>
        </DialogHeader>
        {classTestError && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="status-class-test-error">{classTestError}</p>}
        {classTestNotice && <p className="rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700" data-testid="status-class-test-success">{classTestNotice}</p>}
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1.5 text-sm font-medium">Test date
            <Input type="date" value={classTestDate} onChange={(e) => setClassTestDate(e.target.value)} disabled={classTestSaving} data-testid="input-class-test-date" />
          </label>
          {classTestsOnDate.length > 0 && <label className="grid gap-1.5 text-sm font-medium">Test
            <Select value={classTestId == null ? 'new' : String(classTestId)} onValueChange={(value) => fillClassTest(value === 'new' ? null : classTestsOnDate.find((t) => String(t.id) === value) ?? null)} disabled={classTestSaving}>
              <SelectTrigger className="h-9 w-56 bg-card" data-testid="select-class-test"><SelectValue /></SelectTrigger>
              <SelectContent side="bottom" avoidCollisions={false} className="max-h-72">
                <SelectItem value="new">+ New test on this date</SelectItem>
                {classTestsOnDate.map((t) => <SelectItem key={t.id} value={String(t.id)}>Edit: {t.title}</SelectItem>)}
              </SelectContent>
            </Select>
          </label>}
          <label className="grid gap-1.5 text-sm font-medium flex-1 min-w-[200px]">Title
            <Input placeholder="e.g. Mid-term paper" value={classTestTitle} onChange={(e) => setClassTestTitle(e.target.value)} data-testid="input-class-test-title" />
          </label>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" disabled={classTestSaving} onClick={() => {
              setClassTestViewDate(classTestDate);
              setExpandedTestId(null);
              setClassTestViewOpen(true);
            }}>View</Button>
            <Button type="button" onClick={saveClassTest} disabled={classTestSaving} data-testid="button-save-class-test">{classTestSaving ? 'Saving…' : 'Save marks'}</Button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">{classTestShown.length} of {classTestRoster.length} students</p>
          <div className="relative w-full sm:max-w-md">
            <Search className="absolute left-3 top-2.5 text-muted-foreground" size={15} />
            <Input className="pl-9" placeholder="Search by name, student ID, contact number or email" value={classTestSearch} onChange={(e) => setClassTestSearch(e.target.value)} data-testid="input-search-class-test" />
          </div>
        </div>
        <div className="mt-4 max-h-[60vh] overflow-y-auto">
          <table className="w-full border-collapse text-left text-sm" data-testid="table-class-test">
            <thead>
              <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-2 pr-3 font-semibold">#</th>
                <th className="py-2 pr-3 font-semibold">Student ID</th>
                <th className="py-2 pr-3 font-semibold">Name</th>
                <th className="py-2 pr-3 font-semibold">Marks</th>
                <th className="py-2 pr-3 font-semibold">Feedback</th>
                <th className="py-2 pr-1 font-semibold" title="Did not sit this test — left out of the student's report">N/A</th>
              </tr>
            </thead>
            <tbody>
              {classTestShown.map((student, index) => {
                const row = classTestMarks[student.id] ?? { marks: '', feedback: '' };
                const na = row.na === true;
                return <tr key={student.id} className={`border-b border-border/60 ${na ? 'bg-muted/40' : ''}`}>
                  <td className="py-2 pr-3 text-muted-foreground">{index + 1}</td>
                  <td className="py-2 pr-3 font-mono-ui text-xs">{student.id}</td>
                  <td className="py-2 pr-3">
                    <span className={na ? 'text-muted-foreground line-through' : ''}>{student.fullName}</span>
                  </td>
                  <td className="py-2 pr-3"><Input className="h-9 w-24" type="number" min={0} max={100} step="any" placeholder={na ? 'N/A' : 'Not marked'} value={na ? '' : row.marks} disabled={na} onChange={(e) => setClassTestMarks((v) => ({ ...v, [student.id]: { ...row, marks: e.target.value } }))} data-testid={`input-class-test-marks-${student.id}`} /></td>
                  <td className="py-2 pr-3"><Input className="h-9" placeholder={na ? 'Did not sit this test' : 'Short feedback'} value={na ? '' : row.feedback} disabled={na} onChange={(e) => setClassTestMarks((v) => ({ ...v, [student.id]: { ...row, feedback: e.target.value } }))} data-testid={`input-class-test-feedback-${student.id}`} /></td>
                  <td className="py-2 pr-1">
                    <input type="checkbox" className="h-4 w-4 cursor-pointer accent-amber-600" checked={na} onChange={() => setClassTestMarks((v) => ({ ...v, [student.id]: { ...row, na: !na } }))} title="Did not sit this test" aria-label={`${student.fullName} did not sit this test`} data-testid={`checkbox-class-test-na-${student.id}`} />
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>

    <Dialog open={classTestViewOpen} onOpenChange={setClassTestViewOpen}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Class tests</DialogTitle>
          <DialogDescription>Choose a date and open a test to see its marks.</DialogDescription>
        </DialogHeader>
        <label className="grid w-fit gap-1.5 text-sm font-medium">Test date
          <Input type="date" value={classTestViewDate} onChange={(e) => {
            setClassTestViewDate(e.target.value);
            setExpandedTestId(null);
          }} data-testid="input-class-test-view-date" />
        </label>
        {!classTestViewDate ? <p className="text-sm text-muted-foreground">Select a test date.</p>
          : classTestsForView.isLoading ? <div className="space-y-3" role="status" aria-label="Loading class tests">{[1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-md bg-muted" />)}</div>
          : classTestsForView.isError && !classTestsForView.data ? <p role="alert" className="text-sm text-destructive">Could not load class tests for this date.</p>
          : !classTestsForView.data?.length ? <p className="text-sm text-muted-foreground">No class tests recorded for this date.</p>
          : <div className="max-h-[60vh] space-y-2 overflow-y-auto">
            {classTestsForView.data.map((test) => {
              const expanded = expandedTestId === test.id;
              // Three buckets: Marked (has marks), N/A (did not sit this test), and
              // Absent = everyone else — absent, on leave, or never marked. Enrolled students
              // with no row at all for this test (joined on or before its date) count as
              // "Not marked" there too, so nobody silently drops out of the list.
              const testDay = String(test.date).slice(0, 10);
              // Students who had already left the course before this test are not
              // counted as absent for it.
              const leftById = new Map(all.map((s) => [s.id, s.leftOn ?? null]));
              const goneBefore = (studentId: string) => leftBeforeDay(leftById.get(studentId), testDay);
              const unrecorded = all
                .filter((s) => !test.marks.some((m) => m.studentId === s.id) && joinedOn(s.dateOfJoining) <= testDay && !leftBeforeDay(s.leftOn, testDay))
                .map((s) => ({ studentId: s.id, studentName: s.fullName, marks: null as number | null, feedback: null as string | null, notApplicable: false, enteredAt: null as string | null }));
              const buckets = {
                marked: test.marks.filter((m) => !m.notApplicable && m.marks != null),
                na: test.marks.filter((m) => m.notApplicable && !goneBefore(m.studentId)),
                absent: [...test.marks.filter((m) => !m.notApplicable && m.marks == null && !goneBefore(m.studentId)), ...unrecorded],
              };
              const open = (filter: typeof testViewFilter) => {
                if (expanded && testViewFilter === filter) { setExpandedTestId(null); return; }
                setTestViewFilter(filter); setExpandedTestId(test.id);
              };
              const chip = (filter: typeof testViewFilter, label: string, tone: string) =>
                <button type="button" onClick={() => open(filter)} className={`rounded-full px-2.5 py-1 text-[11px] font-bold transition ${expanded && testViewFilter === filter ? tone : 'bg-muted text-muted-foreground hover:bg-muted/70'}`} data-testid={`button-class-test-${filter}-${test.id}`}>{label} ({buckets[filter].length})</button>;
              const rows = buckets[testViewFilter];
              return <div key={test.id} className="overflow-hidden rounded-lg border border-border">
                <div className="flex w-full flex-wrap items-center justify-between gap-3 bg-card px-4 py-3">
                  <button type="button" onClick={() => open('marked')} className="min-w-0 flex-1 text-left">
                    <p className="font-mono-ui text-sm font-semibold">{test.date}</p>
                    <p className="truncate text-sm text-muted-foreground">{test.title}</p>
                  </button>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {chip('marked', 'Marked', 'bg-primary text-primary-foreground')}
                    {chip('na', 'N/A', 'bg-amber-500 text-white')}
                    {chip('absent', 'Absent', 'bg-destructive text-destructive-foreground')}
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive" title="Delete test" aria-label={`Delete ${test.title} on ${testDay}`} onClick={() => {
                      setClassTestDeleteError('');
                      setClassTestToDelete({ id: test.id, date: testDay, title: test.title });
                    }} data-testid={`button-delete-class-test-${test.id}`}><Trash2 size={15} /></Button>
                    <ChevronDown size={14} className={`text-muted-foreground transition-transform ${expanded ? 'rotate-180' : ''}`} />
                  </div>
                </div>
                {expanded && <div className="border-t border-border bg-card/60 px-4 py-3">
                  {rows.length === 0 ? <p className="text-sm text-muted-foreground">{testViewFilter === 'marked' ? 'No marks uploaded for this test yet.' : testViewFilter === 'na' ? 'No student is N/A for this test.' : 'Nobody is absent, on leave or unmarked.'}</p>
                    : <table className="w-full border-collapse text-left text-sm" data-testid={`table-class-test-marks-${test.id}`}>
                        <thead>
                          <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                            <th className="py-1.5 pr-3 font-semibold">Student ID</th>
                            <th className="py-1.5 pr-3 font-semibold">Name</th>
                            <th className="py-1.5 pr-3 font-semibold">Marks</th>
                            <th className="py-1.5 pr-3 font-semibold">Feedback</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((m) => <tr key={m.studentId} className="border-b border-border/40">
                            <td className="py-1.5 pr-3 font-mono-ui text-xs text-muted-foreground">{m.studentId}</td>
                            <td className="py-1.5 pr-3 font-semibold">{m.studentName}</td>
                            <td className="py-1.5 pr-3">{m.notApplicable ? <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-700">N/A</span> : m.marks == null ? <span className="text-xs text-muted-foreground">—</span> : <span className="font-semibold">{m.marks}</span>}</td>
                            <td className="py-1.5 pr-3 text-muted-foreground">{m.notApplicable ? 'Did not sit this test' : m.feedback?.trim() ? m.feedback : m.marks == null ? 'Not marked' : '—'}</td>
                          </tr>)}
                        </tbody>
                      </table>}
                </div>}
              </div>;
            })}
          </div>}
        <DialogFooter className="gap-2 sm:justify-end">
          <Button type="button" variant="outline" onClick={() => setClassTestViewOpen(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={classTestToDelete != null} onOpenChange={(open) => { if (!open && !classTestDeleting) setClassTestToDelete(null); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete class test?</DialogTitle>
          <DialogDescription>
            {classTestToDelete && `Delete “${classTestToDelete.title}” on ${classTestToDelete.date} and all its saved marks and feedback? This cannot be undone.`}
          </DialogDescription>
        </DialogHeader>
        {classTestDeleteError && <p role="alert" className="text-sm text-destructive">{classTestDeleteError}</p>}
        <DialogFooter className="gap-2 sm:justify-end">
          <Button type="button" variant="outline" disabled={classTestDeleting} onClick={() => setClassTestToDelete(null)}>Cancel</Button>
          <Button type="button" variant="destructive" disabled={classTestDeleting} onClick={deleteClassTest} data-testid="button-confirm-delete-class-test">{classTestDeleting ? 'Deleting…' : 'Delete test'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

function TeacherAssessmentFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <AssessmentRegisterPage user={user} /> : null;
}

function TeacherStudentListFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <TeacherStudentListPage user={user} /> : null;
}

function TeacherPageFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <TeacherPage user={user} /> : null;
}

function ModulePanel({ panel, loginAllowed = true }: { panel: Module; loginAllowed?: boolean }) {
  const { data: user, isLoading } = useCurrentUser('teacher');
  const [, setLocation] = useLocation();
  const login = useLogin({ request: { responseType: 'json' } });
  const branches = useBranches();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  if (isLoading && !loginAllowed) return <LoadingScreen label="Opening your workspace" />;
  if (user?.role === 'teacher' && user.module === panel) return <Shell user={user}><TeacherPage user={user} /></Shell>;
  // /admin/<module> is a legacy URL: an already-signed-in module owner still reaches
  // their desk, but anyone else gets the 404 — the login form now lives only at /<code>.
  if (!loginAllowed) return <PageDoesNotExist />;

  const handleSignIn = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    login.mutate({ data: { role: 'teacher', identifier, password } }, {
      onSuccess: (signInUser) => finishSignIn(signInUser, setLocation),
      onError: (err) => setError(loginErrorMessage(err)),
    });
  };

  // The artwork shows the module names of the branch this desk belongs to, read
  // off the public catalog this page already loads. Before the catalog lands we
  // fall back to a single layer with this module's own name.
  const branchModules = branches?.find((b) => b.modules.some((m) => m.id === panel))?.modules ?? [];
  let illustrationNames = [moduleNames[panel]];
  let illustrationIndex = 0;
  if (branchModules.length > 0 && branchModules.length <= 3) {
    illustrationNames = branchModules.map((m) => m.name);
    illustrationIndex = Math.max(0, branchModules.findIndex((m) => m.id === panel));
  } else if (branchModules.length > 3) {
    const current = branchModules.find((m) => m.id === panel);
    const others = branchModules.filter((m) => m.id !== panel).slice(0, 2);
    illustrationNames = [current?.name ?? moduleNames[panel], ...others.map((m) => m.name)];
    illustrationIndex = 0;
  }

  // A module desk keeps its own identity: the purple module theme and the module-name
  // badge, not the branch's green/indigo skin. Otherwise /<module-code> is
  // indistinguishable from the branch login page.
  const loginTheme: LoginThemeKey = 'module';
  const moduleTitle = branchModules.find((m) => m.id === panel)?.name ?? moduleNames[panel] ?? panel;

  return <AuthShell theme={loginTheme} moduleNames={illustrationNames} currentIndex={illustrationIndex} heading={`Sign in to your ${moduleTitle} desk`} subtitle="Access and manage your module workspace." badgeText={moduleTitle} badgeIcon={Box}>
    <form onSubmit={handleSignIn}>
      <AuthField label="Owner ID" icon={UserRound} type="text" value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder={LOGIN_THEMES[loginTheme as LoginThemeKey].idPlaceholder} autoComplete="username" required data-testid={`input-panel-identifier-${panel}`} />
      <AuthPasswordField label="Password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={LOGIN_THEMES[loginTheme as LoginThemeKey].passwordPlaceholder} autoComplete="current-password" required data-testid={`input-panel-password-${panel}`} toggleTestId={`button-toggle-panel-pwd-${panel}`} />
      {error && <p className="auth-error" data-testid={`status-panel-error-${panel}`}>{error}</p>}
      <button type="submit" className="auth-button" disabled={login.isPending} data-testid={`button-panel-login-${panel}`}>{login.isPending ? 'Signing in…' : LOGIN_THEMES[loginTheme as LoginThemeKey].buttonLabel} <ArrowRight size={18} /></button>
    </form>
  </AuthShell>;
}

function ModulePanelRoute() {
  const params = useParams<{ panel: string }>();
  const raw = (params.panel ?? '').toLowerCase();
  const catalog = useCatalogModules();
  const valid = catalog.some((m) => m.key === raw) || (modules as readonly string[]).includes(raw);
  if (!valid) return <PageDoesNotExist />;
  return <ModulePanel panel={raw as Module} loginAllowed={false} />;
}

function AdminBranchModuleRoute() {
  const params = useParams<{ branchId: string; module: string }>();
  const branchId = Number(params.branchId);
  const catalog = useCatalogModules();
  const moduleKey = params.module as Module;
  const meta = catalog.find((m) => m.key === moduleKey);
  if (!meta) return <><PageHeader kicker="Admin / module" title="Module not found." detail="That module does not exist." /></>;
  return <ModuleDetailPage branchId={branchId} />;
}

function AdminBranchModuleReportRoute() {
  const params = useParams<{ branchId: string; module: string }>();
  const branchId = Number(params.branchId);
  const catalog = useCatalogModules();
  const moduleKey = params.module as Module;
  const meta = catalog.find((m) => m.key === moduleKey);
  if (!meta) return <><PageHeader kicker="Admin / module report" title="Module not found." detail="That module does not exist." /></>;
  return <AdminModuleReportPage branchId={branchId} />;
}

// The only entry point for branch and module logins: a shared, random /<code>. The code
// is resolved through the Supabase function (falling back to the API), and an unknown or
// retired code shows the same plain 404 — never a name.
function LoginCodeRoute() {
  const params = useParams<{ code: string }>();
  const raw = (params.code ?? '').toLowerCase();
  const [state, setState] = useState<{ status: 'loading' | 'found' | 'missing' | 'error'; data: ResolvedLoginCode | null }>({ status: 'loading', data: null });
  useEffect(() => {
    let alive = true;
    setState({ status: 'loading', data: null });
    void resolveLoginCode(raw).then((data) => {
      if (alive) setState({ status: data ? 'found' : 'missing', data });
    }).catch(() => { if (alive) setState({ status: 'error', data: null }); });
    return () => { alive = false; };
  }, [raw]);
  if (state.status === 'loading') return <LoadingScreen label="Opening your workspace" />;
  if (state.status === 'error') return <ConnectionError retry={() => window.location.reload()} />;
  if (state.status === 'missing' || !state.data) return <PageDoesNotExist />;
  if (state.data.type === 'branch') return <BranchLoginPage branch={{ id: Number(state.data.id), name: state.data.name }} />;
  return <ModulePanel panel={state.data.id as Module} />;
}

function StudentPageFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <StudentPage user={user} /> : null;
}

function StudentClassTestsFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <StudentClassTestsPage /> : null;
}

function StudentProfileFromRoute() {
  const { data: user } = useCurrentUser();
  return user ? <StudentProfilePage user={user} /> : null;
}

function App() {
  return <QueryClientProvider client={queryClient}><TooltipProvider><WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}><Router /></WouterRouter><Toaster /></TooltipProvider></QueryClientProvider>;
}

export default App;


