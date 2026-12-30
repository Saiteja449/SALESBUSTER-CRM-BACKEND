import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import {
  getFeatureFlags,
  updateFeatureFlags,
  getFieldTypes,
  seedObjects,
  listObjects,
  createCustomObject,
  listGroups,
  createGroup,
  listProperties,
  createProperty,
  updateProperty,
  archiveProperty,
  restoreProperty,
  getPropertyDependencies,
  getRecordValues,
  updateRecordValues,
  listConditions,
  createCondition,
  evaluateRules,
  setFieldPermission,
  validateFormula,
  listTemplates,
  installTemplate,
  getHistory,
  getDataQuality,
  listLayouts,
  saveLayout,
  duplicateProperty,
  updateGroup,
  addPropertyOption,
  renamePropertyOption,
  bulkUpdateRecordValues,
  listSavedViews,
  createSavedView,
  deleteSavedView,
  exportObjectCsv,
  previewTemplateVariables,
  listCustomObjectRecords,
  createCustomObjectRecord,
  createObjectAssociation,
  listObjectAssociations,
  extractCustomFieldsFromTranscript,
  aggregateCustomFieldReport,
} from "../controllers/customFieldController.js";

const router = express.Router();

router.use(protect);

// Feature Flags & Registry
router.get("/flags", getFeatureFlags);
router.put("/flags", updateFeatureFlags);
router.get("/field-types", getFieldTypes);
router.post("/objects/seed", seedObjects);
router.get("/objects", listObjects);
router.post("/objects", createCustomObject);

// Groups
router.get("/groups", listGroups);
router.post("/groups", createGroup);

// Properties
router.get("/properties", listProperties);
router.post("/properties", createProperty);
router.put("/properties/:id", updateProperty);
router.post("/properties/:id/archive", archiveProperty);
router.post("/properties/:id/restore", restoreProperty);
router.get("/properties/:id/dependencies", getPropertyDependencies);

// Record Values
router.get("/records/:objectKey/:recordId", getRecordValues);
router.patch("/records/:objectKey/:recordId", updateRecordValues);

// Conditional Logic, Permissions & Formulas
router.get("/conditions", listConditions);
router.post("/conditions", createCondition);
router.post("/conditions/evaluate", evaluateRules);
router.put("/permissions", setFieldPermission);
router.post("/formulas/validate", validateFormula);

// Layouts
router.get("/layouts", listLayouts);
router.post("/layouts", saveLayout);

// Industry Templates, History & Data Quality
router.get("/templates", listTemplates);
router.post("/templates/:templateKey/install", installTemplate);
router.get("/history", getHistory);
router.get("/data-quality", getDataQuality);

// Wave 2: Duplicate, Groups, Options, Bulk Update, Saved Views, Export & Template Variables
router.post("/properties/:id/duplicate", duplicateProperty);
router.put("/groups/:id", updateGroup);
router.post("/properties/:id/options", addPropertyOption);
router.put("/options/:optionId", renamePropertyOption);
router.post("/records/:objectKey/bulk-update", bulkUpdateRecordValues);
router.get("/views", listSavedViews);
router.post("/views", createSavedView);
router.delete("/views/:id", deleteSavedView);
router.get("/export/:objectKey", exportObjectCsv);
router.post("/templates/preview-variables", previewTemplateVariables);

// Wave 3: Custom Object Records, Associations, AI Transcript Extraction & Reports
router.get("/custom-objects/:objectKey/records", listCustomObjectRecords);
router.post("/custom-objects/:objectKey/records", createCustomObjectRecord);
router.get("/associations", listObjectAssociations);
router.post("/associations", createObjectAssociation);
router.post("/ai/extract-from-transcript", extractCustomFieldsFromTranscript);
router.get("/reports/:objectKey/aggregate", aggregateCustomFieldReport);

export default router;
