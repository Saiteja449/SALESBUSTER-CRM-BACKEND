import express from "express";
import multer from "multer";
import fs from "fs";
import {
  getCollectionsMeta,
  getCollectionsSettings,
  updateCollectionsSettings,
  getCustomerCollectionDetails,
  updateCustomerCollectionDetails,
  recordPayment,
  recordBalanceAdjustment,
  createCollectionFollowup,
  updateCollectionFollowup,
  previewCollectionsImport,
  commitCollectionsImport,
  getCollectionPerformanceReport,
} from "../controllers/collectionController.js";
import { protect, requireCrmAccount } from "../middleware/authMiddleware.js";
import { validateRequest } from "../middleware/validateRequest.js";
import {
  updateCollectionDetailsSchema,
  recordPaymentSchema,
  recordAdjustmentSchema,
  createCollectionFollowupSchema,
  updateCollectionFollowupSchema,
} from "../schemas/collectionSchemas.js";

const router = express.Router();

const uploadDir = "uploads/";
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const excelMulter = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => {
      const sanitized = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, "_");
      cb(null, `col-${Date.now()}-${sanitized}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowedExt = /\.(xlsx|xls|csv)$/i.test(file.originalname);
    if (allowedExt) cb(null, true);
    else cb(new Error("Invalid file type. Only .xlsx, .xls, and .csv files are permitted."));
  },
});

const handleExcelUpload = (req, res, next) => {
  excelMulter.single("file")(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next();
  });
};

router.use(protect);
router.use(requireCrmAccount);

router.get("/meta", getCollectionsMeta);
router.get("/settings", getCollectionsSettings);
router.put("/settings", updateCollectionsSettings);

// Reports
router.get("/reports/performance", getCollectionPerformanceReport);

// Excel Import
router.post("/import/preview", handleExcelUpload, previewCollectionsImport);
router.post("/import/commit", commitCollectionsImport);

// Customer-level collection details, payments, adjustments & follow-ups
router
  .route("/leads/:leadId")
  .get(getCustomerCollectionDetails)
  .put(validateRequest(updateCollectionDetailsSchema), updateCustomerCollectionDetails);

router.post(
  "/leads/:leadId/payments",
  validateRequest(recordPaymentSchema),
  recordPayment
);

router.post(
  "/leads/:leadId/adjustments",
  validateRequest(recordAdjustmentSchema),
  recordBalanceAdjustment
);

router.post(
  "/leads/:leadId/followups",
  validateRequest(createCollectionFollowupSchema),
  createCollectionFollowup
);

router.put(
  "/followups/:followupId",
  validateRequest(updateCollectionFollowupSchema),
  updateCollectionFollowup
);

export default router;
