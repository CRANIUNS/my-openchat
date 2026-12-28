import type { LlmModel, ModelCapabilities, ModelCategory } from '../types/openchat';

const KNOWN_ROUTING_STRATEGIES = new Set([
  'auto',
  'auto:fast',
  'auto:smart',
  'auto:reliable',
  'auto:balanced',
]);

export function isRoutingStrategyId(id: string): boolean {
  const lower = id.trim().toLowerCase();
  return KNOWN_ROUTING_STRATEGIES.has(lower) || lower.startsWith('auto:');
}

export function isCustomProfileItem(raw: Record<string, unknown>): boolean {
  const id = String(raw.id || '').toLowerCase();
  const obj = String(raw.object || '').toLowerCase();
  const type = String(raw.type || '').toLowerCase();
  const ownedBy = String(raw.owned_by || '').toLowerCase();

  return (
    id.startsWith('profile:') ||
    id.startsWith('route:') ||
    obj.includes('profile') ||
    type === 'profile' ||
    type === 'routing_profile' ||
    ownedBy === 'profile' ||
    ownedBy === 'custom-profile' ||
    raw.is_profile === true ||
    raw.routing_profile === true
  );
}

export function classifyModelCategory(raw: Record<string, unknown>): ModelCategory {
  const id = String(raw.id || '');
  const type = String(raw.type || '').toLowerCase();
  const obj = String(raw.object || '').toLowerCase();

  if (isRoutingStrategyId(id) || type === 'strategy' || obj === 'strategy') {
    return 'strategy';
  }
  if (isCustomProfileItem(raw)) {
    return 'profile';
  }
  return 'model';
}

export function inferCapabilities(raw: Record<string, unknown>): ModelCapabilities {
  const caps: ModelCapabilities = {};
  const rawCaps = raw.capabilities;

  if (Array.isArray(rawCaps)) {
    const normalized = rawCaps.map((c) => String(c).toLowerCase());
    if (normalized.some((c) => c.includes('vision') || c.includes('image_input') || c.includes('multimodal'))) {
      caps.vision = true;
    }
    if (normalized.some((c) => c.includes('image_gen') || c.includes('image-generation') || c.includes('images'))) {
      caps.imageGen = true;
    }
    if (normalized.some((c) => c.includes('stt') || c.includes('transcription') || c.includes('whisper'))) {
      caps.stt = true;
    }
    if (normalized.some((c) => c.includes('tts') || c.includes('speech'))) {
      caps.tts = true;
    }
    if (normalized.some((c) => c.includes('audio'))) {
      caps.audio = true;
    }
    if (normalized.some((c) => c.includes('tool') || c.includes('function'))) {
      caps.tools = true;
    }
    if (normalized.some((c) => c.includes('search') || c.includes('online'))) {
      caps.search = true;
    }
  } else if (rawCaps && typeof rawCaps === 'object') {
    const capObj = rawCaps as Record<string, unknown>;
    if (capObj.vision === true) caps.vision = true;
    if (capObj.image_generation === true || capObj.images === true) caps.imageGen = true;
    if (capObj.audio === true) caps.audio = true;
    if (capObj.stt === true || capObj.transcription === true) caps.stt = true;
    if (capObj.tts === true || capObj.speech === true) caps.tts = true;
    if (capObj.tools === true || capObj.function_calling === true) caps.tools = true;
    if (capObj.tools === false || capObj.function_calling === false) caps.tools = false;
    if (capObj.search === true || capObj.web_search === true) caps.search = true;
  }

  const supportedParams = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters.map((p) => String(p).toLowerCase())
    : [];
  if (supportedParams.includes('tools') || supportedParams.includes('tool_choice')) {
    caps.tools = true;
  }
  if (raw.supports_tools === true || raw.supports_function_calling === true) {
    caps.tools = true;
  } else if (raw.supports_tools === false || raw.supports_function_calling === false) {
    caps.tools = false;
  }

  const modalities = Array.isArray(raw.modalities)
    ? raw.modalities.map((m) => String(m).toLowerCase())
    : [];
  if (modalities.includes('image') || modalities.includes('vision')) {
    caps.vision = true;
  }
  if (modalities.includes('audio')) {
    caps.audio = true;
  }

  const idLower = String(raw.id || '').toLowerCase();
  if (idLower.includes('dall-e') || idLower.includes('flux') || idLower.includes('imagen') || idLower.includes('sdxl') || idLower.includes('image')) {
    caps.imageGen = true;
    caps.tools = false;
  }
  if (idLower.includes('whisper') || idLower.includes('transcribe')) {
    caps.stt = true;
    caps.tools = false;
  }
  if (idLower.includes('tts')) {
    caps.tts = true;
    caps.tools = false;
  }
  if (
    idLower.includes('sonar') ||
    idLower.includes('perplexity') ||
    idLower.includes('search') ||
    idLower.endsWith(':online')
  ) {
    caps.search = true;
  }
  if (
    idLower === 'auto' ||
    idLower.startsWith('auto:') ||
    idLower.includes('vision') ||
    idLower.includes('4o') ||
    idLower.includes('gemini') ||
    idLower.includes('claude-3') ||
    idLower.includes('claude-4')
  ) {
    caps.vision = caps.vision ?? true;
  }

  if (caps.tools === undefined) {
    if (
      idLower === 'auto' ||
      idLower.startsWith('auto:') ||
      idLower.includes('gpt-4') ||
      idLower.includes('gpt-5') ||
      idLower.includes('o1') ||
      idLower.includes('o3') ||
      idLower.includes('o4') ||
      idLower.includes('claude-3') ||
      idLower.includes('claude-4') ||
      idLower.includes('claude-sonnet') ||
      idLower.includes('claude-opus') ||
      idLower.includes('claude-haiku') ||
      idLower.includes('gemini-1.5') ||
      idLower.includes('gemini-2') ||
      idLower.includes('gemini-3') ||
      idLower.includes('llama-3.1') ||
      idLower.includes('llama-3.2') ||
      idLower.includes('llama-3.3') ||
      idLower.includes('llama-4') ||
      idLower.includes('qwen-2.5') ||
      idLower.includes('qwen2.5') ||
      idLower.includes('qwen-3') ||
      idLower.includes('qwen3') ||
      idLower.includes('deepseek') ||
      idLower.includes('mistral') ||
      idLower.includes('command-r')
    ) {
      caps.tools = true;
    }
  }

  return caps;
}

