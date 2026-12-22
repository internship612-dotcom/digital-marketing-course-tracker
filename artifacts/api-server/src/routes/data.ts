import { projectPlanForModule, projectSchedule } from '../lib/project-plan';
import { Router, type IRouter, type Request } from "express";
import { randomInt } from "node:crypto";
import { PDFParse } from "pdf-parse";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  announcementsTable,
  assessmentsTable,
  attendanceTable,
  branchesTable,
  calendarEventsTable,
  classTestMarksTable,
  classTestsTable,
  courseDocumentsTable,
  db,
  modulesCatalog,
  moduleClassCancellationsTable,
  projectSubmissionsTable,
  sessionsTable,
  studentsTable,
  teachersTable,
} from "@workspace/db";
import {
  AdminSummary,
  AttendanceBulkInput,
  AttendanceReport,
  AssessmentBulkInput,
  AssessmentReport,
  CreateTeacherBody,
  CreateTeacherResponse,
  DeleteTeacherParams,
  GetAdminSummaryResponse,
  GetStudentAssessmentReportResponse,
  GetStudentAttendanceReportResponse,
  GetTeacherAssessmentsQueryParams,
  GetTeacherAssessmentsResponse,
  GetTeacherAttendanceQueryParams,
  GetTeacherAttendanceResponse,
  ListAllAssessmentsResponse,
  ListAllAttendanceResponse,
  ListStudentsQueryParams,
  ListStudentsResponse,
  ListTeachersResponse,
  ListTeacherStudentsQueryParams,
  ListTeacherStudentsResponse,
  CreateStudentBody,
  CreateStudentResponse,
  GetStudentParams,
  GetStudentResponse,
  UpdateStudentBody,
  UpdateStudentPasswordBody,
  UpdateStudentPasswordParams,
  SaveTeacherAssessmentsBody,
  SaveTeacherAssessmentsResponse,
  SaveTeacherAttendanceBody,
  SaveTeacherAttendanceResponse,
  UpdateTeacherBody,
  UpdateTeacherParams,
  UpdateTeacherResponse,
} from "@workspace/api-zod";
import {
  ADMIN_SUPABASE_EMAIL,
  hashPassword,
  nextStudentId,
  normalizeEmail,
  requireRole,
  supabasePasswordGrant,
  verifyPassword,
} from "../lib/auth";
import { logger } from "../lib/logger";

const router: IRouter = Router();
// Editing or deleting a branch/module is sensitive, so the API re-checks the admin's own
// password server-side before it will run. The admin's real credential lives in Supabase
// (the `admins` table is only a mapping target), so this asks Supabase for a password
// grant with the same account the browser confirmed with. There is deliberately NO local
// hash fallback: a destructive change must fail closed when the identity service cannot
// be reached rather than accept a weaker local credential.
//
// `field` lets a route read the confirmation from a different body key when its own
// `password` field already means something else (the branch credential route's `password`
// is the new desk password, so it sends the admin's check under `adminPassword`).
async function adminPasswordConfirmed(req: Request, field = "password"): Promise<boolean> {
  const raw = req.body as Record<string, unknown> | undefined;
  const password = typeof raw?.[field] === "string" ? (raw[field] as string) : "";
  if (!password) return false;
  const email = req.auth?.email ?? ADMIN_SUPABASE_EMAIL;
  return (await supabasePasswordGrant(email, password)) != null;
}
const DEFAULT_WEEKS = 12;
const DEFAULT_CYCLES = 6;
// A module is an admin-defined row in the modules catalog, scoped by branch. Historical
// student/teacher/attendance rows still carry the old 'ai'/'dm'/'sm' text keys — those were
// the seed rows inserted at migration time, so "text key" and "module" are the same thing.
type Module = string;

// Source of truth for the module id set at request time: the catalog, not a hardcoded list.
async function validModuleIds(): Promise<string[]> {
  try {
    const rows = await db.select({ id: modulesCatalog.id }).from(modulesCatalog);
    return rows.map((row) => row.id);
  } catch {
    return ["ai", "dm", "sm"];
  }
}

async function isValidModule(id: string): Promise<boolean> {
  return (await validModuleIds()).includes(id);
}

// Modules a given student can see: only those inside their own branch. Students that
// predate the branch column read as the seed Zedking branch (migration backfilled it),
// so "null branchId" is treated as Zedking.
async function studentModuleKeys(studentId: string): Promise<string[]> {
  const [row] = await db
    .select({ branchId: studentsTable.branchId })
    .from(studentsTable)
    .where(eq(studentsTable.id, studentId))
    .limit(1);
  const branchId = row?.branchId ?? null;
  if (branchId == null) {
    const rows = await db
      .select({ id: modulesCatalog.id })
      .from(modulesCatalog)
      .innerJoin(branchesTable, eq(modulesCatalog.branchId, branchesTable.id))
      .where(eq(branchesTable.name, "Zedking"));
    return rows.map((r) => r.id);
  }
  const rows = await db
    .select({ id: modulesCatalog.id })
    .from(modulesCatalog)
    .where(eq(modulesCatalog.branchId, branchId));
  return rows.map((r) => r.id);
}

async function branchModuleIds(branchId: number): Promise<string[]> {
  const rows = await db
    .select({ id: modulesCatalog.id })
    .from(modulesCatalog)
    .where(eq(modulesCatalog.branchId, branchId));
  return rows.map((r) => r.id);
}

// `/<code>` is a public sign-in URL: the code has to be safe to put in a path and must not
// shadow an existing route, or a branch could claim `/admin` and land on its own desk
// instead. Codes are unique across BOTH branches and modules (one namespace, one URL), so
// the checks below look in both tables before accepting one.
const LOGIN_CODE_RE = /^[a-z0-9-]{4,24}$/;
const LOGIN_CODE_RESERVED = new Set([
  "admin",
  "student",
  "teacher",
  "branch",
  "login",
  "logout",
  "signup",
  "signin",
  "register",
  "api",
  "assets",
  "static",
  "dashboard",
  "module",
  "modules",
  "settings",
  "documents",
  "announcements",
  "students",
  "panel-logins",
  "branches",
  "project",
  "profile",
  "attendance",
  "assessment",
  "reports",
  "report",
  "home",
  "catalog",
  "healthz",
]);
const LOGIN_CODE_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function randomLoginCode(length = 8): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += LOGIN_CODE_ALPHABET[randomInt(LOGIN_CODE_ALPHABET.length)];
  return out;
}

async function loginCodeInUse(code: string, exclude: { branchId?: number; moduleId?: string }): Promise<boolean> {
  const branchWhere =
    exclude.branchId != null
      ? and(eq(branchesTable.loginCode, code), ne(branchesTable.id, exclude.branchId))
      : eq(branchesTable.loginCode, code);
  const [branch] = await db.select({ id: branchesTable.id }).from(branchesTable).where(branchWhere).limit(1);
  if (branch) return true;

  const moduleWhere =
    exclude.moduleId != null
      ? and(eq(modulesCatalog.loginCode, code), ne(modulesCatalog.id, exclude.moduleId))
      : eq(modulesCatalog.loginCode, code);
  const [mod] = await db.select({ id: modulesCatalog.id }).from(modulesCatalog).where(moduleWhere).limit(1);
  return Boolean(mod);
}

// Blank input means "generate one". An explicit one is validated and must be free, rather
// than silently suffixed, so the URL a desk was told about is the URL it keeps.
async function resolveRequestedLoginCode(
  raw: unknown,
  exclude: { branchId?: number; moduleId?: string },
): Promise<{ code: string } | { status: number; error: string }> {
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (text) {
    if (!LOGIN_CODE_RE.test(text)) {
      return { status: 400, error: "Login code must be 4-24 characters: lowercase letters, numbers and dashes only." };
    }
    if (LOGIN_CODE_RESERVED.has(text)) {
      return { status: 400, error: "That login code is reserved. Choose another." };
    }
    if (await loginCodeInUse(text, exclude)) {
      return { status: 409, error: "That login code is already in use. Choose another." };
    }
    return { code: text };
  }
  for (let i = 0; i < 50; i += 1) {
    const candidate = randomLoginCode();
    if (LOGIN_CODE_RESERVED.has(candidate)) continue;
    if (!(await loginCodeInUse(candidate, exclude))) return { code: candidate };
  }
  return { status: 500, error: "Could not generate a login code. Try again." };
}

function moduleLabel(module: Module): string {
  return module === "ai"
    ? "AI"
    : module === "dm"
      ? "Digital Marketing"
      : "Social Media";
}

// One catalog insert shared by the admin and the branch desk. The desk name (slug) is the
// URL segment the module opens on after the slash, so an explicit one must be free: a
// silent suffix would open a desk at a URL nobody typed. Blank keeps the old behaviour of
// building the slug from the name and suffixing on collision.
async function createModuleRow(branchId: number, name: string, slug: string | null, requestedLoginCode?: unknown) {
  const [branch] = await db
    .select({ id: branchesTable.id })
    .from(branchesTable)
    .where(eq(branchesTable.id, branchId))
    .limit(1);
  if (!branch) return { status: 404, error: "Branch not found." };

  let candidate: string;
  if (slug) {
    const cleaned = slug.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (!cleaned) {
      return { status: 400, error: "Desk name can only use letters, numbers and dashes." };
    }
    const [exists] = await db
      .select({ id: modulesCatalog.id })
      .from(modulesCatalog)
      .where(eq(modulesCatalog.id, cleaned))
      .limit(1);
    if (exists) return { status: 409, error: "That desk name is already in use." };
    candidate = cleaned;
  } else {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "module";
    candidate = base;
    let n = 2;
    for (;;) {
      const [exists] = await db
        .select({ id: modulesCatalog.id })
        .from(modulesCatalog)
        .where(eq(modulesCatalog.id, candidate))
        .limit(1);
      if (!exists) break;
      candidate = `${base}-${n++}`;
    }
  }

  const code = await resolveRequestedLoginCode(requestedLoginCode, {});
  if ("error" in code) return code;

  const [mod] = await db
    .insert(modulesCatalog)
    .values({ id: candidate, branchId, name, loginCode: code.code })
    .returning();
  return { mod };
}

function studentView(student: typeof studentsTable.$inferSelect) {
  return {
    id: student.id,
    fullName: student.fullName,
    fathersName: student.fathersName,
    course: student.course,
    dateOfJoining: student.dateOfJoining,
    admissionDate: student.admissionDate ?? student.dateOfJoining,
    contactNumber: student.contactNumber,
    email: student.email,
    registrationDate: student.registrationDate.toISOString(),
    branchId: student.branchId ?? null,
    photo: student.photo,
    remark: student.remark,
    address: student.address,
    guardianContact: student.guardianContact,
    leftOn: student.leftOn ?? null,
    leftReason: student.leftReason ?? null,
  };
}

function validAdmissionDate(value: string | undefined): boolean {
  if (value === undefined) return true;
  const date = new Date(`${value}T00:00:00Z`);
  return !value.startsWith("0000-") && Number.isFinite(date.getTime()) && isoDay(date) === value;
}

function teacherStudentScope(req: Request): SQL | undefined {
  if (req.auth?.role !== "teacher") return undefined;
  return sql`COALESCE(${studentsTable.branchId}, (SELECT id FROM branches WHERE name = 'Zedking')) =
    (SELECT branch_id FROM modules WHERE id = ${req.auth.module ?? ""})`;
}

// A student who has left the course (passout / dropout / other) and whose last day is
// before `day`. They stay on the roster and in their record, but drop out of the
// day-to-day lists and counts from the day after they left.
function hasLeftBefore(student: { leftOn?: string | null }, day: string): boolean {
  return Boolean(student.leftOn) && String(student.leftOn) < day;
}

// Optional free text: an empty box is stored as nothing rather than "".
function optionalText(value: unknown): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text === "" ? null : text;
}

function attendanceView(
  record: typeof attendanceTable.$inferSelect,
  studentName?: string,
  teacherName?: string | null,
) {
  return {
    studentId: record.studentId,
    studentName: studentName ?? "",
    module: record.module,
    week: record.week,
    status: record.status,
    recordedBy: teacherName ?? null,
  };
}

function dayView(record: typeof attendanceTable.$inferSelect) {
  return {
    studentId: record.studentId,
    week: record.week,
    status: record.status,
    mon: record.mon,
    tue: record.tue,
    wed: record.wed,
    thu: record.thu,
    fri: record.fri,
    sat: record.sat,
  };
}

function assessmentView(
  record: typeof assessmentsTable.$inferSelect,
  studentName?: string,
) {
  return {
    studentId: record.studentId,
    studentName: studentName ?? "",
    module: record.module,
    cycle: record.cycle,
    marks: record.marks,
    feedback: record.feedback,
    projectName: record.projectName,
    enteredAt: record.enteredAt?.toISOString() ?? null,
  };
}

router.get(
  "/admin/summary",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const [students] = await db.select({ value: count() }).from(studentsTable);
    const [teachers] = await db.select({ value: count() }).from(teachersTable);
    const [attendance] = await db
      .select({ value: count() })
      .from(attendanceTable);
    const [assessments] = await db
      .select({ value: count() })
      .from(assessmentsTable);
    const grouped = await db
      .select({ module: studentsTable.course, value: count() })
      .from(studentsTable)
      .groupBy(studentsTable.course);
    const summary = {
      studentCount: Number(students.value),
      teacherCount: Number(teachers.value),
      attendanceCount: Number(attendance.value),
      assessmentCount: Number(assessments.value),
      moduleCounts: Object.fromEntries(
        grouped.map((row) => [row.module, Number(row.value)]),
      ),
    };
    res.json(GetAdminSummaryResponse.parse(summary));
  },
);

router.get(
  "/admin/teachers",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const teachers = await db
      .select()
      .from(teachersTable)
      .orderBy(asc(teachersTable.displayName));
    res.json(
      ListTeachersResponse.parse(
        teachers.map((teacher) => ({
          id: teacher.id,
          username: teacher.username,
          module: teacher.module,
          displayName: teacher.displayName,
          plainPassword: teacher.plainPassword ?? null,
        })),
      ),
    );
  },
);

router.post(
  "/admin/teachers",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const parsed = CreateTeacherBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter valid teacher details." });
      return;
    }
    const username = parsed.data.username.trim();

    // A module may hold several logins, so only the username has to be free.
    // A create never touches the module's existing logins.
    const [usernameTaken] = await db
      .select({ id: teachersTable.id })
      .from(teachersTable)
      .where(eq(teachersTable.username, username))
      .limit(1);
    if (usernameTaken) {
      res.status(409).json({ error: "That username is already in use." });
      return;
    }

    try {
      const [teacher] = await db
        .insert(teachersTable)
        .values({
          username,
          passwordHash: await hashPassword(parsed.data.password),
          module: parsed.data.module,
          displayName: parsed.data.displayName.trim(),
          plainPassword: parsed.data.password,
        })
        .returning();
      res
        .status(201)
        .json(
          CreateTeacherResponse.parse({
            id: teacher.id,
            username: teacher.username,
            module: teacher.module,
            displayName: teacher.displayName,
            plainPassword: teacher.plainPassword ?? null,
          }),
        );
    } catch {
      res.status(400).json({ error: "Could not create this login." });
    }
  },
);

router.patch(
  "/admin/teachers/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const params = UpdateTeacherParams.safeParse(req.params);
    const body = UpdateTeacherBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter valid teacher details." });
      return;
    }
    const values: Partial<typeof teachersTable.$inferInsert> = {};
    if (body.data.username !== undefined) values.username = body.data.username.trim();
    if (body.data.displayName !== undefined) {
      values.displayName = body.data.displayName.trim();
    }
    if (body.data.module !== undefined) values.module = body.data.module;
    if (body.data.password !== undefined) {
      values.passwordHash = await hashPassword(body.data.password);
      values.plainPassword = body.data.password;
    }

    // Editing a login must never take over another owner's username.
    if (values.username !== undefined) {
      const [usernameTaken] = await db
        .select({ id: teachersTable.id })
        .from(teachersTable)
        .where(
          and(
            eq(teachersTable.username, values.username),
            ne(teachersTable.id, params.data.id),
          ),
        )
        .limit(1);
      if (usernameTaken) {
        res.status(409).json({ error: "That username is already in use." });
        return;
      }
    }

    try {
      const [teacher] = await db
        .update(teachersTable)
        .set(values)
        .where(eq(teachersTable.id, params.data.id))
        .returning();
      if (!teacher) {
        res.status(404).json({ error: "Teacher not found." });
        return;
      }
      res.json(
        UpdateTeacherResponse.parse({
          id: teacher.id,
          username: teacher.username,
          module: teacher.module,
          displayName: teacher.displayName,
          plainPassword: teacher.plainPassword ?? null,
        }),
      );
    } catch {
      res.status(400).json({ error: "Could not save this login." });
    }
  },
);

router.delete(
  "/admin/teachers/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const params = DeleteTeacherParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "Invalid teacher." });
      return;
    }
    const deleted = await db
      .delete(teachersTable)
      .where(eq(teachersTable.id, params.data.id))
      .returning({ id: teachersTable.id });
    if (!deleted[0]) {
      res.status(404).json({ error: "Teacher not found." });
      return;
    }
    res.sendStatus(204);
  },
);

router.get(
  "/admin/students",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const parsed = ListStudentsQueryParams.safeParse(req.query);
    const search = parsed.success ? parsed.data.search?.trim() : undefined;
    const students = await db
      .select()
      .from(studentsTable)
      .where(
        search
          ? or(
              ilike(studentsTable.fullName, `%${search}%`),
              ilike(studentsTable.email, `%${search}%`),
              ilike(studentsTable.id, `%${search}%`),
            )
          : undefined,
      )
      .orderBy(asc(studentsTable.fullName));
    res.json(ListStudentsResponse.parse(students.map(studentView)));
  },
);

router.post(
  "/admin/students",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const parsed = CreateStudentBody.safeParse(req.body);
    if (!parsed.success || !validAdmissionDate(parsed.data.admissionDate)) {
      res.status(400).json({ error: "Please complete all student fields correctly." });
      return;
    }
    const data = parsed.data;
    const email = normalizeEmail(data.email);
    const [existing] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .where(eq(studentsTable.email, email))
      .limit(1);
    if (existing) {
      res.status(400).json({ error: "An account with this email already exists." });
      return;
    }
    const [lastStudent] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .orderBy(desc(studentsTable.registrationDate))
      .limit(1);
    const branchId = data.branchId ?? null;
    if (branchId != null) {
      const [branch] = await db
        .select({ id: branchesTable.id })
        .from(branchesTable)
        .where(eq(branchesTable.id, branchId))
        .limit(1);
      if (!branch) {
        res.status(400).json({ error: "Selected branch not found." });
        return;
      }
    }
    const [student] = await db
      .insert(studentsTable)
      .values({
        id: nextStudentId(lastStudent?.id),
        fullName: data.fullName.trim(),
        fathersName: data.fathersName.trim(),
        course: data.course.trim(),
        dateOfJoining: data.dateOfJoining.toISOString().slice(0, 10),
        admissionDate: data.admissionDate ?? data.dateOfJoining.toISOString().slice(0, 10),
        contactNumber: data.contactNumber.trim(),
        email,
        address: optionalText(data.address),
        guardianContact: optionalText(data.guardianContact),
        passwordHash: await hashPassword(data.password),
        plainPassword: data.password,
        branchId,
      })
      .returning();
    res.status(201).json(CreateStudentResponse.parse(studentView(student)));
  },
);

// The student list on both portals shows one attendance icon and one marks icon per
// student, so each portal needs a cheap "who has anything recorded" lookup. The
// teacher version is module-scoped (/teacher/overview/students); this admin version
// counts a student as covered when ANY module has touched them.
// Registered ahead of /admin/students/:id so "status" is not read as a student id.
router.get(
  "/admin/students/status",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    res.json(await buildStatus(await validModuleIds()));
  },
);

router.get(
  "/admin/students/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const params = GetStudentParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "Invalid student." });
      return;
    }
    const [student] = await db
      .select()
      .from(studentsTable)
      .where(eq(studentsTable.id, params.data.id))
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(GetStudentResponse.parse(studentView(student)));
  },
);

router.delete(
  "/admin/students/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const params = GetStudentParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: "Invalid student." });
      return;
    }
    const deleted = await db
      .delete(studentsTable)
      .where(eq(studentsTable.id, params.data.id))
      .returning({ id: studentsTable.id });
    if (!deleted[0]) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    await db
      .delete(sessionsTable)
      .where(
        and(eq(sessionsTable.userId, params.data.id), eq(sessionsTable.role, "student")),
      );
    res.sendStatus(204);
  },
);

router.patch(
  "/admin/students/:id/password",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const params = UpdateStudentPasswordParams.safeParse(req.params);
    const body = UpdateStudentPasswordBody.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ error: "Enter a valid new password." });
      return;
    }
    const updated = await db
      .update(studentsTable)
      .set({
        passwordHash: await hashPassword(body.data.password),
        plainPassword: body.data.password,
      })
      .where(eq(studentsTable.id, params.data.id))
      .returning({ id: studentsTable.id });
    if (!updated[0]) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.sendStatus(204);
  },
);

router.get(
  "/admin/attendance",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const rows = await db
      .select({
        record: attendanceTable,
        studentName: studentsTable.fullName,
        teacherName: teachersTable.displayName,
      })
      .from(attendanceTable)
      .innerJoin(studentsTable, eq(attendanceTable.studentId, studentsTable.id))
      .leftJoin(teachersTable, eq(attendanceTable.recordedBy, teachersTable.id))
      .orderBy(desc(attendanceTable.week), asc(studentsTable.fullName));
    res.json(
      ListAllAttendanceResponse.parse(
        rows.map((row) =>
          attendanceView(row.record, row.studentName, row.teacherName),
        ),
      ),
    );
  },
);

router.get(
  "/admin/assessments",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const rows = await db
      .select({
        record: assessmentsTable,
        studentName: studentsTable.fullName,
      })
      .from(assessmentsTable)
      .innerJoin(studentsTable, eq(assessmentsTable.studentId, studentsTable.id))
      .orderBy(desc(assessmentsTable.cycle), asc(studentsTable.fullName));
res.json(
      SaveTeacherAssessmentsResponse.parse(
        rows.map((row) => assessmentView(row.record, row.studentName)),
      ),
    );
  },
);

// ---------------------------------------------------------------- class tests
// A class test is a one-off exam: the teacher picks a real date, gives the test a
// title, then uploads marks against every student for that test. Unlike the twelve
// project cycles there is no month/project split. A day may hold several tests (one
// group sits one paper, another group a different one), so a test is its id; saving
// the same date + title again replaces that test rather than stacking up.
router.get(
  "/teacher/class-tests",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const date = req.query.date;
    const parsedDate = parseDayParam(date);
    if (date !== undefined && (
      typeof date !== "string" || !parsedDate || date.startsWith("0000-") || parsedDate.toISOString().slice(0, 10) !== date
    )) {
      res.status(400).json({ error: "Choose a valid test date." });
      return;
    }
    const tests = await db
      .select()
      .from(classTestsTable)
      .where(and(
        eq(classTestsTable.module, req.auth.module),
        typeof date === "string" ? eq(classTestsTable.date, date) : undefined,
      ))
      .orderBy(desc(classTestsTable.date));
    const out: {
      id: number;
      module: string;
      date: string;
      title: string;
      createdAt: string;
      marks: { studentId: string; studentName: string; marks: number | null; feedback: string | null; notApplicable: boolean; enteredAt: string | null }[];
    }[] = [];
    for (const test of tests as Array<{
      id: number;
      module: string;
      date: string;
      title: string;
      createdBy: number | null;
      createdAt: Date;
    }>) {
      const marks = await db
        .select({
          record: classTestMarksTable,
          studentName: studentsTable.fullName,
        })
        .from(classTestMarksTable)
        .innerJoin(studentsTable, eq(classTestMarksTable.studentId, studentsTable.id))
        .where(eq(classTestMarksTable.testId, test.id));
      out.push({
        id: test.id,
        module: test.module,
        date: test.date,
        title: test.title,
        createdAt: test.createdAt.toISOString(),
        marks: marks.map((m) => ({
          studentId: m.record.studentId,
          studentName: m.studentName,
          marks: m.record.marks,
          feedback: m.record.feedback,
          notApplicable: m.record.notApplicable,
          enteredAt: m.record.enteredAt == null ? null : m.record.enteredAt.toISOString(),
        })),
      });
    }
    res.json(out);
  },
);

