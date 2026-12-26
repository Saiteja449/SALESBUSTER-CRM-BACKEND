import dotenv from "dotenv";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";

dotenv.config();

const parseArg = (prefix) => {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : "";
};

const fixIndexesForTenantDb = async (tenantDbName) => {
  const { TelecallerAnalytics } = getTenantModels(tenantDbName);
  const collection = TelecallerAnalytics.collection;

  let indexes = [];
  try {
    indexes = await collection.indexes();
  } catch (err) {
    if (err.code === 26 || err.codeName === "NamespaceNotFound") {
      console.log(`[${tenantDbName}] Collection telecalleranalytics does not exist yet — skipping.`);
      return { tenantDbName, skipped: true, updated: false };
    }
    throw err;
  }

  const existing = indexes.find((idx) => idx.name === "salespersonId_1_date_1");
  const isAlreadyCorrect =
    existing &&
    existing.unique === true &&
    existing.partialFilterExpression?.salespersonId?.$type === "objectId";

  if (isAlreadyCorrect) {
    console.log(`[${tenantDbName}] Index salespersonId_1_date_1 is already up to date.`);
    return { tenantDbName, skipped: false, updated: false };
  }

  // Check for duplicate (salespersonId, date) docs with ObjectId salespersonId before creating unique index
  const duplicates = await collection
    .aggregate([
      { $match: { salespersonId: { $type: "objectId" } } },
      {
        $group: {
          _id: { salespersonId: "$salespersonId", date: "$date" },
          count: { $sum: 1 },
          ids: { $push: "$_id" },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: 5 },
    ])
    .toArray();

  if (duplicates.length > 0) {
    console.warn(
      `[${tenantDbName}] Found ${duplicates.length}+ duplicate (salespersonId, date) group(s) — skipping unique index creation until deduped:`,
      JSON.stringify(duplicates.map((d) => ({ ...d._id, count: d.count })))
    );
    return { tenantDbName, skipped: true, updated: false, hasDuplicates: true };
  }

  if (existing) {
    try {
      await collection.dropIndex("salespersonId_1_date_1");
      console.log(`[${tenantDbName}] Dropped conflicting index: salespersonId_1_date_1`);
    } catch (dropErr) {
      if (dropErr.code === 27 || dropErr.codeName === "IndexNotFound") {
        console.log(`[${tenantDbName}] Legacy index already absent.`);
      } else {
        throw dropErr;
      }
    }
  }

  await collection.createIndex(
    { salespersonId: 1, date: 1 },
    {
      unique: true,
      name: "salespersonId_1_date_1",
      partialFilterExpression: { salespersonId: { $type: "objectId" } },
    }
  );

  const updatedIndexes = await collection.indexes();
  console.log(
    `[${tenantDbName}] Recreated salespersonId_1_date_1. Current indexes:`,
    updatedIndexes.map((i) => i.name).join(", ")
  );

  return { tenantDbName, skipped: false, updated: true };
};

async function main() {
  const cliUri = parseArg("--uri=");
  const cliDb = parseArg("--db=");
  const mongoUri = cliUri || process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error(
      "MONGODB_URI_BETA or MONGODB_URI is not set in .env (or pass --uri=<mongodb-uri>)."
    );
  }

  await mongoose.connect(mongoUri);
  console.log("[FixTelecallerIndexes] Connected to MongoDB");

  let targetDbs = [];
  if (cliDb) {
    targetDbs = [cliDb];
  } else {
    const { Organization } = getMasterModels();
    const orgs = await Organization.find({
      tenantDbName: { $exists: true, $nin: ["", null] },
    })
      .select("name tenantDbName")
      .lean();

    targetDbs = [...new Set(orgs.map((o) => o.tenantDbName).filter(Boolean))];
  }

  console.log(`[FixTelecallerIndexes] Processing ${targetDbs.length} tenant database(s)...`);

  let updatedCount = 0;
  let duplicateDbCount = 0;
  let errorCount = 0;

  for (const dbName of targetDbs) {
    try {
      const res = await fixIndexesForTenantDb(dbName);
      if (res.updated) updatedCount++;
      if (res.hasDuplicates) duplicateDbCount++;
    } catch (err) {
      errorCount++;
      console.error(`[${dbName}] Failed:`, err.message);
    }
  }

  console.log(
    `[FixTelecallerIndexes] Done. Processed=${targetDbs.length}, Updated=${updatedCount}, DuplicateBlocked=${duplicateDbCount}, Errors=${errorCount}`
  );

  await mongoose.disconnect();
  if (errorCount > 0 || duplicateDbCount > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error("[FixTelecallerIndexes] Fatal error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
