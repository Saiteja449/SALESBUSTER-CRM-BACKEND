/**
 * Finds the active organization-level WhatsApp line across tenant, master, and default DB models.
 */
export const findActiveWhatsAppAccount = async (
  models,
  organizationId,
  _options = {}
) => {
  const accountModels = [...new Set(models.filter(Boolean))];
  const queries = [
    { organizationId, userId: null, status: { $in: ["connected", "syncing"] } },
  ];

  for (const Model of accountModels) {
    for (const query of queries) {
      const account = await Model.findOne(query)
        .sort({ updatedAt: -1 })
        .lean();
      if (account) return account;
    }
  }
  return null;
};