router.post(
  "/teacher/class-tests",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const body = (req.body ?? {}) as {
      id?: unknown;
      date?: unknown;
      title?: unknown;
      marks?: unknown[];
    };
    const date = typeof body.date === "string" ? body.date : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: "Choose a test date." });
      return;
    }
    if (!title) {
      res.status(400).json({ error: "Give the test a title." });
      return;
    }
    if (!Array.isArray(body.marks)) {
      res.status(400).json({ error: "Send marks for each student." });
      return;
    }
    // Which test this save is for: an explicit `id` (editing a saved test, which may
    // also rename it or move its date), else an existing test of this module with the
    // same date AND title, else a new test. A day can hold several tests, so the date
    // alone no longer identifies one.
    const requestedId = typeof body.id === "number" && Number.isInteger(body.id) ? body.id : null;
    let existing: { id: number } | undefined;
    if (requestedId != null) {
      [existing] = await db
        .select({ id: classTestsTable.id })
        .from(classTestsTable)
        .where(and(eq(classTestsTable.id, requestedId), eq(classTestsTable.module, req.auth.module)))
        .limit(1);
      if (!existing) {
        res.status(404).json({ error: "That class test was not found." });
        return;
      }
    } else {
      [existing] = await db
        .select({ id: classTestsTable.id })
        .from(classTestsTable)
        .where(and(
          eq(classTestsTable.module, req.auth.module),
          eq(classTestsTable.date, date),
          sql`lower(${classTestsTable.title}) = lower(${title})`,
        ))
        .limit(1);
    }
    const [test] = existing
      ? await db
        .update(classTestsTable)
        .set({ date, title, createdBy: Number(req.auth.userId) })
        .where(eq(classTestsTable.id, existing.id))
        .returning()
      : await db
        .insert(classTestsTable)
        .values({
          module: req.auth.module,
          date,
          title,
          createdBy: Number(req.auth.userId),
        })
        .returning();
    if (!test) {
      res.status(500).json({ error: "Could not save the test." });
      return;
    }
    for (const entry of body.marks as {
      studentId?: unknown;
      marks?: unknown;
      feedback?: unknown;
      notApplicable?: unknown;
    }[]) {
      const studentId = typeof entry.studentId === "string" ? entry.studentId : "";
      if (!studentId) continue;
      const notApplicable = entry.notApplicable === true;
      // N/A carries no marks or feedback: the student did not sit the test.
      const marks = !notApplicable && (typeof entry.marks === "string" || typeof entry.marks === "number")
        ? Number(entry.marks)
        : null;
      const feedback = !notApplicable && typeof entry.feedback === "string" ? entry.feedback : null;
      if (!notApplicable && marks == null && feedback == null) {
        await db
          .delete(classTestMarksTable)
          .where(
            and(
              eq(classTestMarksTable.testId, test.id),
              eq(classTestMarksTable.studentId, studentId),
            ),
          );
        continue;
      }
      await db
        .insert(classTestMarksTable)
        .values({
          testId: test.id,
          studentId,
          marks: marks == null ? null : (Number.isNaN(marks) ? null : marks),
          feedback,
          notApplicable,
          enteredAt: new Date(),
          enteredBy: Number(req.auth.userId),
        })
        .onConflictDoUpdate({
          target: [classTestMarksTable.testId, classTestMarksTable.studentId],
          set: {
            marks: marks == null ? null : (Number.isNaN(marks) ? null : marks),
            feedback,
            notApplicable,
            enteredAt: new Date(),
            enteredBy: Number(req.auth.userId),
          },
        });
    }
res.json({ id: test.id, date, title, saved: true });
  },
);

router.delete(
  "/teacher/class-tests/:id",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || id > 2_147_483_647) {
      res.status(400).json({ error: "Choose a valid class test." });
      return;
    }
    // The foreign key removes only this test's marks in the same operation.
    const [deleted] = await db
      .delete(classTestsTable)
      .where(and(eq(classTestsTable.id, id), eq(classTestsTable.module, req.auth.module)))
      .returning({ id: classTestsTable.id });
    if (!deleted) {
      res.status(404).json({ error: "That class test was not found." });
      return;
    }
    res.status(204).end();
  },
);

// One student's class tests, grouped by module, with only that student's own marks.
// Shared by the student portal and the staff copies of a student record, so all of
// them read identical results.
async function classTestsForStudent(studentId: string, modules: string[]) {
  const out: {
    module: string;
    tests: { id: number; date: string; title: string; marks: number | null; feedback: string | null }[];
  }[] = [];
  for (const module of modules) {
    const rows = await db
      .select({
        id: classTestsTable.id,
        date: classTestsTable.date,
        title: classTestsTable.title,
        marks: classTestMarksTable.marks,
        feedback: classTestMarksTable.feedback,
      })
      .from(classTestsTable)
      // The saved non-N/A row assigns the test to this student. It can still
      // have blank marks when the student was absent, on leave, or unmarked.
      .innerJoin(
        classTestMarksTable,
        and(
          eq(classTestMarksTable.testId, classTestsTable.id),
          eq(classTestMarksTable.studentId, studentId),
          eq(classTestMarksTable.notApplicable, false),
        ),
      )
      .innerJoin(studentsTable, eq(studentsTable.id, classTestMarksTable.studentId))
      .where(and(
        eq(classTestsTable.module, module),
        gte(classTestsTable.date, studentsTable.dateOfJoining),
        or(isNull(studentsTable.leftOn), lte(classTestsTable.date, studentsTable.leftOn)),
      ))
      .orderBy(desc(classTestsTable.date));
    out.push({ module, tests: rows });
  }
  return out;
}

async function studentExists(studentId: string, branchId?: number): Promise<boolean> {
  const [student] = await db
    .select({ id: studentsTable.id })
    .from(studentsTable)
    .where(
      branchId == null
        ? eq(studentsTable.id, studentId)
        : and(eq(studentsTable.id, studentId), eq(studentsTable.branchId, branchId)),
    )
    .limit(1);
  return Boolean(student);
}

// Student-facing class tests: the tests assigned to this student in their modules.
router.get(
  "/student/class-tests",
  requireRole("student"),
  async (req, res): Promise<void> => {
    if (!req.auth?.studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const modules = await studentModuleKeys(req.auth.studentId);
    res.json(await classTestsForStudent(req.auth.studentId, modules));
  },
);

// Staff copies of the same list, behind the "Class tests" button on a student record.
// Admin sees every module of the student's branch, a module owner only their own
// module, and a branch login only students of its own branch.
router.get(
  "/admin/students/:id/class-tests",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const studentId = String(req.params.id ?? "");
    if (!(await studentExists(studentId))) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(await classTestsForStudent(studentId, await studentModuleKeys(studentId)));
  },
);

router.get(
  "/teacher/students/:id/class-tests",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const studentId = String(req.params.id ?? "");
    if (!(await studentExists(studentId))) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(await classTestsForStudent(studentId, [req.auth.module]));
  },
);

router.get(
  "/branch/students/:id/class-tests",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const studentId = String(req.params.id ?? "");
    if (!(await studentExists(studentId, req.auth.branchId))) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(await classTestsForStudent(studentId, await branchModuleIds(req.auth.branchId)));
  },
);

router.get(
  "/teacher/students",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const parsed = ListTeacherStudentsQueryParams.safeParse(req.query);
    const search = parsed.success ? parsed.data.search?.trim() : undefined;
    const students = await db
      .select()
      .from(studentsTable)
      .where(and(teacherStudentScope(req),
        search
          ? or(
              ilike(studentsTable.fullName, `%${search}%`),
              ilike(studentsTable.email, `%${search}%`),
              ilike(studentsTable.id, `%${search}%`),
            )
          : undefined,
      ))
      .orderBy(asc(studentsTable.fullName));
    res.json(ListTeacherStudentsResponse.parse(students.map(studentView)));
  },
);

// Module owners enrol students from their own desk. Students are global (no module
// column), so this mirrors POST /admin/students exactly — same validation, same ids —
// except the branch: the owner's module decides it, never the request body, because a
// module desk has no branch picker and its students always belong to that module's branch.
router.post(
  "/teacher/students",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const parsed = CreateStudentBody.safeParse(req.body);
    if (!parsed.success || !validAdmissionDate(parsed.data.admissionDate)) {
      res.status(400).json({ error: "Please complete all student fields correctly." });
      return;
    }
    const data = parsed.data;
    if (!req.auth?.module) {
      res.status(400).json({ error: "Module not resolved." });
      return;
    }
    const email = normalizeEmail(data.email);
    const [existing] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .where(eq(studentsTable.email, email))
      .limit(1);
    if (existing) {
      res.status(400).json({ error: "An account with this email already exists." });
      return;
    }
    const [ownerModule] = await db
      .select({ branchId: modulesCatalog.branchId })
      .from(modulesCatalog)
      .where(eq(modulesCatalog.id, req.auth.module))
      .limit(1);
    if (!ownerModule) {
      res.status(400).json({ error: "Module not resolved." });
      return;
    }
    const [lastStudent] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .orderBy(desc(studentsTable.registrationDate))
      .limit(1);
    const [student] = await db
      .insert(studentsTable)
      .values({
        id: nextStudentId(lastStudent?.id),
        fullName: data.fullName.trim(),
        fathersName: data.fathersName.trim(),
        course: data.course.trim(),
        dateOfJoining: data.dateOfJoining.toISOString().slice(0, 10),
        admissionDate: data.admissionDate ?? data.dateOfJoining.toISOString().slice(0, 10),
        contactNumber: data.contactNumber.trim(),
        email,
        address: optionalText(data.address),
        guardianContact: optionalText(data.guardianContact),
        passwordHash: await hashPassword(data.password),
        plainPassword: data.password,
        branchId: ownerModule.branchId,
      })
      .returning();
    res.status(201).json(CreateStudentResponse.parse(studentView(student)));
  },
);

router.get(
  "/teacher/attendance",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const parsed = GetTeacherAttendanceQueryParams.safeParse(req.query);
    if (!parsed.success || !req.auth?.module) {
      res.status(400).json({ error: "Choose a valid week." });
      return;
    }
    const rows = await db
      .select({
        record: attendanceTable,
        studentName: studentsTable.fullName,
      })
      .from(attendanceTable)
      .innerJoin(studentsTable, eq(attendanceTable.studentId, studentsTable.id))
      .where(
        and(
          eq(attendanceTable.module, req.auth.module),
          eq(attendanceTable.week, parsed.data.week),
        ),
      );
    res.json(
      GetTeacherAttendanceResponse.parse(
        rows.map((row) => attendanceView(row.record, row.studentName)),
      ),
    );
  },
);

router.post(
  "/teacher/attendance/bulk",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const parsed = SaveTeacherAttendanceBody.safeParse(req.body);
    if (!parsed.success || !req.auth?.module) {
      res.status(400).json({ error: "Enter valid attendance records." });
      return;
    }
    for (const entry of parsed.data.records) {
      await db
        .insert(attendanceTable)
        .values({
          studentId: entry.studentId,
          module: req.auth.module,
          week: parsed.data.week,
          status: entry.status,
          recordedBy: Number(req.auth.userId),
        })
        .onConflictDoUpdate({
          target: [
            attendanceTable.studentId,
            attendanceTable.module,
            attendanceTable.week,
          ],
          set: {
            status: entry.status,
            recordedBy: Number(req.auth.userId),
            recordedAt: new Date(),
          },
        });
    }
    const rows = await db
      .select({
        record: attendanceTable,
        studentName: studentsTable.fullName,
      })
      .from(attendanceTable)
      .innerJoin(studentsTable, eq(attendanceTable.studentId, studentsTable.id))
      .where(
        and(
          eq(attendanceTable.module, req.auth.module),
          eq(attendanceTable.week, parsed.data.week),
        ),
      );
    res.json(
      SaveTeacherAttendanceResponse.parse(
        rows.map((row) => attendanceView(row.record, row.studentName)),
      ),
    );
  },
);

router.get(
  "/teacher/assessments",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const parsed = GetTeacherAssessmentsQueryParams.safeParse(req.query);
    if (!parsed.success || !req.auth?.module) {
      res.status(400).json({ error: "Choose a valid cycle." });
      return;
    }
    const rows = await db
      .select({
        record: assessmentsTable,
        studentName: studentsTable.fullName,
      })
      .from(assessmentsTable)
      .innerJoin(studentsTable, eq(assessmentsTable.studentId, studentsTable.id))
      .where(
        and(
          eq(assessmentsTable.module, req.auth.module),
          eq(assessmentsTable.cycle, parsed.data.cycle),
        ),
      );
    res.json(
      GetTeacherAssessmentsResponse.parse(
        rows.map((row) => assessmentView(row.record, row.studentName)),
      ),
    );
  },
);

router.get(
  "/teacher/assessments/cycle-summary",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const rawCycle = Number(req.query.cycle ?? 1);
    const cycle = Number.isInteger(rawCycle) && rawCycle >= 1 ? rawCycle : 1;
    const [studentRows] = await db.select({ value: count() }).from(studentsTable);
    const totalStudents = Number(studentRows.value);
    const [markedRows] = await db
      .select({ value: count() })
      .from(assessmentsTable)
      .where(
        and(
          eq(assessmentsTable.module, req.auth.module),
          eq(assessmentsTable.cycle, cycle),
          isNotNull(assessmentsTable.marks),
        ),
      );
    const submitted = Number(markedRows.value);
    res.json({ totalStudents, submitted });
  },
);

// One student's marks across every cycle on this module — the per-student "View"
  // icon on the assessment register opens this, so a teacher can see the whole
  // project history for one student without leaving the marks page.
  router.get(
    "/teacher/assessments/student/:studentId",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const studentId = typeof req.params.studentId === "string" ? req.params.studentId : "";
    if (!studentId) {
      res.status(400).json({ error: "Choose a student." });
      return;
    }
    const [student] = await db
      .select({ id: studentsTable.id, fullName: studentsTable.fullName })
      .from(studentsTable)
      .where(eq(studentsTable.id, studentId))
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    const rows = await db
      .select()
      .from(assessmentsTable)
      .where(
        and(
          eq(assessmentsTable.studentId, studentId),
          eq(assessmentsTable.module, req.auth.module),
        ),
      )
      .orderBy(asc(assessmentsTable.cycle));
    const byCycle = Object.fromEntries(
      projectPlanForModule(req.auth.module, rows.some(({ cycle }) => cycle === 12)).map(({ cycle }) => {
        const found = rows.find((r) => r.cycle === cycle);
        return [cycle, found ? assessmentView(found, student.fullName) : { cycle, marks: null, feedback: null, projectName: null, enteredAt: null }];
      }),
    );
    res.json({ student: { id: student.id, fullName: student.fullName }, module: req.auth.module, cycles: byCycle });
  },
);

// The assessment register for one calendar month: one row per (student, project) whose
// project falls due in that month, built off each student's own joining date — so a new
// admission shows up in the right months on its own. A long month can hold three of one
// student's projects; each is its own row. `months` feeds the picker: every month in which
// anybody has a project due, plus the current one.
// Shared by the module desk, the admin module report and the branch module report: every
// (student, project) of `module` falling due in `monthKey`, optionally only one branch's
// students. Students who left the course are cut at their last day by projectSchedule.
async function assessmentMonth(module: string, monthKey: string, branchId: number | null) {
  const currentKey = todayIso().slice(0, 7);

  const students = await db
    .select({
      id: studentsTable.id,
      fullName: studentsTable.fullName,
      fathersName: studentsTable.fathersName,
      dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn,
    })
    .from(studentsTable)
    .where(branchId != null ? eq(studentsTable.branchId, branchId) : undefined)
    .orderBy(asc(studentsTable.fullName));
  const assessments = await db
    .select()
    .from(assessmentsTable)
    .where(eq(assessmentsTable.module, module));
  const submissions = await db
    .select({
      studentId: projectSubmissionsTable.studentId,
      cycle: projectSubmissionsTable.cycle,
      projectName: projectSubmissionsTable.projectName,
      projectLink: projectSubmissionsTable.projectLink,
    })
    .from(projectSubmissionsTable)
    .where(eq(projectSubmissionsTable.module, module));

  const monthKeys = new Set<string>([currentKey]);
  const rows: Array<{
    studentId: string;
    fullName: string;
    fathersName: string | null;
    dateOfJoining: string | null;
    cycle: number;
    start: string;
    due: string;
    marks: number | null;
    feedback: string | null;
    projectName: string | null;
    submittedName: string | null;
    projectLink: string | null;
  }> = [];
  for (const student of students) {
    const hasPreviousProject = module === "dm" && [assessments, submissions].some((records) =>
      records.some((row) => row.studentId === student.id && row.cycle === 12),
    );
    for (const slot of projectSchedule(module, student.dateOfJoining, student.leftOn, hasPreviousProject)) {
      monthKeys.add(slot.due.slice(0, 7));
      if (slot.due.slice(0, 7) !== monthKey) continue;
      const record = assessments.find((a) => a.studentId === student.id && a.cycle === slot.cycle);
      const submission = submissions.find((s) => s.studentId === student.id && s.cycle === slot.cycle);
      rows.push({
        studentId: student.id,
        fullName: student.fullName,
        fathersName: student.fathersName ?? null,
        dateOfJoining: student.dateOfJoining ?? null,
        cycle: slot.cycle,
        start: slot.start,
        due: slot.due,
        marks: record?.marks ?? null,
        feedback: record?.feedback ?? null,
        projectName: record?.projectName ?? null,
        submittedName: submission?.projectName ?? null,
        projectLink: submission?.projectLink ?? null,
      });
    }
  }
  rows.sort((a, b) => a.due.localeCompare(b.due) || a.fullName.localeCompare(b.fullName));
  return { month: monthKey, months: [...monthKeys].sort(), rows };
}

function monthParam(raw: unknown): string {
  const text = typeof raw === "string" ? raw : "";
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(text) ? text : todayIso().slice(0, 7);
}

router.get(
  "/teacher/assessments/month",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    res.json(await assessmentMonth(req.auth.module, monthParam(req.query.month), null));
  },
);

// The admin twin, for any module; `?branchId=` narrows it to one branch's students.
router.get(
  "/admin/modules/:module/assessments/month",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = String(req.params.module ?? "");
    if (!(await isValidModule(module as Module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const rawBranch = typeof req.query.branchId === "string" ? Number(req.query.branchId) : NaN;
    res.json(await assessmentMonth(module, monthParam(req.query.month), Number.isInteger(rawBranch) ? rawBranch : null));
  },
);

// The branch twin: only that branch's modules and students.
router.get(
  "/branch/modules/:module/assessments/month",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = String(req.params.module ?? "");
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    res.json(await assessmentMonth(module, monthParam(req.query.month), req.auth.branchId));
  },
);

// Whole-class assessment view: every student on this module with their marks
// across the active project plan, keyed by student id so the Class Assessment page can
// search and filter without a per-cycle round trip.
router.get(
  "/teacher/assessments/class",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const rows = await db
      .select()
      .from(assessmentsTable)
      .where(and(
        eq(assessmentsTable.module, req.auth.module),
        inArray(assessmentsTable.cycle, projectPlanForModule(req.auth.module, true).map(({ cycle }) => cycle)),
      ));
    const out: Record<string, Record<number, { marks: number | null; feedback: string | null; projectName: string | null; enteredAt: string | null }>> = {};
    for (const row of rows) {
      if (!out[row.studentId]) out[row.studentId] = {};
      out[row.studentId][row.cycle] = {
        marks: row.marks,
        feedback: row.feedback,
        projectName: row.projectName,
        enteredAt: row.enteredAt?.toISOString() ?? null,
      };
    }
    res.json(out);
  },
);

router.delete(
  "/teacher/assessments",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const body = (req.body ?? {}) as { studentId?: string; cycle?: number };
    const studentId = typeof body.studentId === "string" ? body.studentId : "";
    const cycle = Number(body.cycle);
    if (!studentId || !Number.isInteger(cycle) || cycle < 1) {
      res.status(400).json({ error: "studentId and a valid cycle are required." });
      return;
    }
    await db
      .delete(assessmentsTable)
      .where(
        and(
          eq(assessmentsTable.studentId, studentId),
          eq(assessmentsTable.module, req.auth.module),
          eq(assessmentsTable.cycle, cycle),
        ),
      );
    res.json({ ok: true });
  },
);

router.post(
  "/teacher/assessments/bulk",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const parsed = SaveTeacherAssessmentsBody.safeParse(req.body);
    if (!parsed.success || !req.auth?.module) {
      res.status(400).json({ error: "Enter valid assessment records." });
      return;
    }
    for (const entry of parsed.data.records) {
      await db
        .insert(assessmentsTable)
        .values({
          studentId: entry.studentId,
          module: req.auth.module,
          cycle: parsed.data.cycle,
          marks: entry.marks,
          feedback: entry.feedback,
          projectName: optionalText(entry.projectName),
          enteredAt: new Date(),
          enteredBy: Number(req.auth.userId),
        })
        .onConflictDoUpdate({
          target: [
            assessmentsTable.studentId,
            assessmentsTable.module,
            assessmentsTable.cycle,
          ],
          set: {
            marks: entry.marks,
            feedback: entry.feedback,
            // A save that does not send a project name keeps the stored one; the register
            // page only sends marks + feedback and used to wipe the name on every save.
            ...(entry.projectName === undefined ? {} : { projectName: optionalText(entry.projectName) }),
            enteredAt: new Date(),
            enteredBy: Number(req.auth.userId),
          },
        });
    }
    const rows = await db
      .select({
        record: assessmentsTable,
        studentName: studentsTable.fullName,
      })
      .from(assessmentsTable)
      .innerJoin(studentsTable, eq(assessmentsTable.studentId, studentsTable.id))
      .where(
        and(
          eq(assessmentsTable.module, req.auth.module),
          eq(assessmentsTable.cycle, parsed.data.cycle),
        ),
      );
    res.json(
      SaveTeacherAssessmentsResponse.parse(
        rows.map((row) => assessmentView(row.record, row.studentName)),
      ),
    );
  },
);

router.get(
  "/teacher/attendance/daily",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const { studentId = "", month: rawMonth } = req.query as Record<string, string | undefined>;
    if (!studentId) {
      res.json([]);
      return;
    }
    // Omit ?month= to get every week — the calendar panel spans arbitrary months.
    const parsedMonth = Number(rawMonth);
    const month =
      rawMonth == null
        ? null
        : Number.isInteger(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 6
          ? parsedMonth
          : 1;
    const weeks = month == null ? null : [1, 2, 3, 4].map((i) => (month - 1) * 4 + i);
    const rows = await db
      .select()
      .from(attendanceTable)
      .where(
        and(
          eq(attendanceTable.module, req.auth.module),
          eq(attendanceTable.studentId, studentId),
          ...(weeks ? [inArray(attendanceTable.week, weeks)] : []),
        ),
      )
      .orderBy(asc(attendanceTable.week));
    res.json(rows.map((record) => dayView(record)));
  },
);

router.post(
  "/teacher/attendance/bulk/daily",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const body = (req.body ?? {}) as { studentId?: string; records?: { week?: number; mon?: boolean; tue?: boolean; wed?: boolean; thu?: boolean; fri?: boolean; sat?: boolean }[] };
    const studentId = typeof body.studentId === "string" ? body.studentId : "";
    const records = Array.isArray(body.records) ? body.records : [];
    if (!studentId || records.length === 0) {
      res.status(400).json({ error: "Enter valid attendance records." });
      return;
    }
    const savedWeeks: number[] = [];
    for (const entry of records) {
      const week = Number(entry.week);
      if (!Number.isInteger(week) || week < 1) continue;
      await db
        .insert(attendanceTable)
        .values({
          studentId,
          module: req.auth.module,
          week,
          status: "present",
          mon: Boolean(entry.mon),
          tue: Boolean(entry.tue),
          wed: Boolean(entry.wed),
          thu: Boolean(entry.thu),
          fri: Boolean(entry.fri),
          sat: Boolean(entry.sat),
          recordedBy: Number(req.auth.userId),
        })
        .onConflictDoUpdate({
          target: [
            attendanceTable.studentId,
            attendanceTable.module,
            attendanceTable.week,
          ],
          set: {
            status: "present",
            mon: Boolean(entry.mon),
            tue: Boolean(entry.tue),
            wed: Boolean(entry.wed),
            thu: Boolean(entry.thu),
            fri: Boolean(entry.fri),
            sat: Boolean(entry.sat),
            recordedBy: Number(req.auth.userId),
            recordedAt: new Date(),
          },
        });
      savedWeeks.push(week);
    }
    const rows = await db
      .select()
      .from(attendanceTable)
      .where(
        and(
          eq(attendanceTable.module, req.auth.module),
          eq(attendanceTable.studentId, studentId),
          inArray(attendanceTable.week, savedWeeks),
        ),
      )
      .orderBy(asc(attendanceTable.week));
    res.json(rows.map((record) => dayView(record)));
  },
);

router.get(
  "/admin/modules/:module/attendance",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const parsed = GetTeacherAttendanceQueryParams.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Choose a valid week." });
      return;
    }
    const rows = await db
      .select({
        record: attendanceTable,
        studentName: studentsTable.fullName,
      })
      .from(attendanceTable)
      .innerJoin(studentsTable, eq(attendanceTable.studentId, studentsTable.id))
      .where(
        and(
          eq(attendanceTable.module, module),
          eq(attendanceTable.week, parsed.data.week),
        ),
      );
    res.json(
      GetTeacherAttendanceResponse.parse(
        rows.map((row) => attendanceView(row.record, row.studentName)),
      ),
    );
  },
);

// Every attendance figure in the app is counted the same way: the course is six calendar
// months starting with the month the student was admitted in. Month 1 is whatever is left
// of the admission month — a student admitted on the 15th has a month 1 that runs 15th to
// the 31st, Sundays off — and each month after it is a whole calendar month. There are
// always exactly six of them and none is a stub.
// Sunday is never a teaching day.
const COURSE_MONTHS = 6;
const DAY_FLAG_ORDER = ["mon", "tue", "wed", "thu", "fri", "sat"] as const;

