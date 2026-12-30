import assert from "node:assert/strict";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { ObjectId, type Document } from "mongodb";
import { app } from "../src/app.ts";
import { connectDB, disconnectDB, getDB } from "../src/config/db.ts";
import { env } from "../src/config/env.ts";
import { COLLECTIONS } from "../src/utils/constants.ts";
import { API_PREFIX } from "../src/utils/constants.ts";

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
  fullName: string;
  token: string;
};

type PaginationMeta = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
};

const runTag = `rv${Date.now().toString(36)}`;
const createdUserIds: string[] = [];
const createdDoctorProfileIds: string[] = [];
const createdDeptIds: string[] = [];
const createdAppointmentIds: ObjectId[] = [];

let server: Server;
let baseUrl = "";
let admin: AuthActor;
let patientA: AuthActor;
let patientB: AuthActor;
let operatorA: AuthActor;

async function httpRequest(
  method: string,
  path: string,
  options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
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
  assert.ok(res.body.data && typeof res.body.data === "object", `Expected data object: ${JSON.stringify(res.body)}`);
  return res.body.data as Record<string, unknown>;
}

function arrayDataOf(res: HttpResult): Array<Record<string, unknown>> {
  assert.ok(Array.isArray(res.body.data), `Expected array data: ${JSON.stringify(res.body)}`);
  return res.body.data as Array<Record<string, unknown>>;
}

