export const getSubscriptionExpiry = (organization, now = Date.now()) => {
  if (!organization || organization.accountType === "guest") return null;

  const { isTrial, trialEndsAt, subscriptionEndDate } = organization;
  const endDate = isTrial ? trialEndsAt ?? subscriptionEndDate : subscriptionEndDate;
  const endTime = endDate ? new Date(endDate).getTime() : NaN;
  if (!Number.isFinite(endTime) || endTime > now) return null;

  if (isTrial) {
    return {
      success: false,
      subscriptionExpired: true,
      code: "TRIAL_EXPIRED",
      message: "Your 3-day free trial has expired. Please upgrade to a paid plan to continue.",
    };
  }

  const formattedDate = new Date(endDate).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  return {
    success: false,
    subscriptionExpired: true,
    code: "SUBSCRIPTION_EXPIRED",
    message: `Your organization's subscription expired on ${formattedDate}. Please contact SalesBuster administrator to renew.`,
  };
};