function utcDay(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month, day));
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function mondayOf(date: Date): Date {
  const copy = utcDay(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  copy.setUTCDate(copy.getUTCDate() - ((copy.getUTCDay() + 6) % 7));
  return copy;
}

type CourseMonth = { month: number; start: string; end: string; days: string[] };

// The six calendar-month slices of one student's course. They start with the month the
// student was admitted in: slice 1 begins on the admission date and is clipped to the end
// of that calendar month, so a mid-month admission gets a short first month. Slices 2 to
// 6 are then whole calendar months.
//
// `events` are the institute-wide non-teaching days. They are dropped from `days`, which is
// what removes them from the percentage entirely — a PTM is neither present nor absent, and
// counting it as absent would punish students for a holiday.
// `leftOn` (a passed-out / dropped-out student's last day) ends the course there: later days
// are dropped and months that start after it disappear, so nothing after it counts.
function courseMonths(joinedOn: string | null, events: ReadonlyMap<string, string> = new Map(), leftOn: string | null = null): CourseMonth[] {
  if (!joinedOn) return [];
  if (leftOn) {
    return courseMonths(joinedOn, events)
      .filter((slice) => slice.start <= leftOn)
      .map((slice) => ({ ...slice, end: slice.end > leftOn ? leftOn : slice.end, days: slice.days.filter((day) => day <= leftOn) }));
  }
  const joinDate = new Date(`${joinedOn}T00:00:00Z`);
  if (Number.isNaN(joinDate.getTime())) return [];
  const year = joinDate.getUTCFullYear();
  let month0 = joinDate.getUTCMonth();

  // Sunday is never a teaching day, so a student who enrols on the last Sunday of a month
  // would have a first month with nothing in it and every percentage after it measured
  // against a shifted window. Give them the whole next month as month 1 instead.
  let start = joinDate;
  for (;;) {
    const nextMonth = utcDay(year, month0 + 1, 1);
    const end = new Date(nextMonth.getTime() - 86_400_000);
    let teachingDays = 0;
    for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      if (d.getUTCDay() !== 0) teachingDays += 1;
    }
    if (teachingDays > 0) break;
    // No teaching day is left this month: move the course on to the next one. A calendar
    // month always has one, so this can only ever run once.
    month0 += 1;
    start = utcDay(year, month0, 1);
  }

  const slices: CourseMonth[] = [];
  for (let index = 0; index < COURSE_MONTHS; index += 1) {
    const firstOfMonth = utcDay(year, month0 + index, 1);
    const nextMonth = utcDay(year, month0 + index + 1, 1);
    const sliceStart = index === 0 ? start : firstOfMonth;
    // The last day of the calendar month this slice belongs to.
    const end = new Date(nextMonth.getTime() - 86_400_000);
    if (end.getTime() < sliceStart.getTime()) break;
    const days: string[] = [];
    for (const d = new Date(sliceStart); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      if (d.getUTCDay() === 0) continue; // Sunday is off
      const iso = isoDay(d);
      if (events.has(iso)) continue; // PTM, holiday, exam — not a teaching day at all
      days.push(iso);
    }
    slices.push({ month: slices.length + 1, start: isoDay(sliceStart), end: isoDay(end), days });
  }
  return slices;
}

// The projects of one student that fall due in a calendar month ("YYYY-MM").
function projectsDueIn(module: Module, joinedOn: string | null, monthKey: string, leftOn: string | null = null) {
  return projectSchedule(module, joinedOn, leftOn).filter((slot) => slot.due.slice(0, 7) === monthKey);
}

// Attendance is stored as week-number + mon..sat flags, week 1 being the week the
// student joined. Turn each marked flag back into the real date it stands for.
function attendanceDatesByModule(
  joinedOn: string | null,
  rows: (typeof attendanceTable.$inferSelect)[],
): { present: Map<string, Set<string>>; leave: Map<string, Set<string>> } {
  const present = new Map<string, Set<string>>();
  const leave = new Map<string, Set<string>>();
  if (!joinedOn) return { present, leave };
  const anchor = mondayOf(new Date(`${joinedOn}T00:00:00Z`));
  for (const row of rows) {
    DAY_FLAG_ORDER.forEach((key, offset) => {
      if (!row[key]) return;
      const date = new Date(anchor);
      date.setUTCDate(date.getUTCDate() + (row.week - 1) * 7 + offset);
      const day = isoDay(date);
      const onLeave = ((row.leaveDays ?? 0) & dayBit(key)) !== 0;
      const target = onLeave ? leave : present;
      if (!target.has(day)) target.set(day, new Set());
      target.get(day)!.add(row.module);
    });
  }
  return { present, leave };
}

// Institute-wide non-teaching days as plain YYYY-MM-DD strings, so they can be compared
// against the day strings `courseMonths` produces. Postgres hands `date` columns back as
// local-midnight Date objects, which read a day early in IST, so select the text form. The
// title rides along because the report says which event it was, not just that a day went.
async function eventDates(): Promise<Map<string, string>> {
  const rows = await db
    .select({ date: sql<string>`${calendarEventsTable.date}::text`, title: calendarEventsTable.title })
    .from(calendarEventsTable);
  return new Map(rows.map((row) => [row.date, row.title]));
}

async function classCancellationsFor(modules: readonly string[]): Promise<Map<string, Map<string, string>>> {
  if (modules.length === 0) return new Map();
  const rows = await db
    .select({ module: moduleClassCancellationsTable.module, date: sql<string>`${moduleClassCancellationsTable.date}::text`, reason: moduleClassCancellationsTable.reason })
    .from(moduleClassCancellationsTable)
    .where(inArray(moduleClassCancellationsTable.module, [...modules]));
  const result = new Map<string, Map<string, string>>();
  for (const row of rows) {
    if (!result.has(row.module)) result.set(row.module, new Map());
    result.get(row.module)!.set(row.date, row.reason);
  }
  return result;
}

async function classCancellationFor(module: string, date: string) {
  const [record] = await db
    .select({ module: moduleClassCancellationsTable.module, date: sql<string>`${moduleClassCancellationsTable.date}::text`, reason: moduleClassCancellationsTable.reason })
    .from(moduleClassCancellationsTable)
    .where(and(eq(moduleClassCancellationsTable.module, module), eq(moduleClassCancellationsTable.date, date)))
    .limit(1);
  return record ?? null;
}

async function buildStudentReport(studentId: string, teacherModule?: Module) {
  const moduleKeys = (await studentModuleKeys(studentId)).filter((module) => teacherModule === undefined || module === teacherModule);
  if (teacherModule !== undefined && moduleKeys.length === 0) return null;
  const [student] = await db
    .select({ dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn, leftReason: studentsTable.leftReason })
    .from(studentsTable)
    .where(eq(studentsTable.id, studentId))
    .limit(1);
  if (!student && teacherModule !== undefined) return null;
  const attendanceRows = await db
    .select()
    .from(attendanceTable)
    .where(and(eq(attendanceTable.studentId, studentId), teacherModule === undefined ? undefined : eq(attendanceTable.module, teacherModule)))
    .orderBy(asc(attendanceTable.week));
  const assessmentRows = await db
    .select()
    .from(assessmentsTable)
    .where(and(eq(assessmentsTable.studentId, studentId), teacherModule === undefined ? undefined : eq(assessmentsTable.module, teacherModule)))
    .orderBy(asc(assessmentsTable.cycle));
  const submissionRows = await db
    .select()
    .from(projectSubmissionsTable)
    .where(and(eq(projectSubmissionsTable.studentId, studentId), teacherModule === undefined ? undefined : eq(projectSubmissionsTable.module, teacherModule)))
    .orderBy(asc(projectSubmissionsTable.cycle));

  const joinedOn = student?.dateOfJoining ?? null;
  const events = await eventDates();
  const leftOn = student?.leftOn ?? null;
  const slices = courseMonths(joinedOn, events, leftOn);
  const { present: presentOn, leave: leaveOn } = attendanceDatesByModule(joinedOn, attendanceRows);
  const cancellations = await classCancellationsFor(moduleKeys);
  const hasPreviousDigitalMarketingProject = [assessmentRows, submissionRows].some((records) =>
    records.some((row) => row.module === "dm" && row.cycle === 12),
  );
  const schedules = new Map(moduleKeys.map((module) => [module, projectSchedule(module, joinedOn, leftOn, hasPreviousDigitalMarketingProject)]));

  // A late joiner's submission windows can run past the last attendance month.
  const reportSlices: Array<CourseMonth & { assessmentOnly?: boolean }> = [...slices];
  const lastDue = [...schedules.values()].reduce((latest, schedule) => {
    const due = schedule.at(-1)?.due;
    return due && due > latest ? due : latest;
  }, "");
  let reportEnd = reportSlices.at(-1)?.end;
  while (reportEnd && reportEnd < lastDue) {
    const lastDay = new Date(`${reportEnd}T00:00:00Z`);
    const start = isoDay(utcDay(lastDay.getUTCFullYear(), lastDay.getUTCMonth() + 1, 1));
    const nextMonth = utcDay(lastDay.getUTCFullYear(), lastDay.getUTCMonth() + 2, 1);
    const monthEnd = isoDay(new Date(nextMonth.getTime() - 86_400_000));
    reportEnd = monthEnd < lastDue ? monthEnd : lastDue;
    reportSlices.push({ month: reportSlices.length + 1, start, end: reportEnd, days: [], assessmentOnly: true });
  }

  const months = reportSlices.map((slice) => {
    const perModule = moduleKeys.map((module) => {
      const dueHere = (schedules.get(module) ?? []).filter(
        (slot) => slot.due >= slice.start && slot.due <= slice.end,
      );
      const moduleCancellations = cancellations.get(module) ?? new Map<string, string>();
      const moduleDays = slice.days.filter((day) => !moduleCancellations.has(day));
      const presentDates = moduleDays.filter((day) => presentOn.get(day)?.has(module));
      const leaveDates = moduleDays.filter((day) => leaveOn.get(day)?.has(module));
      const absentDates = moduleDays.filter((day) => !presentOn.get(day)?.has(module) && !leaveOn.get(day)?.has(module));
      const present = presentDates.length;
      const leave = leaveDates.length;
      const absent = absentDates.length;
      return {
        module,
        present,
        absent,
        leave,
        total: moduleDays.length,
        percentage: moduleDays.length ? Math.round((present / moduleDays.length) * 100) : 0,
        recorded: present + leave + absent > 0,
        presentDates,
        absentDates,
        leaveDates,
        cancelledClasses: slice.days
          .filter((day) => moduleCancellations.has(day))
          .map((day) => ({ date: day, reason: moduleCancellations.get(day)! })),
        projects: dueHere.map(({ project, cycle, name, start, due }) => {
          const record = assessmentRows.find(
            (row) => row.module === module && row.cycle === cycle,
          );
          const submission = submissionRows.find(
            (row) => row.module === module && row.cycle === cycle,
          );
          return {
            project,
            cycle,
            start,
            due,
            marks: record?.marks ?? null,
            feedback: record?.feedback ?? null,
            projectName: module === "dm" && name ? name : record?.projectName ?? (name || null),
            projectLink: submission?.projectLink ?? null,
          };
        }),
      };
    });
    const overallDays = slice.days.filter((day) =>
      !(moduleKeys.length > 0 && moduleKeys.every((module) => cancellations.get(module)?.has(day))),
    );
    // A day counts as attended when the student turned up for any module that day.
    // Leave is kept separate for display; days with neither present nor leave are absent.
    const presentDatesOverall = overallDays.filter((day) => (presentOn.get(day)?.size ?? 0) > 0);
    const leaveDatesOverall = overallDays.filter((day) => (presentOn.get(day)?.size ?? 0) === 0 && (leaveOn.get(day)?.size ?? 0) > 0);
    const absentDatesOverall = overallDays.filter((day) => (presentOn.get(day)?.size ?? 0) === 0 && (leaveOn.get(day)?.size ?? 0) === 0);
    const present = presentDatesOverall.length;
    const leave = leaveDatesOverall.length;
    const absent = absentDatesOverall.length;
    return {
      month: slice.month,
      start: slice.start,
      end: slice.end,
      ...(slice.assessmentOnly ? { assessmentOnly: true } : {}),
      present,
      absent,
      leave,
      total: overallDays.length,
      presentDates: presentDatesOverall,
      absentDates: absentDatesOverall,
      leaveDates: leaveDatesOverall,
      // The event days inside this slice, with what each one was, so the UI can say why the
      // denominator is short instead of leaving a student wondering where days went. Counted
      // from start/end rather than from slice.days, because an event on a Sunday is a no-op
      // that must not be advertised as a lost day.
      events: (slice.assessmentOnly ? [] : [...events])
        .filter(([day]) => day >= slice.start && day <= slice.end)
        .map(([day, title]) => ({ date: day, title })),
      percentage: overallDays.length ? Math.round((present / overallDays.length) * 100) : 0,
      recorded: perModule.some((item) => item.recorded),
      modules: perModule,
    };
  });

  const overallPresent = months.reduce((sum, month) => sum + month.present, 0);
  const overallTotal = months.reduce((sum, month) => sum + month.total, 0);
  return {
    joinedOn,
    courseStart: slices[0]?.start ?? null,
    courseEnd: slices[slices.length - 1]?.end ?? null,
    projectSchedule: schedules.get("ai") ?? schedules.get(moduleKeys[0]) ?? [],
    leftOn,
    leftReason: student?.leftReason ?? null,
    overall: {
      present: overallPresent,
      absent: Math.max(0, overallTotal - overallPresent),
      total: overallTotal,
      percentage: overallTotal
        ? Math.round((overallPresent / overallTotal) * 100)
        : 0,
    },
    months,
  };
}


router.get(
  ["/admin/students/:id/report", "/teacher/students/:id/report"],
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const studentId = String(req.params.id ?? "");
    const teacherModule = req.auth?.role === "teacher" ? req.auth.module ?? "" : undefined;
    const report = await buildStudentReport(studentId, teacherModule);
    if (!report) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(report);
  },
);

router.get(
  "/student/profile",
  requireRole("student"),
  async (req, res): Promise<void> => {
    if (!req.auth?.studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const [student] = await db
      .select()
      .from(studentsTable)
      .where(eq(studentsTable.id, req.auth.studentId))
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    // Straight off the students row, so whatever staff save on the student record is
    // what the student sees the next time they open this page. The staff remark stays
    // out of it.
    res.json({
      fullName: student.fullName,
      fathersName: student.fathersName,
      course: student.course,
      address: student.address,
      contactNumber: student.contactNumber,
      email: student.email,
      photo: student.photo,
    });
  },
);

// Students set their own profile picture. Same rules as the staff upload: a PNG/JPEG/
// WebP data URL (JSON, so Photo files are read client-side and cropped first), ≤1.5 MB.
router.patch(
  "/student/photo",
  requireRole("student"),
  async (req, res): Promise<void> => {
    if (!req.auth?.studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const photo = req.body?.photo;
    if (photo !== null && typeof photo !== "string") {
      res.status(400).json({ error: "Send a photo data URL, or null to remove it." });
      return;
    }
    if (typeof photo === "string" && !/^data:image\/(png|jpeg|webp);base64,/.test(photo)) {
      res.status(400).json({ error: "Only PNG, JPEG or WebP images are accepted." });
      return;
    }
    if (typeof photo === "string" && photo.length > 1_500_000) {
      res.status(400).json({ error: "That image is too large." });
      return;
    }
    const [student] = await db
      .update(studentsTable)
      .set({ photo })
      .where(eq(studentsTable.id, req.auth.studentId))
      .returning();
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json({ photo: student.photo });
  },
);

router.get(
  "/student/monthly",
  requireRole("student"),
  async (req, res): Promise<void> => {
    if (!req.auth?.studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    res.json(await buildStudentReport(req.auth.studentId));
  },
);

// Admin and module owners run the same student screens, so these handlers are mounted
// on both prefixes; requestedRole() resolves the right session from the path.
const STUDENT_DETAIL_PATHS = ["/admin/students/:id/detail", "/teacher/students/:id/detail"];
const STUDENT_CREDENTIAL_PATHS = ["/admin/students/:id/credential", "/teacher/students/:id/credential"];
const STUDENT_PHOTO_PATHS = ["/admin/students/:id/photo", "/teacher/students/:id/photo"];

router.get(
  STUDENT_DETAIL_PATHS,
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const [student] = await db
      .select()
      .from(studentsTable)
      .where(and(eq(studentsTable.id, String(req.params.id ?? "")), teacherStudentScope(req)))
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

// Kept off the list responses on purpose — only this call hands the password back.
router.get(
  STUDENT_CREDENTIAL_PATHS,
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const [student] = await db
      .select({ plainPassword: studentsTable.plainPassword })
      .from(studentsTable)
      .where(eq(studentsTable.id, String(req.params.id ?? "")))
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json({ password: student.plainPassword });
  },
);

router.patch(
  STUDENT_PHOTO_PATHS,
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const photo = req.body?.photo;
    if (photo !== null && typeof photo !== "string") {
      res.status(400).json({ error: "Send a photo data URL, or null to remove it." });
      return;
    }
    if (typeof photo === "string" && !/^data:image\/(png|jpeg|webp);base64,/.test(photo)) {
      res.status(400).json({ error: "Only PNG, JPEG or WebP images are accepted." });
      return;
    }
    if (typeof photo === "string" && photo.length > 1_500_000) {
      res.status(400).json({ error: "That image is too large." });
      return;
    }
    const [student] = await db
      .update(studentsTable)
      .set({ photo })
      .where(eq(studentsTable.id, String(req.params.id ?? "")))
      .returning();
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

router.patch(
  ["/admin/students/:id/remark", "/teacher/students/:id/remark"],
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const raw = req.body?.remark;
    if (raw !== null && typeof raw !== "string") {
      res.status(400).json({ error: "Send a remark, or null to clear it." });
      return;
    }
    const remark = typeof raw === "string" ? raw.trim().slice(0, 2000) : null;
    const [student] = await db
      .update(studentsTable)
      .set({ remark: remark === "" ? null : remark })
      .where(eq(studentsTable.id, String(req.params.id ?? "")))
      .returning();
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

// Mark a student as having left the course — passed out, dropped out or stopped for another
// reason — with their last day, or clear it (`{ leftOn: null }`) to bring them back. Their
// data up to that day stays exactly as it is; after it they leave the register, the
// project lists and the desk counts, and nothing more falls due for them.
// Shared by the admin/teacher and branch routes. A branch may only touch its own students.
async function setStudentLeft(
  id: string,
  body: { leftOn?: unknown; reason?: unknown },
  branchId: number | null,
  res: import("express").Response,
): Promise<void> {
  const scope = branchId != null
    ? and(eq(studentsTable.id, id), eq(studentsTable.branchId, branchId))
    : eq(studentsTable.id, id);
  if (body.leftOn === null) {
    const [student] = await db
      .update(studentsTable)
      .set({ leftOn: null, leftReason: null })
      .where(scope)
      .returning();
    if (!student) { res.status(404).json({ error: "Student not found." }); return; }
    res.json(studentView(student));
    return;
  }
  const leftOn = typeof body.leftOn === "string" ? body.leftOn.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(leftOn) || Number.isNaN(new Date(`${leftOn}T00:00:00Z`).getTime())) {
    res.status(400).json({ error: "Choose the student's last day." });
    return;
  }
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!reason) {
    res.status(400).json({ error: "Choose the course status (left, completed, job placement or other)." });
    return;
  }
  const [existing] = await db
    .select({ dateOfJoining: studentsTable.dateOfJoining })
    .from(studentsTable)
    .where(scope)
    .limit(1);
  if (!existing) { res.status(404).json({ error: "Student not found." }); return; }
  if (leftOn < String(existing.dateOfJoining).slice(0, 10)) {
    res.status(400).json({ error: "The last day cannot be before the joining date." });
    return;
  }
  const [student] = await db
    .update(studentsTable)
    .set({ leftOn, leftReason: reason })
    .where(scope)
    .returning();
  res.json(studentView(student!));
}

router.patch(
  ["/admin/students/:id/left", "/teacher/students/:id/left"],
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    await setStudentLeft(String(req.params.id ?? ""), req.body ?? {}, null, res);
  },
);

router.patch(
  "/branch/students/:id/left",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    await setStudentLeft(rootBranchStudentId(req), req.body ?? {}, req.auth.branchId, res);
  },
);

// Attendance rows are keyed by week number counted from the Monday of the joining week,
// so changing a joining date would silently slide every recorded day onto a different
// real date (and hide the early ones). Re-key the rows so each mark stays on the date it
// was taken. Days that now fall before the new joining week keep their row at week <= 0:
// hidden from the course, never deleted, and back again if the date is moved earlier.
async function updateStudentKeepingAttendance(
  where: SQL | undefined,
  id: string,
  values: Partial<typeof studentsTable.$inferInsert> & { dateOfJoining: string },
) {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select({ dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
      .from(studentsTable)
      .where(where)
      .limit(1);
    const [student] = await tx.update(studentsTable).set(values).where(where).returning();
    if (!student || !before?.dateOfJoining) return student;
    const oldMonday = mondayOf(new Date(`${String(before.dateOfJoining).slice(0, 10)}T00:00:00Z`));
    const newMonday = mondayOf(new Date(`${values.dateOfJoining}T00:00:00Z`));
    const shift = Math.round((newMonday.getTime() - oldMonday.getTime()) / WEEK_MS);
    if (shift !== 0 && Number.isFinite(shift)) {
      // Two steps, because (student, module, week) is the primary key and a single
      // in-place shift can collide with a row that has not moved yet.
      await tx
        .update(attendanceTable)
        .set({ week: sql`${attendanceTable.week} + 1000000` })
        .where(eq(attendanceTable.studentId, id));
      await tx
        .update(attendanceTable)
        .set({ week: sql`${attendanceTable.week} - 1000000 - ${shift}` })
        .where(eq(attendanceTable.studentId, id));
    }
    return student;
  });
}

// Admin and module owners edit the same record. The email has to stay unique across
// the register, so a value already held by another student is refused (409).
router.patch(
  ["/admin/students/:id", "/teacher/students/:id"],
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const parsed = UpdateStudentBody.safeParse(req.body);
    if (!parsed.success || !validAdmissionDate(parsed.data.admissionDate)) {
      res.status(400).json({ error: "Please complete all student fields correctly." });
      return;
    }
    const data = parsed.data;
    const id = String(req.params.id ?? "");
    const email = normalizeEmail(data.email);
    const [clash] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .where(and(eq(studentsTable.email, email), ne(studentsTable.id, id)))
      .limit(1);
    if (clash) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    const student = await updateStudentKeepingAttendance(and(eq(studentsTable.id, id), teacherStudentScope(req)), id, {
      fullName: data.fullName.trim(),
      fathersName: data.fathersName.trim(),
      course: data.course.trim(),
      dateOfJoining: data.dateOfJoining.toISOString().slice(0, 10),
      admissionDate: data.admissionDate,
      contactNumber: data.contactNumber.trim(),
      email,
      address: optionalText(data.address),
      guardianContact: optionalText(data.guardianContact),
    });
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

// Module owners manage the same roster, so they can remove a record too.
router.delete(
  "/teacher/students/:id",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const deleted = await db
      .delete(studentsTable)
      .where(eq(studentsTable.id, String(req.params.id ?? "")))
      .returning({ id: studentsTable.id });
    if (!deleted[0]) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.sendStatus(204);
  },
);

router.patch(
  "/teacher/students/:id/password",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const parsed = UpdateStudentPasswordBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter a valid password." });
      return;
    }
    const [student] = await db
      .update(studentsTable)
      .set({
        passwordHash: await hashPassword(parsed.data.password),
        plainPassword: parsed.data.password,
      })
      .where(eq(studentsTable.id, String(req.params.id ?? "")))
      .returning();
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.sendStatus(204);
  },
);

// Which students this module has touched at all — the student list chips and the
// desk counters read the same thing, so they can never disagree.
router.get(
  "/teacher/overview/students",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    res.json(await buildStatus([req.auth.module]));
  },
);

// The module desk shows a period-free glance: how many students this module has
// touched at all. Week-by-week and project-by-project detail lives in the student list.
router.get(
  "/teacher/overview",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const [studentRows] = await db.select({ value: count() }).from(studentsTable);
    const totalStudents = Number(studentRows.value);
    const attendanceRows = await db
      .selectDistinct({ studentId: attendanceTable.studentId })
      .from(attendanceTable)
      .where(eq(attendanceTable.module, req.auth.module));
    const assessmentRows = await db
      .selectDistinct({ studentId: assessmentsTable.studentId })
      .from(assessmentsTable)
      .where(
        and(
          eq(assessmentsTable.module, req.auth.module),
          inArray(assessmentsTable.cycle, projectPlanForModule(req.auth.module).map(({ cycle }) => cycle)),
          isNotNull(assessmentsTable.marks),
        ),
      );
    const attendanceMarked = attendanceRows.length;
    const assessmentMarked = assessmentRows.length;

    // The desk shows students still on the course today: anyone who passed out or dropped
    // out before today is left out of the total.
    const today = todayIso();
    const rosterRows = await db
      .select({ leftOn: studentsTable.leftOn })
      .from(studentsTable);
    const activeStudents = rosterRows.filter((student) => !hasLeftBefore(student, today)).length;

    res.json({
      totalStudents: activeStudents,
      attendanceMarked,
      attendancePending: Math.max(0, totalStudents - attendanceMarked),
      assessmentMarked,
      assessmentPending: Math.max(0, totalStudents - assessmentMarked),
    });
  },
);

router.get(
  "/teacher/attendance/week-summary",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const rawWeek = Number(req.query.week ?? 1);
    const week = Number.isInteger(rawWeek) && rawWeek >= 1 ? rawWeek : 1;
    const [studentRows] = await db.select({ value: count() }).from(studentsTable);
    const totalStudents = Number(studentRows.value);
    const markedRows = await db
      .selectDistinct({ studentId: attendanceTable.studentId })
      .from(attendanceTable)
      .where(
        and(
          eq(attendanceTable.module, req.auth.module),
          eq(attendanceTable.week, week),
        ),
      );
    const uploaded = markedRows.length;
    res.json({
      totalStudents,
      uploaded,
      pending: Math.max(0, totalStudents - uploaded),
    });
  },
);

