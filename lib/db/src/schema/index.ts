import {
  boolean,
  date,
  integer,
  real,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  primaryKey,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// Module keys are now admin-defined text; the catalog below says which module
// belongs to which branch. The "ai" | "dm" | "sm" values from the old enum are
// retained just as keys in the catalog — existing rows remain valid.
export const roleEnum = pgEnum("role", ["admin", "teacher", "student", "branch"]);

// One institute, several branches. A branch owns a set of modules; every
// branch's modules are admin-defined rows in `modulesCatalog`.
export const branchesTable = pgTable("branches", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  username: text("username").unique(),
  passwordHash: text("password_hash"),
  plainPassword: text("plain_password"),
  // The shareable login code: the branch login page opens ONLY at /<login_code>, never
  // at /<name>. Unique per table; the API also enforces uniqueness across branches AND
  // modules together so one code can never resolve to two desks.
  loginCode: text("login_code").notNull().unique(),
  // Optional branch logo stored in Supabase Storage at branches/<branch_id>/logo.<ext>
  branchLogo: text("branch_logo"),
});

// Each row is a module an admin created for a branch. The existing three
// modules keep their old short ids ("ai", "dm", "sm") so every historical
// attendance/marks row still joins to the same module name.
export const modulesCatalog = pgTable("modules", {
  id: text("id").primaryKey(),
  branchId: integer("branch_id")
    .notNull()
    .references(() => branchesTable.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // The module desk login opens ONLY at /<login_code>. Unique per table, and the API
  // enforces it against branches.login_code too.
  loginCode: text("login_code").notNull().unique(),
});
export const attendanceStatusEnum = pgEnum("attendance_status", [
  "present",
  "absent",
]);

export const documentKindEnum = pgEnum("document_kind", [
  "syllabus",
  "project_plan",
  "project_guidelines",
]);

export const adminsTable = pgTable("admins", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name").notNull().default("Administrator"),
  module: text("module").notNull().default("ai").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// A module can hold several teacher logins. Usernames stay unique; `module` is
// deliberately NOT unique, so the admin can add or remove staff per module.
export const teachersTable = pgTable("teachers", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  module: text("module").notNull(),
  displayName: text("display_name").notNull(),
  plainPassword: text("plain_password"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const studentsTable = pgTable("students", {
  id: text("id").primaryKey(),
  fullName: text("full_name").notNull(),
  fathersName: text("fathers_name").notNull(),
  course: text("course").notNull(),
  dateOfJoining: date("date_of_joining").notNull(),
  admissionDate: date("admission_date"),
  contactNumber: text("contact_number").notNull(),
  // Optional on purpose: existing records predate both fields.
  address: text("address"),
  guardianContact: text("guardian_contact"),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Stored so the admin/module owner can reveal it, exactly like teachers.plain_password.
  plainPassword: text("plain_password"),
  // Data URL of a small square JPEG, resized in the browser before upload.
  photo: text("photo"),
  // Free-text note the admin or module owner keeps against the student.
  remark: text("remark"),
  // Set when the student passed out, dropped out or otherwise stopped: their last day on
  // the course. Everything up to it stays counted; after it they drop out of the
  // attendance register, the project lists and the desk counts. Null = still enrolled.
  leftOn: date("left_on"),
  leftReason: text("left_reason"),
  registrationDate: timestamp("registration_date", { withTimezone: true })
    .defaultNow()
    .notNull(),
  // Which branch the student enrolled in. Existing rows are backfilled to the
  // "Zedking" branch by the bootstrap migration at server start.
  branchId: integer("branch_id").references(() => branchesTable.id, { onDelete: "set null" }),
});

export const attendanceTable = pgTable(
  "attendance",
  {
    studentId: text("student_id")
      .notNull()
      .references(() => studentsTable.id, { onDelete: "cascade" }),
    module: text("module").notNull(),
    week: integer("week").notNull(),
    status: attendanceStatusEnum("status").notNull(),
    mon: boolean("mon").notNull().default(false),
    tue: boolean("tue").notNull().default(false),
    wed: boolean("wed").notNull().default(false),
    thu: boolean("thu").notNull().default(false),
    fri: boolean("fri").notNull().default(false),
    sat: boolean("sat").notNull().default(false),
    // Which of mon..sat have been saved and are therefore closed to further edits.
    // Bit 0 = mon … bit 5 = sat. A recorded absent and a day nobody touched both
    // leave the day flag false, so this is what tells them apart.
    lockedDays: integer("locked_days").notNull().default(0),
    // Which of mon..sat are on leave. Bit 0 = mon … bit 5 = sat. Leave sets the same
    // day flag as present (so it counts as attended), this bit is what tells the two
    // apart when the register is read back.
    leaveDays: integer("leave_days").notNull().default(0),
    recordedBy: integer("recorded_by").references(() => teachersTable.id, {
      onDelete: "set null",
    }),
    recordedByAdmin: integer("recorded_by_admin").references(() => adminsTable.id, {
      onDelete: "set null",
    }),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.studentId, table.module, table.week] }),
  }),
);

