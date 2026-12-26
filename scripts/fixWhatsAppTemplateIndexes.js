import dotenv from "dotenv";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";

dotenv.config();

const parseArg = (prefix) => {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : "";
};

const fixIndexesForTenantDb = async (tenantDbName) => {
  const { WhatsAppTemplate } = getTenantModels(tenantDbName);
  const collection = WhatsAppTemplate.collection;

  let indexes = [];
  try {
    indexes = await collection.indexes();
  } catch (err) {
    // Collection doesn't exist yet (NamespaceNotFound)
    if (err.code === 26 || err.codeName === "NamespaceNotFound") {
      console.log(`[${tenantDbName}] Collection whatsapptemplates does not exist yet — skipping.`);
      return { tenantDbName, skipped: true, droppedLegacy: false };
    }
    throw err;
  }

  const hasLegacyIndex = indexes.some((idx) => idx.name === "name_1_language_1");
  let droppedLegacy = false;

  if (hasLegacyIndex) {
    try {
      await collection.dropIndex("name_1_language_1");
      droppedLegacy = true;
      console.log(`[${tenantDbName}] Dropped legacy index: name_1_language_1`);
    } catch (dropErr) {
      if (dropErr.code === 27 || dropErr.codeName === "IndexNotFound") {
        console.log(`[${tenantDbName}] Legacy index already absent.`);
      } else {
        throw dropErr;
      }
    }
  } else {
    console.log(`[${tenantDbName}] Legacy index name_1_language_1 not found.`);
  }

  // Ensure new WABA-scoped indexes exist
  await collection.createIndex(
    { wabaId: 1, name: 1, language: 1 },
    { unique: true, name: "wabaId_1_name_1_language_1" }
  );
  await collection.createIndex(
    { wabaId: 1, isActive: 1, status: 1 },
    { name: "wabaId_1_isActive_1_status_1" }
  );

  const updatedIndexes = await collection.indexes();
  console.log(
    `[${tenantDbName}] Current indexes:`,
    updatedIndexes.map((i) => i.name).join(", ")
  );

  return { tenantDbName, skipped: false, droppedLegacy };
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
  console.log("[FixTemplateIndexes] Connected to MongoDB");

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

  console.log(`[FixTemplateIndexes] Processing ${targetDbs.length} tenant database(s)...`);

  let droppedCount = 0;
  let errorCount = 0;

  for (const dbName of targetDbs) {
    try {
      const res = await fixIndexesForTenantDb(dbName);
      if (res.droppedLegacy) droppedCount++;
    } catch (err) {
      errorCount++;
      console.error(`[${dbName}] Failed:`, err.message);
    }
  }

  console.log(
    `[FixTemplateIndexes] Done. Processed=${targetDbs.length}, LegacyDropped=${droppedCount}, Errors=${errorCount}`
  );

  await mongoose.disconnect();
  if (errorCount > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error("[FixTemplateIndexes] Fatal error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