router.post(
  "/admin/modules/:module/attendance",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const parsed = SaveTeacherAttendanceBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter valid attendance records." });
      return;
    }
    for (const entry of parsed.data.records) {
      await db
        .insert(attendanceTable)
        .values({
          studentId: entry.studentId,
          module,
          week: parsed.data.week,
          status: entry.status,
          recordedByAdmin: Number(req.auth!.userId),
        })
        .onConflictDoUpdate({
          target: [
            attendanceTable.studentId,
            attendanceTable.module,
            attendanceTable.week,
          ],
          set: {
            status: entry.status,
            recordedByAdmin: Number(req.auth!.userId),
            recordedAt: new Date(),
          },
        });
    }
    const rows = await db
      .select({
        record: attendanceTable,
        studentName: studentsTable.fullName,
      })
      .from(attendanceTable)
      .innerJoin(studentsTable, eq(attendanceTable.studentId, studentsTable.id))
      .where(
        and(
          eq(attendanceTable.module, module),
          eq(attendanceTable.week, parsed.data.week),
        ),
      );
    res.json(
      SaveTeacherAttendanceResponse.parse(
        rows.map((row) => attendanceView(row.record, row.studentName)),
      ),
    );
  },
);

router.get(
  "/admin/modules/:module/attendance/daily",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const studentId = typeof req.query.studentId === "string" ? req.query.studentId : undefined;
    if (!studentId) {
      res.status(400).json({ error: "Choose a student." });
      return;
    }
    const rows = await db
      .select()
      .from(attendanceTable)
      .where(
        and(
          eq(attendanceTable.module, module),
          eq(attendanceTable.studentId, studentId),
        ),
      )
      .orderBy(asc(attendanceTable.week));
    res.json(rows);
  },
);

router.post(
  "/admin/modules/:module/attendance/daily",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const body = req.body as {
      studentId?: unknown;
      records?: unknown;
    };
    if (
      typeof body.studentId !== "string" ||
      !body.studentId ||
      !Array.isArray(body.records)
    ) {
      res.status(400).json({ error: "Enter valid attendance records." });
      return;
    }
    for (const raw of body.records) {
      const entry = raw as Record<string, unknown>;
      const week = Number(entry.week);
      const days = ["mon", "tue", "wed", "thu", "fri", "sat"];
      if (
        !Number.isInteger(week) ||
        week < 1 ||
        week > 52 ||
        !days.every((day) => typeof entry[day] === "boolean")
      ) {
        res.status(400).json({ error: "Enter valid attendance records." });
        return;
      }
      const mon = entry.mon as boolean;
      const tue = entry.tue as boolean;
      const wed = entry.wed as boolean;
      const thu = entry.thu as boolean;
      const fri = entry.fri as boolean;
      const sat = entry.sat as boolean;
      const presentDays = [mon, tue, wed, thu, fri, sat].filter(Boolean).length;
      const status = presentDays >= 4 ? "present" : "absent";
      await db
        .insert(attendanceTable)
        .values({
          studentId: body.studentId,
          module,
          week,
          status,
          mon,
          tue,
          wed,
          thu,
          fri,
          sat,
          recordedByAdmin: Number(req.auth!.userId),
        })
        .onConflictDoUpdate({
          target: [
            attendanceTable.studentId,
            attendanceTable.module,
            attendanceTable.week,
          ],
          set: { status, mon, tue, wed, thu, fri, sat, recordedByAdmin: Number(req.auth!.userId), recordedAt: new Date() },
        });
    }
    res.json({ ok: true });
  },
);

// The picker is a calendar month ("2026-09"). Counts are taken from the students whose
// course actually covers that calendar month, not the roster as a whole — enrollment is
// per student, so a month where ten students joined lists ten, a later month where five
// more joined lists fifteen. A student's slices are calendar-aligned by construction, so
// the slice whose start falls in the picked month IS their enrollment record for it.
router.get(
  "/admin/modules/:module/attendance/summary",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const rawMonth = typeof req.query.month === "string" ? req.query.month : "";
    const monthKey = /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth)
      ? rawMonth
      : isoDay(new Date()).slice(0, 7);
    const branchId = typeof req.query.branchId === "string" ? Number(req.query.branchId) : null;

    const students = await db
      .select({ id: studentsTable.id, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn, branchId: studentsTable.branchId })
      .from(studentsTable)
      .where(branchId != null ? eq(studentsTable.branchId, branchId) : undefined);
    const studentIds = students.map((s) => s.id);
    const attendanceRows = await db
      .select()
      .from(attendanceTable)
      .where(and(eq(attendanceTable.module, module), inArray(attendanceTable.studentId, studentIds)));
    const byStudent = new Map<string, (typeof attendanceTable.$inferSelect)[]>();
    for (const row of attendanceRows) {
      byStudent.set(row.studentId, [...(byStudent.get(row.studentId) ?? []), row]);
    }
    const assessments = await db
      .select()
      .from(assessmentsTable)
      .where(and(eq(assessmentsTable.module, module), inArray(assessmentsTable.studentId, studentIds)));

    const events = await eventDates();

    // The month picker is offered every month in which at least one student's course
    // ran. Empty months between two covered ones still show a zero — skipping them
    // would make the next month look adjacent.
    const monthKeys = new Set<string>();
    for (const student of students) {
      for (const slice of courseMonths(student.dateOfJoining, events, student.leftOn)) {
        if (slice.start) monthKeys.add(slice.start.slice(0, 7));
      }
    }
    const months = [...monthKeys].sort();
    const currentKey = isoDay(new Date()).slice(0, 7);
    if (months.length > 0 && currentKey >= months[0] && currentKey <= months[months.length - 1]) {
      monthKeys.add(currentKey);
    }
    const orderedMonths = [...monthKeys].sort();

    let studentsMarked = 0;
    let presentDays = 0;
    let possibleDays = 0;
    // Projects are counted by due date: every project of every student that falls due in
    // the picked calendar month, and how many of those already carry a mark.
    let projectsDue = 0;
    let projectsMarked = 0;
    for (const student of students) {
      for (const slot of projectsDueIn(module, student.dateOfJoining, monthKey, student.leftOn)) {
        projectsDue += 1;
        if (assessments.some((a) => a.studentId === student.id && a.cycle === slot.cycle && a.marks != null)) projectsMarked += 1;
      }
      const slice = courseMonths(student.dateOfJoining, events, student.leftOn).find(
        (s) => s.start && s.start.slice(0, 7) === monthKey,
      );
      if (!slice) continue; // not enrolled during this calendar month
      possibleDays += slice.days.length;
      const { present: presentOn } = attendanceDatesByModule(
        student.dateOfJoining,
        byStudent.get(student.id) ?? [],
      );
      const present = slice.days.filter((day) => presentOn.get(day)?.has(module)).length;
      presentDays += present;
      if (present > 0) studentsMarked += 1;

    }

    const totalStudents = students.reduce(
      (sum, student) =>
        sum +
        (courseMonths(student.dateOfJoining, events, student.leftOn).some(
          (s) => s.start && s.start.slice(0, 7) === monthKey,
        )
          ? 1
          : 0),
      0,
    );

    res.json({
      month: monthKey,
      months: orderedMonths,
      totalStudents,
      studentsMarked,
      studentsPending: Math.max(0, totalStudents - studentsMarked),
      marked: presentDays,
      expected: possibleDays,
      pending: Math.max(0, possibleDays - presentDays),
      assessmentMarked: projectsMarked,
      // Due-date based now: how many projects fell due this month and how many are marked.
      projectsDue,
      projectsMarked,
      projectsPending: Math.max(0, projectsDue - projectsMarked),
    });
  },
);

router.get(
  "/admin/modules/:module/activity",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const [attendanceRows] = await db
      .select({ value: max(attendanceTable.week) })
      .from(attendanceTable)
      .where(eq(attendanceTable.module, module));
    const [assessmentRows] = await db
      .select({ value: max(assessmentsTable.cycle) })
      .from(assessmentsTable)
      .where(
        and(
          eq(assessmentsTable.module, module),
          isNotNull(assessmentsTable.marks),
        ),
      );
    res.json({
      latestWeek: attendanceRows?.value ? Number(attendanceRows.value) : null,
      latestCycle: assessmentRows?.value ? Number(assessmentRows.value) : null,
    });
  },
);

router.get(
  "/admin/modules/:module/assessments",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const parsed = GetTeacherAssessmentsQueryParams.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Choose a valid cycle." });
      return;
    }
    const rows = await db
      .select({
        record: assessmentsTable,
        studentName: studentsTable.fullName,
      })
      .from(assessmentsTable)
      .innerJoin(studentsTable, eq(assessmentsTable.studentId, studentsTable.id))
      .where(
        and(
          eq(assessmentsTable.module, module),
          eq(assessmentsTable.cycle, parsed.data.cycle),
        ),
      );
    res.json(
      GetTeacherAssessmentsResponse.parse(
        rows.map((row) => assessmentView(row.record, row.studentName)),
      ),
    );
  },
);

router.post(
  "/admin/modules/:module/assessments",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const parsed = SaveTeacherAssessmentsBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter valid assessment records." });
      return;
    }
    for (const entry of parsed.data.records) {
      await db
        .insert(assessmentsTable)
        .values({
          studentId: entry.studentId,
          module,
          cycle: parsed.data.cycle,
          marks: entry.marks,
          feedback: entry.feedback,
          enteredAt: new Date(),
          enteredByAdmin: Number(req.auth!.userId),
        })
        .onConflictDoUpdate({
          target: [
            assessmentsTable.studentId,
            assessmentsTable.module,
            assessmentsTable.cycle,
          ],
          set: {
            marks: entry.marks,
            feedback: entry.feedback,
            enteredAt: new Date(),
            enteredByAdmin: Number(req.auth!.userId),
          },
        });
    }
    const rows = await db
      .select({
        record: assessmentsTable,
        studentName: studentsTable.fullName,
      })
      .from(assessmentsTable)
      .innerJoin(studentsTable, eq(assessmentsTable.studentId, studentsTable.id))
      .where(
        and(
          eq(assessmentsTable.module, module),
          eq(assessmentsTable.cycle, parsed.data.cycle),
        ),
      );
    res.json(
      SaveTeacherAssessmentsResponse.parse(
        rows.map((row) => assessmentView(row.record, row.studentName)),
      ),
    );
  },
);

router.get(
  "/student/attendance",
  requireRole("student"),
  async (req, res): Promise<void> => {
    if (!req.auth?.studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const rows = await db
      .select()
      .from(attendanceTable)
      .where(eq(attendanceTable.studentId, req.auth.studentId))
      .orderBy(asc(attendanceTable.week));
    const summary = (await studentModuleKeys(req.auth.studentId)).map((module) => {
      const moduleRows = rows.filter((row) => row.module === module);
      const present = moduleRows.filter((row) => row.status === "present").length;
      return {
        module,
        present,
        recorded: moduleRows.length,
        percentage: moduleRows.length
          ? Math.round((present / moduleRows.length) * 100)
          : 0,
      };
    });
    const weeks = Array.from(
      { length: Math.max(DEFAULT_WEEKS, ...rows.map((row) => row.week)) },
      (_, index) => {
        const week = index + 1;
        const atWeek = rows.filter((row) => row.week === week);
        return {
          week,
          ai: atWeek.find((row) => row.module === "ai")?.status ?? null,
          dm: atWeek.find((row) => row.module === "dm")?.status ?? null,
          sm: atWeek.find((row) => row.module === "sm")?.status ?? null,
        };
      },
    );
    res.json(GetStudentAttendanceReportResponse.parse({ summary, weeks }));
  },
);

router.get(
  "/student/assessments",
  requireRole("student"),
  async (req, res): Promise<void> => {
    if (!req.auth?.studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const rows = await db
      .select()
      .from(assessmentsTable)
      .where(eq(assessmentsTable.studentId, req.auth.studentId))
      .orderBy(asc(assessmentsTable.cycle));
    const report = Object.fromEntries(
      (await studentModuleKeys(req.auth.studentId)).map((module) => {
        const usesNamedPlan = module === "ai" || module === "dm";
        const hasPreviousProject = rows.some((row) => row.module === module && row.cycle === 12);
        const cycles = usesNamedPlan
          ? projectPlanForModule(module, hasPreviousProject).map(({ cycle }) => cycle)
          : Array.from({ length: Math.max(DEFAULT_CYCLES, ...rows.map((row) => row.cycle)) }, (_, index) => index + 1);
        return [module, cycles.map((cycle) => {
          const found = rows.find((row) => row.module === module && row.cycle === cycle);
          return found
            ? assessmentView(found)
            : {
                studentId: req.auth?.studentId ?? "",
                studentName: "",
                module,
                cycle,
                marks: null,
                feedback: null,
                enteredAt: null,
              };
        })];
      }),
    );
    res.json(GetStudentAssessmentReportResponse.parse(report));
  },
);

// ------------------------------------------------------------ up-to-date as of today
// The two icons on the student list answer "is anything outstanding right now", so
// both are measured against today rather than against the whole course.

function todayIso(): string {
  return isoDay(new Date());
}

// A teaching day counts as dealt with once it was explicitly saved (its lock bit is
// set), or a present flag was recorded before locking existed.
function handledDatesByModule(
  joinedOn: string | null,
  rows: (typeof attendanceTable.$inferSelect)[],
): Map<string, Set<string>> {
  const byDate = new Map<string, Set<string>>();
  if (!joinedOn) return byDate;
  const anchor = mondayOf(new Date(`${joinedOn}T00:00:00Z`));
  for (const row of rows) {
    DAY_FLAG_ORDER.forEach((key, offset) => {
      if (!row[key] && !isLocked(row.lockedDays, key)) return;
      const date = new Date(anchor);
      date.setUTCDate(date.getUTCDate() + (row.week - 1) * 7 + offset);
      const day = isoDay(date);
      if (!byDate.has(day)) byDate.set(day, new Set());
      byDate.get(day)!.add(row.module);
    });
  }
  return byDate;
}

// Today only: green once the current date has been marked, and the next day turns it
// outstanding again until that day is marked too. The one exception is Sunday, which is
// not a teaching day, so nothing is due from anybody. A student whose course has not
// started (or has finished) still counts as outstanding — today's attendance is simply
// not on record for them.
function attendancePendingFor(
  joinedOn: string | null,
  rows: (typeof attendanceTable.$inferSelect)[],
  module: Module,
  today: string,
  isEvent = false,
  isClassCancelled = false,
): number {
  const date = new Date(`${today}T00:00:00Z`);
  if ((date.getUTCDay() + 6) % 7 > 5) return 0; // Sunday
  if (isEvent) return 0; // a PTM or holiday: nobody was marked, nobody is at fault
  if (isClassCancelled) return 0;
  const slot = weekAndDayFor(joinedOn, date);
  if (!slot) return 1; // outside this student's course — nothing recorded for today
  const row = rows.find((r) => r.module === module && r.week === slot.week);
  const done = row ? row[slot.day] || isLocked(row.lockedDays, slot.day) : false;
  return done ? 0 : 1;
}

// Only projects whose calendar-day submission window has closed count as outstanding.
function marksPendingFor(
  joinedOn: string | null,
  rows: (typeof assessmentsTable.$inferSelect)[],
  module: Module,
  today: string,
  leftOn: string | null = null,
): number {
  let pending = 0;
  for (const slot of projectSchedule(module, joinedOn, leftOn)) {
    if (today <= slot.due) continue; // not due yet
    const record = rows.find((row) => row.module === module && row.cycle === slot.cycle);
    if (record?.marks == null) pending += 1;
  }
  return pending;
}

type StatusPayload = {
  attendance: string[];
  assessment: string[];
  pendingAttendance: Record<string, number>;
  pendingMarks: Record<string, number>;
};

// Shared by both portals: the module desk asks about its own module, the admin asks
// about all three at once and a student is only clear when nothing anywhere is due.
async function buildStatus(scope: readonly Module[]): Promise<StatusPayload> {
  const today = todayIso();
  const students = await db
    .select({ id: studentsTable.id, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
    .from(studentsTable);
  const attendanceRows = await db.select().from(attendanceTable);
  const assessmentRows = await db.select().from(assessmentsTable);
  const events = await eventDates();
  const isEventToday = events.has(today);
  const cancelledTodayRows = await db
    .select({ module: moduleClassCancellationsTable.module })
    .from(moduleClassCancellationsTable)
    .where(and(inArray(moduleClassCancellationsTable.module, [...scope]), eq(moduleClassCancellationsTable.date, today)));
  const cancelledToday = new Set(cancelledTodayRows.map((row) => row.module));

  const payload: StatusPayload = {
    attendance: [],
    assessment: [],
    pendingAttendance: {},
    pendingMarks: {},
  };
  for (const student of students) {
    const ownAttendance = attendanceRows.filter((row) => row.studentId === student.id);
    const ownAssessments = assessmentRows.filter((row) => row.studentId === student.id);
    let attendancePending = 0;
    let marksPending = 0;
    const left = hasLeftBefore(student, today);
    for (const module of scope) {
      if (!left) attendancePending += attendancePendingFor(
        student.dateOfJoining,
        ownAttendance.filter((row) => row.module === module),
        module,
        today,
        isEventToday,
        cancelledToday.has(module),
      );
      marksPending += marksPendingFor(student.dateOfJoining, ownAssessments, module, today, student.leftOn);
    }
    payload.pendingAttendance[student.id] = attendancePending;
    payload.pendingMarks[student.id] = marksPending;
    if (attendancePending === 0) payload.attendance.push(student.id);
    if (marksPending === 0) payload.assessment.push(student.id);
  }
  return payload;
}

// ---------------------------------------------------------------- day status
// The module desk and the admin module page both answer the same question: how did this
// module do on *this* day. Every counter moves with the date rather than describing the
// whole course at once, so a back date can be read the same way today is.
//
// An event day reports the event instead of counts — nobody was marked on it and it is
// not in anyone's percentage. Sunday was never a teaching day, so it is equally empty.
async function buildDayStatus(module: Module, date: Date, branchId?: number | null) {
  const iso = isoDay(date);
  const events = await eventDates();
  const eventTitle = events.get(iso) ?? null;
  const classCancellation = await classCancellationFor(module, iso);
  const sunday = (date.getUTCDay() + 6) % 7 > 5;
  const students = await db
    .select()
    .from(studentsTable)
    .where(branchId != null ? eq(studentsTable.branchId, branchId) : undefined)
    .orderBy(asc(studentsTable.fullName));
  const studentIds = (await db
    .select({ id: studentsTable.id })
    .from(studentsTable)
    .where(branchId != null ? eq(studentsTable.branchId, branchId) : undefined))
    .map((s) => s.id);
  const attendanceRows = await db
    .select()
    .from(attendanceTable)
    .where(and(eq(attendanceTable.module, module), inArray(attendanceTable.studentId, studentIds)));
  const assessmentRows = await db
    .select()
    .from(assessmentsTable)
    .where(and(eq(assessmentsTable.module, module), inArray(assessmentsTable.studentId, studentIds)));

  const result = {
    date: iso,
    sunday,
    event: eventTitle == null ? null : { date: iso, title: eventTitle },
    classCancellation: classCancellation ? { date: iso, reason: classCancellation.reason } : null,
    totalStudents: students.length,
    // eligible = students whose course is actually running on this date. Someone who has
    // not joined yet cannot be present, absent or on leave, so they are not counted here —
    // the roster total above still includes them.
    eligible: 0,
    present: 0,
    absent: 0,
    leave: 0,
    unmarked: 0,
    presentNames: [] as Array<{ id: string; fullName: string }>,
    absentNames: [] as Array<{ id: string; fullName: string }>,
    leaveNames: [] as Array<{ id: string; fullName: string }>,
    unmarkedNames: [] as Array<{ id: string; fullName: string }>,
    assessmentMarked: 0,
    assessmentPending: 0,
  };
  if (eventTitle != null || classCancellation || sunday) return result;

  for (const student of students) {
    const slot = weekAndDayFor(student.dateOfJoining, date, student.leftOn);
    if (slot) {
      result.eligible += 1;
      const row = attendanceRows.find((r) => r.studentId === student.id && r.week === slot.week);
      const onLeave = row ? ((row.leaveDays ?? 0) & dayBit(slot.day)) !== 0 : false;
      const markedPresent = row ? Boolean(row[slot.day]) : false;
      // Leave records the day flag as present too, so it needs its own bucket here or it
      // would be counted as present and nobody would see it.
      if (onLeave) { result.leave += 1; result.leaveNames.push({ id: student.id, fullName: student.fullName }); }
      else if (markedPresent) { result.present += 1; result.presentNames.push({ id: student.id, fullName: student.fullName }); }
      // A recorded absent and a day nobody touched both leave the day flag false; the
      // locked bit is the only thing that tells them apart.
      else if (row && isLocked(row.lockedDays, slot.day)) { result.absent += 1; result.absentNames.push({ id: student.id, fullName: student.fullName }); }
      else { result.unmarked += 1; result.unmarkedNames.push({ id: student.id, fullName: student.fullName }); }
    }

    // Marks count the projects that have fallen due by this date. Only for students inside
    // their course: a finished course must not sit at "pending" forever.
    const inCourse = courseMonths(student.dateOfJoining, events, student.leftOn)
      .some((slice) => iso >= slice.start && iso <= slice.end);
    if (inCourse) {
      const due = marksPendingFor(student.dateOfJoining, assessmentRows, module, iso, student.leftOn);
      if (due === 0) result.assessmentMarked += 1;
      else result.assessmentPending += due;
    }
  }
  return result;
}

router.get(
  "/teacher/day-status",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const date = parseDayParam(req.query.date);
    if (!date) {
      res.status(400).json({ error: "Choose a valid date." });
      return;
    }
    res.json(await buildDayStatus(req.auth.module, date));
  },
);

router.get(
  "/admin/modules/:module/day-status",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const date = parseDayParam(req.query.date);
    if (!date) {
      res.status(400).json({ error: "Choose a valid date." });
      return;
    }
    const branchId = typeof req.query.branchId === "string" ? Number(req.query.branchId) : null;
    res.json(await buildDayStatus(module, date, branchId));
  },
);

// Branch module day status — mirrors admin but scoped to the session's branch.
router.get(
  "/branch/modules/:module/day-status",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = req.params.module as Module;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const date = parseDayParam(req.query.date);
    if (!date) {
      res.status(400).json({ error: "Choose a valid date." });
      return;
    }
    res.json(await buildDayStatus(module, date, req.auth.branchId));
  },
);

// ---------------------------------------------------------------- day register
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// Week numbers are per student — week 1 is the week that student joined — so one
// calendar date lands on a different week row for each student.
// leftOn: a student who passed out / dropped out has no teaching day after their last day.
function weekAndDayFor(
  joinedOn: string | null,
  date: Date,
  leftOn: string | null = null,
): { week: number; day: (typeof DAY_FLAG_ORDER)[number] } | null {
  if (!joinedOn) return null;
  if (leftOn && isoDay(date) > leftOn) return null; // after the student left the course
  const joinDate = new Date(`${joinedOn}T00:00:00Z`);
  if (Number.isNaN(joinDate.getTime())) return null;
  const index = (date.getUTCDay() + 6) % 7;
  if (index > 5) return null; // Sunday is not a teaching day
  const week =
    Math.round(
      (mondayOf(date).getTime() - mondayOf(joinDate).getTime()) / WEEK_MS,
    ) + 1;
  if (week < 1) return null; // before this student enrolled
  const day = DAY_FLAG_ORDER[index];
  return day ? { week, day } : null;
}

function dayBit(day: (typeof DAY_FLAG_ORDER)[number]): number {
  return 1 << DAY_FLAG_ORDER.indexOf(day);
}

function isLocked(lockedDays: number | null | undefined, day: (typeof DAY_FLAG_ORDER)[number]): boolean {
  return ((lockedDays ?? 0) & dayBit(day)) !== 0;
}

// Today on the institute's calendar (IST). Attendance can only be written for a day that
// has already started — a future day saved early would read as "already marked".
function todayIstIso(): string {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function isFutureDay(date: Date): boolean {
  return isoDay(date) > todayIstIso();
}

function parseDayParam(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

router.get(
  "/teacher/attendance/class-cancellation",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const date = typeof req.query.date === "string" ? req.query.date : "";
    if (!parseDayParam(date)) {
      res.status(400).json({ error: "Choose a valid date." });
      return;
    }
    const cancellation = await classCancellationFor(req.auth.module, date);
    res.json(cancellation ? { date: cancellation.date, reason: cancellation.reason } : null);
  },
);

router.post(
  "/teacher/attendance/class-cancellation",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const body = (req.body ?? {}) as { date?: unknown; reason?: unknown };
    const date = typeof body.date === "string" ? body.date.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const parsedDate = parseDayParam(date);
    if (!parsedDate) {
      res.status(400).json({ error: "Choose a valid date." });
      return;
    }
    if ((parsedDate.getUTCDay() + 6) % 7 > 5) {
      res.status(400).json({ error: "Sunday is already a day off." });
      return;
    }
    if (!reason || reason.length > 1000) {
      res.status(400).json({ error: "Add a reason (up to 1,000 characters)." });
      return;
    }
    const [saved] = await db
      .insert(moduleClassCancellationsTable)
      .values({ module: req.auth.module, date, reason, createdBy: Number(req.auth.userId) })
      .onConflictDoUpdate({
        target: [moduleClassCancellationsTable.module, moduleClassCancellationsTable.date],
        set: { reason, createdBy: Number(req.auth.userId), createdAt: new Date() },
      })
      .returning({ module: moduleClassCancellationsTable.module });
    if (!saved) {
      res.status(500).json({ error: "Could not save the class cancellation." });
      return;
    }
    res.json({ date, reason });
  },
);

router.delete(
  "/teacher/attendance/class-cancellation/:date",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const date = Array.isArray(req.params.date) ? req.params.date[0] ?? "" : req.params.date ?? "";
    if (!parseDayParam(date)) {
      res.status(400).json({ error: "Choose a valid date." });
      return;
    }
    const [removed] = await db
      .delete(moduleClassCancellationsTable)
      .where(and(eq(moduleClassCancellationsTable.module, req.auth.module), eq(moduleClassCancellationsTable.date, date)))
      .returning({ module: moduleClassCancellationsTable.module });
    if (!removed) {
      res.status(404).json({ error: "No canceled class was recorded for this date." });
      return;
    }
    res.status(204).end();
  },
);