export const assessmentsTable = pgTable(
  "assessments",
  {
    studentId: text("student_id")
      .notNull()
      .references(() => studentsTable.id, { onDelete: "cascade" }),
    module: text("module").notNull(),
    cycle: integer("cycle").notNull(),
    marks: integer("marks"),
    feedback: text("feedback"),
    // Typed by the module owner when uploading marks, e.g. "Landing page audit".
    projectName: text("project_name"),
    enteredAt: timestamp("entered_at", { withTimezone: true }),
    enteredBy: integer("entered_by").references(() => teachersTable.id, {
      onDelete: "set null",
    }),
    enteredByAdmin: integer("entered_by_admin").references(() => adminsTable.id, {
      onDelete: "set null",
    }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.studentId, table.module, table.cycle] }),
  }),
);

// A student's own project submission: the name they gave the work and a link to it.
// There is no file here — the student types a name and pastes a link, which may point at
// any platform (GitHub, Drive, a deployed site, a Figma file).
//
// This is deliberately NOT a column on `assessments`. That row belongs to the module
// owner (marks, feedback, and the project name *they* typed), and it is written and
// rewritten by staff, so a student's submission would be destroyed every time a teacher
// cleared or re-entered marks. Keeping it separate also means "the student submitted
// this" and "this has been graded" stay two independently true facts.
//
// One row per (student, module, cycle). `cycle` runs 1..12 across the six-month course
// (two projects a month, cycle = (month - 1) * 2 + project), which is why the student
// has to pick which of the twelve they are submitting.
export const projectSubmissionsTable = pgTable(
  "project_submissions",
  {
    studentId: text("student_id")
      .notNull()
      .references(() => studentsTable.id, { onDelete: "cascade" }),
    module: text("module").notNull(),
    cycle: integer("cycle").notNull(),
    projectName: text("project_name").notNull(),
    projectLink: text("project_link").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.studentId, table.module, table.cycle] }),
  }),
);

