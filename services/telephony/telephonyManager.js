import ExotelProvider from "./ExotelProvider.js";

export function getTelephonyProvider(config = {}) {
  const providerName = String(config?.provider || "exotel").toLowerCase().trim();
  switch (providerName) {
    case "exotel":
    default:
      return new ExotelProvider(config);
  }
}

export default getTelephonyProvider;