// Per-day status for one calendar month, for the circles on the register's date picker.
// It applies the same rules as GET /teacher/attendance/day, so a day reads "marked" here
// exactly when every eligible row on that day's register has been saved:
//   off     — an institute event, or this module's class was cancelled that day
//   marked  — every student enrolled by then has a saved mark (P, A or L)
//   pending — at least one of them has not been marked yet
// Sundays and days with nobody enrolled are left out. Future days are returned too; the
// client hides them, because "today" depends on the teacher's clock, not the server's.
router.get(
  "/teacher/attendance/month-status",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const module = req.auth?.module;
    if (!module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const month = typeof req.query.month === "string" ? req.query.month : "";
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    const year = match ? Number(match[1]) : NaN;
    const monthIndex = match ? Number(match[2]) - 1 : NaN;
    if (!match || monthIndex < 0 || monthIndex > 11) {
      res.status(400).json({ error: "Choose a valid month (YYYY-MM)." });
      return;
    }
    const [students, rows, events, cancellations] = await Promise.all([
      db.select({ id: studentsTable.id, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn }).from(studentsTable),
      db.select().from(attendanceTable).where(eq(attendanceTable.module, module)),
      eventDates(),
      classCancellationsFor([module]),
    ]);
    const cancelled = cancellations.get(module) ?? new Map<string, string>();
    const rowFor = new Map(rows.map((row) => [`${row.studentId}:${row.week}`, row]));
    const days: Record<string, "marked" | "pending" | "off"> = {};
    const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    for (let d = 1; d <= lastDay; d += 1) {
      const date = new Date(Date.UTC(year, monthIndex, d));
      if ((date.getUTCDay() + 6) % 7 > 5) continue; // Sunday
      const iso = isoDay(date);
      if (events.has(iso) || cancelled.has(iso)) {
        days[iso] = "off";
        continue;
      }
      let eligible = 0;
      let marked = 0;
      for (const student of students) {
        if (String(student.dateOfJoining).slice(0, 10) > iso) continue;
        const slot = weekAndDayFor(student.dateOfJoining, date, student.leftOn);
        if (!slot) continue;
        eligible += 1;
        const row = rowFor.get(`${student.id}:${slot.week}`);
        if (row && (Boolean(row[slot.day]) || isLocked(row.lockedDays, slot.day))) marked += 1;
      }
      if (eligible === 0) continue;
      days[iso] = marked === eligible ? "marked" : "pending";
    }
    res.json({ month, days });
  },
);

// One row per student for a single calendar date, so a module owner can fill the
// whole register in one pass instead of opening each student's calendar.
router.get(
  "/teacher/attendance/day",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const date = parseDayParam(req.query.date);
    if (!date) {
      res.status(400).json({ error: "Choose a valid date." });
      return;
    }
    const students = await db
      .select()
      .from(studentsTable)
      .orderBy(asc(studentsTable.fullName));
    // Only students enrolled on or before this date show up. A teacher marking a day in
    // November must not see students who enrolled in December — the register for that
    // month is a snapshot of who was actually there, and it stays that way.
    const enrolled = students.filter((s) => String(s.dateOfJoining).slice(0, 10) <= isoDay(date) && !hasLeftBefore(s, isoDay(date)));
    const rows = await db
      .select()
      .from(attendanceTable)
      .where(eq(attendanceTable.module, req.auth.module));

    res.json(
      enrolled.map((student) => {
        const slot = weekAndDayFor(student.dateOfJoining, date, student.leftOn);
        const row = slot
          ? rows.find((r) => r.studentId === student.id && r.week === slot.week)
          : undefined;
        return {
          ...studentView(student),
          week: slot?.week ?? null,
          // eligible = the date sits inside this student's course and is not a Sunday
          eligible: slot != null,
          present: slot && row ? Boolean(row[slot.day]) : false,
          // On leave records the day flag as present too; this bit tells them apart.
          leave: slot && row ? ((row.leaveDays ?? 0) & dayBit(slot.day)) !== 0 : false,
          recorded: Boolean(row),
          // Whether THIS day has actually been saved for the student — the lock bit is
          // what distinguishes "explicitly absent" from "the week row exists but
          // nobody touched today yet".
          markedToday: slot && row ? Boolean(row[slot.day]) || isLocked(row.lockedDays, slot.day) : false,
        };
      }),
    );
  },
);

// Ticked students become present, the leave list becomes leave (which still counts as
// attended), the rest of the submitted list becomes absent, and anyone left out of all
// three arrays keeps whatever they already had. Days stay editable: saving again just
// overwrites the day, so a mistake can be fixed.
router.post(
  "/teacher/attendance/day",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const body = (req.body ?? {}) as {
      date?: string;
      present?: unknown;
      absent?: unknown;
      leave?: unknown;
    };
    const date = parseDayParam(body.date);
    if (date && await classCancellationFor(req.auth.module, isoDay(date))) {
      res.status(409).json({ error: "This module's class is marked as canceled for that date." });
      return;
    }
    const present = Array.isArray(body.present)
      ? body.present.filter((id): id is string => typeof id === "string")
      : [];
    const absent = Array.isArray(body.absent)
      ? body.absent.filter((id): id is string => typeof id === "string")
      : [];
    const leave = Array.isArray(body.leave)
      ? body.leave.filter((id): id is string => typeof id === "string")
      : [];
    if (!date || present.length + absent.length + leave.length === 0) {
      res.status(400).json({ error: "Choose a date and at least one student." });
      return;
    }
    if (isFutureDay(date)) {
      res.status(400).json({ error: "Attendance cannot be marked for a future date." });
      return;
    }

    const touched = [...new Set([...present, ...absent, ...leave])];
    const students = await db
      .select({ id: studentsTable.id, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
      .from(studentsTable)
      .where(inArray(studentsTable.id, touched));
    const existing = await db
      .select()
      .from(attendanceTable)
      .where(
        and(
          eq(attendanceTable.module, req.auth.module),
          inArray(attendanceTable.studentId, touched),
        ),
      );

    const presentSet = new Set(present);
    const leaveSet = new Set(leave);
    let saved = 0;
    let skipped = 0;
    for (const student of students) {
      const slot = weekAndDayFor(student.dateOfJoining, date, student.leftOn);
      if (!slot) {
        skipped += 1;
        continue;
      }
      const row = existing.find(
        (r) => r.studentId === student.id && r.week === slot.week,
      );
      // Only this one day moves; the rest of the week keeps whatever it held.
      const flags = Object.fromEntries(
        DAY_FLAG_ORDER.map((key) => [key, row ? Boolean(row[key]) : false]),
      ) as Record<(typeof DAY_FLAG_ORDER)[number], boolean>;
      flags[slot.day] = presentSet.has(student.id) || leaveSet.has(student.id);
      // Leave marks the day attended, but the leave bit says why.
      const leaveDays = leaveSet.has(student.id)
        ? (row?.leaveDays ?? 0) | dayBit(slot.day)
        : (row?.leaveDays ?? 0) & ~dayBit(slot.day);
      // The lock bits are still written so "today was handled" stays derivable for the
      // status icons (an absence leaves the day flag false), but they no longer refuse
      // an edit — this day is saved as whatever was just submitted.
      const lockedDays = (row?.lockedDays ?? 0) | dayBit(slot.day);
      await db
        .insert(attendanceTable)
        .values({
          studentId: student.id,
          module: req.auth.module,
          week: slot.week,
          status: "present",
          ...flags,
          leaveDays,
          lockedDays,
          recordedBy: Number(req.auth.userId),
        })
        .onConflictDoUpdate({
          target: [
            attendanceTable.studentId,
            attendanceTable.module,
            attendanceTable.week,
          ],
          set: {
            status: "present",
            ...flags,
            leaveDays,
            lockedDays,
            recordedBy: Number(req.auth.userId),
            recordedAt: new Date(),
          },
        });
      saved += 1;
    }
    res.json({ saved, skipped });
  },
);

// Mark attendance for a single student on a date. If that day was already locked/marked
// for the student, it is not overwritten — previously marked attendance stays as-is.
router.post(
  "/teacher/attendance/student",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const body = (req.body ?? {}) as {
      date?: string;
      studentId?: string;
      mark?: "present" | "absent" | "leave";
    };
    const date = parseDayParam(body.date);
    if (!date || !body.studentId || !body.mark) {
      res.status(400).json({ error: "Date, student and mark are required." });
      return;
    }
    if (isFutureDay(date)) {
      res.status(400).json({ error: "Attendance cannot be marked for a future date." });
      return;
    }
    if (date && await classCancellationFor(req.auth.module, isoDay(date))) {
      res.status(409).json({ error: "This module's class is marked as canceled for that date." });
      return;
    }

    const student = await db
      .select({ id: studentsTable.id, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
      .from(studentsTable)
      .where(eq(studentsTable.id, body.studentId))
      .limit(1);
    if (student.length === 0) {
      res.status(404).json({ error: "Student not found." });
      return;
    }

    const slot = weekAndDayFor(student[0].dateOfJoining, date, student[0].leftOn);
    if (!slot) {
      res.status(400).json({ error: "This date is not inside the student's course." });
      return;
    }

    const row = await db
      .select()
      .from(attendanceTable)
      .where(
        and(
          eq(attendanceTable.studentId, body.studentId),
          eq(attendanceTable.module, req.auth.module),
          eq(attendanceTable.week, slot.week),
        ),
      )
      .limit(1);

    // A previously marked day is not locked against edits — the whole point of the
    // per-student Save is to correct a wrong mark. The lock bits stay set so the
    // register still knows this day was handled, but the upsert below overwrites it.
    const alreadyMarked = row.length > 0 && isLocked(row[0].lockedDays ?? 0, slot.day);

    const isPresent = body.mark === "present" || body.mark === "leave";
    const flags = Object.fromEntries(
      DAY_FLAG_ORDER.map((key) => [key, false]),
    ) as Record<(typeof DAY_FLAG_ORDER)[number], boolean>;
    flags[slot.day] = isPresent;

    const leaveDays = body.mark === "leave"
      ? (row.length > 0 ? (row[0].leaveDays ?? 0) : 0) | dayBit(slot.day)
      : (row.length > 0 ? (row[0].leaveDays ?? 0) : 0) & ~dayBit(slot.day);

    const lockedDays = (row.length > 0 ? (row[0].lockedDays ?? 0) : 0) | dayBit(slot.day);

    await db
      .insert(attendanceTable)
      .values({
        studentId: body.studentId,
        module: req.auth.module,
        week: slot.week,
        status: "present",
        ...flags,
        leaveDays,
        lockedDays,
        recordedBy: Number(req.auth.userId),
      })
      .onConflictDoUpdate({
        target: [
          attendanceTable.studentId,
          attendanceTable.module,
          attendanceTable.week,
        ],
        set: {
          status: "present",
          ...flags,
          leaveDays,
          lockedDays,
          recordedBy: Number(req.auth.userId),
          recordedAt: new Date(),
        },
      });

    res.json({ saved: true, alreadyMarked });
  },
);

// Get one student's month attendance across every module they are enrolled in.
// Returns per-module week rows with day flags + leave/locked bits plus calendar events
// for the month so the UI can render a P/A/L grid.
router.get(
  "/teacher/attendance/student-month",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    try {
      const studentId = typeof req.query.studentId === "string" ? req.query.studentId : null;
      const month = typeof req.query.month === "string" ? req.query.month : null; // YYYY-MM
      if (!studentId || !month) {
        res.status(400).json({ error: "studentId and month (YYYY-MM) required." });
        return;
      }
      const [yearStr, monthStr] = month.split("-");
      const year = Number(yearStr);
      const m = Number(monthStr) - 1; // 0-indexed
      if (!year || m < 0 || m > 11) {
        res.status(400).json({ error: "Invalid month." });
        return;
      }
      const from = `${year}-${String(m + 1).padStart(2, "0")}-01`;
      // September has 30 days, so a hard-coded 31 makes the range query fail on the
      // `date` column. Use the real last day of the month instead.
      const lastDay = new Date(year, m + 1, 0).getDate();
      const to = `${year}-${String(m + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;

      const student = await db
        .select({ id: studentsTable.id, fullName: studentsTable.fullName, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
        .from(studentsTable)
        .where(eq(studentsTable.id, studentId))
        .limit(1);
      if (student.length === 0) {
        res.status(404).json({ error: "Student not found." });
        return;
      }

      const events = await db
        .select()
        .from(calendarEventsTable)
        .where(
          and(gte(calendarEventsTable.date, from), lte(calendarEventsTable.date, to)),
        )
        .orderBy(asc(calendarEventsTable.date));
      const eventDates = new Set(events.map((e) => e.date));

      const cancellations = await db
        .select({ module: moduleClassCancellationsTable.module, date: sql<string>`${moduleClassCancellationsTable.date}::text`, reason: moduleClassCancellationsTable.reason })
        .from(moduleClassCancellationsTable)
        .where(and(inArray(moduleClassCancellationsTable.module, ["ai", "dm", "sm"]), gte(moduleClassCancellationsTable.date, from), lte(moduleClassCancellationsTable.date, to)));

      const modules = ["ai", "dm", "sm"];
      const result: Record<string, unknown>[] = [];

      for (const module of modules) {
        const rows = await db
          .select()
          .from(attendanceTable)
          .where(
            and(
              eq(attendanceTable.studentId, studentId),
              eq(attendanceTable.module, module),
            ),
          );

        // All teaching dates in the month for this student, mapped to week+day.
        const monthDates: Record<string, { week: number; day: string }> = {};
        for (let d = 1; d <= 31; d++) {
          const date = new Date(year, m, d);
          if (date.getMonth() !== m) continue;
          const isoDate = date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
          const slot = weekAndDayFor(student[0].dateOfJoining, date, student[0].leftOn);
          if (!slot) continue; // Sunday or before joining
          monthDates[isoDate] = { week: slot.week, day: slot.day };
        }

        const weekRows: Record<string, Record<string, { present: boolean; leave: boolean; locked: boolean }>> = {};
        for (const [date, slot] of Object.entries(monthDates)) {
          const row = rows.find((r) => r.week === slot.week);
          const present = row ? Boolean(row[slot.day as keyof typeof row]) : false;
          const dayKey = slot.day as (typeof DAY_FLAG_ORDER)[number];
          const leave = row ? ((row.leaveDays ?? 0) & dayBit(dayKey)) !== 0 : false;
          const locked = row ? isLocked(row.lockedDays ?? 0, dayKey) : false;
          if (!weekRows[slot.week]) weekRows[slot.week] = {};
          weekRows[slot.week][date] = { present, leave, locked };
        }

        const cancelled = cancellations.filter((c) => c.module === module).map((c) => ({ date: c.date, reason: c.reason }));
        result.push({
          module,
          moduleName: module === "ai" ? "Artificial Intelligence" : module === "dm" ? "Digital Marketing" : "Social Media",
          dates: monthDates,
          weeks: weekRows,
          eventDates: Array.from(eventDates),
          cancelledDates: cancelled,
        });
      }

      res.json({ student: student[0], modules: result });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Could not load monthly attendance." });
    }
  },
);

// Bulk save many days for one student in one module at once.
// Skips days that are already locked (already marked).
router.post(
  "/teacher/attendance/student-month-bulk",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Missing module." });
      return;
    }
    const body = (req.body ?? {}) as {
      studentId?: string;
      records?: Array<{ date: string; mark: "present" | "absent" | "leave" }>;
      unlockLocked?: boolean;
    };
    if (!body.studentId || !Array.isArray(body.records) || body.records.length === 0) {
      res.status(400).json({ error: "studentId and records required." });
      return;
    }

    const student = await db
      .select({ id: studentsTable.id, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
      .from(studentsTable)
      .where(eq(studentsTable.id, body.studentId))
      .limit(1);
    if (student.length === 0) {
      res.status(404).json({ error: "Student not found." });
      return;
    }

    const saved: string[] = [];
    const skipped: string[] = [];
    const unlockLocked = body.unlockLocked === true;
    const weekState = new Map<number, { flags: Record<(typeof DAY_FLAG_ORDER)[number], boolean>; leaveDays: number; lockedDays: number }>();

    for (const rec of body.records) {
      const date = parseDayParam(rec.date);
      if (!date || !rec.mark || isFutureDay(date)) { skipped.push(rec.date); continue; }
      if (await classCancellationFor(req.auth.module, isoDay(date))) { skipped.push(rec.date); continue; }

      const slot = weekAndDayFor(student[0].dateOfJoining, date, student[0].leftOn);
      if (!slot) { skipped.push(rec.date); continue; }

      let state = weekState.get(slot.week);
      if (!state) {
        const row = await db
          .select()
          .from(attendanceTable)
          .where(
            and(
              eq(attendanceTable.studentId, body.studentId),
              eq(attendanceTable.module, req.auth.module),
              eq(attendanceTable.week, slot.week),
            ),
          )
          .limit(1);
        state = {
          flags: Object.fromEntries(
            DAY_FLAG_ORDER.map((key) => [key, row.length > 0 ? Boolean(row[0][key]) : false]),
          ) as Record<(typeof DAY_FLAG_ORDER)[number], boolean>,
          leaveDays: row.length > 0 ? (row[0].leaveDays ?? 0) : 0,
          lockedDays: row.length > 0 ? (row[0].lockedDays ?? 0) : 0,
        };
      }

      if (!unlockLocked && isLocked(state.lockedDays, slot.day)) {
        skipped.push(rec.date);
        continue;
      }

      const isPresent = rec.mark === "present" || rec.mark === "leave";
      state.flags[slot.day] = isPresent;
      state.leaveDays = rec.mark === "leave"
        ? state.leaveDays | dayBit(slot.day)
        : state.leaveDays & ~dayBit(slot.day);
      state.lockedDays = state.lockedDays | dayBit(slot.day);
      weekState.set(slot.week, state);

      await db
        .insert(attendanceTable)
        .values({
          studentId: body.studentId,
          module: req.auth.module,
          week: slot.week,
          status: "present",
          ...state.flags,
          leaveDays: state.leaveDays,
          lockedDays: state.lockedDays,
          recordedBy: Number(req.auth.userId),
        })
        .onConflictDoUpdate({
          target: [
            attendanceTable.studentId,
            attendanceTable.module,
            attendanceTable.week,
          ],
          set: {
            status: "present",
            ...state.flags,
            leaveDays: state.leaveDays,
            lockedDays: state.lockedDays,
            recordedBy: Number(req.auth.userId),
            recordedAt: new Date(),
          },
        });
      saved.push(rec.date);
    }

    res.json({ saved, skipped });
  },
);

// ---------------------------------------------------------------- institute events
// A PTM, a holiday or an exam that stops all three modules on one day. Recorded once by
// whichever desk noticed it first and shown to everyone, because the institute closes as a
// whole — which is also why the day leaves the attendance percentage entirely rather than
// counting as an absence (`courseMonths` drops it).

const EVENT_TYPES = ["holiday", "event", "meeting", "other"] as const;

function eventView(record: typeof calendarEventsTable.$inferSelect) {
  return {
    // Drizzle hands this back as the plain string it was written as, so no reformatting.
    date: record.date,
    title: record.title,
    type: record.type ?? "event",
  };
}

router.get(
  ["/admin/events", "/teacher/events", "/student/events"],
  requireRole("admin", "teacher", "student"),
  async (req, res): Promise<void> => {
    // A range keeps the response small on a long course; without one the desk asks for the
    // single date it is showing, which is the common case.
    const from = typeof req.query["from"] === "string" ? req.query["from"] : null;
    const to = typeof req.query["to"] === "string" ? req.query["to"] : null;
    const where = from
      ? to
        ? and(gte(calendarEventsTable.date, from), lte(calendarEventsTable.date, to))
        : gte(calendarEventsTable.date, from)
      : undefined;
    const rows = await db
      .select()
      .from(calendarEventsTable)
      .where(where)
      .orderBy(asc(calendarEventsTable.date));
    res.json(rows.map(eventView));
  },
);

router.post(
  ["/admin/events", "/teacher/events"],
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const raw = (req.body ?? {}) as { date?: unknown; title?: unknown; type?: unknown };
    const date = typeof raw.date === "string" ? raw.date.trim() : "";
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    const type = typeof raw.type === "string" && (EVENT_TYPES as readonly string[]).includes(raw.type)
      ? raw.type
      : "event";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) {
      res.status(400).json({ error: "Pick the date this event falls on." });
      return;
    }
    if (!title) {
      res.status(400).json({ error: "Say what the event was, e.g. PTM or Diwali holiday." });
      return;
    }
    // One entry per date: a second desk saving the same day corrects the first rather than
    // stacking a duplicate on top of it.
    const row: typeof calendarEventsTable.$inferInsert = {
      date,
      title,
      type,
      createdBy: req.auth?.role === "teacher" ? Number(req.auth.userId) : null,
      createdByAdmin: req.auth?.role === "admin" ? Number(req.auth.userId) : null,
    };
    const [saved] = await db
      .insert(calendarEventsTable)
      .values(row)
      .onConflictDoUpdate({
        target: calendarEventsTable.date,
        set: { title: row.title, type: row.type },
      })
      .returning();
    if (!saved) {
      res.status(500).json({ error: "Could not save that event." });
      return;
    }
    res.json(eventView(saved));
  },
);

router.delete(
  ["/admin/events/:date", "/teacher/events/:date"],
  requireRole("admin", "teacher"),
  async (req, res): Promise<void> => {
    const rawDate = req.params["date"];
    const date = Array.isArray(rawDate) ? (rawDate[0] ?? "") : (rawDate ?? "");
    // A `date` column compared against text would not match, and an unparseable value would
    // throw inside Postgres rather than returning nothing.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: "That is not a date we can remove." });
      return;
    }
    const [deleted] = await db
      .delete(calendarEventsTable)
      .where(eq(sql`${calendarEventsTable.date}::text`, date))
      .returning();
    if (!deleted) {
      res.status(404).json({ error: "There is no event on that date." });
      return;
    }
    res.status(204).end();
  },
);

// Public lookup for `/<code>` student login URLs. The code points to either a branch
// (which has its own login desk) or a module (which falls back to that module's
// branch). Branches can attach a logo stored in the private Supabase bucket.
router.get(
  "/login-code/:code",
  async (req, res): Promise<void> => {
    const code = String(req.params.code ?? "")
      .trim()
      .toLowerCase();
    if (!LOGIN_CODE_RE.test(code) && !["ai", "dm", "sm"].includes(code)) {
      res.status(404).json({ error: "Not found." });
      return;
    }
    const [branch] = await db
      .select({ id: branchesTable.id, name: branchesTable.name, logoPath: branchesTable.branchLogo })
      .from(branchesTable)
      .where(eq(branchesTable.loginCode, code))
      .limit(1);
    if (branch) {
      res.json({
        type: "branch",
        id: String(branch.id),
        name: branch.name,
        branchName: null,
        logoUrl: branch.logoPath ? `https://aeywrwzpgyoatwsrtlyd.supabase.co/storage/v1/object/public/branch-logos/${branch.logoPath}` : null,
      });
      return;
    }
    const [mod] = await db
      .select({ id: modulesCatalog.id, name: modulesCatalog.name, branchName: branchesTable.name })
      .from(modulesCatalog)
      .innerJoin(branchesTable, eq(modulesCatalog.branchId, branchesTable.id))
      .where(eq(modulesCatalog.loginCode, code))
      .limit(1);
    if (mod) {
      res.json({ type: "module", id: mod.id, name: mod.name, branchName: mod.branchName, logoUrl: null });
      return;
    }
    res.status(404).json({ error: "Not found." });
  },
);

// ------------------------------------------------------- student project submissions
// A student submits a project as a NAME plus a LINK. No file is ever uploaded from the
// student side — the link may point at any platform (GitHub, Drive, a deployed site, a
// Figma file), which is why it is validated as a URL rather than stored as an attachment.
//
// A previously submitted link can still be deleted by its original stored cycle.
const PROJECT_CYCLES = projectPlanForModule(null).length;
const PROJECT_NAME_MAX = 100;
const PROJECT_LINK_MAX = 500;

// http: and https: only. This is the whole reason the link is parsed rather than
// pattern-matched: `javascript:` and `data:` URLs are what turn a "paste your link here"
// box into a stored-XSS hole, and a regex like /^(https?|javascript):/ is easy to get
// wrong. `new URL` also rejects outright nonsense like "not a link".
function validateProjectLink(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const link = raw.trim();
  if (!link) return { ok: false, error: "Enter the link to your project." };
  if (link.length > PROJECT_LINK_MAX) {
    return { ok: false, error: `That link is ${link.length} characters. Please keep it under ${PROJECT_LINK_MAX}.` };
  }
  return { ok: true, url: link };
}

