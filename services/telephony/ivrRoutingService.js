/**
 * IVR Routing Engine (Add-On Module)
 * Supports:
 * - lead_owner: Routes to the lead's assigned executive
 * - round_robin: Cycles through eligible executives using IvrConfig.roundRobinCursor
 * - available: Routes to executives with callAvailability === "available"
 * - team: Routes to all active members of the target team/department
 * - Backup fallback if primary target has no reachable executive or does not answer
 */

async function resolveCandidatesForTarget({ targetType, targetId, department, tenantModels, lead }) {
  const { User, Team } = tenantModels;
  const activeFilter = { status: "active", phone: { $exists: true, $ne: "" } };

  if (targetType === "executive" && targetId) {
    const exec = await User.findOne({ _id: targetId, ...activeFilter }).lean();
    return exec ? [exec] : [];
  }

  if (targetType === "team" && targetId && Team) {
    const team = await Team.findById(targetId).lean();
    if (team && Array.isArray(team.memberIds) && team.memberIds.length > 0) {
      return await User.find({ _id: { $in: team.memberIds }, ...activeFilter }).lean();
    }
  }

  const dept = department || (targetType === "department" ? targetId : "");
  if (dept) {
    return await User.find({ department: dept, ...activeFilter }).lean();
  }

  // Default fallback: any active executive with a phone number
  const allExecs = await User.find(activeFilter).lean();
  if (lead?.assignedTo) {
    const owner = allExecs.find((u) => String(u._id) === String(lead.assignedTo));
    if (owner) return [owner, ...allExecs.filter((u) => String(u._id) !== String(lead.assignedTo))];
  }
  return allExecs;
}

function selectByStrategy({ candidates, strategy, lead, ivrConfig }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return { selected: [], nextCursor: null };

  if (strategy === "lead_owner" && lead?.assignedTo) {
    const owner = candidates.find((u) => String(u._id) === String(lead.assignedTo));
    if (owner) return { selected: [owner], nextCursor: null };
  }

  if (strategy === "available") {
    const available = candidates.filter((u) => (u.callAvailability || "available") === "available");
    return { selected: available.length > 0 ? available : candidates, nextCursor: null };
  }

  if (strategy === "round_robin") {
    const cursor = Number(ivrConfig?.roundRobinCursor || 0) % candidates.length;
    const picked = candidates[cursor];
    return { selected: picked ? [picked] : [candidates[0]], nextCursor: cursor + 1 };
  }

  // "team" or fallback: return all candidates (CallerDesk dials sequentially/simultaneously)
  return { selected: candidates, nextCursor: null };
}

export async function resolveIvrRoute({
  organizationId,
  tenantModels,
  lead = null,
  digits = "",
  isBackupAttempt = false,
}) {
  const { IvrConfig } = tenantModels;
  const ivrConfig = await IvrConfig.findOne({ organizationId });

  if (!ivrConfig || !ivrConfig.enabled) {
    return { enabled: false, action: "direct" };
  }

  const cleanDigit = String(digits || "").trim();
  const options = Array.isArray(ivrConfig.options) ? ivrConfig.options : [];

  // If no digit pressed yet and options exist, instruct provider to gather DTMF
  if (!cleanDigit && options.length > 0) {
    return {
      enabled: true,
      action: "gather",
      greetingText: ivrConfig.greetingText,
      greetingAudioUrl: ivrConfig.greetingAudioUrl,
      timeoutSeconds: ivrConfig.timeoutSeconds || 8,
      options: options.map((o) => ({ digit: o.digit, label: o.label })),
    };
  }

  const matchedOption = options.find((o) => String(o.digit).trim() === cleanDigit) || options[0] || null;
  if (!matchedOption) {
    return { enabled: true, action: "direct", ivrSelection: null };
  }

  const useBackup = isBackupAttempt && matchedOption.backupTargetType && matchedOption.backupTargetType !== "none";
  const targetType = useBackup ? matchedOption.backupTargetType : matchedOption.targetType;
  const targetId = useBackup ? matchedOption.backupTargetId : matchedOption.targetId;

  const candidates = await resolveCandidatesForTarget({
    targetType,
    targetId,
    department: matchedOption.department,
    tenantModels,
    lead,
  });

  const { selected, nextCursor } = selectByStrategy({
    candidates,
    strategy: useBackup ? "team" : matchedOption.routingStrategy,
    lead,
    ivrConfig,
  });

  if (nextCursor !== null) {
    ivrConfig.roundRobinCursor = nextCursor;
    await ivrConfig.save().catch(() => {});
  }

  return {
    enabled: true,
    action: selected.length > 0 ? "connect" : "reject",
    executives: selected,
    targetPhones: selected.map((u) => u.phone).filter(Boolean),
    routedToBackup: useBackup,
    ivrSelection: {
      digit: matchedOption.digit,
      label: matchedOption.label,
      department: matchedOption.department || "",
      routingStrategy: matchedOption.routingStrategy || "lead_owner",
      routedToBackup: useBackup,
    },
  };
}

export default { resolveIvrRoute };