export function checkModelToolSupport(
  modelId: string,
  models: LlmModel[]
): 'supported' | 'unsupported' | 'unknown' {
  const found = models.find((m) => m.id === modelId);
  if (found?.capabilities?.tools === true) return 'supported';
  if (found?.capabilities?.tools === false) return 'unsupported';

  const inferred = inferCapabilities({ id: modelId });
  if (inferred.tools === true) return 'supported';
  if (inferred.tools === false) return 'unsupported';
  return 'unknown';
}

export function parseModelsPayload(payload: unknown): LlmModel[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const result: LlmModel[] = [];
  const seen = new Set<string>();

  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const available =
      typeof raw.available === 'boolean'
        ? raw.available
        : typeof raw.is_available === 'boolean'
          ? raw.is_available
          : undefined;

    result.push({
      id,
      object: typeof raw.object === 'string' ? raw.object : undefined,
      owned_by: typeof raw.owned_by === 'string' ? raw.owned_by : undefined,
      available,
      category: classifyModelCategory(raw),
      capabilities: inferCapabilities(raw),
      description: typeof raw.description === 'string' ? raw.description : undefined,
      raw,
    });
  }

  return result;
}

export function mergeModelsLists(
  allModels: LlmModel[],
  availableModels: LlmModel[]
): LlmModel[] {
  const availableSet = new Set(availableModels.map((m) => m.id));
  const mergedMap = new Map<string, LlmModel>();

  for (const model of allModels) {
    mergedMap.set(model.id, {
      ...model,
      available: availableModels.length > 0 ? availableSet.has(model.id) : model.available,
    });
  }

  for (const avail of availableModels) {
    if (!mergedMap.has(avail.id)) {
      mergedMap.set(avail.id, { ...avail, available: true });
    }
  }

  return Array.from(mergedMap.values());
}

export function groupModelsByCategory(
  models: LlmModel[],
  onlyAvailable: boolean
): {
  strategies: LlmModel[];
  profiles: LlmModel[];
  individuals: LlmModel[];
} {
  const filtered = onlyAvailable
    ? models.filter((m) => m.available !== false)
    : models;

  const strategies: LlmModel[] = [];
  const profiles: LlmModel[] = [];
  const individuals: LlmModel[] = [];

  for (const m of filtered) {
    if (m.category === 'strategy') {
      strategies.push(m);
    } else if (m.category === 'profile') {
      profiles.push(m);
    } else {
      individuals.push(m);
    }
  }

  const strategyOrder = ['auto', 'auto:smart', 'auto:balanced', 'auto:fast', 'auto:reliable'];
  strategies.sort((a, b) => {
    const ia = strategyOrder.indexOf(a.id);
    const ib = strategyOrder.indexOf(b.id);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.id.localeCompare(b.id);
  });

  profiles.sort((a, b) => a.id.localeCompare(b.id));
  individuals.sort((a, b) => a.id.localeCompare(b.id));

  return { strategies, profiles, individuals };
}