router.post(
  "/student/project-submission",
  requireRole("student"),
  async (req, res): Promise<void> => {
    const studentId = req.auth?.studentId ?? null;
    if (!studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const body = req.body as { module?: unknown; cycle?: unknown; projectName?: unknown; projectLink?: unknown };
    const module = typeof body.module === "string" ? body.module : "";
    const cycle = typeof body.cycle === "number" ? body.cycle : Number(body.cycle);
    const name = typeof body.projectName === "string" ? body.projectName.trim() : "";

    if (!module || !projectPlanForModule(module).some((entry) => entry.cycle === cycle)) {
      res.status(400).json({ error: "Choose which of your projects this is." });
      return;
    }
    // Branch isolation: a student may only submit for a module their own branch runs.
    // The catalog is the source of truth for "their branch's modules", so this cannot be
    // widened by sending a module id belonging to another branch.
    const ownModules = await studentModuleKeys(studentId);
    if (!ownModules.includes(module)) {
      res.status(403).json({ error: "That module is not part of your course." });
      return;
    }
    if (!name) {
      res.status(400).json({ error: "Give your project a name." });
      return;
    }
    if (name.length > PROJECT_NAME_MAX) {
      res.status(400).json({ error: `That name is ${name.length} characters. Please keep it under ${PROJECT_NAME_MAX}.` });
      return;
    }
    const link = validateProjectLink(typeof body.projectLink === "string" ? body.projectLink : "");
    if (!link.ok) {
      res.status(400).json({ error: link.error });
      return;
    }

    // Graded work is frozen. Reading the marks here rather than changing them: the rule is
    // "a student cannot edit after the teacher has entered marks", and the marks table is
    // untouched by this route.
    const [graded] = await db
      .select({ marks: assessmentsTable.marks })
      .from(assessmentsTable)
      .where(and(
        eq(assessmentsTable.studentId, studentId),
        eq(assessmentsTable.module, module),
        eq(assessmentsTable.cycle, cycle),
      ))
      .limit(1);
    if (graded?.marks != null) {
      res.status(409).json({ error: "Your teacher has already marked this project, so it can no longer be changed." });
      return;
    }

    const [existing] = await db
      .select({ submittedAt: projectSubmissionsTable.submittedAt })
      .from(projectSubmissionsTable)
      .where(and(
        eq(projectSubmissionsTable.studentId, studentId),
        eq(projectSubmissionsTable.module, module),
        eq(projectSubmissionsTable.cycle, cycle),
      ))
      .limit(1);

    const [saved] = await db
      .insert(projectSubmissionsTable)
      .values({
        studentId,
        module,
        cycle,
        projectName: name,
        projectLink: link.url,
        // The first save keeps its timestamp; a later edit bumps updatedAt only, so the
        // UI can show when it was handed in as well as when it last changed.
        submittedAt: existing?.submittedAt ?? new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [projectSubmissionsTable.studentId, projectSubmissionsTable.module, projectSubmissionsTable.cycle],
        set: { projectName: name, projectLink: link.url, updatedAt: new Date() },
      })
      .returning();

    res.json({
      module: saved.module,
      cycle: saved.cycle,
      projectName: saved.projectName,
      projectLink: saved.projectLink,
      submittedAt: saved.submittedAt,
      updatedAt: saved.updatedAt,
      // Echo the grade so the student's card can lock itself without a second request.
      marks: graded?.marks ?? null,
    });
  },
);

// Student deletes their own project submission (only if not yet graded).
router.delete(
  "/student/project-submission",
  requireRole("student"),
  async (req, res): Promise<void> => {
    const studentId = req.auth?.studentId ?? null;
    if (!studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const body = req.body as { module?: unknown; cycle?: unknown };
    const module = typeof body.module === "string" ? body.module : "";
    const cycle = typeof body.cycle === "number" ? body.cycle : Number(body.cycle);

    if (!module || !Number.isInteger(cycle) || cycle < 1 || cycle > PROJECT_CYCLES) {
      res.status(400).json({ error: "Choose which of your projects this is." });
      return;
    }
    const ownModules = await studentModuleKeys(studentId);
    if (!ownModules.includes(module)) {
      res.status(403).json({ error: "That module is not part of your course." });
      return;
    }
    // Cannot delete after grading.
    const [graded] = await db
      .select({ marks: assessmentsTable.marks })
      .from(assessmentsTable)
      .where(and(
        eq(assessmentsTable.studentId, studentId),
        eq(assessmentsTable.module, module),
        eq(assessmentsTable.cycle, cycle),
      ))
      .limit(1);
    if (graded?.marks != null) {
      res.status(409).json({ error: "Your teacher has already marked this project, so it cannot be deleted." });
      return;
    }
    await db
      .delete(projectSubmissionsTable)
      .where(and(
        eq(projectSubmissionsTable.studentId, studentId),
        eq(projectSubmissionsTable.module, module),
        eq(projectSubmissionsTable.cycle, cycle),
      ));
    res.sendStatus(204);
  },
);

// Everything the student has submitted, each row carrying whether it has since been graded.
// The left join is what lets the Project page show "Submitted" vs "Graded" from one call.
router.get(
  "/student/project-submissions",
  requireRole("student"),
  async (req, res): Promise<void> => {
    const studentId = req.auth?.studentId ?? null;
    if (!studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const rows = await db
      .select({
        module: projectSubmissionsTable.module,
        cycle: projectSubmissionsTable.cycle,
        projectName: projectSubmissionsTable.projectName,
        projectLink: projectSubmissionsTable.projectLink,
        submittedAt: projectSubmissionsTable.submittedAt,
        updatedAt: projectSubmissionsTable.updatedAt,
        marks: assessmentsTable.marks,
        feedback: assessmentsTable.feedback,
      })
      .from(projectSubmissionsTable)
      .leftJoin(assessmentsTable, and(
        eq(assessmentsTable.studentId, projectSubmissionsTable.studentId),
        eq(assessmentsTable.module, projectSubmissionsTable.module),
        eq(assessmentsTable.cycle, projectSubmissionsTable.cycle),
      ))
      .where(eq(projectSubmissionsTable.studentId, studentId))
      .orderBy(asc(projectSubmissionsTable.module), asc(projectSubmissionsTable.cycle));
    res.json(rows);
  },
);

// A module owner reads submissions for their OWN module only — the module comes from the
// session, never from the query, so there is nothing a caller can change to widen it.
router.get(
  "/teacher/project-submissions",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    const module = req.auth?.module ?? null;
    if (!module) {
      res.status(401).json({ error: "Teacher session not found." });
      return;
    }
    const cycleFilter = req.query.cycle === undefined ? null : Number(req.query.cycle);
    if (cycleFilter !== null && !Number.isInteger(cycleFilter)) {
      res.status(400).json({ error: "That is not a project number." });
      return;
    }
    const rows = await db
      .select({
        studentId: projectSubmissionsTable.studentId,
        module: projectSubmissionsTable.module,
        cycle: projectSubmissionsTable.cycle,
        projectName: projectSubmissionsTable.projectName,
        projectLink: projectSubmissionsTable.projectLink,
        submittedAt: projectSubmissionsTable.submittedAt,
      })
      .from(projectSubmissionsTable)
      .where(cycleFilter === null
        ? eq(projectSubmissionsTable.module, module)
        : and(eq(projectSubmissionsTable.module, module), eq(projectSubmissionsTable.cycle, cycleFilter)))
      .orderBy(asc(projectSubmissionsTable.cycle), asc(projectSubmissionsTable.studentId));
    res.json(rows);
  },
);

// Admin reads any student's submissions. Read-only like every other admin route here.
router.get(
  "/admin/students/:id/project-submissions",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const studentId = String(req.params.id ?? "");
    const rows = await db
      .select({
        module: projectSubmissionsTable.module,
        cycle: projectSubmissionsTable.cycle,
        projectName: projectSubmissionsTable.projectName,
        projectLink: projectSubmissionsTable.projectLink,
        submittedAt: projectSubmissionsTable.submittedAt,
      })
      .from(projectSubmissionsTable)
      .where(eq(projectSubmissionsTable.studentId, studentId))
      .orderBy(asc(projectSubmissionsTable.module), asc(projectSubmissionsTable.cycle));
    res.json(rows);
  },
);

// ---------------------------------------------------------------- branches & modules
// Branches have admin-created modules. The public/catalog variant drives the student
// registration branch picker; the admin one is used by the dashboard.
const BRANCH_LOGO_PUBLIC_URL = "https://aeywrwzpgyoatwsrtlyd.supabase.co/storage/v1/object/public/branch-logos";

function branchLogoUrl(logoPath: string | null | undefined): string | null {
  if (!logoPath) return null;
  return logoPath.startsWith("data:image/") ? logoPath : `${BRANCH_LOGO_PUBLIC_URL}/${logoPath}`;
}

function isValidBranchLogoPath(branchId: number, logoPath: string): boolean {
  if (new RegExp(`^branches/${branchId}/logo-[a-zA-Z0-9-]+\\.(png|jpg|webp)$`, "i").test(logoPath)) return true;
  const image = /^data:image\/(png|jpeg|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(logoPath);
  if (!image) return false;
  const bytes = Buffer.from(image[2] ?? "", "base64");
  if (bytes.length === 0 || bytes.length > 5 * 1024 * 1024) return false;
  const mime = image[1]?.toLowerCase();
  if (mime === "png") return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === "jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return mime === "webp" && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

router.get(
  "/catalog/branches",
  async (_req, res): Promise<void> => {
    const branches = await db.select().from(branchesTable).orderBy(asc(branchesTable.name));
    const modules = await db.select().from(modulesCatalog).orderBy(asc(modulesCatalog.name));
    res.json(branches.map((branch) => ({
      id: branch.id,
      name: branch.name,
      logoUrl: branch.branchLogo?.startsWith("data:image/") ? null : branchLogoUrl(branch.branchLogo),
      modules: modules.filter((m) => m.branchId === branch.id).map((m) => ({ id: m.id, name: m.name })),
    })));
  },
);

router.get(
  "/admin/branches",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const branches = await db.select().from(branchesTable).orderBy(asc(branchesTable.name));
    const modules = await db.select().from(modulesCatalog).orderBy(asc(modulesCatalog.name));
    res.json(branches.map((branch) => ({
      id: branch.id,
      name: branch.name,
      username: branch.username ?? null,
      plainPassword: branch.plainPassword ?? null,
      loginCode: branch.loginCode ?? "",
      logoPath: branch.branchLogo?.startsWith("data:image/") ? null : branch.branchLogo ?? null,
      logoUrl: branch.branchLogo?.startsWith("data:image/") ? null : branchLogoUrl(branch.branchLogo),
      hasLogo: branch.branchLogo != null,
      modules: modules.filter((m) => m.branchId === branch.id).map((m) => ({
        ...m,
        loginCode: m.loginCode ?? "",
      })),
    })));
  },
);

router.get(
  "/student/branch-logo",
  requireRole("student"),
  async (req, res): Promise<void> => {
    const branchId = req.auth?.branchId ?? null;
    const [branch] = await db
      .select({ name: branchesTable.name, logoPath: branchesTable.branchLogo })
      .from(branchesTable)
      .where(branchId == null ? eq(branchesTable.name, "Zedking") : eq(branchesTable.id, branchId))
      .limit(1);
    res.json({ branchName: branch?.name ?? null, logoUrl: branchLogoUrl(branch?.logoPath) });
  },
);

router.post(
  "/admin/branches",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const body = req.body as { name?: unknown; username?: unknown; password?: unknown; loginCode?: unknown };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const username = typeof body.username === "string" && body.username.trim() ? body.username.trim() : null;
    const password = typeof body.password === "string" ? body.password : null;
    if (!name) {
      res.status(400).json({ error: "Enter a branch name." });
      return;
    }
    if (username != null && (password == null || password.length < 6)) {
      res.status(400).json({ error: "Enter a password of at least 6 characters for the branch login." });
      return;
    }
    if (username != null) {
      const [dup] = await db
        .select({ id: branchesTable.id })
        .from(branchesTable)
        .where(eq(branchesTable.username, username))
        .limit(1);
      if (dup) {
        res.status(409).json({ error: "That user ID is already in use." });
        return;
      }
    }
    const code = await resolveRequestedLoginCode(body.loginCode, {});
    if ("error" in code) {
      res.status(code.status).json({ error: code.error });
      return;
    }
    const [branch] = await db
      .insert(branchesTable)
      .values({
        name,
        username: username ?? undefined,
        passwordHash: username && password ? await hashPassword(password) : undefined,
        plainPassword: username && password ? password : null,
        loginCode: code.code,
      })
      .onConflictDoNothing()
      .returning();
    if (!branch) {
      res.status(409).json({ error: "A branch with that name already exists." });
      return;
    }
    res.status(201).json(branch);
  },
);

router.patch(
  "/admin/branches/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const branchId = Number(req.params.id);
    if (!Number.isInteger(branchId)) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    if (!(await adminPasswordConfirmed(req))) {
      res.status(401).json({ error: "Confirm your admin password to continue." });
      return;
    }
    const body = req.body as { name?: unknown; username?: unknown; loginCode?: unknown; logoPath?: unknown };
    const updates: { name?: string; username?: string; loginCode?: string; branchLogo?: string } = {};
    if (typeof body.name === "string" && body.name.trim()) updates.name = body.name.trim();
    if (typeof body.username === "string" && body.username.trim()) updates.username = body.username.trim();
    if (typeof body.loginCode === "string" && body.loginCode.trim()) {
      const code = await resolveRequestedLoginCode(body.loginCode, { branchId });
      if ("error" in code) {
        res.status(code.status).json({ error: code.error });
        return;
      }
      updates.loginCode = code.code;
    }
    if (body.logoPath !== undefined) {
      if (typeof body.logoPath !== "string" || !isValidBranchLogoPath(branchId, body.logoPath)) {
        res.status(400).json({ error: "Choose a valid uploaded branch logo." });
        return;
      }
      updates.branchLogo = body.logoPath;
    }
    if (!updates.name && !updates.username && !updates.loginCode && !updates.branchLogo) {
      res.status(400).json({ error: "Nothing to update." });
      return;
    }
    const [branch] = await db.select().from(branchesTable).where(eq(branchesTable.id, branchId)).limit(1);
    if (!branch) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    if (updates.name) {
      const [dupName] = await db.select({ id: branchesTable.id }).from(branchesTable).where(and(eq(branchesTable.name, updates.name), ne(branchesTable.id, branchId))).limit(1);
      if (dupName) {
        res.status(409).json({ error: "A branch with that name already exists." });
        return;
      }
    }
    if (updates.username) {
      const [dupUser] = await db.select({ id: branchesTable.id }).from(branchesTable).where(and(eq(branchesTable.username, updates.username), ne(branchesTable.id, branchId))).limit(1);
      if (dupUser) {
        res.status(409).json({ error: "That user ID is already in use." });
        return;
      }
    }
    const [updated] = await db.update(branchesTable).set(updates).where(eq(branchesTable.id, branchId)).returning();
    res.json({ id: updated.id, name: updated.name, username: updated.username ?? null, loginCode: updated.loginCode });
  },
);

router.patch(
  "/admin/branches/:id/logo",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const branchId = Number(req.params.id);
    const logoPath = (req.body as { logoPath?: unknown } | undefined)?.logoPath;
    if (!Number.isInteger(branchId)) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    if (typeof logoPath !== "string" || !new RegExp(`^branches/${branchId}/logo-[a-zA-Z0-9-]+\\.(png|jpg|webp)$`, "i").test(logoPath)) {
      res.status(400).json({ error: "Choose a valid uploaded branch logo." });
      return;
    }
    const [branch] = await db
      .update(branchesTable)
      .set({ branchLogo: logoPath })
      .where(eq(branchesTable.id, branchId))
      .returning({ id: branchesTable.id, logoPath: branchesTable.branchLogo });
    if (!branch) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    res.json({ id: branch.id, logoPath: branch.logoPath, logoUrl: branchLogoUrl(branch.logoPath) });
  },
);

// What deleting this branch will remove, so the confirmation dialog can show real numbers
// rather than a generic "are you sure". Read-only, so it needs no password.
router.get(
  "/admin/branches/:id/delete-impact",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const branchId = Number(req.params.id);
    if (!Number.isInteger(branchId)) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const [branch] = await db.select({ id: branchesTable.id, name: branchesTable.name }).from(branchesTable).where(eq(branchesTable.id, branchId)).limit(1);
    if (!branch) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    const mods = await db.select({ id: modulesCatalog.id }).from(modulesCatalog).where(eq(modulesCatalog.branchId, branchId));
    const moduleIds = mods.map((m) => m.id);
    const countModules = moduleIds.length;
    const [students] = await db.select({ value: count() }).from(studentsTable).where(eq(studentsTable.branchId, branchId));
    const [attendance] = moduleIds.length ? await db.select({ value: count() }).from(attendanceTable).where(inArray(attendanceTable.module, moduleIds)) : [{ value: 0 }];
    const [assessments] = moduleIds.length ? await db.select({ value: count() }).from(assessmentsTable).where(inArray(assessmentsTable.module, moduleIds)) : [{ value: 0 }];
    res.json({
      type: "branch",
      name: branch.name,
      modules: countModules,
      // Students survive the delete (their branch_id is cleared, not the row), so the
      // dialog says so rather than counting them as a loss.
      students: Number(students?.value ?? 0),
      attendance: Number(attendance?.value ?? 0),
      assessments: Number(assessments?.value ?? 0),
    });
  },
);

router.delete(
  "/admin/branches/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const branchId = Number(req.params.id);
    if (!Number.isInteger(branchId)) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    if (!(await adminPasswordConfirmed(req))) {
      res.status(401).json({ error: "Confirm your admin password to continue." });
      return;
    }
    const [branch] = await db.select({ id: branchesTable.id }).from(branchesTable).where(eq(branchesTable.id, branchId)).limit(1);
    if (!branch) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    // Deleting a branch cascades to `modules` via the FK, but the module-keyed tables
    // (attendance, assessments, notices, course PDFs, teacher logins) are plain text
    // columns with no FK, so Postgres would silently orphan them. Clearing them by hand in
    // one transaction is what stops a deleted branch from leaving rows behind that would
    // reappear if the same module id were ever recreated. Students keep their rows — the
    // branch_id FK is ON DELETE SET NULL, which is why they are not touched here.
    await db.transaction(async (tx) => {
      const mods = await tx.select({ id: modulesCatalog.id }).from(modulesCatalog).where(eq(modulesCatalog.branchId, branchId));
      const moduleIds = mods.map((m) => m.id);
      if (moduleIds.length) {
        await tx.delete(attendanceTable).where(inArray(attendanceTable.module, moduleIds));
        await tx.delete(assessmentsTable).where(inArray(assessmentsTable.module, moduleIds));
        await tx.delete(projectSubmissionsTable).where(inArray(projectSubmissionsTable.module, moduleIds));
        await tx.delete(announcementsTable).where(inArray(announcementsTable.module, moduleIds));
        await tx.delete(courseDocumentsTable).where(inArray(courseDocumentsTable.module, moduleIds));
        await tx.delete(teachersTable).where(inArray(teachersTable.module, moduleIds));
      }
      await tx.delete(modulesCatalog).where(eq(modulesCatalog.branchId, branchId));
      await tx.delete(branchesTable).where(eq(branchesTable.id, branchId));
    });
    res.status(204).end();
  },
);

router.post(
  "/admin/modules",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const body = req.body as { branchId?: unknown; name?: unknown; slug?: unknown; loginCode?: unknown };
    const branchId = typeof body.branchId === "number" ? body.branchId : Number(body.branchId);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const slug = typeof body.slug === "string" ? body.slug.trim() : "";
    if (!Number.isInteger(branchId) || !name) {
      res.status(400).json({ error: "Enter a branch and a module name." });
      return;
    }
    const result = await createModuleRow(branchId, name, slug || null, body.loginCode);
    if ("mod" in result) {
      res.status(201).json(result.mod);
      return;
    }
    res.status(result.status).json({ error: result.error });
  },
);

// Rename a module. The id is a stable key every attendance/marks/announcement row
// joins on, so it never changes — only the display name does.
router.patch(
  "/admin/modules/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    if (!(await adminPasswordConfirmed(req))) {
      res.status(401).json({ error: "Confirm your admin password to continue." });
      return;
    }
    const moduleId = req.params.id as string;
    const body = req.body as { name?: unknown; loginCode?: unknown };
    const updates: { name?: string; loginCode?: string } = {};
    if (typeof body.name === "string" && body.name.trim()) updates.name = body.name.trim();
    if (typeof body.loginCode === "string" && body.loginCode.trim()) {
      const code = await resolveRequestedLoginCode(body.loginCode, { moduleId });
      if ("error" in code) {
        res.status(code.status).json({ error: code.error });
        return;
      }
      updates.loginCode = code.code;
    }
    if (!moduleId || (!updates.name && !updates.loginCode)) {
      res.status(400).json({ error: "Enter a module name." });
      return;
    }
    const [updated] = await db
      .update(modulesCatalog)
      .set(updates)
      .where(eq(modulesCatalog.id, moduleId))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Module not found." });
      return;
    }
    res.json(updated);
  },
);

// What deleting this module will remove. Read-only, so no password gate.
router.get(
  "/admin/modules/:id/delete-impact",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const moduleId = req.params.id as string;
    const [mod] = await db
      .select({ id: modulesCatalog.id, name: modulesCatalog.name })
      .from(modulesCatalog)
      .where(eq(modulesCatalog.id, moduleId))
      .limit(1);
    if (!mod) {
      res.status(404).json({ error: "Module not found." });
      return;
    }
    const [teachers] = await db.select({ value: count() }).from(teachersTable).where(eq(teachersTable.module, moduleId));
    const [attendance] = await db.select({ value: count() }).from(attendanceTable).where(eq(attendanceTable.module, moduleId));
    const [assessments] = await db.select({ value: count() }).from(assessmentsTable).where(eq(assessmentsTable.module, moduleId));
    const [documents] = await db.select({ value: count() }).from(courseDocumentsTable).where(eq(courseDocumentsTable.module, moduleId));
    res.json({
      type: "module",
      id: mod.id,
      name: mod.name,
      teachers: Number(teachers?.value ?? 0),
      attendance: Number(attendance?.value ?? 0),
      assessments: Number(assessments?.value ?? 0),
      documents: Number(documents?.value ?? 0),
    });
  },
);

// Delete a module, taking its records with it. The module id is a text key with no FK on
// attendance/marks/notices/documents/teacher logins, so nothing cascades — each table is
// cleared explicitly in one transaction or the rows would be orphaned forever.
router.delete(
  "/admin/modules/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const moduleId = req.params.id as string;
    if (!moduleId) {
      res.status(400).json({ error: "Enter a module." });
      return;
    }
    if (!(await adminPasswordConfirmed(req))) {
      res.status(401).json({ error: "Confirm your admin password to continue." });
      return;
    }
    const [mod] = await db
      .select({ id: modulesCatalog.id })
      .from(modulesCatalog)
      .where(eq(modulesCatalog.id, moduleId))
      .limit(1);
    if (!mod) {
      res.status(404).json({ error: "Module not found." });
      return;
    }
    await db.transaction(async (tx) => {
      await tx.delete(attendanceTable).where(eq(attendanceTable.module, moduleId));
      await tx.delete(assessmentsTable).where(eq(assessmentsTable.module, moduleId));
      await tx.delete(projectSubmissionsTable).where(eq(projectSubmissionsTable.module, moduleId));
      await tx.delete(announcementsTable).where(eq(announcementsTable.module, moduleId));
      await tx.delete(courseDocumentsTable).where(eq(courseDocumentsTable.module, moduleId));
      await tx.delete(teachersTable).where(eq(teachersTable.module, moduleId));
      await tx.delete(modulesCatalog).where(eq(modulesCatalog.id, moduleId));
    });
    res.status(204).send();
  },
);

// A branch holds exactly one desk login: the admin assigns one userid/password
// here, and from then on it can only be changed.
router.post(
  "/admin/branches/:id/credential",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const branchId = Number(req.params.id);
    if (!Number.isInteger(branchId)) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    if (!(await adminPasswordConfirmed(req, "adminPassword"))) {
      res.status(401).json({ error: "Confirm your admin password to continue." });
      return;
    }
    const body = req.body as { username?: unknown; password?: unknown };
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!username || password.length < 6) {
      res.status(400).json({ error: "Enter a user ID and a password of at least 6 characters." });
      return;
    }
    const [branch] = await db
      .select()
      .from(branchesTable)
      .where(eq(branchesTable.id, branchId))
      .limit(1);
    if (!branch) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    if (branch.username) {
      res.status(409).json({ error: "This branch already has a login — change its password instead." });
      return;
    }
    const [dup] = await db
      .select({ id: branchesTable.id })
      .from(branchesTable)
      .where(eq(branchesTable.username, username))
      .limit(1);
    if (dup && dup.id !== branchId) {
      res.status(409).json({ error: "That user ID is already in use." });
      return;
    }
    const [updated] = await db
      .update(branchesTable)
      .set({ username, passwordHash: await hashPassword(password), plainPassword: password })
      .where(eq(branchesTable.id, branchId))
      .returning();
    res.status(201).json({ id: updated.id, username: updated.username, password });
  },
);

