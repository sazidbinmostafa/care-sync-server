import "dotenv/config";
import { connectDB, getDB } from "../src/config/db.ts";
import { env } from "../src/config/env.ts";
import { COLLECTIONS } from "../src/utils/constants.ts";

type SeedDepartment = { name: string; slug: string; description: string; icon: string };

const DEPARTMENTS: SeedDepartment[] = [
  { name: "Cardiology", slug: "cardiology", description: "Heart and cardiovascular care, including hypertension, chest pain evaluation, and long-term cardiac risk management.", icon: "heart-pulse" },
  { name: "Neurology", slug: "neurology", description: "Diagnosis and care for brain, nerve, and movement conditions such as migraine, stroke follow-up, and neuropathy.", icon: "brain" },
  { name: "Pediatrics", slug: "pediatrics", description: "Compassionate medical care for infants, children, and adolescents, from routine checkups to common childhood illnesses.", icon: "baby" },
  { name: "Dermatology", slug: "dermatology", description: "Skin, hair, and nail care for conditions like acne, eczema, allergies, and infections.", icon: "sparkles" },
  { name: "Orthopedics", slug: "orthopedics", description: "Bone, joint, muscle, and sports-injury care focused on mobility, pain relief, and recovery.", icon: "bone" },
  { name: "General Medicine", slug: "general-medicine", description: "Primary care for everyday health concerns, preventive checkups, and chronic condition management.", icon: "stethoscope" },
  { name: "Psychiatry", slug: "psychiatry", description: "Confidential mental health support for anxiety, depression, sleep concerns, and stress-related conditions.", icon: "brain-circuit" },
  { name: "Ophthalmology", slug: "ophthalmology", description: "Eye and vision care including routine exams, infection treatment, and referral for specialized procedures.", icon: "eye" },
];

const DEMO_USERS = [
  { name: "CareSync Admin", email: "admin@caresync.com", password: "Admin@1234", role: "admin" as const },
  { name: "Dr. Demo Operator", email: "doctor@caresync.com", password: "Doctor@123", role: "operator" as const },
  { name: "Demo Patient", email: "patient@caresync.com", password: "Patient@123", role: "patient" as const },
];

async function signUpBetterAuth(baseUrl: string, body: { name: string; email: string; password: string }) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: baseUrl },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: res.ok, status: res.status, data };
}

async function main() {
  if (env.nodeEnv === "production" || process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run demo seed in production.");
  }

  await connectDB();
  const db = getDB();
  const departments = db.collection(COLLECTIONS.departments);
  const now = new Date();

  for (const dep of DEPARTMENTS) {
    await departments.updateOne(
      { slug: dep.slug },
      {
        $set: { name: dep.name, slug: dep.slug, description: dep.description, icon: dep.icon, isActive: true, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
  }

  const betterAuthBase = env.betterAuthUrl || "http://localhost:3000";
  const usersCollection = db.collection("users");

  const results: Array<{ email: string; role: string; status: string }> = [];
  for (const user of DEMO_USERS) {
    const existing = await usersCollection.findOne({ email: user.email.toLowerCase() });
    if (!existing) {
      const signup = await signUpBetterAuth(betterAuthBase, { name: user.name, email: user.email, password: user.password });
      if (!signup.ok) {
        const msg = typeof signup.data === "object" && signup.data?.message ? signup.data.message : JSON.stringify(signup.data);
        results.push({ email: user.email, role: user.role, status: `sign-up failed (${signup.status}): ${msg}` });
        continue;
      }
      results.push({ email: user.email, role: user.role, status: "created" });
    } else {
      results.push({ email: user.email, role: user.role, status: "exists" });
    }

    await usersCollection.updateOne(
      { email: user.email.toLowerCase() },
      { $set: { role: user.role, isBlocked: false, status: "active", updatedAt: new Date() } },
    );
  }

  const deptCount = await departments.countDocuments({ isActive: true });
  console.log(JSON.stringify({ ok: true, nodeEnv: env.nodeEnv, departmentsActive: deptCount, users: results }, null, 2));
  console.log("NOTE: Demo credentials are for local development only. Do not run in production.");
  await db.client.close().catch(() => undefined);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
