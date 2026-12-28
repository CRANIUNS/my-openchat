import {
  ThemePreference,
  VoiceEngineMode,
  type AppSettings,
  type Conversation,
} from '../types/openchat';

const SETTINGS_KEY = 'openchat_settings_v1';
const LEGACY_CONVERSATIONS_KEY = 'openchat_conversations_v1';
const THEME_KEY = 'openchat_theme';

export interface PublicEnvDefaults {
  baseUrl?: string;
  postgrestUrl?: string;
  objectStoragePublicBaseUrl?: string;
  sandboxGatewayUrl?: string;
}

export function getDefaultSettings(env: PublicEnvDefaults | string = ''): AppSettings {
  const envObj: PublicEnvDefaults =
    typeof env === 'string' ? { baseUrl: env } : env;

  return {
    baseUrl: envObj.baseUrl || '',
    apiKey: '',
    persistApiKey: true,
    persistHistory: true,
    defaultModel: 'auto',
    onlyAvailableModels: true,
    systemPrompt: '',
    temperature: 0.7,
    maxTokens: null,
    topP: 1,
    frequencyPenalty: 0,
    presencePenalty: 0,
    stream: true,
    imageModel: '',
    imageSize: '1024x1024',
    searchModel: '',
    searchMaxResults: 5,
    sttMode: VoiceEngineMode.API,
    sttModel: '',
    sttLanguage: 'pt',
    ttsMode: VoiceEngineMode.API,
    ttsModel: '',
    ttsVoice: 'alloy',
    ttsSpeed: 1,
    ttsVolume: 1,
    ttsAutoRead: false,
    theme: ThemePreference.SYSTEM,
    postgrestUrl: envObj.postgrestUrl || '',
    objectStorageUploadEndpoint: '',
    objectStoragePublicBaseUrl: envObj.objectStoragePublicBaseUrl || '',
    globalMemoryEnabled: true,
    autoSuggestMemories: false,
    maxContextTokens: 8000,
    recentMessagesToKeep: 8,
    autoSummarize: true,
    summarizationModel: '',
    sandboxGatewayUrl: envObj.sandboxGatewayUrl || '',
    sandboxGatewayToken: '',
    sandboxDefaultProvider: 'daytona',
    sandboxAgentEnabled: true,
    sandboxRestrictNetwork: false,
    sandboxTimeoutSec: 60,
    sandboxIdleTimeoutMin: 15,
    sandboxRequireApproval: true,
  };
}

export function loadSettings(env: PublicEnvDefaults | string = ''): AppSettings {
  const defaults = getDefaultSettings(env);
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...defaults,
      ...parsed,
      apiKey: parsed.persistApiKey === false ? '' : parsed.apiKey ?? '',
      sandboxGatewayToken:
        parsed.persistApiKey === false ? '' : parsed.sandboxGatewayToken ?? '',
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    const toStore: AppSettings = settings.persistApiKey
      ? settings
      : { ...settings, apiKey: '', sandboxGatewayToken: '' };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(toStore));
    applyThemePreference(settings.theme);
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLegacyLocalStorageConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(LEGACY_CONVERSATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Conversation[]) : [];
  } catch {
    return [];
  }
}

export function clearLegacyLocalStorageConversations(): void {
  try {
    localStorage.removeItem(LEGACY_CONVERSATIONS_KEY);
  } catch {
    // Ignore
  }
}

export function applyThemePreference(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  try {
    if (theme === ThemePreference.SYSTEM) {
      localStorage.removeItem(THEME_KEY);
      const prefersDark =
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.classList.toggle('dark', prefersDark);
    } else {
      localStorage.setItem(THEME_KEY, theme);
      document.documentElement.classList.toggle('dark', theme === ThemePreference.DARK);
    }
  } catch {
    // Ignore
  }
}

export function resolveEffectiveTheme(theme: ThemePreference): 'light' | 'dark' {
  if (theme === ThemePreference.DARK) return 'dark';
  if (theme === ThemePreference.LIGHT) return 'light';
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}
