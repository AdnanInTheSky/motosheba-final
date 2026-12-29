// src/lib/integrations/provider-adapter.ts — Simulated bank/insurer partner adapter
import { utcNow } from '../serializers';

export class SimulatedProviderAdapter {
  provider: Record<string, any>;

  constructor(providerDoc?: Record<string, any> | null) {
    this.provider = providerDoc || {};
  }

  get isSimulated(): boolean {
    return true;
  }

  async submitApplication(_application: Record<string, any>) {
    const ts36 = Date.now().toString(36).toUpperCase();
    const name = this.provider.name || 'Simulated Partner';
    return {
      externalRef: `SIM-${ts36}`,
      status: 'under_review',
      isSimulated: true,
      message: `Submitted to ${name} (Simulated Sandbox — no live bank/insurer API call).`,
      submittedAt: utcNow(),
    };
  }

  async checkStatus(externalRef: string) {
    return {
      externalRef,
      status: 'under_review',
      isSimulated: true,
      message: 'Simulated partner status check.',
    };
  }
}

export function getProviderAdapter(providerDoc?: Record<string, any> | null) {
  return new SimulatedProviderAdapter(providerDoc);
}