router.patch(
  "/admin/branches/:id/credential",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const branchId = Number(req.params.id);
    if (!Number.isInteger(branchId)) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    if (!(await adminPasswordConfirmed(req, "adminPassword"))) {
      res.status(401).json({ error: "Confirm your admin password to continue." });
      return;
    }
    const body = req.body as { username?: unknown; password?: unknown };
    const updates: { username?: string; passwordHash?: string; plainPassword?: string } = {};
    if (typeof body.username === "string" && body.username.trim()) {
      const username = body.username.trim();
      const [dup] = await db
        .select({ id: branchesTable.id })
        .from(branchesTable)
        .where(eq(branchesTable.username, username))
        .limit(1);
      if (dup && dup.id !== branchId) {
        res.status(409).json({ error: "That user ID is already in use." });
        return;
      }
      updates.username = username;
    }
    if (typeof body.password === "string") {
      if (body.password.length < 6) {
        res.status(400).json({ error: "Password must be at least 6 characters." });
        return;
      }
      updates.passwordHash = await hashPassword(body.password);
      updates.plainPassword = body.password;
    }
    if (!updates.username && !updates.passwordHash) {
      res.status(400).json({ error: "Nothing to update." });
      return;
    }
    const [updated] = await db
      .update(branchesTable)
      .set(updates)
      .where(eq(branchesTable.id, branchId))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    if (!updated.passwordHash) {
      res.status(400).json({ error: "This branch has no login yet — create one first." });
      return;
    }
    res.json({ id: updated.id, username: updated.username, password: updated.plainPassword });
  },
);

// Branch desk APIs. A branch session is scoped to its own students and modules;
// students and attendance roll up across all of that branch's modules.
router.get(
  "/branch/students",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const students = await db
      .select()
      .from(studentsTable)
      .where(eq(studentsTable.branchId, req.auth.branchId))
      .orderBy(asc(studentsTable.fullName));
    res.json(students.map(studentView));
  },
);

router.get(
  "/branch/overview",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const [branch] = await db
      .select()
      .from(branchesTable)
      .where(eq(branchesTable.id, req.auth.branchId))
      .limit(1);
    const modules = await db
      .select()
      .from(modulesCatalog)
      .where(eq(modulesCatalog.branchId, req.auth.branchId))
      .orderBy(asc(modulesCatalog.name));
    const studentRows = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .where(eq(studentsTable.branchId, req.auth.branchId));
    const totalStudents = studentRows.length;
    const perModule: { id: string; name: string; loginCode: string; attendanceMarked: number; assessmentMarked: number }[] = [];
    const attendanceTouched = new Set<string>();
    const assessmentTouched = new Set<string>();
    for (const mod of modules) {
      const attenRows = await db
        .selectDistinct({ studentId: attendanceTable.studentId })
        .from(attendanceTable)
        .where(eq(attendanceTable.module, mod.id));
      const assessRows = await db
        .selectDistinct({ studentId: assessmentsTable.studentId })
        .from(assessmentsTable)
        .where(and(
          eq(assessmentsTable.module, mod.id),
          inArray(assessmentsTable.cycle, projectPlanForModule(mod.id).map(({ cycle }) => cycle)),
          isNotNull(assessmentsTable.marks),
        ));
      for (const row of attenRows) attendanceTouched.add(row.studentId);
      for (const row of assessRows) assessmentTouched.add(row.studentId);
      perModule.push({
        id: mod.id,
        name: mod.name,
        loginCode: mod.loginCode ?? "",
        attendanceMarked: attenRows.length,
        assessmentMarked: assessRows.length,
      });
    }
    res.json({
      branchName: branch?.name ?? "Branch",
      totalStudents,
      attendanceMarked: attendanceTouched.size,
      attendancePending: Math.max(0, totalStudents - attendanceTouched.size),
      assessmentMarked: assessmentTouched.size,
      assessmentPending: Math.max(0, totalStudents - assessmentTouched.size),
      modules: perModule,
    });
  },
);

// A branch office enrols students exactly like the admin desk, only pinned to its own
// branch. The caller's branchId wins — anything sent in the body is ignored so a branch
// can never sign a student up under another branch.
router.post(
  "/branch/students",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const parsed = CreateStudentBody.safeParse(req.body);
    if (!parsed.success || !validAdmissionDate(parsed.data.admissionDate)) {
      res.status(400).json({ error: "Please complete all student fields correctly." });
      return;
    }
    const data = parsed.data;
    const email = normalizeEmail(data.email);
    const [existing] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .where(eq(studentsTable.email, email))
      .limit(1);
    if (existing) {
      res.status(400).json({ error: "An account with this email already exists." });
      return;
    }
    const [lastStudent] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .orderBy(desc(studentsTable.registrationDate))
      .limit(1);
    const [student] = await db
      .insert(studentsTable)
      .values({
        id: nextStudentId(lastStudent?.id),
        fullName: data.fullName.trim(),
        fathersName: data.fathersName.trim(),
        course: data.course.trim(),
        dateOfJoining: data.dateOfJoining.toISOString().slice(0, 10),
        admissionDate: data.admissionDate ?? data.dateOfJoining.toISOString().slice(0, 10),
        contactNumber: data.contactNumber.trim(),
        email,
        address: optionalText(data.address),
        guardianContact: optionalText(data.guardianContact),
        passwordHash: await hashPassword(data.password),
        plainPassword: data.password,
        branchId: req.auth.branchId,
      })
      .returning();
    res.status(201).json(CreateStudentResponse.parse(studentView(student)));
  },
);

// Branch twin of /admin/students/status: who in this branch is clear right now, read
// against only the modules that belong to this branch. Registered before :id routes.
router.get(
  "/branch/students/status",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    res.json(await buildStatus(await branchModuleIds(req.auth.branchId)));
  },
);

// The branch record screen mirrors the admin one, but every lookup is scoped to the
// branch so a branch can never read or touch a student enrolled under another one.
function rootBranchStudentId(req: { params: { id?: unknown } }): string {
  return String(req.params.id ?? "");
}

router.get(
  "/branch/students/:id",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const [student] = await db
      .select()
      .from(studentsTable)
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(GetStudentResponse.parse(studentView(student)));
  },
);

router.get(
  "/branch/students/:id/detail",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const [student] = await db
      .select()
      .from(studentsTable)
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

router.get(
  "/branch/students/:id/credential",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const [student] = await db
      .select({ id: studentsTable.id, plainPassword: studentsTable.plainPassword })
      .from(studentsTable)
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .limit(1);
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json({ password: student.plainPassword });
  },
);

router.patch(
  "/branch/students/:id/photo",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const photo = req.body?.photo;
    if (photo !== null && typeof photo !== "string") {
      res.status(400).json({ error: "Send a photo data URL, or null to remove it." });
      return;
    }
    if (typeof photo === "string" && !/^data:image\/(png|jpeg|webp);base64,/.test(photo)) {
      res.status(400).json({ error: "Only PNG, JPEG or WebP images are accepted." });
      return;
    }
    if (typeof photo === "string" && photo.length > 1_500_000) {
      res.status(400).json({ error: "That image is too large." });
      return;
    }
    const [student] = await db
      .update(studentsTable)
      .set({ photo })
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .returning();
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

router.patch(
  "/branch/students/:id/remark",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const raw = req.body?.remark;
    if (raw !== null && typeof raw !== "string") {
      res.status(400).json({ error: "Send a remark, or null to clear it." });
      return;
    }
    const remark = typeof raw === "string" ? raw.trim().slice(0, 2000) : null;
    const [student] = await db
      .update(studentsTable)
      .set({ remark: remark === "" ? null : remark })
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .returning();
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

router.patch(
  "/branch/students/:id",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const parsed = UpdateStudentBody.safeParse(req.body);
    if (!parsed.success || !validAdmissionDate(parsed.data.admissionDate)) {
      res.status(400).json({ error: "Please complete all student fields correctly." });
      return;
    }
    const data = parsed.data;
    const id = rootBranchStudentId(req);
    const email = normalizeEmail(data.email);
    const [clash] = await db
      .select({ id: studentsTable.id })
      .from(studentsTable)
      .where(and(eq(studentsTable.email, email), ne(studentsTable.id, id)))
      .limit(1);
    if (clash) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    const student = await updateStudentKeepingAttendance(
      and(eq(studentsTable.id, id), eq(studentsTable.branchId, req.auth.branchId)),
      id,
      {
        fullName: data.fullName.trim(),
        fathersName: data.fathersName.trim(),
        course: data.course.trim(),
        dateOfJoining: data.dateOfJoining.toISOString().slice(0, 10),
        admissionDate: data.admissionDate,
        contactNumber: data.contactNumber.trim(),
        email,
        address: optionalText(data.address),
        guardianContact: optionalText(data.guardianContact),
      },
    );
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(studentView(student));
  },
);

router.patch(
  "/branch/students/:id/password",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const parsed = UpdateStudentPasswordBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter a valid new password." });
      return;
    }
    const [student] = await db
      .update(studentsTable)
      .set({
        passwordHash: await hashPassword(parsed.data.password),
        plainPassword: parsed.data.password,
      })
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .returning();
    if (!student) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.sendStatus(204);
  },
);

router.delete(
  "/branch/students/:id",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const deleted = await db
      .delete(studentsTable)
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .returning({ id: studentsTable.id });
    if (!deleted[0]) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    await db
      .delete(sessionsTable)
      .where(
        and(eq(sessionsTable.userId, deleted[0].id), eq(sessionsTable.role, "student")),
      );
    res.sendStatus(204);
  },
);

router.get(
  "/branch/students/:id/report",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const [ownership] = await db
      .select({ branchId: studentsTable.branchId })
      .from(studentsTable)
      .where(
        and(
          eq(studentsTable.id, rootBranchStudentId(req)),
          eq(studentsTable.branchId, req.auth.branchId),
        ),
      )
      .limit(1);
    if (!ownership) {
      res.status(404).json({ error: "Student not found." });
      return;
    }
    res.json(await buildStudentReport(rootBranchStudentId(req)));
  },
);

// ---------------------------------------------------------------- announcements
// A module owner writes notices for students. Drafts stay on their own desk; only a
// published notice reaches the student portal, and unpublishing takes it back down.

function announcementView(record: typeof announcementsTable.$inferSelect) {
  return {
    id: record.id,
    module: record.module,
    studentId: record.studentId ?? null,
    title: record.title,
    body: record.body
      .replace(/--\s*\d+\s+of\s+\d+\s*--/gi, "")
      .replace(/\(?\s*Day\s+\d+\s*[-–—]\s*\d+\s*\)?/gi, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    authorName: record.authorName,
    published: record.publishedAt != null,
    publishedAt: record.publishedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    image: record.image ?? null,
  };
}

// Announcements can carry one image (poster/notice). The client sends a data URL
// (img/photo's FileReader result) or null to clear it. A nil or empty string means
// "no image". Stored on the row, so keep it reasonably small — 2 MB of base64 max.
const MAX_IMAGE_BYTES = 2_800_000;
function normalizeImage(value: unknown): string | null | undefined {
  if (value === undefined) return undefined; // caller leaves the column alone
  if (value === null || value === '') return null; // clear it
  if (typeof value !== 'string') return undefined; // garbage: leave alone rather than clobber
  if (value.length > MAX_IMAGE_BYTES) return undefined;
  return value;
}

function announcementInput(body: unknown): { title: string; body: string; image?: string | null } | null {
  const raw = (body ?? {}) as { title?: unknown; body?: unknown; image?: unknown };
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const text = typeof raw.body === "string" ? raw.body.trim() : "";
  const image = normalizeImage(raw.image);
  // Any one of the three is enough: a poster-only notice has no title or message.
  if (!title && !text && image == null) return null;
  if (title.length > 200 || text.length > 5000) return null;
  return { title, body: text, ...(image === undefined ? {} : { image }) };
}

// Everything this module has written, drafts included.
router.get(
  "/teacher/announcements",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const rows = await db
      .select()
      .from(announcementsTable)
      .where(eq(announcementsTable.module, req.auth.module))
      .orderBy(desc(announcementsTable.createdAt));
    res.json(rows.map(announcementView));
  },
);

router.post(
  ["/teacher/announcements", "/teacher/announcements/student/:studentId"],
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const input = announcementInput(req.body);
    if (!input) {
      res.status(400).json({ error: "Enter a title and a message." });
      return;
    }
    const studentId = typeof req.params.studentId === "string" ? req.params.studentId : null;
    if (studentId !== null) {
      const [student] = await db.select({ id: studentsTable.id })
        .from(studentsTable)
        .where(and(eq(studentsTable.id, studentId), teacherStudentScope(req)))
        .limit(1);
      if (!student) {
        res.status(404).json({ error: "Student not found in your module." });
        return;
      }
    }
    const publish = (req.body as { publish?: unknown })?.publish === true;
    const [record] = await db
      .insert(announcementsTable)
      .values({
        module: req.auth.module,
        studentId,
        title: input.title,
        body: input.body,
        authorName: req.auth.displayName ?? null,
        createdBy: Number(req.auth.userId),
        publishedAt: publish ? new Date() : null,
        image: input.image ?? null,
      })
      .returning();
    res.status(201).json(announcementView(record));
  },
);

// Edit the wording, or flip it between draft and published.
router.patch(
  "/teacher/announcements/:id",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid notice." });
      return;
    }
    const raw = (req.body ?? {}) as { publish?: unknown; title?: unknown; body?: unknown; image?: unknown };
    const patch: Partial<typeof announcementsTable.$inferInsert> = { updatedAt: new Date() };
    if (raw.title !== undefined || raw.body !== undefined) {
      const input = announcementInput(req.body);
      if (!input) {
        res.status(400).json({ error: "Enter a title and a message." });
        return;
      }
      patch.title = input.title;
      patch.body = input.body;
      if (input.image !== undefined) patch.image = input.image;
    }
    if (raw.image !== undefined && !(raw.title !== undefined || raw.body !== undefined)) {
      patch.image = normalizeImage(raw.image) ?? null;
    }
    if (typeof raw.publish === "boolean") {
      patch.publishedAt = raw.publish ? new Date() : null;
    }
    const [record] = await db
      .update(announcementsTable)
      .set(patch)
      .where(
        and(
          eq(announcementsTable.id, id),
          eq(announcementsTable.module, req.auth.module),
        ),
      )
      .returning();
    if (!record) {
      res.status(404).json({ error: "Notice not found." });
      return;
    }
    res.json(announcementView(record));
  },
);

router.delete(
  "/teacher/announcements/:id",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid notice." });
      return;
    }
    const [record] = await db
      .delete(announcementsTable)
      .where(
        and(
          eq(announcementsTable.id, id),
          eq(announcementsTable.module, req.auth.module),
        ),
      )
      .returning();
    if (!record) {
      res.status(404).json({ error: "Notice not found." });
      return;
    }
    res.status(204).end();
  },
);

// The admin desk sits above the modules: it reads every notice from every module,
// writes one into whichever module it picks, and can take down or delete anybody's.
// `createdBy` points at the teachers table, so an admin-written notice leaves it null
// and leans on `authorName` instead.

router.get(
  "/admin/announcements",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const rows = await db
      .select()
      .from(announcementsTable)
      .orderBy(desc(announcementsTable.createdAt));
    res.json(rows.map(announcementView));
  },
);

router.post(
  "/admin/announcements",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = (req.body as { module?: unknown })?.module as Module;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const input = announcementInput(req.body);
    if (!input) {
      res.status(400).json({ error: "Enter a title and a message." });
      return;
    }
    const publish = (req.body as { publish?: unknown })?.publish === true;
    const [record] = await db
      .insert(announcementsTable)
      .values({
        module,
        title: input.title,
        body: input.body,
        authorName: req.auth?.displayName ?? null,
        createdBy: null,
        publishedAt: publish ? new Date() : null,
        image: input.image ?? null,
      })
      .returning();
    res.status(201).json(announcementView(record));
  },
);

// Same edit/publish switch as the module desk, but without the module filter so the
// admin can moderate a notice a teacher wrote.
router.patch(
  "/admin/announcements/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid notice." });
      return;
    }
    const raw = (req.body ?? {}) as { publish?: unknown; title?: unknown; body?: unknown; image?: unknown };
    const patch: Partial<typeof announcementsTable.$inferInsert> = { updatedAt: new Date() };
    if (raw.title !== undefined || raw.body !== undefined) {
      const input = announcementInput(req.body);
      if (!input) {
        res.status(400).json({ error: "Enter a title and a message." });
        return;
      }
      patch.title = input.title;
      patch.body = input.body;
      if (input.image !== undefined) patch.image = input.image;
    }
    if (raw.image !== undefined && !(raw.title !== undefined || raw.body !== undefined)) {
      patch.image = normalizeImage(raw.image) ?? null;
    }
    if (typeof raw.publish === "boolean") {
      patch.publishedAt = raw.publish ? new Date() : null;
    }
    const [record] = await db
      .update(announcementsTable)
      .set(patch)
      .where(eq(announcementsTable.id, id))
      .returning();
    if (!record) {
      res.status(404).json({ error: "Notice not found." });
      return;
    }
    res.json(announcementView(record));
  },
);

router.delete(
  "/admin/announcements/:id",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid notice." });
      return;
    }
    const [record] = await db
      .delete(announcementsTable)
      .where(eq(announcementsTable.id, id))
      .returning();
    if (!record) {
      res.status(404).json({ error: "Notice not found." });
      return;
    }
    res.status(204).end();
  },
);

// The branch desk moderates its own branch: it reads the notices of its own modules
// and writes one into whichever module it picks. Like the admin desk, an announcement
// written here leaves `createdBy` null (that column references teachers) and leans on
// `authorName` instead.

router.get(
  "/branch/announcements",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const moduleKeys = await branchModuleIds(req.auth.branchId);
    const rows = await db
      .select()
      .from(announcementsTable)
      .orderBy(desc(announcementsTable.createdAt));
    res.json(rows.filter((row) => moduleKeys.includes(row.module)).map(announcementView));
  },
);

router.post(
  "/branch/announcements",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const moduleKeys = await branchModuleIds(req.auth.branchId);
    if (moduleKeys.length === 0) {
      res.status(400).json({ error: "This branch has no modules yet." });
      return;
    }
    const input = announcementInput(req.body);
    if (!input) {
      res.status(400).json({ error: "Enter a title and a message." });
      return;
    }
    const publish = (req.body as { publish?: unknown })?.publish === true;
    // A branch notice propagates to every module the branch owns, so students on
    // any of them see it. Picking one module still writes a single-row notice.
    const requested = (req.body as { module?: unknown })?.module as Module | undefined;
    const targets = requested && moduleKeys.includes(requested) ? [requested] : moduleKeys;
    const records: typeof announcementsTable.$inferSelect[] = [];
    for (const module of targets) {
      const [record] = await db
        .insert(announcementsTable)
        .values({
          module,
          title: input.title,
          body: input.body,
          authorName: req.auth?.displayName ?? null,
          createdBy: null,
          publishedAt: publish ? new Date() : null,
          image: input.image ?? null,
        })
        .returning();
      if (record) records.push(record);
    }
    res.status(201).json(records.map(announcementView));
  },
);

router.patch(
  "/branch/announcements/:id",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid notice." });
      return;
    }
    const moduleKeys = await branchModuleIds(req.auth.branchId);
    const rows = await db
      .select({ id: announcementsTable.id, module: announcementsTable.module })
      .from(announcementsTable)
      .where(eq(announcementsTable.id, id))
      .limit(1);
    if (!rows[0] || !moduleKeys.includes(rows[0].module)) {
      res.status(404).json({ error: "Notice not found." });
      return;
    }
    const raw = (req.body ?? {}) as { publish?: unknown; title?: unknown; body?: unknown; image?: unknown };
    const patch: Partial<typeof announcementsTable.$inferInsert> = { updatedAt: new Date() };
    if (raw.title !== undefined || raw.body !== undefined) {
      const input = announcementInput(req.body);
      if (!input) {
        res.status(400).json({ error: "Enter a title and a message." });
        return;
      }
      patch.title = input.title;
      patch.body = input.body;
      if (input.image !== undefined) patch.image = input.image;
    }
    if (raw.image !== undefined && !(raw.title !== undefined || raw.body !== undefined)) {
      patch.image = normalizeImage(raw.image) ?? null;
    }
    if (typeof raw.publish === "boolean") {
      patch.publishedAt = raw.publish ? new Date() : null;
    }
    const [record] = await db
      .update(announcementsTable)
      .set(patch)
      .where(eq(announcementsTable.id, id))
      .returning();
    if (!record) {
      res.status(404).json({ error: "Notice not found." });
      return;
    }
    res.json(announcementView(record));
  },
);

router.delete(
  "/branch/announcements/:id",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: "Invalid notice." });
      return;
    }
    const moduleKeys = await branchModuleIds(req.auth.branchId);
    const rows = await db
      .select({ id: announcementsTable.id, module: announcementsTable.module })
      .from(announcementsTable)
      .where(eq(announcementsTable.id, id))
      .limit(1);
    if (!rows[0] || !moduleKeys.includes(rows[0].module)) {
      res.status(404).json({ error: "Notice not found." });
      return;
    }
    await db.delete(announcementsTable).where(eq(announcementsTable.id, id));
    res.status(204).end();
  },
);

const announcementCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function currentProjectSlot(module: Module, joinedOn: string, leftOn: string | null, day: string) {
  return projectSchedule(module, joinedOn, leftOn).find(({ start, due }) => start <= day && day <= due);
}

function projectReminderAuthor(project: number): string {
  return `Auto: Project ${project} Reminder`;
}

