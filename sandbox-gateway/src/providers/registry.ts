import { DaytonaAdapter } from './daytonaAdapter.js';
import { E2BAdapter } from './e2bAdapter.js';
import { ModalAdapter } from './modalAdapter.js';
import type { SandboxProviderAdapter, SandboxProviderId } from './types.js';

const adapters: Record<SandboxProviderId, SandboxProviderAdapter> = {
  daytona: new DaytonaAdapter(),
  e2b: new E2BAdapter(),
  modal: new ModalAdapter(),
};

export function getProviderAdapter(providerId: string): SandboxProviderAdapter {
  const key = providerId.trim().toLowerCase() as SandboxProviderId;
  const adapter = adapters[key];
  if (!adapter) {
    throw new Error(`Provedor de sandbox desconhecido: ${providerId}`);
  }
  if (!adapter.isConfigured()) {
    throw new Error(
      `Provedor ${adapter.label} não está configurado no serviço Sandbox Gateway (verifique as variáveis de ambiente no servidor).`
    );
  }
  return adapter;
}

export function listProviderMetadata(): Array<{
  id: SandboxProviderId;
  label: string;
  priority: number;
  configured: boolean;
}> {
  return Object.values(adapters)
    .sort((a, b) => a.priority - b.priority)
    .map((a) => ({
      id: a.id,
      label: a.label,
      priority: a.priority,
      configured: a.isConfigured(),
    }));
}
