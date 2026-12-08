import { handleInboundCallWebhook } from "../services/telephony/telephonyService.js";

export const getIvrConfig = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { IvrConfig } = req.tenantModels;
    const config = await IvrConfig.findOne({ organizationId }).lean();

    return res.status(200).json({
      success: true,
      data: config || {
        enabled: false,
        greetingText: "Welcome. Press 1 for Sales, Press 2 for Support, Press 3 for Accounts.",
        greetingAudioUrl: "",
        timeoutSeconds: 8,
        maxRetries: 2,
        options: [],
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load IVR config" });
  }
};

export const upsertIvrConfig = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { IvrConfig } = req.tenantModels;
    const {
      enabled = false,
      greetingText = "",
      greetingAudioUrl = "",
      timeoutSeconds = 8,
      maxRetries = 2,
      options = [],
    } = req.body || {};

    const cleanOptions = Array.isArray(options)
      ? options
          .filter((o) => o && o.digit && o.label)
          .map((o) => ({
            digit: String(o.digit).trim(),
            label: String(o.label).trim(),
            department: String(o.department || "").trim(),
            targetType: o.targetType || "executive",
            targetId: String(o.targetId || "").trim(),
            routingStrategy: o.routingStrategy || "lead_owner",
            backupTargetType: o.backupTargetType || "none",
            backupTargetId: String(o.backupTargetId || "").trim(),
          }))
      : [];

    const seenDigits = new Set();
    for (const opt of cleanOptions) {
      if (seenDigits.has(opt.digit)) {
        return res.status(400).json({
          success: false,
          message: `Duplicate IVR keypad digit '${opt.digit}' is not allowed.`,
        });
      }
      seenDigits.add(opt.digit);
      const hasDest =
        opt.targetType === "department" ? Boolean(opt.department || opt.targetId) : Boolean(opt.targetId);
      if (!hasDest) {
        return res.status(400).json({
          success: false,
          message: `IVR option '${opt.label}' (Key ${opt.digit}) must have a routing destination.`,
        });
      }
    }

    const saved = await IvrConfig.findOneAndUpdate(
      { organizationId },
      {
        $set: {
          organizationId,
          enabled: Boolean(enabled),
          greetingText: String(greetingText || "").trim(),
          greetingAudioUrl: String(greetingAudioUrl || "").trim(),
          timeoutSeconds: Math.min(30, Math.max(3, parseInt(timeoutSeconds, 10) || 8)),
          maxRetries: Math.min(5, Math.max(1, parseInt(maxRetries, 10) || 2)),
          options: cleanOptions,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean();

    return res.status(200).json({ success: true, data: saved });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to save IVR config" });
  }
};

export const getIvrReports = async (req, res) => {
  try {
    const { CallRecord } = req.tenantModels;
    const { startDate, endDate } = req.query || {};
    const match = { "ivrSelection.digit": { $exists: true, $ne: "" } };
    if (startDate || endDate) {
      match.calledAt = {};
      if (startDate) {
        const s = new Date(startDate);
        if (!Number.isNaN(s.getTime())) match.calledAt.$gte = s;
      }
      if (endDate) {
        const e = new Date(`${endDate}T23:59:59.999Z`);
        if (!Number.isNaN(e.getTime())) match.calledAt.$lte = e;
      }
      if (!Object.keys(match.calledAt).length) delete match.calledAt;
    }

    const breakdown = await CallRecord.aggregate([
      { $match: match },
      {
        $group: {
          _id: {
            digit: "$ivrSelection.digit",
            label: "$ivrSelection.label",
            department: "$ivrSelection.department",
          },
          totalCalls: { $sum: 1 },
          answeredCalls: {
            $sum: { $cond: [{ $eq: ["$callStatus", "connected"] }, 1, 0] },
          },
          missedCalls: {
            $sum: { $cond: [{ $eq: ["$callStatus", "missed"] }, 1, 0] },
          },
          backupRoutedCalls: {
            $sum: { $cond: [{ $eq: ["$ivrSelection.routedToBackup", true] }, 1, 0] },
          },
          avgDurationSeconds: { $avg: "$duration" },
        },
      },
      { $sort: { "_id.digit": 1 } },
    ]);

    return res.status(200).json({
      success: true,
      data: breakdown.map((b) => ({
        digit: b._id.digit,
        label: b._id.label,
        department: b._id.department,
        totalCalls: b.totalCalls,
        answeredCalls: b.answeredCalls,
        missedCalls: b.missedCalls,
        backupRoutedCalls: b.backupRoutedCalls,
        avgDurationSeconds: Math.round(b.avgDurationSeconds || 0),
      })),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to generate IVR reports" });
  }
};

export const ivrDtmfWebhook = async (req, res) => {
  try {
    const providerName = req.params.provider || "callerdesk";
    const result = await handleInboundCallWebhook({
      providerName,
      payload: req.body || {},
      query: req.query || {},
      headers: req.headers || {},
    });
    return res.status(result.status || 200).json(result);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