function paginationOf(res: HttpResult): PaginationMeta {
  const p = res.body.pagination as PaginationMeta | undefined;
  assert.ok(p, "Expected pagination metadata in response");
  return p;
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

async function createDepartment(nameSuffix: string): Promise<{ id: string; slug: string; name: string }> {
  const res = await httpRequest("POST", "/departments", {
    token: admin.token,
    body: { name: `Review Dept ${nameSuffix} ${runTag}`, description: "Test department for review/saved tests" },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const dept = dataOf(res);
  const id = String(dept.id ?? dept._id);
  createdDeptIds.push(id);
  return { id, slug: String(dept.slug), name: String(dept.name) };
}

async function createApprovedDoctor(
  label: string,
  deptSlug: string,
  fullName: string,
): Promise<DoctorFixture> {
  const op = await createAuthUser(label, "operator", fullName);
  const res = await httpRequest("POST", "/doctors", {
    token: op.token,
    body: {
      fullName,
      specialization: "Cardiologist",
      department: deptSlug,
      qualifications: ["MBBS", "FCPS"],
      registrationNumber: `REG-${runTag}-${label}`,
      experienceYears: 8,
      consultationFee: 1200,
      bio: "Specialist in cardiovascular medicine.",
      practiceLocation: "Dhaka",
      location: "Dhaka",
      city: "Dhaka",
      consultationModes: ["In-Person", "Online"],
      conditions: ["Hypertension"],
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const profile = dataOf(res);
  const profileId = String(profile.id);

  const verifyRes = await httpRequest("PATCH", `/doctors/${profileId}/verify`, {
    token: admin.token,
    body: {},
  });
  assert.equal(verifyRes.status, 200, JSON.stringify(verifyRes.body));
  if (!createdDoctorProfileIds.includes(profileId)) {
    createdDoctorProfileIds.push(profileId);
  }

  return { profileId, userId: op.id, fullName, token: op.token };
}

async function createAppointment(params: {
  patientId: string;
  doctorProfileId: string;
  status: string;
}): Promise<string> {
  const now = new Date();
  const doc = {
    _id: new ObjectId(),
    patientId: params.patientId,
    doctorId: params.doctorProfileId,
    status: params.status,
    appointmentDate: "2026-12-01",
    startTime: "10:00",
    endTime: "10:30",
    consultationFee: 1200,
    consultationType: "in-person",
    createdAt: now,
    updatedAt: now,
  };
  await getDB().collection(COLLECTIONS.appointments).insertOne(doc as Document);
  createdAppointmentIds.push(doc._id);
  return doc._id.toString();
}

async function postReview(
  actorToken: string,
  appointmentId: string,
  body: unknown,
): Promise<HttpResult> {
  return httpRequest("POST", `/appointments/${appointmentId}/reviews`, {
    token: actorToken || undefined,
    body,
  });
}

describe("Doctor reviews and saved specialists", { concurrency: false }, () => {
  before(async () => {
    await connectDB();
    // Ensure a valid unique email label never collides with existing accounts.
    admin = await createAuthUser("admin", "admin", "Review Admin");
    patientA = await createAuthUser("patienta", "patient", `Alice Reviewer ${runTag}`);
    patientB = await createAuthUser("patientb", "patient", `Bob Reviewer ${runTag}`);
    operatorA = await createAuthUser("operatora", "operator", "Standalone Operator");

    // Store a private phone number on patientA to assert it never leaks publicly.
    await getDB()
      .collection(COLLECTIONS.betterAuthUsersModel)
      .updateOne({ _id: new ObjectId(patientA.id) }, { $set: { phone: "+8801712345678" } });

    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      server.once("listening", () => resolve());
      server.once("error", (err) => reject(err));
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Test server failed to bind a port");
    baseUrl = `http://127.0.0.1:${addr.port}${API_PREFIX}`;
  });

  after(async () => {
    try {
      const db = getDB();
      const userObjectIds = createdUserIds.map((id) => new ObjectId(id));
      const doctorObjectIds = createdDoctorProfileIds.map((id) => new ObjectId(id));
      const deptObjectIds = createdDeptIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
      const tagRegex = new RegExp(runTag, "i");

      await db.collection(COLLECTIONS.reviews).deleteMany({
        $or: [{ doctorId: { $in: createdDoctorProfileIds } }, { patientId: { $in: createdUserIds } }],
      });
      await db
        .collection(COLLECTIONS.savedDoctors)
        .deleteMany({ patientId: { $in: createdUserIds } });
      await db.collection(COLLECTIONS.appointments).deleteMany({
        $or: [
          { _id: { $in: createdAppointmentIds } },
          { patientId: { $in: createdUserIds } },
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
        identifier: new RegExp(`^${runTag}-`, "i"),
      });
      await db.collection(COLLECTIONS.betterAuthUsersModel).deleteMany({
        $or: [{ _id: { $in: userObjectIds } }, { email: new RegExp(`^${runTag}-`, "i") }],
      });
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await disconnectDB();
    }
  });

  describe("Indexes and schema guarantees", () => {
    it("enforces unique appointment review and compound unique saved-specialist indexes", async () => {
      const db = getDB();
      const reviewIndexes = await db.collection(COLLECTIONS.reviews).listIndexes().toArray();
      const uniqAppointment = reviewIndexes.find((idx) => idx.name === "uniq_reviews_appointmentId");
      assert.ok(uniqAppointment, "uniq_reviews_appointmentId index must exist");
      assert.equal(uniqAppointment.unique, true);
      assert.deepEqual(uniqAppointment.key, { appointmentId: 1 });

      const doctorLookupIdx = reviewIndexes.find((idx) => idx.name === "reviews_doctorId_createdAt");
      assert.ok(doctorLookupIdx, "reviews_doctorId_createdAt index must exist");

      const savedIndexes = await db.collection(COLLECTIONS.savedDoctors).listIndexes().toArray();
      const uniqSaved = savedIndexes.find(
        (idx) => idx.name === "uniq_savedDoctors_patientId_doctorId",
      );
      assert.ok(uniqSaved, "compound unique savedDoctors index must exist");
      assert.equal(uniqSaved.unique, true);
      assert.deepEqual(uniqSaved.key, { patientId: 1, doctorId: 1 });
    });
  });

  describe("Review creation validation, RBAC, ownership, and state rules", () => {
    let dept: { id: string; slug: string; name: string };
    let doctorA: DoctorFixture;
    let doctorB: DoctorFixture;
    let apptCompletedA = "";

    before(async () => {
      dept = await createDepartment("Core");
      doctorA = await createApprovedDoctor("doccorea", dept.slug, `Dr Core A ${runTag}`);
      doctorB = await createApprovedDoctor("doccoreb", dept.slug, `Dr Core B ${runTag}`);
      apptCompletedA = await createAppointment({
        patientId: patientA.id,
        doctorProfileId: doctorA.profileId,
        status: "completed",
      });
    });

    it("rejects unauthenticated review creation (401)", async () => {
      const noAuth = await postReview("", apptCompletedA, { rating: 5 });
      assert.equal(noAuth.status, 401);

      const badToken = await postReview("not.a.valid.jwt", apptCompletedA, { rating: 5 });
      assert.equal(badToken.status, 401);
    });

    it("rejects non-patient roles (operator and admin) with 403", async () => {
      const opRes = await postReview(operatorA.token, apptCompletedA, { rating: 5 });
      assert.equal(opRes.status, 403);

      const adminRes = await postReview(admin.token, apptCompletedA, { rating: 5 });
      assert.equal(adminRes.status, 403);

      // Doctor's own operator account also cannot review as a patient.
      const docOpRes = await postReview(doctorA.token, apptCompletedA, { rating: 5 });
      assert.equal(docOpRes.status, 403);
    });

    it("rejects reviewing another patient's appointment with 403 and creates nothing", async () => {
      const res = await postReview(patientB.token, apptCompletedA, { rating: 4, comment: "Not mine" });
      assert.equal(res.status, 403);
      const count = await getDB()
        .collection(COLLECTIONS.reviews)
        .countDocuments({ appointmentId: apptCompletedA });
      assert.equal(count, 0);
    });

    it("rejects incomplete, cancelled, or nonexistent appointments", async () => {
      for (const status of ["pending", "confirmed", "cancelled"]) {
        const apptId = await createAppointment({
          patientId: patientA.id,
          doctorProfileId: doctorA.profileId,
          status,
        });
        const res = await postReview(patientA.token, apptId, { rating: 5 });
        assert.equal(res.status, 400, `status=${status} should yield 400`);
      }

      const missing = await postReview(patientA.token, new ObjectId().toString(), { rating: 5 });
      assert.equal(missing.status, 404);

      const malformed = await postReview(patientA.token, "not-an-object-id", { rating: 5 });
      assert.equal(malformed.status, 400);
    });

    it("rejects ratings outside integer 1-5 and invalid comments with 400", async () => {
      const invalidBodies: unknown[] = [
        {},
        { rating: 0 },
        { rating: 6 },
        { rating: -2 },
        { rating: 2.5 },
        { rating: 4.99 },
        { rating: "5" },
        { rating: true },
        { rating: null },
        { rating: 5, comment: 123 },
        { rating: 5, comment: { text: "hi" } },
        { rating: 5, comment: ["hi"] },
        { rating: 5, comment: "x".repeat(1001) },
        { rating: 5, comment: "Bad\u0000control\u0007chars" },
      ];

      for (const body of invalidBodies) {
        const res = await postReview(patientA.token, apptCompletedA, body);
        assert.equal(
          res.status,
          400,
          `Body ${JSON.stringify(body)} should yield 400, got ${res.status}: ${JSON.stringify(res.body)}`,
        );
      }

      // Body must be an object.
      const nonObject = await httpRequest("POST", `/appointments/${apptCompletedA}/reviews`, {
        token: patientA.token,
        body: [5],
      });
      assert.equal(nonObject.status, 400);
    });

    it("accepts boundary ratings 1 and 5 on fresh completed appointments", async () => {
      for (const rating of [1, 5]) {
        const apptId = await createAppointment({
          patientId: patientB.id,
          doctorProfileId: doctorB.profileId,
          status: "completed",
        });
        const res = await postReview(patientB.token, apptId, { rating });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        assert.equal(dataOf(res).rating, rating);
      }
    });

    it("derives patientId and doctorId safely and never trusts spoofed body ids", async () => {
      const res = await postReview(patientA.token, apptCompletedA, {
        rating: 5,
        comment: "  Very attentive and clear explanation.  ",
        patientId: patientB.id,
        userId: patientB.id,
        doctorId: doctorB.profileId,
        status: "published",
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const review = dataOf(res);
      assert.equal(review.rating, 5);
      assert.equal(review.comment, "Very attentive and clear explanation.");
      assert.equal(review.doctorId, doctorA.profileId);
      assert.equal(review.appointmentId, apptCompletedA);

      const stored = await getDB()
        .collection(COLLECTIONS.reviews)
        .findOne({ appointmentId: apptCompletedA });
      assert.ok(stored);
      assert.equal(stored.patientId, patientA.id);
      assert.equal(stored.doctorId, doctorA.profileId);
      assert.equal(stored.appointmentId, apptCompletedA);

      // Optional comment omitted -> stored as empty string on a separate appointment.
      const noCommentAppt = await createAppointment({
        patientId: patientA.id,
        doctorProfileId: doctorB.profileId,
        status: "completed",
      });
      const noComment = await postReview(patientA.token, noCommentAppt, { rating: 4 });
      assert.equal(noComment.status, 201);
      assert.equal(dataOf(noComment).comment, "");
    });

    it("prevents duplicate reviews sequentially (409)", async () => {
      const res = await postReview(patientA.token, apptCompletedA, { rating: 2, comment: "Second try" });
      assert.equal(res.status, 409);
      const count = await getDB()
        .collection(COLLECTIONS.reviews)
        .countDocuments({ appointmentId: apptCompletedA });
      assert.equal(count, 1);
    });

    it("prevents duplicate reviews under concurrent requests (exactly one winner)", async () => {
      const raceAppt = await createAppointment({
        patientId: patientA.id,
        doctorProfileId: doctorA.profileId,
        status: "completed",
      });

      const results = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          postReview(patientA.token, raceAppt, {
            rating: (i % 5) + 1,
            comment: `Concurrent attempt ${i}`,
          }),
        ),
      );
      const statuses = results.map((r) => r.status);
      const created = statuses.filter((s) => s === 201).length;
      const conflicts = statuses.filter((s) => s === 409).length;
      assert.equal(created, 1, `Expected 1 created, got statuses: ${statuses.join(",")}`);
      assert.equal(conflicts, 14, `Expected 14 conflicts, got statuses: ${statuses.join(",")}`);

      const inDb = await getDB()
        .collection(COLLECTIONS.reviews)
        .countDocuments({ appointmentId: raceAppt });
      assert.equal(inDb, 1, "Database must store exactly one review per appointment");

      // Cached doctor stats on doctorProfiles stay in sync with actual review count.
      const actualDoctorReviews = await getDB()
        .collection(COLLECTIONS.reviews)
        .countDocuments({ doctorId: doctorA.profileId });
      const profileDoc = await getDB()
        .collection(COLLECTIONS.doctorProfiles)
        .findOne({ _id: new ObjectId(doctorA.profileId) });
      assert.equal(profileDoc?.reviews, actualDoctorReviews);
    });
  });

  describe("Public review retrieval and aggregated rating summaries", () => {
    let dept: { id: string; slug: string; name: string };
    let ratingDoctor: DoctorFixture;

    before(async () => {
      dept = await createDepartment("Ratings");
      ratingDoctor = await createApprovedDoctor("docavg", dept.slug, `Dr Average ${runTag}`);
    });

    it("returns zeroed rating summary before any reviews exist", async () => {
      const res = await httpRequest("GET", `/doctors/${ratingDoctor.profileId}`);
      assert.equal(res.status, 200);
      const doc = dataOf(res);
      assert.equal(doc.rating, 0);
      assert.equal(doc.reviews, 0);
      assert.equal(doc.reviewCount, 0);
      const summary = doc.ratingSummary as Record<string, unknown>;
      assert.equal(summary.average, 0);
      assert.equal(summary.total, 0);
      assert.deepEqual(doc.ratingDistribution, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
    });

    it("computes accurate averages, counts, and distribution via aggregation in details and listing", async () => {
      // Ratings: 5 (patientA), 4 (patientB), 4 (patientA second completed appointment) -> total 3, avg 13/3 = 4.33.
      const specs: Array<{ actor: AuthActor; rating: number; comment: string }> = [
        { actor: patientA, rating: 5, comment: "Outstanding consultation" },
        { actor: patientB, rating: 4, comment: "Very good, minor wait" },
        { actor: patientA, rating: 4, comment: "Helpful follow-up" },
      ];

      for (const spec of specs) {
        const apptId = await createAppointment({
          patientId: spec.actor.id,
          doctorProfileId: ratingDoctor.profileId,
          status: "completed",
        });
        const res = await postReview(spec.actor.token, apptId, {
          rating: spec.rating,
          comment: spec.comment,
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
      }

      const detail = await httpRequest("GET", `/doctors/${ratingDoctor.profileId}`);
      assert.equal(detail.status, 200);
      const detailDoc = dataOf(detail);
      assert.equal(detailDoc.rating, 4.33);
      assert.equal(detailDoc.reviews, 3);
      assert.equal(detailDoc.reviewCount, 3);
      assert.deepEqual(detailDoc.ratingDistribution, { 1: 0, 2: 0, 3: 0, 4: 2, 5: 1 });

      const summary = detailDoc.ratingSummary as Record<string, unknown>;
      assert.equal(summary.average, 4.33);
      assert.equal(summary.total, 3);
      assert.equal(summary.totalReviews, 3);
      assert.deepEqual(summary.distribution, { 1: 0, 2: 0, 3: 0, 4: 2, 5: 1 });

      // Public listing must also carry the aggregated rating info.
      const list = await httpRequest(
        "GET",
        `/doctors?search=${encodeURIComponent(ratingDoctor.fullName)}&limit=10`,
      );
      assert.equal(list.status, 200);
      const listDoc = arrayDataOf(list).find((d) => d.id === ratingDoctor.profileId);
      assert.ok(listDoc, "Doctor must appear in public listing search");
      assert.equal(listDoc.rating, 4.33);
      assert.equal(listDoc.reviews, 3);
      assert.deepEqual(listDoc.ratingDistribution, { 1: 0, 2: 0, 3: 0, 4: 2, 5: 1 });

      // Cached doctorProfiles fields stay in sync for rating sorts.
      const profileInDb = await getDB()
        .collection(COLLECTIONS.doctorProfiles)
        .findOne({ _id: new ObjectId(ratingDoctor.profileId) });
      assert.equal(profileInDb?.rating, 4.33);
      assert.equal(profileInDb?.reviews, 3);
    });

    it("serves public paginated reviews with safe reviewer display info only", async () => {
      const firstPage = await httpRequest(
        "GET",
        `/doctors/${ratingDoctor.profileId}/reviews?limit=2&page=1`,
      );
      assert.equal(firstPage.status, 200);
      assert.equal(firstPage.body.success, true);
      const page1 = arrayDataOf(firstPage);
      assert.equal(page1.length, 2);
      const pg = paginationOf(firstPage);
      assert.equal(pg.total, 3);
      assert.equal(pg.page, 1);
      assert.equal(pg.limit, 2);
      assert.equal(pg.totalPages, 2);
      assert.equal(pg.hasNextPage, true);
      assert.equal(pg.hasPrevPage, false);

      const secondPageRes = await httpRequest(
        "GET",
        `/doctors/${ratingDoctor.profileId}/reviews?limit=2&page=2`,
      );
      assert.equal(secondPageRes.status, 200);
      const page2 = arrayDataOf(secondPageRes);
      assert.equal(page2.length, 1);
      assert.equal(paginationOf(secondPageRes).hasNextPage, false);

      const allItems = [...page1, ...page2];
      assert.equal(new Set(allItems.map((item) => item.id)).size, 3, "Pages must be disjoint");

      for (const item of allItems) {
        // Never expose private patient identifiers or contact details.
        assert.equal("patientId" in item, false, "patientId must not be exposed publicly");
        assert.equal("email" in item, false, "email must not be exposed publicly");
        assert.equal("phone" in item, false, "phone must not be exposed publicly");
        const serialized = JSON.stringify(item);
        assert.ok(!serialized.includes(patientA.email), "Reviewer email leaked in review JSON");
        assert.ok(!serialized.includes("+8801712345678"), "Reviewer phone leaked in review JSON");

        // Safe display info is present.
        assert.equal(typeof item.reviewerName, "string");
        assert.ok(String(item.reviewerName).length > 0);
        assert.ok(Number.isInteger(item.rating));
        assert.equal(typeof item.comment, "string");
        assert.equal(item.doctorId, ratingDoctor.profileId);
      }

      // Accessible via operator userId as well.
      const byUserId = await httpRequest(
        "GET",
        `/doctors/${ratingDoctor.userId}/reviews`,
      );
      assert.equal(byUserId.status, 200);
      assert.equal(paginationOf(byUserId).total, 3);

      // Summary included on review list response.
      const listSummary = firstPage.body.ratingSummary as Record<string, unknown>;
      assert.equal(listSummary.average, 4.33);
      assert.equal(listSummary.total, 3);
    });

    it("returns 404 for unknown doctor reviews and 400 for invalid pagination", async () => {
      assert.equal(
        (await httpRequest("GET", `/doctors/${new ObjectId().toString()}/reviews`)).status,
        404,
      );
      assert.equal(
        (await httpRequest("GET", `/doctors/${ratingDoctor.profileId}/reviews?limit=0`)).status,
        400,
      );
      assert.equal(
        (await httpRequest("GET", `/doctors/${ratingDoctor.profileId}/reviews?page=abc`)).status,
        400,
      );
    });

    it("returns 404 for reviews of unapproved (non-public) doctor profiles", async () => {
      const op = await createAuthUser("opunapproved", "operator", "Unapproved Doc");
      const createRes = await httpRequest("POST", "/doctors", {
        token: op.token,
        body: {
          fullName: `Dr Unapproved ${runTag}`,
          specialization: "Neurologist",
          department: dept.slug,
          qualifications: ["MBBS"],
          registrationNumber: `REG-UNAPP-${runTag}`,
          experienceYears: 3,
          consultationFee: 900,
        },
      });
      assert.equal(createRes.status, 201, JSON.stringify(createRes.body));
      const pendingProfileId = String(dataOf(createRes).id);
      createdDoctorProfileIds.push(pendingProfileId);

      const reviewsRes = await httpRequest("GET", `/doctors/${pendingProfileId}/reviews`);
      assert.equal(reviewsRes.status, 404);
    });
  });

  describe("Saved specialists", () => {
    let dept: { id: string; slug: string; name: string };
    let docOne: DoctorFixture;
    let docTwo: DoctorFixture;

    before(async () => {
      dept = await createDepartment("Saved");
      docOne = await createApprovedDoctor("docsaved1", dept.slug, `Dr Saved One ${runTag}`);
      docTwo = await createApprovedDoctor("docsaved2", dept.slug, `Dr Saved Two ${runTag}`);
    });

    it("enforces authentication and patient-only role access", async () => {
      const routes: Array<[string, string]> = [
        ["GET", "/users/me/saved-doctors"],
        ["PUT", `/users/me/saved-doctors/${docOne.profileId}`],
        ["DELETE", `/users/me/saved-doctors/${docOne.profileId}`],
      ];

      for (const [method, path] of routes) {
        const unauth = await httpRequest(method, path);
        assert.equal(unauth.status, 401, `${method} ${path} unauthenticated should be 401`);

        for (const nonPatient of [operatorA, admin, { token: docOne.token }]) {
          const forbidden = await httpRequest(method, path, { token: nonPatient.token });
          assert.equal(
            forbidden.status,
            403,
            `${method} ${path} for non-patient should be 403, got ${forbidden.status}`,
          );
        }
      }
    });

    it("saves, lists with doctor information, and removes specialists", async () => {
      // Start clean for patientA.
      const initial = await httpRequest("GET", "/users/me/saved-doctors", { token: patientA.token });
      assert.equal(initial.status, 200);

      // Save by doctor profile id.
      const save1 = await httpRequest("PUT", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientA.token,
      });
      assert.equal(save1.status, 200, JSON.stringify(save1.body));
      const list1 = arrayDataOf(save1);
      assert.equal(list1.length, 1);
      assert.equal(list1[0].doctorId, docOne.profileId);
      assert.equal(list1[0].id, docOne.profileId);
      assert.equal(list1[0].fullName, docOne.fullName);
      assert.equal(typeof list1[0].consultationFee, "number");
      assert.equal(typeof list1[0].specialization, "string");
      const nested = list1[0].doctor as Record<string, unknown>;
      assert.equal(nested.id, docOne.profileId);

      // Save by operator userId resolves to canonical doctor profile id and ignores spoofed body ids.
      const save2 = await httpRequest("PUT", `/users/me/saved-doctors/${docTwo.userId}`, {
        token: patientA.token,
        body: { patientId: patientB.id, doctorId: docOne.profileId },
      });
      assert.equal(save2.status, 200, JSON.stringify(save2.body));
      const list2 = arrayDataOf(save2);
      assert.equal(list2.length, 2);
      assert.ok(list2.some((item) => item.doctorId === docTwo.profileId));
      assert.ok(list2.some((item) => item.doctorId === docOne.profileId));

      // GET returns persisted list with corresponding doctor info and rating summary fields.
      const getList = await httpRequest("GET", "/users/me/saved-doctors", {
        token: patientA.token,
      });
      assert.equal(getList.status, 200);
      const fetched = arrayDataOf(getList);
      assert.equal(fetched.length, 2);
      assert.ok(Array.isArray(getList.body.savedDoctors));
      assert.ok(fetched.every((item) => "rating" in item && "reviews" in item));

      // Remove one; other remains.
      const remove = await httpRequest("DELETE", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientA.token,
      });
      assert.equal(remove.status, 200);
      const afterRemove = arrayDataOf(remove);
      assert.equal(afterRemove.length, 1);
      assert.equal(afterRemove[0].doctorId, docTwo.profileId);

      // Idempotent delete when not saved returns 200 and unchanged list.
      const removeAgain = await httpRequest("DELETE", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientA.token,
      });
      assert.equal(removeAgain.status, 200);
      assert.equal(arrayDataOf(removeAgain).length, 1);

      // Missing doctor cannot be saved.
      const missingSave = await httpRequest(
        "PUT",
        `/users/me/saved-doctors/${new ObjectId().toString()}`,
        { token: patientA.token },
      );
      assert.equal(missingSave.status, 404);
      const garbageSave = await httpRequest("PUT", "/users/me/saved-doctors/nonexistent", {
        token: patientA.token,
      });
      assert.equal(garbageSave.status, 404);

      // Cleanup for patientA.
      await httpRequest("DELETE", `/users/me/saved-doctors/${docTwo.profileId}`, {
        token: patientA.token,
      });
    });

    it("prevents duplicate saved entries sequentially and under concurrency", async () => {
      // Sequential duplicate.
      const first = await httpRequest("PUT", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientB.token,
      });
      assert.equal(first.status, 200);
      const dup = await httpRequest("PUT", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientB.token,
      });
      assert.equal(dup.status, 409);

      let patientBList = arrayDataOf(
        await httpRequest("GET", "/users/me/saved-doctors", { token: patientB.token }),
      );
      assert.equal(patientBList.length, 1);

      // Concurrent duplicates: 12 simultaneous PUTs for docTwo (already 1 saved for docOne).
      const concurrent = await Promise.all(
        Array.from({ length: 12 }, () =>
          httpRequest("PUT", `/users/me/saved-doctors/${docTwo.profileId}`, {
            token: patientB.token,
          }),
        ),
      );
      const codes = concurrent.map((r) => r.status);
      assert.equal(codes.filter((c) => c === 200).length, 1, `statuses: ${codes.join(",")}`);
      assert.equal(codes.filter((c) => c === 409).length, 11, `statuses: ${codes.join(",")}`);

      patientBList = arrayDataOf(
        await httpRequest("GET", "/users/me/saved-doctors", { token: patientB.token }),
      );
      assert.equal(patientBList.length, 2, "No duplicate entries should exist after concurrent saves");
      assert.equal(new Set(patientBList.map((d) => d.doctorId)).size, 2);

      const dbCount = await getDB()
        .collection(COLLECTIONS.savedDoctors)
        .countDocuments({ patientId: patientB.id, doctorId: docTwo.profileId });
      assert.equal(dbCount, 1);

      // Clean patientB list for subsequent isolation tests.
      await httpRequest("DELETE", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientB.token,
      });
      await httpRequest("DELETE", `/users/me/saved-doctors/${docTwo.profileId}`, {
        token: patientB.token,
      });
    });

    it("isolates each patient's saved list and ignores attempts to target another patient", async () => {
      // Patient A saves docOne and docTwo; Patient B saves docOne only.
      await httpRequest("PUT", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientA.token,
      });
      await httpRequest("PUT", `/users/me/saved-doctors/${docTwo.profileId}`, {
        token: patientA.token,
      });
      await httpRequest("PUT", `/users/me/saved-doctors/${docOne.profileId}`, {
        token: patientB.token,
      });

      // Spoofed patientId query on /me is ignored.
      const spoofedGet = await httpRequest(
        "GET",
        `/users/me/saved-doctors?patientId=${patientA.id}&userId=${patientA.id}`,
        { token: patientB.token },
      );
      assert.equal(spoofedGet.status, 200);
      const spoofedList = arrayDataOf(spoofedGet);
      assert.equal(spoofedList.length, 1);
      assert.equal(spoofedList[0].doctorId, docOne.profileId);

      // Spoofed patientId body on DELETE removes only from caller's own list.
      const spoofedDelete = await httpRequest(
        "DELETE",
        `/users/me/saved-doctors/${docOne.profileId}?patientId=${patientA.id}`,
        { token: patientB.token, body: { patientId: patientA.id } },
      );
      assert.equal(spoofedDelete.status, 200);
      assert.equal(arrayDataOf(spoofedDelete).length, 0);

      // Patient A's own list still has both saved doctors.
      const listA = arrayDataOf(
        await httpRequest("GET", "/users/me/saved-doctors", { token: patientA.token }),
      );
      assert.equal(listA.length, 2);

      // Attempting to address another user's saved list by user id has no route (404).
      const byOtherId = await httpRequest(
        "GET",
        `/users/${patientA.id}/saved-doctors`,
        { token: patientB.token },
      );
      assert.equal(byOtherId.status, 404);
    });

    it("handles missing or deleted doctor profiles safely in saved lists", async () => {
      const tempDoctor = await createApprovedDoctor(
        "doctempdel",
        dept.slug,
        `Dr Temporary ${runTag}`,
      );

      const saved = await httpRequest("PUT", `/users/me/saved-doctors/${tempDoctor.profileId}`, {
        token: patientA.token,
      });
      assert.equal(saved.status, 200);

      // Hard-delete doctor profile directly to simulate profile removal.
      await getDB()
        .collection(COLLECTIONS.doctorProfiles)
        .deleteOne({ _id: new ObjectId(tempDoctor.profileId) });

      const afterDeletion = await httpRequest("GET", "/users/me/saved-doctors", {
        token: patientA.token,
      });
      assert.equal(afterDeletion.status, 200, "Deleted doctor profile must not break saved list");
      const list = arrayDataOf(afterDeletion);
      assert.ok(!list.some((item) => item.doctorId === tempDoctor.profileId));
      assert.ok(list.some((item) => item.doctorId === docOne.profileId));

      // Removing stale link still works.
      const removeStale = await httpRequest(
        "DELETE",
        `/users/me/saved-doctors/${tempDoctor.profileId}`,
        { token: patientA.token },
      );
      assert.equal(removeStale.status, 200);
      const staleCount = await getDB()
        .collection(COLLECTIONS.savedDoctors)
        .countDocuments({ patientId: patientA.id, doctorId: tempDoctor.profileId });
      assert.equal(staleCount, 0);
    });
  });
});
