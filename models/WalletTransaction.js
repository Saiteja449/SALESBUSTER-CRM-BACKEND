import mongoose from "mongoose";

const walletTransactionSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["credit", "debit"],
      required: true,
      index: true,
    },
    category: {
      type: String,
      enum: [
        "package_quarterly",
        "package_yearly",
        "wallet_recharge",
        "admin_adjustment",
        "ai_usage",
      ],
      required: true,
      index: true,
    },
    amountInr: {
      type: Number,
      required: true,
      min: 0,
    },
    providerCostInr: { type: Number, default: 0, min: 0 },
    grossMarginInr: { type: Number, default: 0 },
    balanceBeforeInr: {
      type: Number,
      required: true,
      default: 0,
    },
    balanceAfterInr: {
      type: Number,
      required: true,
      default: 0,
    },
    model: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    feature: {
      type: String,
      default: "",
      trim: true,
      index: true,
    },
    inputTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    outputTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    orderId: {
      type: String,
      default: "",
      trim: true,
    },
    description: {
      type: String,
      default: "",
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true }
);

walletTransactionSchema.index({ organizationId: 1, createdAt: -1 });
walletTransactionSchema.index(
  { orderId: 1, category: 1 },
  {
    unique: true,
    partialFilterExpression: { orderId: { $type: "string", $gt: "" } },
  }
);

walletTransactionSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform: function (doc, ret) {
    ret.id = ret._id.toString();
    if (ret.organizationId) ret.organizationId = ret.organizationId.toString();
    delete ret._id;
  },
});

export { walletTransactionSchema };
const WalletTransaction = mongoose.model("WalletTransaction", walletTransactionSchema);
export default WalletTransaction;
