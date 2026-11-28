import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  connectDB,
  usersCollection,
  tuitionsCollection,
  applicationsCollection,
} from "./config/db";
import {
  ADMIN_EMAIL,
  DEMO_TUTOR_EMAIL,
  DEMO_STUDENT_EMAIL,
  seedTutors,
  seedStudents,
} from "./data/seedData";

// Fake seed student/tutor data mute kore — testimonials alada (client-side)
// file-e ache, ei script tar sathe kisu kore na.
const fakeEmails = Array.from(
  new Set([
    ...seedTutors.map((item) => item.email),
    ...seedStudents.map((item) => item.email),
    DEMO_TUTOR_EMAIL,
    DEMO_STUDENT_EMAIL,
  ])
).filter((email) => email !== ADMIN_EMAIL);

async function runCleanup() {
  const db = await connectDB();
  const users = await usersCollection();
  const tuitions = await tuitionsCollection();
  const applications = await applicationsCollection();

  const userFilter = {
    email: { $ne: ADMIN_EMAIL },
    $or: [{ isSeed: true }, { email: { $in: fakeEmails } }],
  };
  const tuitionFilter = {
    $or: [{ isSeed: true }, { tutorEmail: { $in: fakeEmails } }],
  };
  const applicationFilter = {
    $or: [
      { isSeed: true },
      { studentEmail: { $in: fakeEmails } },
      { tutorEmail: { $in: fakeEmails } },
    ],
  };

  const [userDocs, tuitionDocs, applicationDocs] = await Promise.all([
    users.find(userFilter).toArray(),
    tuitions.find(tuitionFilter).toArray(),
    applications.find(applicationFilter).toArray(),
  ]);

  // Delete korar age backup — kono real data bhalo kore na.
  const backupDir = path.join(
    process.cwd(),
    "backups",
    "seed-cleanup-" + new Date().toISOString().replace(/[:.]/g, "-")
  );
  await mkdir(backupDir, { recursive: true });

  await Promise.all([
    writeFile(
      path.join(backupDir, "users.json"),
      JSON.stringify(userDocs, null, 2)
    ),
    writeFile(
      path.join(backupDir, "tuitions.json"),
      JSON.stringify(tuitionDocs, null, 2)
    ),
    writeFile(
      path.join(backupDir, "applications.json"),
      JSON.stringify(applicationDocs, null, 2)
    ),
  ]);

  console.log("Backup saved to: " + backupDir);
  console.log("Fake users found: " + userDocs.length);
  console.log("Fake tuitions found: " + tuitionDocs.length);
  console.log("Fake applications found: " + applicationDocs.length);

  // Admin account kakhono delete kori na.
  await Promise.all([
    users.deleteMany(userFilter),
    tuitions.deleteMany(tuitionFilter),
    applications.deleteMany(applicationFilter),
  ]);

  console.log("Seed cleanup finished. Admin account preserved.");
  await db.command({ ping: 1 });
}

runCleanup()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Seed cleanup failed:", error);
    process.exit(1);
  });