export const sessionsTable = pgTable(
  "sessions",
  {
    id: serial("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    role: roleEnum("role").notNull(),
    userId: text("user_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
);

// Notices a module owner writes for students. A draft is invisible to students until
// publishedAt is set; unpublishing clears it again. authorName is kept alongside the
// teacher reference so a notice still reads correctly after that login is removed.
export const announcementsTable = pgTable("announcements", {
  id: serial("id").primaryKey(),
  module: text("module").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  authorName: text("author_name"),
  createdBy: integer("created_by").references(() => teachersTable.id, {
    onDelete: "set null",
  }),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  // Optional image attached to the notice (data URL, same trade-off as students.photo).
  // Null when the notice is text only.
  image: text("image"),
  // Automated project reminders are written for one student; a null here means a
  // normal module-wide notice that every student in the branch can read.
  studentId: text("student_id").references(() => studentsTable.id, {
    onDelete: "cascade",
  }),
  projectStartsOn: date("project_starts_on"),
}, (table) => [
  uniqueIndex("announcements_project_window_unique").on(table.studentId, table.module, table.authorName, table.projectStartsOn),
]);

// The course PDFs students read: one current file per (module, kind), which is what
// makes the composite primary key the whole replace story — uploading a new syllabus
// overwrites the row, so the old file is gone the moment the new one lands and there
// is never a second "current" file to choose between.
//
// The bytes live here rather than on disk because the app deploys to an autoscale
// target: that filesystem is ephemeral and not shared between instances, so an
// uploaded file would vanish on the next redeploy. Stored base64 (like students.photo)
// rather than bytea to keep the JSON round-trip simple.
export const courseDocumentsTable = pgTable(
  "course_documents",
  {
    module: text("module").notNull(),
    kind: documentKindEnum("kind").notNull(),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    content: text("content").notNull(),
    uploadedByName: text("uploaded_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.module, table.kind] }),
  }),
);

// An institute-wide non-teaching day: a PTM, a holiday, an exam. Recorded once and shown
// on every module desk, because the three modules stop together. A date can carry at most
// one entry (`.unique()`), so re-saving a day replaces its note rather than stacking up.
// `date` is a Postgres date rather than text, so the register page can filter on a range.
export const calendarEventsTable = pgTable("calendar_events", {
  id: serial("id").primaryKey(),
  date: date("date").notNull().unique(),
  title: text("title").notNull(),
  type: text("type").default("event"),
  createdBy: integer("created_by").references(() => teachersTable.id, {
    onDelete: "set null",
  }),
  createdByAdmin: integer("created_by_admin").references(() => adminsTable.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const moduleClassCancellationsTable = pgTable(
  "module_class_cancellations",
  {
    module: text("module").notNull(),
    date: date("date").notNull(),
    reason: text("reason").notNull(),
    createdBy: integer("created_by").references(() => teachersTable.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.module, table.date] }),
  }),
);

// A class test — not one of the twelve project cycles. A module owner picks a real
// date, then uploads marks against every student for that test. The date is the
// primary key alongside the module, so re-saving a test replaces it rather than
// stacking up, and a student can have at most one mark per test date.
export const classTestsTable = pgTable(
  "class_tests",
  {
    id: serial("id").primaryKey(),
    module: text("module").notNull(),
    date: date("date").notNull(),
    title: text("title").notNull(),
    createdBy: integer("created_by").references(() => teachersTable.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  // No (module, date) unique: one day can hold several tests of a module (different
  // students sit different papers), so a test is identified by its id alone.
);

export const classTestMarksTable = pgTable(
  "class_test_marks",
  {
    testId: integer("test_id")
      .notNull()
      .references(() => classTestsTable.id, { onDelete: "cascade" }),
    studentId: text("student_id")
      .notNull()
      .references(() => studentsTable.id, { onDelete: "cascade" }),
    // real, not integer: class tests are marked in halves (15.5 / 20).
    marks: real("marks"),
    feedback: text("feedback"),
    // The student did not sit this test (e.g. joined after the topic was taught). The
    // test is then left out of that student's report altogether instead of reading as
    // "not marked".
    notApplicable: boolean("not_applicable").notNull().default(false),
    enteredAt: timestamp("entered_at", { withTimezone: true }),
    enteredBy: integer("entered_by").references(() => teachersTable.id, {
      onDelete: "set null",
    }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.testId, table.studentId] }),
  }),
);

export type Module = "ai" | "dm" | "sm";
export type Role = "admin" | "teacher" | "student" | "branch";
export type DocumentKind = "syllabus" | "project_plan" | "project_guidelines";
