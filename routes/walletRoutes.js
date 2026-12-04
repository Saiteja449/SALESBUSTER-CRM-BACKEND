import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import { getWalletSummary, getWalletTransactions } from "../controllers/walletController.js";

const router = express.Router();

router.get("/summary", protect, getWalletSummary);
router.get("/transactions", protect, getWalletTransactions);

export default router;
