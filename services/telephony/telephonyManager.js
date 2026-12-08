import CallerDeskProvider from "./CallerDeskProvider.js";

export function getTelephonyProvider(config = {}) {
  const providerName = String(config?.provider || "callerdesk").toLowerCase().trim();
  switch (providerName) {
    case "callerdesk":
    default:
      return new CallerDeskProvider(config);
  }
}

export default getTelephonyProvider;
