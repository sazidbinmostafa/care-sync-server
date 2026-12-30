import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { ObjectId, type Document } from "mongodb";
import { app } from "../src/app.ts";
import { connectDB, disconnectDB, getDB } from "../src/config/db.ts";
import { env } from "../src/config/env.ts";
import { AppError } from "../src/utils/app-error.ts";
import { API_PREFIX, COLLECTIONS } from "../src/utils/constants.ts";
import { adminService } from "../src/modules/admin/admin.service.ts";

type AuthActor = {
  id: string;
  email: string;
  token: string;
  role: "patient" | "operator" | "admin";
};

type HttpResult = {
  status: number;
  body: Record<string, unknown>;
};

type DoctorFixture = {
  profileId: string;
  userId: string;
  token: string;
  fullName: string;
  specialization: string;
};

type PaginationMeta = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
};

const runTag = `adm${Date.now().toString(36)}`;
const createdUserIds: string[] = [];
const createdDoctorProfileIds: string[] = [];
const createdDeptIds: string[] = [];
const createdAppointmentIds: ObjectId[] = [];
const createdPaymentIds: ObjectId[] = [];

const SECRET_HASH_MARKER = `BETTER_AUTH_HASH_MUST_NOT_LEAK_${runTag}`;
const SECRET_TOKEN_MARKER = `USER_TOKEN_SECRET_MUST_NOT_LEAK_${runTag}`;
const GATEWAY_SECRET_MARKER = `SSL_STORE_PASS_SECRET_${runTag}`;
const GATEWAY_IPN_MARKER = `IPN_CARD_SECRET_${runTag}`;

let server: Server;
let baseUrl = "";
let adminA: AuthActor;
let sharedDept: { id: string; slug: string; name: string };

async function httpRequest(
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(options.body);
  }
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { raw: text };
  }
  return { status: res.status, body: parsed };
}

function dataOf(res: HttpResult): Record<string, unknown> {
  assert.ok(
    res.body.data && typeof res.body.data === "object" && !Array.isArray(res.body.data),
    `Expected data object (status ${res.status}): ${JSON.stringify(res.body)}`,
  );
  return res.body.data as Record<string, unknown>;
}

function arrayOf(value: unknown): Array<Record<string, unknown>> {
  assert.ok(Array.isArray(value), `Expected array, got: ${typeof value}`);
  return value as Array<Record<string, unknown>>;
}

function arrayDataOf(res: HttpResult): Array<Record<string, unknown>> {
  return arrayOf(res.body.data);
}

