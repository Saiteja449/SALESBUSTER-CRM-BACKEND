import dotenv from "dotenv";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";

dotenv.config();

const parseArg = (prefix) => {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : "";
};

const hasFlag = (flag) => process.argv.includes(flag);

const resolveOrg = async ({ cliDb, cliEmail }) => {
  const { Organization, AuthUser } = getMasterModels();

  if (cliDb) {
    const org = await Organization.findOne({ tenantDbName: cliDb }).lean();
    if (!org) {
      return { organizationId: null, tenantDbName: cliDb, name: cliDb };
    }
    return {
      organizationId: org._id,
      tenantDbName: org.tenantDbName,
      name: org.name,
    };
  }

  if (cliEmail) {
    const normalizedEmail = cliEmail.toLowerCase();
    let org = await Organization.findOne({ email: normalizedEmail }).lean();

    if (!org && AuthUser) {
      const authUser = await AuthUser.findOne({ email: normalizedEmail }).lean();
      if (authUser?.organizationId) {
        org = await Organization.findById(authUser.organizationId).lean();
      }
    }

    if (!org || !org.tenantDbName) {
      throw new Error(`Could not find an organization/tenant DB for email: ${cliEmail}`);
    }

    return {
      organizationId: org._id,
      tenantDbName: org.tenantDbName,
      name: org.name,
    };
  }

  throw new Error("Provide either --db=<tenantDbName> or --email=<orgOrUserEmail>.");
};

async function main() {
  const cliUri = parseArg("--uri=");
  const cliDb = parseArg("--db=");
  const cliEmail = parseArg("--email=");
  const dryRun = hasFlag("--dry-run");
  const includeContacts = hasFlag("--include-contacts");

  const mongoUri = cliUri || process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error(
      "MONGODB_URI_BETA or MONGODB_URI is not set in .env (or pass --uri=<mongodb-uri>)."
    );
  }

  await mongoose.connect(mongoUri);
  console.log("[ClearInstagramMessages] Connected to MongoDB");

  const target = await resolveOrg({ cliDb, cliEmail });
  console.log(
    `[ClearInstagramMessages] Target org="${target.name}", db="${target.tenantDbName}", orgId="${target.organizationId || "all-in-db"}", dryRun=${dryRun}, includeContacts=${includeContacts}`
  );

  const { InstagramMessage, InstagramContact, Conversation } = getTenantModels(target.tenantDbName);
  const filter = target.organizationId ? { organizationId: target.organizationId } : {};
  const convFilter = {
    $or: [
      { channel: { $in: ["instagram", "instagram_dm", "instagram_comment"] } },
      { instagramContactId: { $exists: true, $ne: null } },
      { instagramIgsid: { $exists: true, $nin: ["", null] } },
    ],
  };

  const messageCount = await InstagramMessage.countDocuments(filter);
  const byTrigger = await InstagramMessage.aggregate([
    { $match: filter },
    { $group: { _id: "$triggerSource", count: { $sum: 1 } } },
  ]);
  const contactCount = await InstagramContact.countDocuments(filter);
  const convCount = Conversation ? await Conversation.countDocuments(convFilter) : 0;

  console.log(`[ClearInstagramMessages] InstagramMessage count: ${messageCount}`);
  if (byTrigger.length > 0) {
    console.log(
      "[ClearInstagramMessages] Breakdown by triggerSource:",
      byTrigger.map((t) => `${t._id || "unknown"}=${t.count}`).join(", ")
    );
  }
  console.log(`[ClearInstagramMessages] InstagramContact count: ${contactCount}`);
  console.log(`[ClearInstagramMessages] Instagram Conversation count: ${convCount}`);

  if (dryRun) {
    console.log("[ClearInstagramMessages] Dry run complete — nothing deleted.");
    await mongoose.disconnect();
    return;
  }

  const msgDeleteRes = await InstagramMessage.deleteMany(filter);
  console.log(
    `[ClearInstagramMessages] Deleted ${msgDeleteRes.deletedCount ?? 0} InstagramMessage document(s).`
  );

  if (includeContacts) {
    const contactDeleteRes = await InstagramContact.deleteMany(filter);
    console.log(
      `[ClearInstagramMessages] Deleted ${contactDeleteRes.deletedCount ?? 0} InstagramContact document(s).`
    );
    if (Conversation) {
      const convDeleteRes = await Conversation.deleteMany(convFilter);
      console.log(
        `[ClearInstagramMessages] Deleted ${convDeleteRes.deletedCount ?? 0} Instagram Conversation document(s).`
      );
    }
  } else {
    console.log(
      "[ClearInstagramMessages] Kept InstagramContact and Conversation documents (pass --include-contacts to delete them too)."
    );
  }

  console.log("[ClearInstagramMessages] Done.");
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("[ClearInstagramMessages] Error:", err.message || err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
