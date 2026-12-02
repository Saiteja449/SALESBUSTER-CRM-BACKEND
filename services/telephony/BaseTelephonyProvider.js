/**
 * Base interface for modular Cloud Telephony providers (Exotel, etc.).
 * New providers implement these methods so CRM controllers & IVR logic remain provider-agnostic.
 */
export class BaseTelephonyProvider {
  constructor(name = "base") {
    this.name = name;
  }

  async initiateClickToCall(_params) {
    throw new Error(`${this.name}: initiateClickToCall() not implemented`);
  }

  parseInboundWebhook(_payload = {}, _query = {}) {
    throw new Error(`${this.name}: parseInboundWebhook() not implemented`);
  }

  parseStatusWebhook(_payload = {}, _query = {}) {
    throw new Error(`${this.name}: parseStatusWebhook() not implemented`);
  }

  buildPassthruResponse(_routingResult) {
    throw new Error(`${this.name}: buildPassthruResponse() not implemented`);
  }
}

export default BaseTelephonyProvider;