function paginationOf(res: HttpResult): PaginationMeta {
  const p = res.body.pagination as PaginationMeta | undefined;
  assert.ok(p, `Expected pagination metadata: ${JSON.stringify(res.body)}`);
  return p;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function num(value: unknown): number {
  return Number(value ?? 0);
}

async function createAuthUser(
  label: string,
  role: "patient" | "operator" | "admin",
  displayName: string,
): Promise<AuthActor> {
  const email = `${runTag}-${label}@example.test`;
  const password = "TestPassword!123";
  const authOrigin = env.betterAuthUrl.replace(/\/+$/, "");

  const signUp = await fetch(`${authOrigin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: env.clientUrl },
    body: JSON.stringify({ name: displayName, email, password }),
  });
  const signUpBody = (await signUp.json()) as { user?: { id?: string }; message?: string };
  assert.equal(signUp.status, 200, `Better Auth sign-up failed: ${JSON.stringify(signUpBody)}`);
  const userId = String(signUpBody.user?.id ?? "");
  assert.ok(userId, "Better Auth returned user id");

  const rawSetCookie = signUp.headers.get("set-cookie") ?? "";
  const cookieMatch = rawSetCookie.match(/(?:__Secure-)?better-auth\.session_token=[^;]+/);
  assert.ok(cookieMatch, "Sign-up must return a Better Auth session cookie");
  const cookie = cookieMatch[0];
  createdUserIds.push(userId);

  await getDB()
    .collection(COLLECTIONS.betterAuthUsersModel)
    .updateOne({ _id: new ObjectId(userId) }, { $set: { role, emailVerified: true } });

  const tokenRes = await fetch(`${authOrigin}/api/auth/token`, {
    headers: { cookie, Origin: env.clientUrl },
  });
  const tokenBody = (await tokenRes.json()) as { token?: string };
  assert.equal(tokenRes.status, 200, `Token endpoint failed with ${tokenRes.status}`);
  assert.ok(typeof tokenBody.token === "string" && tokenBody.token.split(".").length === 3);

  return { id: userId, email, token: tokenBody.token, role };
}

async function createDepartmentViaAdmin(label: string): Promise<{ id: string; slug: string; name: string }> {
  const res = await httpRequest("POST", "/admin/departments", {
    token: adminA.token,
    body: {
      name: `Admin Dept ${label} ${runTag}`,
      description: `Department fixture ${label} for ${runTag}`,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const dept = dataOf(res);
  const id = str(dept.id ?? dept._id);
  createdDeptIds.push(id);
  return { id, slug: str(dept.slug), name: str(dept.name) };
}

async function createDoctorProfileForOperator(
  label: string,
  deptSlug: string,
  specialization: string,
  fullName: string,
): Promise<DoctorFixture> {
  const op = await createAuthUser(label, "operator", fullName);
  const res = await httpRequest("POST", "/doctors", {
    token: op.token,
    body: {
      fullName,
      specialization,
      department: deptSlug,
      qualifications: ["MBBS", "FCPS"],
      credentials: ["BMDC Verified"],
      registrationNumber: `REG-${runTag}-${label}`,
      experienceYears: 8,
      consultationFee: 1500,
      bio: "Experienced medical specialist.",
      practiceLocation: "Dhaka",
      location: "Dhaka",
      city: "Dhaka",
      consultationModes: ["In-Person", "Online"],
      conditions: ["Diabetes"],
    },
  });
  assert.equal(res.status, 201, `Doctor profile creation failed: ${JSON.stringify(res.body)}`);
  const profile = dataOf(res);
  const profileId = str(profile.id);
  createdDoctorProfileIds.push(profileId);
  return { profileId, userId: op.id, token: op.token, fullName, specialization };
}

async function seedAppointment(params: {
  patientId: string;
  doctorId: string;
  status: string;
  appointmentDate: string;
  createdAt: Date;
  paymentStatus?: string;
  consultationFee?: number;
  startAt?: Date;
}): Promise<string> {
  const _id = new ObjectId();
  const doc = {
    _id,
    patientId: params.patientId,
    doctorId: params.doctorId,
    status: params.status,
    paymentStatus: params.paymentStatus ?? "unpaid",
    appointmentDate: params.appointmentDate,
    startAt: params.startAt ?? new Date(`${params.appointmentDate}T09:00:00.000Z`),
    startTime: "09:00",
    endTime: "09:30",
    consultationFee: params.consultationFee ?? 1500,
    currency: "BDT",
    consultationType: "in-person",
    createdAt: params.createdAt,
    updatedAt: params.createdAt,
  };
  await getDB().collection(COLLECTIONS.appointments).insertOne(doc as Document);
  createdAppointmentIds.push(_id);
  return _id.toString();
}

async function seedPayment(params: {
  appointmentId: string;
  patientId: string;
  doctorId: string;
  amount: number;
  status: string;
  transactionId: string;
  currency?: string;
  paidAt?: Date | null;
  createdAt: Date;
  verified?: boolean;
  extra?: Record<string, unknown>;
}): Promise<string> {
  const _id = new ObjectId();
  const doc: Record<string, unknown> = {
    _id,
    transactionId: params.transactionId,
    appointmentId: params.appointmentId,
    patientId: params.patientId,
    doctorId: params.doctorId,
    amount: params.amount,
    currency: params.currency ?? "BDT",
    status: params.status,
    provider: "sslcommerz",
    createdAt: params.createdAt,
    updatedAt: params.createdAt,
    ...(params.paidAt !== undefined ? { paidAt: params.paidAt } : {}),
    ...(params.verified !== undefined ? { verified: params.verified } : {}),
    ...(params.extra ?? {}),
  };
  await getDB().collection(COLLECTIONS.payments).insertOne(doc as Document);
  createdPaymentIds.push(_id);
  return _id.toString();
}

async function seedReview(params: {
  appointmentId: string;
  patientId: string;
  doctorId: string;
  rating: number;
}): Promise<void> {
  await getDB().collection(COLLECTIONS.reviews).insertOne({
    _id: new ObjectId(),
    appointmentId: params.appointmentId,
    patientId: params.patientId,
    doctorId: params.doctorId,
    rating: params.rating,
    comment: "Test review fixture",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Document);
}

function monthCountMap(rows: Array<Record<string, unknown>>): Record<string, number> {
  const map: Record<string, number> = {};
  for (const row of rows) {
    const month = str(row.month);
    map[month] = (map[month] ?? 0) + num(row.count ?? row.appointments ?? row.bookings);
  }
  return map;
}

describe("Admin management and analytics", { concurrency: false }, () => {
  before(async () => {
    await connectDB();
    adminA = await createAuthUser("main-admin", "admin", `Primary Admin ${runTag}`);

    // Verify that adminA is currently the only active administrator in the DB
    // (never block or mutate pre-existing users to achieve this).
    const activeAdmins = await getDB()
      .collection(COLLECTIONS.betterAuthUsersModel)
      .countDocuments({ role: "admin", isBlocked: { $ne: true } });
    assert.equal(activeAdmins, 1, "Expected exactly one active admin in baseline database");

    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", (err) => reject(err));
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Test server failed to bind a port");
    baseUrl = `http://127.0.0.1:${addr.port}${API_PREFIX}`;

    sharedDept = await createDepartmentViaAdmin("Shared");
  });

  after(async () => {
    try {
      const db = getDB();
      const userObjectIds = createdUserIds.map((id) => new ObjectId(id));
      const doctorObjectIds = createdDoctorProfileIds.map((id) => new ObjectId(id));
      const deptObjectIds = createdDeptIds
        .filter((id) => ObjectId.isValid(id))
        .map((id) => new ObjectId(id));
      const appointmentIdStrings = createdAppointmentIds.map((id) => id.toString());
      const tagRegex = new RegExp(runTag, "i");

      await db.collection(COLLECTIONS.reviews).deleteMany({
        $or: [
          { doctorId: { $in: createdDoctorProfileIds } },
          { patientId: { $in: createdUserIds } },
          { appointmentId: { $in: appointmentIdStrings } },
        ],
      });
      await db.collection(COLLECTIONS.payments).deleteMany({
        $or: [
          { _id: { $in: createdPaymentIds } },
          { transactionId: tagRegex },
          { appointmentId: { $in: appointmentIdStrings } },
        ],
      });
      await db.collection(COLLECTIONS.appointments).deleteMany({
        $or: [
          { _id: { $in: createdAppointmentIds } },
          { patientId: { $in: createdUserIds } },
          { doctorId: { $in: createdDoctorProfileIds } },
        ],
      });
      await db.collection(COLLECTIONS.slots).deleteMany({
        doctorId: { $in: createdDoctorProfileIds },
      });
      await db.collection(COLLECTIONS.doctorProfiles).deleteMany({
        $or: [
          { _id: { $in: doctorObjectIds } },
          { userId: { $in: createdUserIds } },
          { fullName: tagRegex },
        ],
      });
      await db.collection(COLLECTIONS.departments).deleteMany({
        $or: [{ _id: { $in: deptObjectIds } }, { name: tagRegex }],
      });
      await db.collection(COLLECTIONS.betterAuthSessions).deleteMany({
        $or: [{ userId: { $in: createdUserIds } }, { userId: { $in: userObjectIds } }],
      } as Document);
      await db.collection(COLLECTIONS.betterAuthAccounts).deleteMany({
        $or: [{ userId: { $in: createdUserIds } }, { userId: { $in: userObjectIds } }],
      } as Document);
      await db.collection(COLLECTIONS.betterAuthVerifications).deleteMany({
        identifier: tagRegex,
      });
      await db.collection(COLLECTIONS.betterAuthUsersModel).deleteMany({
        $or: [{ _id: { $in: userObjectIds } }, { email: tagRegex }],
      });
      await db
        .collection("caresyncLocks")
        .deleteMany({ _id: "admin-active-admin-guard" } as Document);
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await disconnectDB();
    }
  });

  describe("RBAC enforcement and domain indexes", () => {
    it("rejects unauthenticated requests with 401 on all admin and analytics endpoints", async () => {
      const endpoints: Array<[string, string]> = [
        ["GET", "/admin/users"],
        ["GET", "/admin/users/someid"],
        ["PATCH", "/admin/users/someid/status"],
        ["PATCH", "/admin/users/someid/role"],
        ["GET", "/admin/appointments"],
        ["GET", "/admin/payments"],
        ["GET", "/admin/doctors"],
        ["GET", "/admin/departments"],
        ["POST", "/admin/departments"],
        ["GET", "/appointments"],
        ["GET", "/payments"],
        ["GET", "/analytics/admin"],
        ["GET", "/analytics/operator"],
      ];
      for (const [method, path] of endpoints) {
        const res = await httpRequest(method, path, {
          body: method === "GET" ? undefined : {},
        });
        assert.equal(res.status, 401, `${method} ${path} expected 401, got ${res.status}`);
      }
    });

    it("rejects patient and operator tokens with 403 on admin-only routes", async () => {
      const patient = await createAuthUser("rbac-patient", "patient", `RBAC Patient ${runTag}`);
      const operator = await createAuthUser("rbac-operator", "operator", `RBAC Operator ${runTag}`);

      for (const actor of [patient, operator]) {
        const checks: Array<[string, string, unknown?]> = [
          ["GET", "/admin/users"],
          ["GET", `/admin/users/${actor.id}`],
          ["PATCH", `/admin/users/${actor.id}/status`, { isBlocked: true }],
          ["PATCH", `/admin/users/${actor.id}/role`, { role: "admin" }],
          ["GET", "/admin/appointments"],
          ["GET", "/admin/payments"],
          ["GET", "/admin/doctors"],
          ["POST", "/admin/departments", { name: `Forbidden ${runTag}` }],
          ["GET", "/appointments"],
          ["GET", "/payments"],
          ["GET", "/analytics/admin"],
        ];
        for (const [method, path, body] of checks) {
          const res = await httpRequest(method, path, { token: actor.token, body });
          assert.equal(res.status, 403, `${actor.role} ${method} ${path} expected 403`);
        }
      }

      // Analytics role separation.
      assert.equal((await httpRequest("GET", "/analytics/operator", { token: patient.token })).status, 403);
      assert.equal((await httpRequest("GET", "/analytics/operator", { token: adminA.token })).status, 403);
      assert.equal((await httpRequest("GET", "/analytics/admin", { token: operator.token })).status, 403);
      assert.equal((await httpRequest("GET", "/analytics/admin", { token: patient.token })).status, 403);
    });

    it("creates domain indexes for admin and analytics queries without touching users indexes", async () => {
      const db = getDB();
      const apptIdx = (await db.collection(COLLECTIONS.appointments).indexes()).map((i) => i.name);
      assert.ok(apptIdx.includes("appointments_doctorId_createdAt"));
      assert.ok(apptIdx.includes("appointments_appointmentDate_status"));

      const payIdx = (await db.collection(COLLECTIONS.payments).indexes()).map((i) => i.name);
      assert.ok(payIdx.includes("payments_doctorId_status_createdAt"));

      const userIdxNames = (await db.collection(COLLECTIONS.betterAuthUsersModel).indexes()).map(
        (i) => String(i.name),
      );
      for (const name of userIdxNames) {
        assert.ok(!name.startsWith("appointments_") && !name.startsWith("payments_"));
        assert.notEqual(name, "appointments_doctorId_createdAt");
      }
      assert.ok(!userIdxNames.includes("appointments_doctorId_createdAt"));
      assert.ok(!userIdxNames.includes("payments_doctorId_status_createdAt"));
    });
  });

  describe("Admin user listing, search, filters, pagination, and safe DTOs", () => {
    let alice: AuthActor;
    let beta: AuthActor;
    let charlieOp: AuthActor;
    let accountPasswordHashBefore = "";

    before(async () => {
      alice = await createAuthUser("alice-zara", "patient", `Zara Alpha ${runTag}`);
      beta = await createAuthUser("beta-yusuf", "patient", `Yusuf Beta ${runTag}`);
      charlieOp = await createAuthUser("charlie-gamma", "operator", `Charlie Gamma ${runTag}`);

      await getDB()
        .collection(COLLECTIONS.betterAuthUsersModel)
        .updateOne(
          { _id: new ObjectId(alice.id) },
          {
            $set: {
              phone: "+8801700000000",
              password: SECRET_HASH_MARKER,
              token: SECRET_TOKEN_MARKER,
              accessToken: "access-secret-marker-xyz",
              refreshToken: "refresh-secret-marker-xyz",
              twoFactorSecret: "2fa-secret-marker-xyz",
            },
          },
        );

      const account = await getDB()
        .collection(COLLECTIONS.betterAuthAccounts)
        .findOne({ $or: [{ userId: new ObjectId(alice.id) }, { userId: alice.id }] } as Document);
      accountPasswordHashBefore = String((account as Document | null)?.password ?? "");
      assert.ok(accountPasswordHashBefore.length > 0, "Better Auth account hash exists");
    });

    function assertNoUserSecrets(body: Record<string, unknown>): void {
      const raw = JSON.stringify(body);
      for (const forbidden of [
        SECRET_HASH_MARKER,
        SECRET_TOKEN_MARKER,
        "access-secret-marker-xyz",
        "refresh-secret-marker-xyz",
        "2fa-secret-marker-xyz",
        accountPasswordHashBefore,
      ]) {
        assert.ok(!raw.includes(forbidden), `Response leaked a secret/hash marker: ${forbidden}`);
      }
    }

    it("lists users with server-side pagination and allowlisted safe fields", async () => {
      const res = await httpRequest("GET", "/admin/users?page=1&limit=3", { token: adminA.token });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.success, true);
      assert.ok(Array.isArray(res.body.data));

      const users = arrayDataOf(res);
      assert.equal(users.length, 3);
      const pagination = paginationOf(res);
      assert.equal(pagination.page, 1);
      assert.equal(pagination.limit, 3);
      const totalInDb = await getDB().collection(COLLECTIONS.betterAuthUsersModel).countDocuments({});
      assert.equal(pagination.total, totalInDb);
      assert.equal(pagination.totalPages, Math.ceil(totalInDb / 3));

      for (const user of users) {
        assert.ok(typeof user.id === "string" && user.id.length > 0);
        assert.equal(typeof user.email, "string");
        assert.equal(typeof user.role, "string");
        assert.equal(typeof user.isBlocked, "boolean");
        assert.equal("password" in user, false);
        assert.equal("token" in user, false);
        assert.equal("account" in user, false);
      }
      assertNoUserSecrets(res.body);
    });

    it("searches users by name and email case-insensitively without regex injection", async () => {
      const byName = await httpRequest(
        "GET",
        `/admin/users?search=${encodeURIComponent("zara alpha")}`,
        { token: adminA.token },
      );
      assert.equal(byName.status, 200);
      const byNameUsers = arrayDataOf(byName);
      assert.ok(byNameUsers.some((u) => str(u.id) === alice.id));
      assert.ok(!byNameUsers.some((u) => str(u.id) === beta.id));
      assertNoUserSecrets(byName.body);

      const byEmail = await httpRequest(
        "GET",
        `/admin/users?search=${encodeURIComponent(`${runTag}-alice-zara@`)}`,
        { token: adminA.token },
      );
      assert.equal(byEmail.status, 200);
      assert.ok(arrayDataOf(byEmail).some((u) => str(u.id) === alice.id));

      // Special regex characters must be escaped (literal search, not regex matching everything).
      const literalDots = await httpRequest("GET", "/admin/users?search=.*", { token: adminA.token });
      assert.equal(literalDots.status, 200);
      assert.equal(arrayDataOf(literalDots).length, 0);
    });

    it("filters users by role, isBlocked, status, and emailVerified and validates invalid filters", async () => {
      const adminList = await httpRequest("GET", "/admin/users?role=admin&limit=100", {
        token: adminA.token,
      });
      assert.equal(adminList.status, 200);
      for (const u of arrayDataOf(adminList)) {
        assert.equal(u.role, "admin");
      }

      const opList = await httpRequest("GET", "/admin/users?role=operator&limit=100", {
        token: adminA.token,
      });
      assert.equal(opList.status, 200);
      assert.ok(arrayDataOf(opList).some((u) => str(u.id) === charlieOp.id));
      for (const u of arrayDataOf(opList)) {
        assert.equal(u.role, "operator");
      }

      const unverified = await httpRequest("GET", "/admin/users?emailVerified=false&limit=100", {
        token: adminA.token,
      });
      assert.equal(unverified.status, 200);
      for (const u of arrayDataOf(unverified)) {
        assert.equal(u.emailVerified, false);
      }

      for (const badQuery of [
        "role=superadmin",
        "isBlocked=maybe",
        "status=banned",
        "page=0",
        "page=-1",
        "limit=0",
        "limit=500",
        "page=abc",
      ]) {
        const res = await httpRequest("GET", `/admin/users?${badQuery}`, { token: adminA.token });
        assert.equal(res.status, 400, `Expected 400 for ${badQuery}, got ${res.status}`);
      }

      // Pagination pages must be disjoint and sorted by createdAt desc.
      const page1 = await httpRequest("GET", "/admin/users?role=patient&page=1&limit=2", {
        token: adminA.token,
      });
      const page2 = await httpRequest("GET", "/admin/users?role=patient&page=2&limit=2", {
        token: adminA.token,
      });
      assert.equal(page1.status, 200);
      assert.equal(page2.status, 200);
      const ids1 = new Set(arrayDataOf(page1).map((u) => str(u.id)));
      const ids2 = new Set(arrayDataOf(page2).map((u) => str(u.id)));
      for (const id of ids2) assert.ok(!ids1.has(id), `Duplicate user across pages: ${id}`);
      const totalPatients = await getDB()
        .collection(COLLECTIONS.betterAuthUsersModel)
        .countDocuments({ role: "patient" });
      assert.equal(paginationOf(page1).total, totalPatients);
    });

    it("returns safe user details by id, filters isBlocked, and 404s unknown users", async () => {
      const detail = await httpRequest("GET", `/admin/users/${alice.id}`, { token: adminA.token });
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      const user = dataOf(detail);
      assert.equal(user.id, alice.id);
      assert.equal(user.email, alice.email);
      assert.equal(user.name, `Zara Alpha ${runTag}`);
      assert.equal(user.role, "patient");
      assertNoUserSecrets(detail.body);

      const blockedFilterBefore = await httpRequest(
        "GET",
        "/admin/users?isBlocked=true&limit=100",
        { token: adminA.token },
      );
      assert.equal(blockedFilterBefore.status, 200);
      for (const u of arrayDataOf(blockedFilterBefore)) assert.equal(u.isBlocked, true);

      const missing = await httpRequest("GET", `/admin/users/${new ObjectId().toString()}`, {
        token: adminA.token,
      });
      assert.equal(missing.status, 404);

      const controlChar = await httpRequest("GET", "/admin/users/%00bad", { token: adminA.token });
      assert.equal(controlChar.status, 400);
    });
  });

  describe("User blocking/reactivation, role changes, and last-admin protection", () => {
    it("blocks and reactivates a user immediately, ignoring spoofed fields and preserving account data", async () => {
      const target = await createAuthUser("block-target", "patient", `Block Target ${runTag}`);
      const db = getDB();
      const accountBefore = await db
        .collection(COLLECTIONS.betterAuthAccounts)
        .findOne({ $or: [{ userId: new ObjectId(target.id) }, { userId: target.id }] } as Document);

      // Spoofed role in status body must be ignored.
      const blocked = await httpRequest("PATCH", `/admin/users/${target.id}/status`, {
        token: adminA.token,
        body: { isBlocked: true, role: "admin", isAdmin: true },
      });
      assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
      assert.equal(dataOf(blocked).isBlocked, true);
      assert.equal(dataOf(blocked).role, "patient");

      const userDoc = await db.collection(COLLECTIONS.betterAuthUsersModel).findOne({ _id: new ObjectId(target.id) });
      assert.equal(userDoc?.isBlocked, true);
      assert.equal(userDoc?.role, "patient");

      // Existing JWT immediately loses access to protected APIs.
      assert.equal((await httpRequest("GET", "/auth/me", { token: target.token })).status, 403);
      assert.equal(
        (await httpRequest("GET", "/users/me/saved-doctors", { token: target.token })).status,
        403,
      );
      assert.equal((await httpRequest("GET", "/admin/users", { token: target.token })).status, 403);

      // Sessions revoked; Better Auth account/password hash preserved.
      const activeSessions = await db
        .collection(COLLECTIONS.betterAuthSessions)
        .countDocuments({ $or: [{ userId: new ObjectId(target.id) }, { userId: target.id }] } as Document);
      assert.equal(activeSessions, 0);

      const accountAfter = await db
        .collection(COLLECTIONS.betterAuthAccounts)
        .findOne({ $or: [{ userId: new ObjectId(target.id) }, { userId: target.id }] } as Document);
      assert.ok(accountAfter);
      assert.equal(accountAfter?.password, accountBefore?.password);

      // Blocked users cannot appear as `active` filter.
      const blockedList = await httpRequest("GET", `/admin/users?status=blocked&search=${runTag}`, {
        token: adminA.token,
      });
      assert.equal(blockedList.status, 200);
      assert.ok(arrayDataOf(blockedList).some((u) => str(u.id) === target.id));

      // Reactivate via status: "active".
      const reactivated = await httpRequest("PATCH", `/admin/users/${target.id}/status`, {
        token: adminA.token,
        body: { status: "active" },
      });
      assert.equal(reactivated.status, 200);
      assert.equal(dataOf(reactivated).isBlocked, false);
      assert.equal((await httpRequest("GET", "/auth/me", { token: target.token })).status, 200);

      // Invalid status payloads rejected.
      for (const badBody of [
        {},
        { isBlocked: "true" },
        { status: "suspended" },
        { isBlocked: true, status: "active" },
        { action: "destroy" },
      ]) {
        const res = await httpRequest("PATCH", `/admin/users/${target.id}/status`, {
          token: adminA.token,
          body: badBody,
        });
        assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
      }
    });

    it("changes roles strictly among patient/operator/admin and enforces them live on existing JWTs", async () => {
      const target = await createAuthUser("role-target", "patient", `Role Target ${runTag}`);
      assert.equal((await httpRequest("GET", "/analytics/operator", { token: target.token })).status, 403);

      // Promote patient -> operator (spoofed isBlocked ignored).
      const toOperator = await httpRequest("PATCH", `/admin/users/${target.id}/role`, {
        token: adminA.token,
        body: { role: "operator", isBlocked: true },
      });
      assert.equal(toOperator.status, 200, JSON.stringify(toOperator.body));
      assert.equal(dataOf(toOperator).role, "operator");
      assert.equal(dataOf(toOperator).isBlocked, false);
      assert.equal(dataOf(toOperator).status, "active");

      const meAfterPromote = await httpRequest("GET", "/auth/me", { token: target.token });
      assert.equal(meAfterPromote.status, 200);
      const meUser = dataOf(meAfterPromote).user as Record<string, unknown>;
      assert.equal(str(meUser.role), "operator");

      // Now operator-only route passes RBAC (404 for missing doctor profile instead of 403).
      assert.equal((await httpRequest("GET", "/analytics/operator", { token: target.token })).status, 404);

      // Promote operator -> admin and verify immediate admin access.
      const toAdmin = await httpRequest("PATCH", `/admin/users/${target.id}/role`, {
        token: adminA.token,
        body: { role: "admin" },
      });
      assert.equal(toAdmin.status, 200);
      assert.equal((await httpRequest("GET", "/admin/users?limit=1", { token: target.token })).status, 200);

      // Demote admin -> patient and verify immediate loss of admin access on existing JWT.
      const toPatient = await httpRequest("PATCH", `/admin/users/${target.id}/role`, {
        token: adminA.token,
        body: { role: "patient", isBlocked: false },
      });
      assert.equal(toPatient.status, 200);
      assert.equal((await httpRequest("GET", "/admin/users?limit=1", { token: target.token })).status, 403);
      assert.equal((await httpRequest("GET", "/analytics/admin", { token: target.token })).status, 403);
      assert.equal((await httpRequest("GET", "/auth/me", { token: target.token })).status, 200);

      // Privilege restrictions: unsupported roles rejected and DB unchanged.
      for (const badRole of ["superadmin", "user", "SUPERADMIN", "", " admin ", 123, null, true]) {
        const res = await httpRequest("PATCH", `/admin/users/${target.id}/role`, {
          token: adminA.token,
          body: { role: badRole },
        });
        // Note: " admin " trims to "admin" which is a supported role -> allow 200 only for trimmed "admin".
        if (badRole === " admin ") {
          assert.equal(res.status, 200);
        } else {
          assert.equal(res.status, 400, `Expected 400 for role=${JSON.stringify(badRole)}`);
        }
      }
      await httpRequest("PATCH", `/admin/users/${target.id}/role`, {
        token: adminA.token,
        body: { role: "patient" },
      });
      assert.equal(
        (await httpRequest("PATCH", `/admin/users/${target.id}/role`, { token: adminA.token, body: {} })).status,
        400,
      );

      // Non-admin cannot escalate their own role via admin endpoint.
      assert.equal(
        (await httpRequest("PATCH", `/admin/users/${target.id}/role`, {
          token: target.token,
          body: { role: "admin" },
        })).status,
        403,
      );
      const unchanged = await getDB()
        .collection(COLLECTIONS.betterAuthUsersModel)
        .findOne({ _id: new ObjectId(target.id) });
      assert.equal(unchanged?.role, "patient");
    });

    it("prevents self-blocking and protects the last active admin from block/demotion (including concurrent bursts)", async () => {
      // Confirm adminA is currently the sole active administrator.
      const db = getDB();
      const activeCount = await db
        .collection(COLLECTIONS.betterAuthUsersModel)
        .countDocuments({ role: "admin", isBlocked: { $ne: true } });
      assert.equal(activeCount, 1, "adminA must be sole active admin for last-admin checks");

      // Self-block rejected over HTTP.
      const selfBlock = await httpRequest("PATCH", `/admin/users/${adminA.id}/status`, {
        token: adminA.token,
        body: { isBlocked: true },
      });
      assert.equal(selfBlock.status, 400);
      assert.equal((await httpRequest("GET", "/admin/users?limit=1", { token: adminA.token })).status, 200);

      // Last-admin demotion rejected over HTTP (both sequential and concurrent).
      const demotions = await Promise.all(
        ["patient", "operator", "patient", "operator", "patient"].map((role) =>
          httpRequest("PATCH", `/admin/users/${adminA.id}/role`, {
            token: adminA.token,
            body: { role },
          }),
        ),
      );
      for (const res of demotions) assert.equal(res.status, 400);

      // Non-self last-admin block via service with a different actor id (real transaction + count).
      await assert.rejects(
        adminService.updateUserStatus(
          { id: new ObjectId().toString(), role: "admin" },
          adminA.id,
          { isBlocked: true },
        ),
        (err: unknown) => err instanceof AppError && err.statusCode === 400,
      );

      const stillAdmin = await db
        .collection(COLLECTIONS.betterAuthUsersModel)
        .findOne({ _id: new ObjectId(adminA.id) });
      assert.equal(stillAdmin?.role, "admin");
      assert.equal(stillAdmin?.isBlocked, false);
      assert.equal((await httpRequest("GET", "/auth/me", { token: adminA.token })).status, 200);
    });

    it("serializes concurrent cross-blocks of two admins so at least one active admin always survives", async () => {
      const db = getDB();
      const tempAdmin = await createAuthUser("cross-block-admin", "admin", `Cross Block Admin ${runTag}`);

      try {
        const beforeActive = await db
          .collection(COLLECTIONS.betterAuthUsersModel)
          .countDocuments({ role: "admin", isBlocked: { $ne: true } });
        assert.equal(beforeActive, 2);

        // Both try to block the other concurrently — neither request is a self-block.
        const [resAonB, resBonA] = await Promise.all([
          httpRequest("PATCH", `/admin/users/${tempAdmin.id}/status`, {
            token: adminA.token,
            body: { isBlocked: true },
          }),
          httpRequest("PATCH", `/admin/users/${adminA.id}/status`, {
            token: tempAdmin.token,
            body: { isBlocked: true },
          }),
        ]);

        const statuses = [resAonB.status, resBonA.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 400], `Unexpected outcomes: ${JSON.stringify([resAonB.body, resBonA.body])}`);

        const afterActive = await db
          .collection(COLLECTIONS.betterAuthUsersModel)
          .countDocuments({ role: "admin", isBlocked: { $ne: true } });
        assert.equal(afterActive, 1, "Exactly one active admin must survive cross-block race");

        const adminADoc = await db.collection(COLLECTIONS.betterAuthUsersModel).findOne({ _id: new ObjectId(adminA.id) });
        const adminBDocs = await db.collection(COLLECTIONS.betterAuthUsersModel).findOne({ _id: new ObjectId(tempAdmin.id) });
        assert.notEqual(adminADoc?.isBlocked === true, adminBDocs?.isBlocked === true);
      } finally {
        // Restore adminA active and remove the temporary second admin cleanly.
        await db.collection(COLLECTIONS.betterAuthUsersModel).updateOne(
          { _id: new ObjectId(adminA.id) },
          { $set: { isBlocked: false, role: "admin" } },
        );
        await db.collection(COLLECTIONS.betterAuthUsersModel).deleteOne({ _id: new ObjectId(tempAdmin.id) });
        await db.collection(COLLECTIONS.betterAuthSessions).deleteMany({
          $or: [{ userId: new ObjectId(tempAdmin.id) }, { userId: tempAdmin.id }],
        } as Document);
        await db.collection(COLLECTIONS.betterAuthAccounts).deleteMany({
          $or: [{ userId: new ObjectId(tempAdmin.id) }, { userId: tempAdmin.id }],
        } as Document);
      }

      assert.equal((await httpRequest("GET", "/admin/users?limit=1", { token: adminA.token })).status, 200);
    });
  });

  describe("Doctor verification management via admin module", () => {
    it("reviews credentials, rejects, approves, suspends, and reactivates using existing doctor logic", async () => {
      const doctor = await createDoctorProfileForOperator(
        "verify-flow-doc",
        sharedDept.slug,
        "Pulmonology",
        `Dr Verify Flow ${runTag}`,
      );

      // Initially pending: admin can see it, public discovery and public slots cannot.
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}`)).status, 404);
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}/slots`)).status, 404);

      const pendingList = await httpRequest("GET", "/admin/doctors?status=pending&limit=100", {
        token: adminA.token,
      });
      assert.equal(pendingList.status, 200, JSON.stringify(pendingList.body));
      assert.ok(arrayDataOf(pendingList).some((d) => str(d.id) === doctor.profileId));

      const pendingShortcut = await httpRequest("GET", "/admin/doctors/pending?limit=100", {
        token: adminA.token,
      });
      assert.equal(pendingShortcut.status, 200);
      assert.ok(arrayDataOf(pendingShortcut).some((d) => str(d.id) === doctor.profileId));

      const credentialsView = await httpRequest("GET", `/admin/doctors/${doctor.profileId}`, {
        token: adminA.token,
      });
      assert.equal(credentialsView.status, 200);
      assert.equal(str(dataOf(credentialsView).registrationNumber), `REG-${runTag}-verify-flow-doc`);
      assert.deepEqual(dataOf(credentialsView).qualifications, ["MBBS", "FCPS"]);

      // Non-admin cannot approve.
      assert.equal(
        (await httpRequest("PATCH", `/admin/doctors/${doctor.profileId}/approve`, {
          token: doctor.token,
          body: {},
        })).status,
        403,
      );

      // Reject.
      const rejected = await httpRequest("PATCH", `/admin/doctors/${doctor.profileId}/reject`, {
        token: adminA.token,
        body: { reason: "Registration number could not be verified" },
      });
      assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
      assert.equal(str(dataOf(rejected).status), "rejected");
      assert.equal(str(dataOf(rejected).verificationStatus), "rejected");
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}`)).status, 404);

      // Public discovery search excludes rejected doctor.
      const publicRejected = await httpRequest(
        "GET",
        `/doctors?search=${encodeURIComponent(`Dr Verify Flow ${runTag}`)}`,
      );
      assert.equal(publicRejected.status, 200);
      assert.ok(!arrayDataOf(publicRejected).some((d) => str(d.id) === doctor.profileId));

      // Approve via admin route.
      const approved = await httpRequest("PATCH", `/admin/doctors/${doctor.profileId}/approve`, {
        token: adminA.token,
        body: {},
      });
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      assert.equal(str(dataOf(approved).verificationStatus), "approved");
      assert.equal(str(dataOf(approved).status), "approved");
      assert.equal(dataOf(approved).isActive, true);

      // Now public discovery, detail, and slots become available.
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}`)).status, 200);
      const publicApproved = await httpRequest(
        "GET",
        `/doctors?search=${encodeURIComponent(`Dr Verify Flow ${runTag}`)}`,
      );
      assert.equal(publicApproved.status, 200);
      assert.ok(arrayDataOf(publicApproved).some((d) => str(d.id) === doctor.profileId));
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}/slots`)).status, 200);

      // Suspend -> disappears from public discovery and booking eligibility.
      const suspended = await httpRequest("POST", `/admin/doctors/${doctor.profileId}/suspend`, {
        token: adminA.token,
        body: {},
      });
      assert.equal(suspended.status, 200, JSON.stringify(suspended.body));
      assert.equal(dataOf(suspended).isActive, false);
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}`)).status, 404);
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}/slots`)).status, 404);

      // Reactivate -> returns to approved & active.
      const reactivated = await httpRequest("PATCH", `/admin/doctors/${doctor.profileId}/reactivate`, {
        token: adminA.token,
        body: {},
      });
      assert.equal(reactivated.status, 200, JSON.stringify(reactivated.body));
      assert.equal(str(dataOf(reactivated).verificationStatus), "approved");
      assert.equal(str(dataOf(reactivated).status), "approved");
      assert.equal(dataOf(reactivated).isActive, true);
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}`)).status, 200);
      assert.equal((await httpRequest("GET", `/doctors/${doctor.profileId}/slots`)).status, 200);
    });
  });

  describe("Department administration via admin module", () => {
    it("creates, updates, deactivates, reactivates, and retrieves departments for admins", async () => {
      const name = `Cardiology Admin ${runTag}`;
      const created = await httpRequest("POST", "/admin/departments", {
        token: adminA.token,
        body: { name, description: "Heart and vascular care" },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const dept = dataOf(created);
      const deptId = str(dept.id);
      createdDeptIds.push(deptId);
      assert.equal(dept.isActive, true);

      // Duplicate conflict and invalid validation errors.
      assert.equal(
        (await httpRequest("POST", "/admin/departments", { token: adminA.token, body: { name } })).status,
        409,
      );
      assert.equal(
        (await httpRequest("POST", "/admin/departments", { token: adminA.token, body: { name: "X" } })).status,
        400,
      );

      // Update.
      const updated = await httpRequest("PATCH", `/admin/departments/${deptId}`, {
        token: adminA.token,
        body: { description: "Advanced cardiology and cardiac surgery" },
      });
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      assert.equal(dataOf(updated).description, "Advanced cardiology and cardiac surgery");

      // Deactivate: admin still sees it, public routes hide it.
      const deactivated = await httpRequest("PATCH", `/admin/departments/${deptId}/deactivate`, {
        token: adminA.token,
      });
      assert.equal(deactivated.status, 200, JSON.stringify(deactivated.body));
      assert.equal(dataOf(deactivated).isActive, false);
      assert.equal((await httpRequest("GET", `/departments/${deptId}`)).status, 404);

      const adminDetailInactive = await httpRequest("GET", `/admin/departments/${deptId}`, {
        token: adminA.token,
      });
      assert.equal(adminDetailInactive.status, 200);
      assert.equal(dataOf(adminDetailInactive).isActive, false);

      const adminListInactive = await httpRequest("GET", "/admin/departments?isActive=false&limit=100", {
        token: adminA.token,
      });
      assert.equal(adminListInactive.status, 200);
      assert.ok(arrayDataOf(adminListInactive).some((d) => str(d.id) === deptId));

      // Activate again: public visibility returns.
      const activated = await httpRequest("PATCH", `/admin/departments/${deptId}/activate`, {
        token: adminA.token,
      });
      assert.equal(activated.status, 200);
      assert.equal(dataOf(activated).isActive, true);
      assert.equal((await httpRequest("GET", `/departments/${deptId}`)).status, 200);

      // Existing /departments admin routes also still work.
      assert.equal((await httpRequest("GET", "/departments/admin/all", { token: adminA.token })).status, 200);
    });
  });

  describe("Appointment administration and payment transaction administration", () => {
    let docA: DoctorFixture;
    let docB: DoctorFixture;
    let pat1: AuthActor;
    let pat2: AuthActor;
    let appt1 = "";
    let appt2 = "";
    let pay1Id = "";
    let pay4Id = "";

    before(async () => {
      docA = await createDoctorProfileForOperator("appt-doc-a", sharedDept.slug, "Cardiologist", `Dr Appt A ${runTag}`);
      docB = await createDoctorProfileForOperator("appt-doc-b", sharedDept.slug, "Neurologist", `Dr Appt B ${runTag}`);
      pat1 = await createAuthUser("appt-pat1", "patient", `Appointment Patient One ${runTag}`);
      pat2 = await createAuthUser("appt-pat2", "patient", `Appointment Patient Two ${runTag}`);

      appt1 = await seedAppointment({
        patientId: pat1.id,
        doctorId: docA.profileId,
        status: "confirmed",
        paymentStatus: "paid",
        appointmentDate: "2026-11-10",
        createdAt: new Date("2026-11-01T10:00:00.000Z"),
        consultationFee: 1500,
      });
      appt2 = await seedAppointment({
        patientId: pat1.id,
        doctorId: docA.profileId,
        status: "completed",
        paymentStatus: "paid",
        appointmentDate: "2026-11-15",
        createdAt: new Date("2026-11-05T10:00:00.000Z"),
        consultationFee: 2000,
      });
      await seedAppointment({
        patientId: pat2.id,
        doctorId: docA.profileId,
        status: "cancelled",
        paymentStatus: "refunded",
        appointmentDate: "2026-12-05",
        createdAt: new Date("2026-11-20T10:00:00.000Z"),
        consultationFee: 1000,
      });
      const appt4 = await seedAppointment({
        patientId: pat2.id,
        doctorId: docB.profileId,
        status: "pending",
        paymentStatus: "failed",
        appointmentDate: "2026-12-20",
        createdAt: new Date("2026-12-01T10:00:00.000Z"),
        consultationFee: 800,
      });
      await seedAppointment({
        patientId: pat1.id,
        doctorId: docB.profileId,
        status: "pending",
        paymentStatus: "pending",
        appointmentDate: "2027-01-05",
        createdAt: new Date("2026-12-10T10:00:00.000Z"),
        consultationFee: 900,
      });

      pay1Id = await seedPayment({
        appointmentId: appt1,
        patientId: pat1.id,
        doctorId: docA.profileId,
        amount: 1500,
        status: "paid",
        transactionId: `TXN-${runTag}-APPT1`,
        paidAt: new Date("2026-11-01T10:05:00.000Z"),
        createdAt: new Date("2026-11-01T10:01:00.000Z"),
        extra: {
          storePassword: GATEWAY_SECRET_MARKER,
          secretKey: "LIVE_SECRET_KEY_MARKER",
          gatewayResponse: { cardNumber: "4111111111111111", secret: GATEWAY_IPN_MARKER },
        },
      });
      await seedPayment({
        appointmentId: appt2,
        patientId: pat1.id,
        doctorId: docA.profileId,
        amount: 2000,
        status: "paid",
        transactionId: `TXN-${runTag}-APPT2`,
        paidAt: new Date("2026-11-05T10:05:00.000Z"),
        createdAt: new Date("2026-11-05T10:01:00.000Z"),
        extra: { storePass: GATEWAY_SECRET_MARKER },
      });
      pay4Id = await seedPayment({
        appointmentId: appt4,
        patientId: pat2.id,
        doctorId: docB.profileId,
        amount: 800,
        status: "failed",
        transactionId: `TXN-${runTag}-APPT4`,
        createdAt: new Date("2026-12-01T10:01:00.000Z"),
      });

    });

    it("enforces admin-only access and filters appointments by status, doctorId, patientId, and dates", async () => {
      assert.equal((await httpRequest("GET", "/admin/appointments")).status, 401);
      assert.equal((await httpRequest("GET", "/admin/appointments", { token: pat1.token })).status, 403);
      assert.equal((await httpRequest("GET", "/appointments", { token: docA.token })).status, 403);

      // By doctorId (both /admin/appointments and /appointments).
      const byDocA = await httpRequest("GET", `/admin/appointments?doctorId=${docA.profileId}&limit=50`, {
        token: adminA.token,
      });
      assert.equal(byDocA.status, 200, JSON.stringify(byDocA.body));
      const docARows = arrayDataOf(byDocA);
      assert.equal(docARows.length, 3);
      assert.equal(paginationOf(byDocA).total, 3);
      for (const row of docARows) assert.equal(str(row.doctorId), docA.profileId);

      const viaAlias = await httpRequest("GET", `/appointments?doctorId=${docA.profileId}`, {
        token: adminA.token,
      });
      assert.equal(viaAlias.status, 200);
      assert.equal(paginationOf(viaAlias).total, 3);

      // By patientId.
      const byPat2 = await httpRequest("GET", `/admin/appointments?patientId=${pat2.id}`, {
        token: adminA.token,
      });
      assert.equal(byPat2.status, 200);
      assert.equal(paginationOf(byPat2).total, 2);
      for (const row of arrayDataOf(byPat2)) assert.equal(str(row.patientId), pat2.id);

      // By status.
      const cancelled = await httpRequest(
        "GET",
        `/admin/appointments?status=cancelled&doctorId=${docA.profileId}`,
        { token: adminA.token },
      );
      assert.equal(cancelled.status, 200);
      assert.equal(paginationOf(cancelled).total, 1);
      assert.equal(str(arrayDataOf(cancelled)[0].id), arrayDataOf(byDocA).find((r) => str(r.status) === "cancelled")?.id);

      // By single date and date range (combines with doctor filter).
      const singleDay = await httpRequest(
        "GET",
        `/admin/appointments?doctorId=${docA.profileId}&date=2026-11-10`,
        { token: adminA.token },
      );
      assert.equal(singleDay.status, 200, JSON.stringify(singleDay.body));
      assert.equal(paginationOf(singleDay).total, 1, JSON.stringify(singleDay.body));
      assert.equal(str(arrayDataOf(singleDay)[0].id), appt1);

      const range = await httpRequest(
        "GET",
        `/admin/appointments?doctorId=${docA.profileId}&from=2026-11-10&to=2026-11-15`,
        { token: adminA.token },
      );
      assert.equal(range.status, 200);
      assert.equal(paginationOf(range).total, 2);

      // Combined filters and pagination on doctorB (2 docs).
      const paged = await httpRequest("GET", `/admin/appointments?doctorId=${docB.profileId}&limit=1&page=2`, {
        token: adminA.token,
      });
      assert.equal(paged.status, 200);
      assert.equal(arrayDataOf(paged).length, 1);
      assert.equal(paginationOf(paged).total, 2);
      assert.equal(paginationOf(paged).totalPages, 2);

      // Validation errors.
      for (const q of [
        "status=bogus-status",
        "date=not-a-date",
        "from=2026-12-20&to=2026-12-01",
        "from=not-a-date",
        "limit=0",
        "limit=999",
        "page=0",
      ]) {
        const bad = await httpRequest("GET", `/admin/appointments?${q}`, { token: adminA.token });
        assert.equal(bad.status, 400, `Expected 400 for ${q}, got ${bad.status}`);
      }
    });

    it("includes safe payment status and patient info without leaking secrets or exposing transitions", async () => {
      const res = await httpRequest("GET", `/admin/appointments?doctorId=${docA.profileId}`, {
        token: adminA.token,
      });
      assert.equal(res.status, 200);
      const raw = JSON.stringify(res.body);
      for (const forbidden of [GATEWAY_SECRET_MARKER, GATEWAY_IPN_MARKER, "LIVE_SECRET_KEY_MARKER", "4111111111111111"]) {
        assert.ok(!raw.includes(forbidden), `Appointment response leaked gateway secret: ${forbidden}`);
      }

      const row = arrayDataOf(res).find((r) => str(r.id) === appt1);
      assert.ok(row, "Expected appointment appt1 in results");
      assert.equal(str(row?.paymentStatus), "paid");
      const payment = (row?.payment ?? {}) as Record<string, unknown>;
      assert.equal(str(payment.status), "paid");
      assert.equal(num(payment.amount), 1500);

      const patient = (row?.patient ?? {}) as Record<string, unknown>;
      assert.equal(str(patient.id), pat1.id);
      assert.equal(str(patient.name), `Appointment Patient One ${runTag}`);
      assert.equal("password" in patient, false);

      // Detail endpoints.
      const detail = await httpRequest("GET", `/admin/appointments/${appt1}`, { token: adminA.token });
      assert.equal(detail.status, 200);
      assert.equal(str(dataOf(detail).id), appt1);

      assert.equal(
        (await httpRequest("GET", `/admin/appointments/${new ObjectId().toString()}`, { token: adminA.token })).status,
        404,
      );
      assert.equal((await httpRequest("GET", `/admin/appointments/${appt1}`, { token: pat1.token })).status, 403);
      assert.equal(
        (await httpRequest("GET", `/appointments/${appt1}`, { token: adminA.token })).status,
        200,
      );

      // No appointment status mutation routes are introduced.
      assert.notEqual(
        (await httpRequest("PATCH", `/admin/appointments/${appt1}/status`, {
          token: adminA.token,
          body: { status: "cancelled" },
        })).status,
        200,
      );
      const unchanged = await getDB().collection(COLLECTIONS.appointments).findOne({ _id: new ObjectId(appt1) });
      assert.equal(unchanged?.status, "confirmed");
    });

    it("serves admin-only payment transaction records with filters, pagination, and secret redaction", async () => {
      assert.equal((await httpRequest("GET", "/admin/payments")).status, 401);
      assert.equal((await httpRequest("GET", "/admin/payments", { token: pat1.token })).status, 403);
      assert.equal((await httpRequest("GET", "/payments", { token: docA.token })).status, 403);

      // List + filter by status=paid and pagination.
      const list = await httpRequest("GET", `/admin/payments?status=paid&limit=2&page=1&search=${runTag}`, {
        token: adminA.token,
      });
      assert.equal(list.status, 200, JSON.stringify(list.body));
      const rows = arrayDataOf(list);
      assert.equal(rows.length, 2);
      for (const row of rows) {
        assert.equal(str(row.status), "paid");
        assert.equal(typeof row.transactionId, "string");
        assert.equal(typeof row.appointmentId, "string");
        assert.equal(typeof row.amount, "number");
        assert.equal(str(row.currency), "BDT");
      }
      assert.equal(paginationOf(list).limit, 2);
      const rawList = JSON.stringify(list.body);
      assert.ok(!rawList.includes(GATEWAY_SECRET_MARKER));
      assert.ok(!rawList.includes("LIVE_SECRET_KEY_MARKER"));

      // Filter by exact transactionId, appointmentId, patientId, doctorId.
      const byTxn = await httpRequest("GET", `/admin/payments?transactionId=TXN-${runTag}-APPT1`, {
        token: adminA.token,
      });
      assert.equal(byTxn.status, 200);
      assert.equal(paginationOf(byTxn).total, 1);
      assert.equal(str(arrayDataOf(byTxn)[0].id), pay1Id);

      const byAppt = await httpRequest("GET", `/admin/payments?appointmentId=${appt2}`, {
        token: adminA.token,
      });
      assert.equal(byAppt.status, 200);
      assert.equal(paginationOf(byAppt).total, 1);

      const byPatient = await httpRequest("GET", `/admin/payments?patientId=${pat2.id}`, {
        token: adminA.token,
      });
      assert.equal(byPatient.status, 200);
      assert.equal(paginationOf(byPatient).total, 1);
      assert.equal(str(arrayDataOf(byPatient)[0].id), pay4Id);

      // Date filter on createdAt.
      const byDate = await httpRequest(
        "GET",
        `/admin/payments?from=2026-11-01&to=2026-11-06&search=${runTag}`,
        { token: adminA.token },
      );
      assert.equal(byDate.status, 200);
      assert.equal(paginationOf(byDate).total, 2);

      // Detail view.
      const detail = await httpRequest("GET", `/admin/payments/${pay1Id}`, { token: adminA.token });
      assert.equal(detail.status, 200);
      assert.equal(str(dataOf(detail).transactionId), `TXN-${runTag}-APPT1`);
      assert.ok(!JSON.stringify(detail.body).includes(GATEWAY_SECRET_MARKER));

      assert.equal(
        (await httpRequest("GET", `/admin/payments/${new ObjectId().toString()}`, { token: adminA.token })).status,
        404,
      );
    });
  });

  describe("Operator analytics ownership, paid-only revenue, and aggregation accuracy", () => {
    type PaymentSpec = { amount: number; status: string; paidAt?: string; verified?: boolean };
    type RowSpec = { date: string; status: string; rating?: number; payment?: PaymentSpec };

    const operatorARows: RowSpec[] = [
      { date: "2026-10-05", status: "completed", rating: 5, payment: { amount: 1000, status: "paid", paidAt: "2026-10-06" } },
      { date: "2026-10-12", status: "confirmed", payment: { amount: 8000, status: "refunded", paidAt: "2026-10-13" } },
      { date: "2026-11-03", status: "completed", rating: 4, payment: { amount: 1500, status: "paid", paidAt: "2026-11-04" } },
      { date: "2026-11-10", status: "completed", rating: 5, payment: { amount: 2000, status: "paid", paidAt: "2026-11-19" } },
      { date: "2026-11-18", status: "cancelled", payment: { amount: 7000, status: "failed", paidAt: "2026-11-18" } },
      { date: "2026-12-01", status: "confirmed", payment: { amount: 5000, status: "pending" } },
      { date: "2026-12-02", status: "pending", payment: { amount: 6000, status: "initiated" } },
      { date: "2026-12-03", status: "pending", payment: { amount: 4000, status: "paid", verified: false } },
    ];

    let docA: DoctorFixture;
    let docB: DoctorFixture;
    let patient: AuthActor;
    let operatorNoProfile: AuthActor;

    before(async () => {
      docA = await createDoctorProfileForOperator("ana-doc-a", sharedDept.slug, "Cardiologist", `Dr Analytics A ${runTag}`);
      docB = await createDoctorProfileForOperator("ana-doc-b", sharedDept.slug, "Neurologist", `Dr Analytics B ${runTag}`);
      patient = await createAuthUser("ana-patient", "patient", `Analytics Patient ${runTag}`);
      operatorNoProfile = await createAuthUser("ana-op-empty", "operator", `No Profile Operator ${runTag}`);

      for (const [index, row] of operatorARows.entries()) {
        const createdAt = new Date(`${row.date}T08:00:00.000Z`);
        const appointmentId = await seedAppointment({
          patientId: patient.id,
          doctorId: docA.profileId,
          status: row.status,
          paymentStatus: row.payment?.status ?? "unpaid",
          appointmentDate: row.date,
          createdAt,
        });
        if (row.rating !== undefined) {
          await seedReview({
            appointmentId,
            patientId: patient.id,
            doctorId: docA.profileId,
            rating: row.rating,
          });
        }
        if (row.payment) {
          await seedPayment({
            appointmentId,
            patientId: patient.id,
            doctorId: docA.profileId,
            amount: row.payment.amount,
            status: row.payment.status,
            verified: row.payment.verified,
            paidAt: row.payment.paidAt ? new Date(`${row.payment.paidAt}T09:00:00.000Z`) : null,
            createdAt: new Date(createdAt.getTime() + index),
            transactionId: `TXN-ANA-A-${index}-${runTag}`,
          });
        }
      }

      // Seed doctor B's own separate stats (must never mix into doctor A's analytics).
      const apptB1 = await seedAppointment({
        patientId: patient.id,
        doctorId: docB.profileId,
        status: "completed",
        appointmentDate: "2026-11-20",
        createdAt: new Date("2026-11-20T08:00:00.000Z"),
      });
      await seedAppointment({
        patientId: patient.id,
        doctorId: docB.profileId,
        status: "confirmed",
        appointmentDate: "2026-11-21",
        createdAt: new Date("2026-11-21T08:00:00.000Z"),
      });
      await seedReview({ appointmentId: apptB1, patientId: patient.id, doctorId: docB.profileId, rating: 1 });
      await seedPayment({
        appointmentId: apptB1,
        patientId: patient.id,
        doctorId: docB.profileId,
        amount: 99999,
        status: "paid",
        paidAt: new Date("2026-11-22T09:00:00.000Z"),
        createdAt: new Date("2026-11-22T08:00:00.000Z"),
        transactionId: `TXN-ANA-B-0-${runTag}`,
      });
    });

    it("returns exact operator analytics from paid-only revenue and scoped records", async () => {
      const res = await httpRequest("GET", "/analytics/operator", { token: docA.token });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const body = dataOf(res);

      const expectedTotal = operatorARows.length;
      const expectedCompleted = operatorARows.filter((r) => r.status === "completed").length;
      const expectedRevenue = operatorARows.reduce(
        (sum, r) =>
          sum + (r.payment && r.payment.status === "paid" && r.payment.verified !== false ? r.payment.amount : 0),
        0,
      );
      const ratings = operatorARows.filter((r) => r.rating !== undefined).map((r) => r.rating as number);
      const expectedAvgRating = Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100;

      assert.equal(num(body.totalAppointments), expectedTotal);
      assert.equal(num(body.completedAppointments), expectedCompleted);
      assert.equal(num(body.revenueGenerated), expectedRevenue);
      assert.equal(num(body.averagePatientRating), expectedAvgRating);
      assert.equal(num(body.reviewCount), ratings.length);

      const monthVolume = monthCountMap(arrayOf(body.monthlyAppointmentVolume));
      const expectedMonths: Record<string, number> = {};
      for (const r of operatorARows) {
        const m = r.date.slice(0, 7);
        expectedMonths[m] = (expectedMonths[m] ?? 0) + 1;
      }
      assert.deepEqual(monthVolume, expectedMonths);

      const trends = arrayOf(body.revenueTrends);
      const trendByMonth: Record<string, number> = {};
      let trendSum = 0;
      for (const t of trends) {
        const m = str(t.month);
        const rev = num(t.revenue ?? t.amount);
        trendByMonth[m] = rev;
        trendSum += rev;
      }
      assert.equal(trendByMonth["2026-10"], 1000);
      assert.equal(trendByMonth["2026-11"], 3500);
      assert.equal(trendSum, expectedRevenue);
    });

    it("derives ownership solely from auth and never leaks another operator's stats via spoofed doctorId", async () => {
      // Doctor B spoofing doctor A's id must still get doctor B's own data.
      const resB = await httpRequest(
        "GET",
        `/analytics/operator?doctorId=${docA.profileId}&userId=${docA.userId}`,
        { token: docB.token },
      );
      assert.equal(resB.status, 200, JSON.stringify(resB.body));
      const dataB = dataOf(resB);
      assert.equal(str(dataB.doctorId), docB.profileId);
      assert.equal(num(dataB.totalAppointments), 2);
      assert.equal(num(dataB.revenueGenerated), 99999);
      assert.equal(num(dataB.averagePatientRating), 1);

      // Doctor A spoofing doctor B's id still gets doctor A's own data (no 99999 revenue).
      const resA = await httpRequest(
        "GET",
        `/analytics/operator?doctorId=${docB.profileId}`,
        { token: docA.token },
      );
      assert.equal(resA.status, 200);
      const dataA = dataOf(resA);
      assert.equal(str(dataA.doctorId), docA.profileId);
      assert.equal(num(dataA.revenueGenerated), 4500);
      assert.equal(num(dataA.totalAppointments), operatorARows.length);

      // Operator with no doctor profile gets 404; blocked operator gets 403 immediately.
      assert.equal((await httpRequest("GET", "/analytics/operator", { token: operatorNoProfile.token })).status, 404);
      const blockOp = await httpRequest("PATCH", `/admin/users/${operatorNoProfile.id}/status`, {
        token: adminA.token,
        body: { isBlocked: true },
      });
      assert.equal(blockOp.status, 200);
      assert.equal((await httpRequest("GET", "/analytics/operator", { token: operatorNoProfile.token })).status, 403);
      await httpRequest("PATCH", `/admin/users/${operatorNoProfile.id}/status`, {
        token: adminA.token,
        body: { isBlocked: false },
      });
    });
  });

  describe("Admin analytics authorization, paid-only revenue, and exact deltas", () => {
    it("computes accurate global metrics, excludes unpaid/failed/refunded payments, and never invents commission", async () => {
      const baselineRes = await httpRequest("GET", "/analytics/admin", { token: adminA.token });
      assert.equal(baselineRes.status, 200, JSON.stringify(baselineRes.body));
      const baseline = dataOf(baselineRes);

      // Cross-check baseline user total against direct DB count.
      const db = getDB();
      const usersCount = await db.collection(COLLECTIONS.betterAuthUsersModel).countDocuments({});
      assert.equal(num(baseline.totalRegisteredUsers), usersCount);
      assert.equal(num(baseline.totalUsers), usersCount);

      // Create controlled delta fixtures AFTER baseline snapshot.
      // Note: each doctor profile fixture also creates one operator user account.
      const u1 = await createAuthUser("admin-ana-p1", "patient", `Delta Patient One ${runTag}`);
      await createAuthUser("admin-ana-p2", "patient", `Delta Patient Two ${runTag}`);

      const n1 = await createDoctorProfileForOperator("delta-n1", sharedDept.slug, "Neurology", `Dr Delta N1 ${runTag}`);
      const n2 = await createDoctorProfileForOperator("delta-n2", sharedDept.slug, "Neurology", `Dr Delta N2 ${runTag}`);
      const g1 = await createDoctorProfileForOperator("delta-g1", sharedDept.slug, "Gastroenterology", `Dr Delta G1 ${runTag}`);
      const pendDoc = await createDoctorProfileForOperator("delta-pending", sharedDept.slug, "Endocrinology", `Dr Delta Pend ${runTag}`);
      const rejDoc = await createDoctorProfileForOperator("delta-rej", sharedDept.slug, "Dermatology", `Dr Delta Rej ${runTag}`);
      const doctorFixtures = [n1, n2, g1, pendDoc, rejDoc];

      assert.equal((await httpRequest("PATCH", `/admin/doctors/${n1.profileId}/verify`, { token: adminA.token, body: {} })).status, 200);
      assert.equal((await httpRequest("PATCH", `/admin/doctors/${n2.profileId}/approve`, { token: adminA.token, body: {} })).status, 200);
      assert.equal((await httpRequest("PATCH", `/doctors/${g1.profileId}/verify`, { token: adminA.token, body: {} })).status, 200);
      assert.equal((await httpRequest("PATCH", `/admin/doctors/${rejDoc.profileId}/reject`, { token: adminA.token, body: { reason: "Incomplete license" } })).status, 200);

      type DeltaRow = {
        doctorId: string;
        patientId: string;
        status: string;
        date: string;
        createdAt: string;
        payment?: { amount: number; status: string; paidAt?: string };
      };

      const rows: DeltaRow[] = [
        {
          doctorId: n1.profileId,
          patientId: u1.id,
          status: "pending",
          date: "2026-09-10",
          createdAt: "2026-09-01T08:00:00.000Z",
          payment: { amount: 1200, status: "paid", paidAt: "2026-09-02T09:00:00.000Z" },
        },
        {
          doctorId: n1.profileId,
          patientId: u1.id,
          status: "pending",
          date: "2026-09-11",
          createdAt: "2026-09-02T08:00:00.000Z",
          payment: { amount: 10000, status: "pending" },
        },
        {
          doctorId: n1.profileId,
          patientId: u1.id,
          status: "confirmed",
          date: "2026-09-12",
          createdAt: "2026-09-03T08:00:00.000Z",
        },
        {
          doctorId: n2.profileId,
          patientId: u1.id,
          status: "confirmed",
          date: "2026-09-13",
          createdAt: "2026-09-04T08:00:00.000Z",
          payment: { amount: 2300, status: "paid", paidAt: "2026-09-05T09:00:00.000Z" },
        },
        {
          doctorId: n2.profileId,
          patientId: u1.id,
          status: "confirmed",
          date: "2026-09-14",
          createdAt: "2026-09-05T08:00:00.000Z",
        },
        {
          doctorId: n1.profileId,
          patientId: u1.id,
          status: "completed",
          date: "2026-09-15",
          createdAt: "2026-09-06T08:00:00.000Z",
          payment: { amount: 30000, status: "failed" },
        },
        {
          doctorId: g1.profileId,
          patientId: u1.id,
          status: "cancelled",
          date: "2026-09-16",
          createdAt: "2026-09-07T08:00:00.000Z",
          payment: { amount: 40000, status: "refunded", paidAt: "2026-09-07T09:00:00.000Z" },
        },
        {
          doctorId: g1.profileId,
          patientId: u1.id,
          status: "expired",
          date: "2026-09-17",
          createdAt: "2026-09-08T08:00:00.000Z",
          payment: { amount: 20000, status: "initiated" },
        },
      ];

      // One verified-paid payment in August too to test monthly revenue grouping.
      const augAppt = await seedAppointment({
        patientId: u1.id,
        doctorId: n2.profileId,
        status: "completed",
        appointmentDate: "2026-08-10",
        createdAt: new Date("2026-08-09T08:00:00.000Z"),
      });

      for (const [i, row] of rows.entries()) {
        const apptId = await seedAppointment({
          patientId: row.patientId,
          doctorId: row.doctorId,
          status: row.status,
          paymentStatus: row.payment?.status ?? "unpaid",
          appointmentDate: row.date,
          createdAt: new Date(row.createdAt),
        });
        if (row.payment) {
          await seedPayment({
            appointmentId: apptId,
            patientId: row.patientId,
            doctorId: row.doctorId,
            amount: row.payment.amount,
            status: row.payment.status,
            paidAt: row.payment.paidAt ? new Date(row.payment.paidAt) : null,
            createdAt: new Date(row.createdAt),
            transactionId: `TXN-DELTA-${i}-${runTag}`,
          });
        }
      }
      await seedPayment({
        appointmentId: augAppt,
        patientId: u1.id,
        doctorId: n2.profileId,
        amount: 500,
        status: "paid",
        paidAt: new Date("2026-08-10T09:00:00.000Z"),
        createdAt: new Date("2026-08-10T08:00:00.000Z"),
        transactionId: `TXN-DELTA-AUG-${runTag}`,
      });

      const afterRes = await httpRequest("GET", "/analytics/admin", { token: adminA.token });
      assert.equal(afterRes.status, 200, JSON.stringify(afterRes.body));
      const after = dataOf(afterRes);

      // Users: 2 explicit patients + one operator account per doctor fixture.
      assert.equal(
        num(after.totalRegisteredUsers) - num(baseline.totalRegisteredUsers),
        2 + doctorFixtures.length,
      );
      assert.equal(
        num((after.usersByRole as Record<string, unknown>).patient) -
          num((baseline.usersByRole as Record<string, unknown>).patient),
        2,
      );
      assert.equal(
        num((after.usersByRole as Record<string, unknown>).operator) -
          num((baseline.usersByRole as Record<string, unknown>).operator),
        doctorFixtures.length,
      );

      // Doctors: +3 approved (n1, n2, g1), +1 pending, +1 rejected.
      assert.equal(num(after.totalApprovedDoctors) - num(baseline.totalApprovedDoctors), 3);
      assert.equal(num(after.activeApprovedDoctors) - num(baseline.activeApprovedDoctors), 3);
      assert.equal(num(after.pendingDoctors) - num(baseline.pendingDoctors), 1);

      // Appointments: 9 total inserted (rows 8 + augAppt), active = non-terminal statuses.
      const terminal = new Set(["completed", "cancelled", "rejected", "expired"]);
      const expectedActiveDelta =
        rows.filter((r) => !terminal.has(r.status)).length; // augAppt is completed (terminal).
      assert.equal(num(after.totalAppointments) - num(baseline.totalAppointments), rows.length + 1);
      assert.equal(num(after.totalActiveAppointments) - num(baseline.totalActiveAppointments), expectedActiveDelta);
      assert.equal(num(after.activeAppointments) - num(baseline.activeAppointments), expectedActiveDelta);

      // Revenue: ONLY verified paid (1200 + 2300 + 500 = 4000). Pending, failed, refunded, initiated excluded.
      assert.equal(num(after.grossPaidRevenue) - num(baseline.grossPaidRevenue), 4000);
      assert.equal(num(after.platformRevenue) - num(baseline.platformRevenue), 4000);
      assert.equal(num(after.grossRevenue) - num(baseline.grossRevenue), 4000);

      // Never invent a commission percentage.
      assert.equal(after.commissionRate, null);
      assert.equal(after.platformEarnings, null);
      assert.equal(typeof after.revenueNote, "string");
      assert.ok(str(after.revenueNote).length > 20);

      // Payment transaction statistics (6 row payments + 1 aug payment = 7).
      const txStats = after.paymentTransactionStats as Record<string, unknown>;
      const baseTxStats = baseline.paymentTransactionStats as Record<string, unknown>;
      assert.equal(num(txStats.totalTransactions) - num(baseTxStats.totalTransactions), 7);
      assert.equal(num(txStats.paidTransactions) - num(baseTxStats.paidTransactions), 3);
      assert.equal(num(txStats.pendingTransactions) - num(baseTxStats.pendingTransactions), 1);
      assert.equal(num(txStats.failedTransactions) - num(baseTxStats.failedTransactions), 1);
      assert.equal(num(txStats.refundedTransactions) - num(baseTxStats.refundedTransactions), 1);
      assert.equal(num(txStats.initiatedTransactions) - num(baseTxStats.initiatedTransactions), 1);

      // Monthly booking trends delta for 2026-09 (+8: rows all in 2026-09) and 2026-08 (+1 augAppt).
      const baseBookingMonths = monthCountMap(arrayOf(baseline.monthlyBookingTrends));
      const afterBookingMonths = monthCountMap(arrayOf(after.monthlyBookingTrends));
      assert.equal((afterBookingMonths["2026-09"] ?? 0) - (baseBookingMonths["2026-09"] ?? 0), 8);
      assert.equal((afterBookingMonths["2026-08"] ?? 0) - (baseBookingMonths["2026-08"] ?? 0), 1);

      // Monthly revenue trends: +3500 in 2026-09, +500 in 2026-08.
      const baseRevTrends: Record<string, number> = {};
      for (const r of arrayOf(baseline.monthlyRevenueTrends)) baseRevTrends[str(r.month)] = num(r.revenue);
      const afterRevTrends: Record<string, number> = {};
      for (const r of arrayOf(after.monthlyRevenueTrends)) afterRevTrends[str(r.month)] = num(r.revenue);
      assert.equal((afterRevTrends["2026-09"] ?? 0) - (baseRevTrends["2026-09"] ?? 0), 3500);
      assert.equal((afterRevTrends["2026-08"] ?? 0) - (baseRevTrends["2026-08"] ?? 0), 500);

      // Top specialties: Neurology bookings across two doctors aggregated and ranked above Gastroenterology.
      const topSpecialties = arrayOf(after.topSpecialties);
      assert.ok(topSpecialties.length >= 2);
      const neuroEntry = topSpecialties.find((s) => str(s.specialty ?? s.specialization) === "Neurology");
      assert.ok(neuroEntry, `Expected Neurology in topSpecialties: ${JSON.stringify(topSpecialties)}`);
      const gastroEntry = topSpecialties.find(
        (s) => str(s.specialty ?? s.specialization) === "Gastroenterology",
      );
      assert.ok(gastroEntry, "Expected Gastroenterology in topSpecialties");

      const neuroApptCount = await db
        .collection(COLLECTIONS.appointments)
        .countDocuments({ doctorId: { $in: [n1.profileId, n2.profileId] } });
      const gastroApptCount = await db
        .collection(COLLECTIONS.appointments)
        .countDocuments({ doctorId: g1.profileId });
      assert.equal(num(neuroEntry.appointments ?? neuroEntry.count), neuroApptCount);
      assert.equal(num(gastroEntry?.appointments ?? gastroEntry?.count), gastroApptCount);

      // Sorted descending by booking count.
      for (let i = 1; i < topSpecialties.length; i++) {
        assert.ok(
          num(topSpecialties[i - 1].appointments ?? topSpecialties[i - 1].count) >=
            num(topSpecialties[i].appointments ?? topSpecialties[i].count),
          "topSpecialties must be sorted descending by count",
        );
      }
    });
  });
});
