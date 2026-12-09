/**
 * ============================================================
 * SalesBuster CRM — Duplicate TelecallerAnalytics Merge Script
 * ============================================================
 * Merges duplicate `telecalleranalytics` documents that share the
 * same (salespersonId/salesperson, date) across all tenant databases
 * (and default DB if present), then ensures the unique partial index
 * on { salespersonId: 1, date: 1 } is in place.
 *
 * Usage:
 *   cd SALESBUSTER-CRM-BACKEND
 *   node scripts/mergeDuplicateAnalytics.js --dry-run   # preview only
 *   node scripts/mergeDuplicateAnalytics.js             # merge & index
 * ============================================================
 */

import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";

const MONGODB_URI = process.env.MONGODB_URI;
const MASTER_DB_NAME = process.env.MASTER_DB_NAME || "salesbuster_master";
const IS_DRY_RUN = process.argv.includes("--dry-run");

const SUM_FIELDS = [
  "totalCalls",
  "talkTime",
  "incoming",
  "outgoing",
  "missed",
  "connected",
  "rejected",
  "notConnected",
];

async function processDatabase(db, label) {
  const collection = db.collection("telecalleranalytics");
  const count = await collection.countDocuments();
  if (count === 0) return { mergedGroups: 0, deletedDocs: 0 };

  const docs = await collection.find({}).sort({ createdAt: 1, _id: 1 }).toArray();
  const groups = new Map();

  for (const doc of docs) {
    const repKey = doc.salespersonId
      ? `id:${String(doc.salespersonId)}`
      : `name:${String(doc.salesperson || "").trim().toLowerCase()}`;
    const key = `${repKey}|${doc.date}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(doc);
  }

  let mergedGroups = 0;
  let deletedDocs = 0;

  for (const [key, groupDocs] of groups.entries()) {
    if (groupDocs.length <= 1) continue;

    mergedGroups++;
    const [primary, ...duplicates] = groupDocs;
    const mergedFields = {};

    for (const field of SUM_FIELDS) {
      mergedFields[field] = groupDocs.reduce((sum, d) => sum + (d[field] || 0), 0);
    }
    mergedFields.longestCall = Math.max(...groupDocs.map((d) => d.longestCall || 0));
    if (!primary.salesperson) {
      const withName = groupDocs.find((d) => d.salesperson);
      if (withName) mergedFields.salesperson = withName.salesperson;
    }

    const dupIds = duplicates.map((d) => d._id);
    console.log(
      `  [${label}] Merging ${groupDocs.length} docs for ${key} -> totalCalls=${mergedFields.totalCalls}, talkTime=${mergedFields.talkTime}s`
    );

    if (!IS_DRY_RUN) {
      await collection.updateOne({ _id: primary._id }, { $set: mergedFields });
      await collection.deleteMany({ _id: { $in: dupIds } });
    }
    deletedDocs += dupIds.length;
  }

  if (!IS_DRY_RUN) {
    // Drop legacy non-unique index on { salespersonId: 1, date: 1 } if it exists, then create unique partial index
    const indexes = await collection.indexes();
    for (const idx of indexes) {
      if (
        idx.key &&
        idx.key.salespersonId === 1 &&
        idx.key.date === 1 &&
        !idx.unique
      ) {
        console.log(`  [${label}] Dropping non-unique index ${idx.name}...`);
        await collection.dropIndex(idx.name);
      }
    }
    await collection.createIndex(
      { salespersonId: 1, date: 1 },
      {
        unique: true,
        partialFilterExpression: { salespersonId: { $type: "objectId" } },
      }
    );
  }

  return { mergedGroups, deletedDocs };
}

async function main() {
  if (!MONGODB_URI) {
    console.error("MONGODB_URI not found in environment.");
    process.exit(1);
  }

  console.log(`Connecting to MongoDB (${IS_DRY_RUN ? "DRY RUN" : "LIVE"})...`);
  await mongoose.connect(MONGODB_URI);

  let totalMergedGroups = 0;
  let totalDeletedDocs = 0;

  // 1. Check default database
  const defaultRes = await processDatabase(mongoose.connection.db, "default");
  totalMergedGroups += defaultRes.mergedGroups;
  totalDeletedDocs += defaultRes.deletedDocs;

  // 2. Check all tenant databases registered in master DB
  const masterDb = mongoose.connection.useDb(MASTER_DB_NAME);
  const organizations = await masterDb
    .collection("organizations")
    .find({ status: { $ne: "suspended" } })
    .toArray();

  for (const org of organizations) {
    if (!org.tenantDbName) continue;
    const tenantDb = mongoose.connection.useDb(org.tenantDbName);
    const res = await processDatabase(tenantDb.db, org.name || org.tenantDbName);
    totalMergedGroups += res.mergedGroups;
    totalDeletedDocs += res.deletedDocs;
  }

  console.log(
    `\nDone (${IS_DRY_RUN ? "DRY RUN" : "APPLIED"}): merged ${totalMergedGroups} group(s), removed ${totalDeletedDocs} duplicate doc(s).`
  );
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("Merge script failed:", err);
  process.exit(1);
});
