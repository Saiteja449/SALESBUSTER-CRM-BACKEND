import dotenv from "dotenv";
import mongoose from "mongoose";
import connectDB from "../configs/db.js";
import { getMasterModels } from "../services/tenantManager.js";

dotenv.config();

async function run() {
  await connectDB();
  const { Organization } = getMasterModels();

  const res = await Organization.updateMany(
    {},
    {
      $set: {
        "featureFlags.custom_fields_enabled": true,
        "featureFlags.custom_field_builder_enabled": true,
        "featureFlags.dynamic_layouts_enabled": true,
        "featureFlags.conditional_fields_enabled": true,
        "featureFlags.formula_fields_enabled": true,
        "featureFlags.custom_objects_enabled": true,
        "featureFlags.ai_field_extraction_enabled": true,
        "featureFlags.industry_templates_enabled": true,
      },
    }
  );

  console.log(
    `[enableCustomFieldsForExistingOrgs] matched=${res.matchedCount} modified=${res.modifiedCount}`
  );
  await mongoose.connection.close();
}

run().catch((err) => {
  console.error("[enableCustomFieldsForExistingOrgs] failed:", err.message);
  process.exit(1);
});