// Students read published notices from their joining day in their own branch.
router.get(
  "/student/announcements",
  requireRole("student"),
  async (req, res): Promise<void> => {
    if (!req.auth?.studentId) {
      res.status(401).json({ error: "Student session not found." });
      return;
    }
    const studentId = req.auth.studentId;
    const [student] = await db
      .select({ joinedOn: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
      .from(studentsTable)
      .where(eq(studentsTable.id, studentId));
    const day = announcementCalendar.format(new Date());
    if (!student || student.joinedOn > day) {
      res.json([]);
      return;
    }
    const moduleKeys = await studentModuleKeys(studentId);
    if (moduleKeys.length === 0) {
      res.json([]);
      return;
    }
    const currentProjects = new Map(moduleKeys.map((module) => [module, currentProjectSlot(module, student.joinedOn, student.leftOn, day)]));
    const rows = await db
      .select()
      .from(announcementsTable)
      .where(
        and(
          inArray(announcementsTable.module, moduleKeys),
          sql`${announcementsTable.publishedAt} >= (${student.joinedOn}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`,
          or(
            isNull(announcementsTable.studentId),
            eq(announcementsTable.studentId, studentId),
          ),
        ),
      )
      .orderBy(desc(announcementsTable.publishedAt));
    res.json(rows.filter((row) => {
      if (!row.projectStartsOn) return !/^Auto: Project \d+ Reminder\b/i.test(row.authorName ?? "");
      const slot = currentProjects.get(row.module);
      return row.studentId === studentId && slot?.start === row.projectStartsOn && row.authorName === projectReminderAuthor(slot.project);
    }).map(announcementView));
  },
);

// ------------------------------------------------------------ automated project reminders
// Runs itself at boot and then hourly (see index.ts); an admin can also trigger it by hand
// through the endpoint below. Only the current project window is generated, starting from
// each student's joining date. Each notice belongs to one student, module, and project window.
async function extractPdfNoticeText(content: string): Promise<string> {
  const encoded = content.includes(",") ? content.slice(content.indexOf(",") + 1) : content;
  const parser = new PDFParse({ data: Buffer.from(encoded, "base64") });
  try {
    const result = await parser.getText();
    return result.text
      .replace(/\f/g, "\n")
      .replace(/--\s*\d+\s+of\s+\d+\s*--/gi, "\n")
      .replace(/\(?\s*Day\s+\d+\s*[-–—]\s*\d+\s*\)?/gi, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/[\t ]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } catch (err) {
    logger.warn({ err }, "Could not extract text from project notice PDF");
    return "";
  } finally {
    await parser.destroy();
  }
}

function projectSection(text: string, cycleNumber: number): string {
  if (!text) return "";
  const heading = new RegExp(`(?:^|\\n)\\s*Project\\s+${cycleNumber}\\s*:\\s*`, "i").exec(text);
  if (!heading) return "";
  const start = heading.index + heading[0].length;
  const remaining = text.slice(start);
  const nextSection = /(?:^|\n)\s*(?:Project\s+\d+\s*:|Month\s+\d+\b)/i.exec(remaining);
  return remaining.slice(0, nextSection?.index ?? remaining.length).trim();
}

function projectNameFromPlan(text: string, cycleNumber: number): string {
  const heading = new RegExp(`(?:^|\\n)\\s*Project\\s+${cycleNumber}\\s*:\\s*([^\\n]+)`, "i").exec(text);
  return heading?.[1]?.replace(/\s*\(Day[^)]*\)\s*$/i, "").trim() || `Project ${cycleNumber}`;
}

function noticeExcerpt(text: string): string {
  const maxLength = 1800;
  if (text.length <= maxLength) return text;
  const end = text.lastIndexOf(" ", maxLength);
  return `${text.slice(0, end > 0 ? end : maxLength).trim()}...`;
}

export async function runAutoProjectReminders(): Promise<{ created: number; skipped: number; date: string }> {
  const now = new Date();
  const day = announcementCalendar.format(now);

  const students = await db
    .select({
      id: studentsTable.id,
      fullName: studentsTable.fullName,
      dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn,
      branchId: studentsTable.branchId,
    })
    .from(studentsTable)
    .where(isNotNull(studentsTable.dateOfJoining));

  const allModules = await db.select().from(modulesCatalog);
  const allDocs = await db.select().from(courseDocumentsTable);
  const moduleDocuments = new Map<string, { plan: string; guidelines: string }>();
  await Promise.all(allModules.map(async (module) => {
    const plan = allDocs.find((doc) => doc.module === module.id && doc.kind === "project_plan");
    const guidelines = allDocs.find((doc) => doc.module === module.id && doc.kind === "project_guidelines");
    const [planText, guidelineText] = await Promise.all([
      plan ? extractPdfNoticeText(plan.content) : Promise.resolve(""),
      guidelines ? extractPdfNoticeText(guidelines.content) : Promise.resolve(""),
    ]);
    moduleDocuments.set(module.id, { plan: planText, guidelines: guidelineText });
  }));

  let createdCount = 0;
  let skippedCount = 0;

  const defaultBranchId = (await db.select({ id: branchesTable.id }).from(branchesTable).where(eq(branchesTable.name, "Zedking")).limit(1))[0]?.id;
  for (const student of students) {
    if (!student.dateOfJoining) {
      skippedCount++;
      continue;
    }

    const studentModules = allModules.filter((m) => m.branchId === (student.branchId ?? defaultBranchId));
    if (studentModules.length === 0) {
      skippedCount++;
      continue;
    }

    let hasCurrentProject = false;
    for (const mod of studentModules) {
      const slot = currentProjectSlot(mod.id, student.dateOfJoining, student.leftOn, day);
      if (!slot) continue;
      hasCurrentProject = true;

      const { project, name, start, due } = slot;
      const authorName = projectReminderAuthor(project);
      const title = `Project ${project} — ${mod.name}`;
      const documentText = moduleDocuments.get(mod.id) ?? { plan: "", guidelines: "" };
      const projectDetails = projectSection(documentText.plan, project);
      const projectGuidelines = projectSection(documentText.guidelines, project);
      const projectName = name || projectNameFromPlan(documentText.plan, project);
      const body = [
        `Hi ${student.fullName},`,
        "",
        `Your ${mod.name} project, ${projectName}, is ready.`,
        `Joining date: ${student.dateOfJoining}. Project starts on ${start}.`,
        "",
        "Project details:",
        projectDetails ? noticeExcerpt(projectDetails) : `The ${mod.name} project plan PDF is not uploaded yet.`,
        "",
        "Simple guidelines:",
        projectGuidelines ? noticeExcerpt(projectGuidelines) : `The ${mod.name} guidelines PDF is not uploaded yet.`,
        "",
        `Please submit by ${due}. Add your project link in Student Portal > Project.`,
      ].join("\n");
      const [inserted] = await db.insert(announcementsTable).values({
        module: mod.id,
        title,
        body,
        authorName,
        publishedAt: now,
        studentId: student.id,
        projectStartsOn: start,
      }).onConflictDoNothing({
        target: [announcementsTable.studentId, announcementsTable.module, announcementsTable.authorName, announcementsTable.projectStartsOn],
      }).returning({ id: announcementsTable.id });
      if (inserted) {
        createdCount++;
      } else {
        await db.update(announcementsTable).set({ title, body, updatedAt: now }).where(and(
          eq(announcementsTable.studentId, student.id),
          eq(announcementsTable.module, mod.id),
          eq(announcementsTable.authorName, authorName),
          eq(announcementsTable.projectStartsOn, start),
          or(ne(announcementsTable.title, title), ne(announcementsTable.body, body)),
        ));
      }
    }
    if (!hasCurrentProject) skippedCount++;
  }

  return { created: createdCount, skipped: skippedCount, date: day };
}

router.post(
  "/admin/announcements/auto-project-reminders",
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    res.json(await runAutoProjectReminders());
  },
);

// ------------------------------------------------------------ course documents
// The syllabus / project plan / project guidelines PDFs students read. One current
// file per (module, kind): an upload overwrites the row, so replacing a syllabus
// deletes the old one in the same statement and students never see two versions.
//
// Staff manage these; every signed-in role may download one. Teachers are pinned to
// their own module exactly like every other teacher route.

const documentKinds = ["syllabus", "project_plan", "project_guidelines"] as const;
type DocumentKind = (typeof documentKinds)[number];

// 8 MB of actual PDF. express.json is raised to 12mb to leave room for base64's ~33%
// overhead plus the rest of the envelope.
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

function documentView(record: typeof courseDocumentsTable.$inferSelect) {
  return {
    module: record.module,
    kind: record.kind,
    fileName: record.fileName,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes,
    uploadedByName: record.uploadedByName,
    updatedAt: record.updatedAt.toISOString(),
  };
}

// Accepts either a bare base64 string or a data URL, since the browser's FileReader
// hands back the latter.
function parseDocumentUpload(
  body: unknown,
): { fileName: string; content: string; sizeBytes: number } | { error: string } {
  const raw = (body ?? {}) as { fileName?: unknown; content?: unknown };
  const fileName = typeof raw.fileName === "string" ? raw.fileName.trim() : "";
  const rawContent = typeof raw.content === "string" ? raw.content : "";
  if (!fileName || !rawContent) return { error: "Choose a PDF to upload." };
  if (fileName.length > 200) return { error: "That file name is too long." };
  if (!/\.pdf$/i.test(fileName)) return { error: "Only PDF files can be uploaded." };

  const match = /^data:([^;,]*);base64,(.*)$/s.exec(rawContent);
  const declaredType = match ? match[1] : "application/pdf";
  const base64 = (match ? match[2] : rawContent).replace(/\s/g, "");
  if (match && declaredType && declaredType !== "application/pdf") {
    return { error: "Only PDF files can be uploaded." };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return { error: "That file could not be read. Try again." };
  }

  let buffer: Buffer;
  try {
    buffer = Buffer.from(base64, "base64");
  } catch {
    return { error: "That file could not be read. Try again." };
  }
  if (buffer.length === 0) return { error: "That file is empty." };
  if (buffer.length > MAX_DOCUMENT_BYTES) {
    return { error: "That PDF is larger than 8 MB. Please upload a smaller file." };
  }
  // Trust the bytes, not the extension: a renamed .docx would sail past the name check.
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return { error: "That file is not a valid PDF." };
  }
  return { fileName, content: base64, sizeBytes: buffer.length };
}

async function saveDocument(
  module: Module,
  kind: DocumentKind,
  upload: { fileName: string; content: string; sizeBytes: number },
  uploadedByName: string | null,
) {
  const [record] = await db
    .insert(courseDocumentsTable)
    .values({
      module,
      kind,
      fileName: upload.fileName,
      contentType: "application/pdf",
      sizeBytes: upload.sizeBytes,
      content: upload.content,
      uploadedByName,
    })
    .onConflictDoUpdate({
      target: [courseDocumentsTable.module, courseDocumentsTable.kind],
      set: {
        fileName: upload.fileName,
        contentType: "application/pdf",
        sizeBytes: upload.sizeBytes,
        content: upload.content,
        uploadedByName,
        updatedAt: new Date(),
      },
    })
    .returning();
  return record;
}

// Metadata only — the bytes would bloat every list response. Admin sees every module;
// a student only sees the modules inside their branch.
router.get(
  ["/admin/documents", "/student/documents"],
  requireRole("admin", "student"),
  async (req, res): Promise<void> => {
    const rows = await db
      .select({
        module: courseDocumentsTable.module,
        kind: courseDocumentsTable.kind,
        fileName: courseDocumentsTable.fileName,
        contentType: courseDocumentsTable.contentType,
        sizeBytes: courseDocumentsTable.sizeBytes,
        uploadedByName: courseDocumentsTable.uploadedByName,
        updatedAt: courseDocumentsTable.updatedAt,
      })
      .from(courseDocumentsTable);
    if (req.auth?.role === "student" && req.auth.studentId) {
      const moduleKeys = await studentModuleKeys(req.auth.studentId);
      res.json(rows.filter((row) => moduleKeys.includes(row.module)).map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })));
      return;
    }
    res.json(rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })));
  },
);

router.get(
  "/teacher/documents",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const rows = await db
      .select({
        module: courseDocumentsTable.module,
        kind: courseDocumentsTable.kind,
        fileName: courseDocumentsTable.fileName,
        contentType: courseDocumentsTable.contentType,
        sizeBytes: courseDocumentsTable.sizeBytes,
        uploadedByName: courseDocumentsTable.uploadedByName,
        updatedAt: courseDocumentsTable.updatedAt,
      })
      .from(courseDocumentsTable)
      .where(eq(courseDocumentsTable.module, req.auth.module));
    res.json(rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })));
  },
);

// A branch office manages its own modules' files — only the PDFs under its modules.
router.get(
  "/branch/documents",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const moduleKeys = await branchModuleIds(req.auth.branchId);
    const rows = await db
      .select({
        module: courseDocumentsTable.module,
        kind: courseDocumentsTable.kind,
        fileName: courseDocumentsTable.fileName,
        contentType: courseDocumentsTable.contentType,
        sizeBytes: courseDocumentsTable.sizeBytes,
        uploadedByName: courseDocumentsTable.uploadedByName,
        updatedAt: courseDocumentsTable.updatedAt,
      })
      .from(courseDocumentsTable);
    res.json(rows.filter((row) => moduleKeys.includes(row.module)).map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })));
  },
);

// The download. Inline so the browser's PDF viewer opens it instead of saving it.
// Every signed-in role may read any module's file — students take all three modules.
router.get(
  [
    "/admin/documents/:module/:kind/file",
    "/teacher/documents/:module/:kind/file",
    "/student/documents/:module/:kind/file",
    "/branch/documents/:module/:kind/file",
  ],
  requireRole("admin", "teacher", "student", "branch"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    const kind = req.params.kind as DocumentKind;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    if (req.auth?.role === "branch") {
      if (req.auth.branchId == null) {
        res.status(400).json({ error: "Choose a branch." });
        return;
      }
      if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
        res.status(404).json({ error: "That file has not been uploaded yet." });
        return;
      }
    }
    if (!(documentKinds as readonly string[]).includes(kind)) {
      res.status(400).json({ error: "Invalid document." });
      return;
    }
    const [record] = await db
      .select()
      .from(courseDocumentsTable)
      .where(
        and(
          eq(courseDocumentsTable.module, module),
          eq(courseDocumentsTable.kind, kind),
        ),
      )
      .limit(1);
    if (!record) {
      res.status(404).json({ error: "That file has not been uploaded yet." });
      return;
    }
    const buffer = Buffer.from(record.content, "base64");
    res.setHeader("Content-Type", record.contentType);
    res.setHeader("Content-Length", String(buffer.length));
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${record.fileName.replace(/["\\]/g, "")}"`,
    );
    // Staff replace these in place, so a cached copy would hide the new upload.
    res.setHeader("Cache-Control", "no-store");
    res.end(buffer);
  },
);

router.post(
  "/admin/documents",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = (req.body as { module?: unknown })?.module as Module;
    const kind = (req.body as { kind?: unknown })?.kind as DocumentKind;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    if (!(documentKinds as readonly string[]).includes(kind)) {
      res.status(400).json({ error: "Choose a valid document." });
      return;
    }
    const upload = parseDocumentUpload(req.body);
    if ("error" in upload) {
      res.status(400).json({ error: upload.error });
      return;
    }
    const record = await saveDocument(
      module,
      kind,
      upload,
      req.auth?.displayName ?? null,
    );
    res.status(201).json(documentView(record));
  },
);

router.post(
  "/teacher/documents",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const kind = (req.body as { kind?: unknown })?.kind as DocumentKind;
    if (!(documentKinds as readonly string[]).includes(kind)) {
      res.status(400).json({ error: "Choose a valid document." });
      return;
    }
    const upload = parseDocumentUpload(req.body);
    if ("error" in upload) {
      res.status(400).json({ error: upload.error });
      return;
    }
    const record = await saveDocument(
      req.auth.module,
      kind,
      upload,
      req.auth.displayName ?? null,
    );
    res.status(201).json(documentView(record));
  },
);

// The branch upload takes the target module in the body (it may own several), checked
// against THIS branch's catalog before anything is saved.
router.post(
  "/branch/documents",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = (req.body as { module?: unknown })?.module as Module;
    const kind = (req.body as { kind?: unknown })?.kind as DocumentKind;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    if (!(documentKinds as readonly string[]).includes(kind)) {
      res.status(400).json({ error: "Choose a valid document." });
      return;
    }
    const upload = parseDocumentUpload(req.body);
    if ("error" in upload) {
      res.status(400).json({ error: upload.error });
      return;
    }
    const record = await saveDocument(
      module,
      kind,
      upload,
      req.auth?.displayName ?? null,
    );
    res.status(201).json(documentView(record));
  },
);

router.delete(
  "/admin/documents/:module/:kind",
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const module = req.params.module as Module;
    const kind = req.params.kind as DocumentKind;
    if (!(await isValidModule(module))) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    if (!(documentKinds as readonly string[]).includes(kind)) {
      res.status(400).json({ error: "Invalid document." });
      return;
    }
    const [record] = await db
      .delete(courseDocumentsTable)
      .where(
        and(
          eq(courseDocumentsTable.module, module),
          eq(courseDocumentsTable.kind, kind),
        ),
      )
      .returning();
    if (!record) {
      res.status(404).json({ error: "That file has not been uploaded yet." });
      return;
    }
    res.status(204).end();
  },
);

router.delete(
  "/teacher/documents/:kind",
  requireRole("teacher"),
  async (req, res): Promise<void> => {
    if (!req.auth?.module) {
      res.status(400).json({ error: "Choose a valid module." });
      return;
    }
    const kind = req.params.kind as DocumentKind;
    if (!(documentKinds as readonly string[]).includes(kind)) {
      res.status(400).json({ error: "Invalid document." });
      return;
    }
    const [record] = await db
      .delete(courseDocumentsTable)
      .where(
        and(
          eq(courseDocumentsTable.module, req.auth.module),
          eq(courseDocumentsTable.kind, kind),
        ),
      )
      .returning();
    if (!record) {
      res.status(404).json({ error: "That file has not been uploaded yet." });
      return;
    }
    res.status(204).end();
  },
);

// Branch files are removed by (module, kind); the module must belong to this branch.
router.delete(
  "/branch/documents/:module/:kind",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = req.params.module as Module;
    const kind = req.params.kind as DocumentKind;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    if (!(documentKinds as readonly string[]).includes(kind)) {
      res.status(400).json({ error: "Invalid document." });
      return;
    }
    const [record] = await db
      .delete(courseDocumentsTable)
      .where(
        and(
          eq(courseDocumentsTable.module, module),
          eq(courseDocumentsTable.kind, kind),
        ),
      )
      .returning();
    if (!record) {
      res.status(404).json({ error: "That file has not been uploaded yet." });
      return;
    }
    res.status(204).end();
  },
);

// A branch adds its own modules: same desk-name rules as the admin's add-module, but the
// branch comes from the session so a branch desk can never write into another's catalog.
router.post(
  "/branch/modules",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const body = req.body as { name?: unknown; slug?: unknown; loginCode?: unknown };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const slug = typeof body.slug === "string" ? body.slug.trim() : "";
    if (!name) {
      res.status(400).json({ error: "Enter a module name." });
      return;
    }
    const result = await createModuleRow(req.auth.branchId, name, slug || null, body.loginCode);
    if ("mod" in result) {
      res.status(201).json(result.mod);
      return;
    }
    res.status(result.status).json({ error: result.error });
  },
);

// Rename or change login code of a branch module. Zedking requires its desk password.
router.patch(
  "/branch/modules/:module",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const moduleId = req.params.module as string;
    const body = req.body as { name?: unknown; loginCode?: unknown; branchPassword?: unknown };

    const [branch] = await db
      .select()
      .from(branchesTable)
      .where(eq(branchesTable.id, req.auth.branchId))
      .limit(1);
    if (!branch) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    const isZedking = branch.name.trim().toLowerCase() === "zedking";
    if (isZedking) {
      const bp = typeof body.branchPassword === "string" ? body.branchPassword : "";
      if (!bp || !branch.passwordHash || !(await verifyPassword(bp, branch.passwordHash))) {
        res.status(401).json({ error: "Confirm your branch password to continue." });
        return;
      }
    }

    const updates: { name?: string; loginCode?: string } = {};
    if (typeof body.name === "string" && body.name.trim()) updates.name = body.name.trim();
    if (typeof body.loginCode === "string" && body.loginCode.trim()) {
      const code = await resolveRequestedLoginCode(body.loginCode, { moduleId });
      if ("error" in code) {
        res.status(code.status).json({ error: code.error });
        return;
      }
      updates.loginCode = code.code;
    }
    if (!updates.name && !updates.loginCode) {
      res.status(400).json({ error: "Enter a module name or login code." });
      return;
    }
    const [module] = await db
      .select()
      .from(modulesCatalog)
      .where(and(eq(modulesCatalog.id, moduleId), eq(modulesCatalog.branchId, req.auth.branchId)))
      .limit(1);
    if (!module) {
      res.status(404).json({ error: "Module not found." });
      return;
    }
    const [updated] = await db
      .update(modulesCatalog)
      .set(updates)
      .where(eq(modulesCatalog.id, moduleId))
      .returning();
    res.json(updated);
  },
);

// Delete a branch module. Zedking requires its desk password.
router.delete(
  "/branch/modules/:module",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const moduleId = req.params.module as string;
    const body = req.body as { branchPassword?: unknown };

    const [branch] = await db
      .select()
      .from(branchesTable)
      .where(eq(branchesTable.id, req.auth.branchId))
      .limit(1);
    if (!branch) {
      res.status(404).json({ error: "Branch not found." });
      return;
    }
    const isZedking = branch.name.trim().toLowerCase() === "zedking";
    if (isZedking) {
      const bp = typeof body.branchPassword === "string" ? body.branchPassword : "";
      if (!bp || !branch.passwordHash || !(await verifyPassword(bp, branch.passwordHash))) {
        res.status(401).json({ error: "Confirm your branch password to continue." });
        return;
      }
    }

    const [module] = await db
      .select()
      .from(modulesCatalog)
      .where(and(eq(modulesCatalog.id, moduleId), eq(modulesCatalog.branchId, req.auth.branchId)))
      .limit(1);
    if (!module) {
      res.status(404).json({ error: "Module not found." });
      return;
    }
    await db.delete(modulesCatalog).where(eq(modulesCatalog.id, moduleId));
    res.sendStatus(204);
  },
);

// Branch module attendance summary — mirrors admin but scoped to the session's branch.
router.get(
  "/branch/modules/:module/attendance/summary",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = req.params.module as Module;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const rawMonth = typeof req.query.month === "string" ? req.query.month : "";
    const monthKey = /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonth)
      ? rawMonth
      : isoDay(new Date()).slice(0, 7);

    const branchStudents = await db
      .select({ id: studentsTable.id, dateOfJoining: studentsTable.dateOfJoining, leftOn: studentsTable.leftOn })
      .from(studentsTable)
      .where(eq(studentsTable.branchId, req.auth.branchId));
    const studentIds = branchStudents.map((s) => s.id);

    const attendanceRows = await db
      .select()
      .from(attendanceTable)
      .where(and(eq(attendanceTable.module, module), inArray(attendanceTable.studentId, studentIds)));
    const byStudent = new Map<string, (typeof attendanceTable.$inferSelect)[]>();
    for (const row of attendanceRows) {
      byStudent.set(row.studentId, [...(byStudent.get(row.studentId) ?? []), row]);
    }
    const assessments = await db
      .select()
      .from(assessmentsTable)
      .where(and(eq(assessmentsTable.module, module), inArray(assessmentsTable.studentId, studentIds)));

    const events = await eventDates();

    const monthKeys = new Set<string>();
    for (const student of branchStudents) {
      for (const slice of courseMonths(student.dateOfJoining, events, student.leftOn)) {
        if (slice.start) monthKeys.add(slice.start.slice(0, 7));
      }
    }
    const months = [...monthKeys].sort();
    const currentKey = isoDay(new Date()).slice(0, 7);
    if (months.length > 0 && currentKey >= months[0] && currentKey <= months[months.length - 1]) {
      monthKeys.add(currentKey);
    }
    const orderedMonths = [...monthKeys].sort();

    let studentsMarked = 0;
    let presentDays = 0;
    let possibleDays = 0;
    // Projects are counted by due date: every project of every student that falls due in
    // the picked calendar month, and how many of those already carry a mark.
    let projectsDue = 0;
    let projectsMarked = 0;
    for (const student of branchStudents) {
      for (const slot of projectsDueIn(module, student.dateOfJoining, monthKey, student.leftOn)) {
        projectsDue += 1;
        if (assessments.some((a) => a.studentId === student.id && a.cycle === slot.cycle && a.marks != null)) projectsMarked += 1;
      }
      const slice = courseMonths(student.dateOfJoining, events, student.leftOn).find(
        (s) => s.start && s.start.slice(0, 7) === monthKey,
      );
      if (!slice) continue;
      possibleDays += slice.days.length;

      const { present: presentOn } = attendanceDatesByModule(
        student.dateOfJoining,
        byStudent.get(student.id) ?? [],
      );
      const present = slice.days.filter((day) => presentOn.get(day)?.has(module)).length;
      presentDays += present;
      if (present > 0) studentsMarked += 1;

    }

    const totalStudents = branchStudents.reduce(
      (sum, student) =>
        sum +
        (courseMonths(student.dateOfJoining, events, student.leftOn).some(
          (s) => s.start && s.start.slice(0, 7) === monthKey,
        )
          ? 1
          : 0),
      0,
    );

    res.json({
      month: monthKey,
      months: orderedMonths,
      totalStudents,
      studentsMarked,
      studentsPending: Math.max(0, totalStudents - studentsMarked),
      marked: presentDays,
      expected: possibleDays,
      pending: Math.max(0, possibleDays - presentDays),
      assessmentMarked: projectsMarked,
      // Due-date based now: how many projects fell due this month and how many are marked.
      projectsDue,
      projectsMarked,
      projectsPending: Math.max(0, projectsDue - projectsMarked),
    });
  },
);

// Branch teachers for a specific module — scoped to the session's branch.
router.get(
  "/branch/modules/:module/teachers",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = req.params.module as Module;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const teachers = await db
      .select({
        id: teachersTable.id,
        username: teachersTable.username,
        module: teachersTable.module,
        displayName: teachersTable.displayName,
        plainPassword: teachersTable.plainPassword,
      })
      .from(teachersTable)
      .where(eq(teachersTable.module, module))
      .orderBy(asc(teachersTable.displayName));
    res.json(teachers);
  },
);

// Branch teacher CRUD for a specific module — scoped to the session's branch.
router.post(
  "/branch/modules/:module/teachers",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = req.params.module as Module;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const bodyWithModule = { ...req.body, module: req.params.module };
    const parsed = CreateTeacherBody.safeParse(bodyWithModule);
    if (!parsed.success) {
      res.status(400).json({ error: "Enter valid teacher details." });
      return;
    }
    const { username, password, displayName } = parsed.data;
    const [dup] = await db
      .select({ id: teachersTable.id })
      .from(teachersTable)
      .where(eq(teachersTable.username, username))
      .limit(1);
    if (dup) {
      res.status(409).json({ error: "That user ID is already in use." });
      return;
    }
    const [teacher] = await db
      .insert(teachersTable)
      .values({
        username,
        module,
        displayName,
        passwordHash: await hashPassword(password),
        plainPassword: password,
      })
      .returning();
    res.status(201).json({
      id: teacher.id,
      username: teacher.username,
      module: teacher.module,
      displayName: teacher.displayName,
      plainPassword: teacher.plainPassword,
    });
  },
);

router.patch(
  "/branch/modules/:module/teachers/:id",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = req.params.module as Module;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const teacherId = Number(req.params.id);
    if (!Number.isInteger(teacherId)) {
      res.status(400).json({ error: "Choose a teacher." });
      return;
    }
    const body = req.body as { password?: unknown; displayName?: unknown; username?: unknown };
    const updates: { passwordHash?: string; plainPassword?: string; displayName?: string; username?: string } = {};
    if (typeof body.password === "string" && body.password.length >= 6) {
      updates.passwordHash = await hashPassword(body.password);
      updates.plainPassword = body.password;
    }
    if (typeof body.displayName === "string" && body.displayName.trim()) {
      updates.displayName = body.displayName.trim();
    }
    if (typeof body.username === "string" && body.username.trim()) {
      const username = body.username.trim();
      const [dup] = await db
        .select({ id: teachersTable.id })
        .from(teachersTable)
        .where(and(eq(teachersTable.username, username), ne(teachersTable.id, teacherId)))
        .limit(1);
      if (dup) {
        res.status(409).json({ error: "That user ID is already in use." });
        return;
      }
      updates.username = username;
    }
    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "Nothing to update." });
      return;
    }
    const [teacher] = await db
      .update(teachersTable)
      .set(updates)
      .where(and(eq(teachersTable.id, teacherId), eq(teachersTable.module, req.params.module as Module)))
      .returning();
    if (!teacher) {
      res.status(404).json({ error: "Teacher not found." });
      return;
    }
    res.json({
      id: teacher.id,
      username: teacher.username,
      module: teacher.module,
      displayName: teacher.displayName,
      plainPassword: teacher.plainPassword ?? null,
    });
  },
);

router.delete(
  "/branch/modules/:module/teachers/:id",
  requireRole("branch"),
  async (req, res): Promise<void> => {
    if (req.auth?.branchId == null) {
      res.status(400).json({ error: "Choose a branch." });
      return;
    }
    const module = req.params.module as Module;
    if (!(await branchModuleIds(req.auth.branchId)).includes(module)) {
      res.status(400).json({ error: "Invalid module." });
      return;
    }
    const teacherId = Number(req.params.id);
    if (!Number.isInteger(teacherId)) {
      res.status(400).json({ error: "Choose a teacher." });
      return;
    }
    const [deleted] = await db
      .delete(teachersTable)
      .where(and(eq(teachersTable.id, teacherId), eq(teachersTable.module, module)))
      .returning();
    if (!deleted) {
      res.status(404).json({ error: "Teacher not found." });
      return;
    }
    res.status(204).end();
  },
);

export default router;

