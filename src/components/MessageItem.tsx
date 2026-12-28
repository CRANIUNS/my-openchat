import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Pause,
  Play,
  RotateCcw,
  Square,
  Terminal,
  Volume2,
  Wrench,
} from 'lucide-react';
import {
  MessageRole,
  type ChatMessage,
  type GeneratedImage,
  type SearchCitation,
} from '../types/openchat';
import { extractDomainLabel, isSafeMediaSrc } from '../utils/search';
import { getToolDisplayLabel, safeParseToolArgs } from '../utils/sandboxTools';
import { MarkdownRenderer } from './MarkdownRenderer';

interface MessageItemProps {
  message: ChatMessage;
  isLastAssistant: boolean;
  isGenerating: boolean;
  ttsActiveMessageId: string | null;
  ttsStatus: 'idle' | 'loading' | 'playing' | 'paused';
  onRegenerate?: () => void;
  onSpeakMessage: (message: ChatMessage) => void;
  onPauseResumeTts: () => void;
  onStopTts: () => void;
  onOpenImage: (src: string, alt?: string) => void;
}

function resolveGeneratedImageSrc(img: GeneratedImage): string | null {
  if (img.url) {
    return isSafeMediaSrc(img.url) ? img.url : null;
  }
  if (img.b64_json) {
    const candidate = img.b64_json.startsWith('data:image/')
      ? img.b64_json
      : `data:image/png;base64,${img.b64_json}`;
    return isSafeMediaSrc(candidate) ? candidate : null;
  }
  return null;
}

function formatToolResultPreview(rawContent: string): {
  summary: string;
  stdout?: string;
  stderr?: string;
  error?: string;
  prettyText: string;
} {
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof parsed.exitCode === 'number') parts.push(`exit ${parsed.exitCode}`);
    if (typeof parsed.durationMs === 'number') parts.push(`${parsed.durationMs} ms`);
    if (typeof parsed.path === 'string') parts.push(parsed.path);
    if (typeof parsed.url === 'string') parts.push(parsed.url);
    if (typeof parsed.sandboxId === 'string') parts.push(`sandbox ${parsed.sandboxId.slice(0, 10)}`);
    if (Array.isArray(parsed.files)) parts.push(`${parsed.files.length} itens`);
    return {
      summary:
        parts.join(' · ') ||
        (parsed.ok === false ? 'Falha na ferramenta' : 'Concluído'),
      stdout: typeof parsed.stdout === 'string' ? parsed.stdout : undefined,
      stderr: typeof parsed.stderr === 'string' ? parsed.stderr : undefined,
      error: typeof parsed.error === 'string' ? parsed.error : undefined,
      prettyText: JSON.stringify(parsed, null, 2),
    };
  } catch {
    return {
      summary: rawContent.slice(0, 90) || 'Resultado registrado',
      prettyText: rawContent,
    };
  }
}

export const MessageItem: React.FC<MessageItemProps> = ({
  message,
  isLastAssistant,
  isGenerating,
  ttsActiveMessageId,
  ttsStatus,
  onRegenerate,
  onSpeakMessage,
  onPauseResumeTts,
  onStopTts,
  onOpenImage,
}) => {
  const [copied, setCopied] = useState(false);
  const [showReasoning, setShowReasoning] = useState(false);
  const [showTrail, setShowTrail] = useState(false);
  const [showToolDetails, setShowToolDetails] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<number, boolean>>({});

  const isUser = message.role === MessageRole.USER;
  const isTool = message.role === MessageRole.TOOL;
  const isThisMessageTts = ttsActiveMessageId === message.id && ttsStatus !== 'idle';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  if (isUser) {
    return (
      <div className="flex justify-end py-3">
        <div className="max-w-[85%] sm:max-w-[75%] space-y-2">
          {message.attachments && message.attachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {message.attachments.map((att) => (
                <button
                  key={att.id}
                  type="button"
                  onClick={() => onOpenImage(att.url, att.name)}
                  className="group relative overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 cursor-pointer"
                  aria-label={`Ampliar imagem ${att.name}`}
                >
                  <img
                    src={att.url}
                    alt={att.name}
                    referrerPolicy="no-referrer"
                    className="h-28 w-28 sm:h-36 sm:w-36 object-cover transition-transform duration-150 group-hover:scale-[1.02]"
                  />
                </button>
              ))}
            </div>
          )}

          {message.content.trim() && (
            <div className="rounded-2xl bg-slate-100 dark:bg-slate-800/90 px-4 py-3 text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words">
              {message.content}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (isTool) {
    const parsedPreview = formatToolResultPreview(message.content);
    const hasError = Boolean(parsedPreview.error);
    return (
      <div className="py-2">
        <div
          className={`rounded-xl border px-3.5 py-2 text-xs ${
            hasError
              ? 'border-red-200 dark:border-red-900/70 bg-red-50/50 dark:bg-red-950/30'
              : 'border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/60'
          }`}
        >
          <button
            type="button"
            onClick={() => setShowToolDetails((p) => !p)}
            aria-expanded={showToolDetails}
            className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Terminal
                className={`h-3.5 w-3.5 shrink-0 ${
                  hasError ? 'text-red-600 dark:text-red-400' : 'text-teal-700 dark:text-teal-400'
                }`}
              />
              <span className="font-medium text-slate-800 dark:text-slate-200 shrink-0">
                {getToolDisplayLabel(message.toolName || 'sandbox')}
              </span>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {parsedPreview.error || parsedPreview.summary}
              </span>
            </span>
            {showToolDetails ? (
              <ChevronUp className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            )}
          </button>

          {showToolDetails && (
            <div className="mt-2 pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-1.5">
              {parsedPreview.stdout && (
                <pre className="rounded-lg bg-slate-900 text-slate-100 p-2.5 font-mono text-[11px] overflow-x-auto max-h-56 whitespace-pre-wrap">
                  {parsedPreview.stdout}
                </pre>
              )}
              {parsedPreview.stderr && (
                <pre className="rounded-lg bg-red-950/80 text-red-200 p-2.5 font-mono text-[11px] overflow-x-auto max-h-40 whitespace-pre-wrap">
                  {parsedPreview.stderr}
                </pre>
              )}
              {!parsedPreview.stdout && !parsedPreview.stderr && (
                <pre className="rounded-lg bg-white dark:bg-slate-950 p-2.5 font-mono text-[11px] text-slate-700 dark:text-slate-300 overflow-x-auto max-h-56 whitespace-pre-wrap">
                  {parsedPreview.prettyText}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  const routing = message.routing;
  const routingParts: string[] = [];
  if (routing?.routedVia) {
    routingParts.push(`Roteado via: ${routing.routedVia}`);
  }
  const effectiveModel = routing?.responseModel || message.modelUsed;
  if (effectiveModel && effectiveModel !== routing?.routedVia) {
    routingParts.push(`Modelo: ${effectiveModel}`);
  }
  if (routing?.fallbackAttempts !== undefined && routing.fallbackAttempts > 0) {
    routingParts.push(`Fallbacks: ${routing.fallbackAttempts}`);
  }
  if (routing?.latencyMs !== undefined) {
    routingParts.push(`${routing.latencyMs} ms`);
  }
  if (message.usage?.total_tokens !== undefined) {
    routingParts.push(`${message.usage.total_tokens} tokens`);
  }

  const hasToolCalls = Boolean(message.toolCalls && message.toolCalls.length > 0);
  const displaySources: SearchCitation[] = (() => {
    const map = new Map<string, SearchCitation>();
    for (const r of message.searchResults || []) {
      map.set(r.url, {
        url: r.url,
        title: r.title,
        snippet: r.snippet,
        date: r.date,
        domain: r.source || extractDomainLabel(r.url),
      });
    }
    for (const c of message.citations || []) {
      const prev = map.get(c.url);
      if (!prev) {
        map.set(c.url, {
          ...c,
          domain: c.domain || extractDomainLabel(c.url),
        });
      } else {
        map.set(c.url, {
          ...prev,
          title: prev.title || c.title,
          snippet: prev.snippet || c.snippet,
          date: prev.date || c.date,
        });
      }
    }
    return Array.from(map.values());
  })();
  const hasSources = displaySources.length > 0;

  return (
    <article className="py-4 space-y-2.5">
      {message.reasoning && message.reasoning.trim() && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-3.5 py-2">
          <button
            type="button"
            onClick={() => setShowReasoning((prev) => !prev)}
            aria-expanded={showReasoning}
            className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
          >
            {showReasoning ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>Processo de raciocínio</span>
          </button>
          {showReasoning && (
            <div className="mt-2 pt-2 border-t border-slate-200/70 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
              {message.reasoning}
            </div>
          )}
        </div>
      )}

      {message.isStreaming &&
        !message.content.trim() &&
        !hasToolCalls &&
        !hasSources &&
        !message.error && (
        <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400 py-1">
          <span className="inline-block h-2 w-2 rounded-full bg-teal-600 dark:bg-teal-400 animate-pulse" />
          <span>Gerando resposta...</span>
        </div>
      )}

      {message.content.trim() && (
        <div className="min-w-0">
          <MarkdownRenderer content={message.content} />
        </div>
      )}

      {hasToolCalls && (
        <div className="space-y-1.5 pt-1">
          {message.toolCalls!.map((tc) => {
            const parsedArgs = safeParseToolArgs(tc.function.arguments);
            const argSummary =
              typeof parsedArgs.command === 'string'
                ? parsedArgs.command
                : typeof parsedArgs.path === 'string'
                  ? parsedArgs.path
                  : typeof parsedArgs.language === 'string'
                    ? `${parsedArgs.language}`
                    : typeof parsedArgs.port === 'number'
                      ? `porta ${parsedArgs.port}`
                      : '';
            return (
              <div
                key={tc.id}
                className="inline-flex items-center gap-2 mr-2 rounded-lg border border-teal-200/80 dark:border-teal-900/70 bg-teal-50/50 dark:bg-teal-950/30 px-2.5 py-1 text-xs text-teal-900 dark:text-teal-200"
              >
                <Wrench className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
                <span className="font-medium">{getToolDisplayLabel(tc.function.name)}</span>
                {argSummary && (
                  <span className="font-mono text-[11px] text-teal-800/80 dark:text-teal-300/80 truncate max-w-[220px]">
                    {argSummary}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {message.generatedImages && message.generatedImages.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          {message.generatedImages.map((img, idx) => {
            const src = resolveGeneratedImageSrc(img);
            if (!src || brokenImages[idx]) {
              return (
                <div
                  key={idx}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-4 text-xs text-slate-500 dark:text-slate-400"
                >
                  Não foi possível carregar a imagem gerada.
                </div>
              );
            }
            return (
              <div
                key={idx}
                className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900"
              >
                <button
                  type="button"
                  onClick={() => onOpenImage(src, img.revised_prompt || 'Imagem gerada')}
                  className="flex w-full items-center justify-center bg-slate-100/70 dark:bg-slate-950/60 cursor-pointer overflow-hidden p-2"
                  aria-label="Ampliar imagem gerada"
                >
                  <img
                    src={src}
                    alt={img.revised_prompt || 'Imagem gerada por IA'}
                    referrerPolicy="no-referrer"
                    onError={() => setBrokenImages((prev) => ({ ...prev, [idx]: true }))}
                    className="max-h-[340px] w-auto max-w-full rounded-lg object-contain hover:opacity-95 transition-opacity"
                  />
                </button>
                <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-slate-200 dark:border-slate-800 text-xs">
                  <span className="truncate text-slate-600 dark:text-slate-400">
                    {img.revised_prompt || 'Imagem gerada'}
                  </span>
                  <a
                    href={src}
                    download={`openchat-gerada-${idx + 1}.png`}
                    className="inline-flex items-center gap-1 font-medium text-teal-700 dark:text-teal-400 hover:underline shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Salvar</span>
                  </a>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasSources && (
        <div
          aria-label="Fontes e referências da pesquisa"
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-2"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
            <Globe className="h-3.5 w-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
            <span>Fontes ({displaySources.length})</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {displaySources.map((src, idx) => (
              <a
                key={src.url}
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex flex-col justify-between gap-1 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/70 px-3 py-2 text-left hover:border-teal-500/60 transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-medium text-slate-800 dark:text-slate-100 line-clamp-2 group-hover:text-teal-700 dark:group-hover:text-teal-400">
                    {idx + 1}. {src.title || src.domain || src.url}
                  </span>
                  <ExternalLink className="h-3 w-3 text-slate-400 group-hover:text-teal-600 dark:group-hover:text-teal-400 shrink-0 mt-0.5" />
                </div>
                {src.snippet && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2 leading-snug">
                    {src.snippet}
                  </p>
                )}
                <div className="flex items-center gap-2 text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  <span className="truncate">{src.domain || extractDomainLabel(src.url)}</span>
                  {src.date && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0">{src.date}</span>
                    </>
                  )}
                </div>
              </a>
            ))}
          </div>
        </div>
      )}

      {message.error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/40 px-4 py-3 text-sm text-red-900 dark:text-red-200 space-y-1.5"
        >
          <div className="flex items-start gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
            <span>{message.error.message}</span>
          </div>
          {message.error.details && (
            <p className="text-xs font-mono text-red-700/90 dark:text-red-300/90 pl-6 break-words">
              {message.error.details}
            </p>
          )}
          {message.error.isCorsOrNetwork && (
            <p className="text-xs text-red-800/80 dark:text-red-300/80 pl-6">
              Dica: como a requisição sai diretamente do navegador para a API configurada, confirme se a política CORS do servidor autoriza este domínio e os cabeçalhos Authorization / Content-Type.
            </p>
          )}
        </div>
      )}

      {!message.isStreaming && (message.content.trim() || hasSources || message.error) && (
        <div className="pt-0.5 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {message.content.trim() && (
              <>
                <button
                  type="button"
                  onClick={handleCopy}
                  aria-label="Copiar resposta"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                      <span>Copiado</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copiar</span>
                    </>
                  )}
                </button>

                {isThisMessageTts ? (
                  <>
                    <button
                      type="button"
                      onClick={onPauseResumeTts}
                      aria-label={ttsStatus === 'paused' ? 'Retomar áudio' : 'Pausar áudio'}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-teal-700 dark:text-teal-400 bg-teal-50 dark:bg-teal-950/50 hover:opacity-90 transition-colors cursor-pointer"
                    >
                      {ttsStatus === 'paused' ? (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          <span>Retomar</span>
                        </>
                      ) : (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          <span>{ttsStatus === 'loading' ? 'Gerando voz...' : 'Pausar'}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={onStopTts}
                      aria-label="Interromper áudio"
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <Square className="h-3 w-3" />
                      <span>Parar</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSpeakMessage(message)}
                    aria-label="Ouvir resposta em voz alta"
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>Ouvir</span>
                  </button>
                )}
              </>
            )}

            {isLastAssistant && !isGenerating && onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                aria-label="Regenerar última resposta"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Regenerar</span>
              </button>
            )}
          </div>

          {routingParts.length > 0 && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {routingParts.map((part, idx) => (
                  <React.Fragment key={part}>
                    {idx > 0 && <span aria-hidden="true">·</span>}
                    <span>{part}</span>
                  </React.Fragment>
                ))}
                {routing?.fallbackTrail && routing.fallbackTrail.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => setShowTrail((prev) => !prev)}
                      aria-expanded={showTrail}
                      className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      {showTrail ? 'Ocultar fallback' : `Ver fallback (${routing.fallbackTrail.length})`}
                    </button>
                  </>
                )}
              </div>

              {showTrail && routing?.fallbackTrail && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 px-3 py-2 text-[11px] font-mono text-slate-600 dark:text-slate-300 space-y-0.5">
                  <div className="font-semibold text-slate-700 dark:text-slate-200">
                    Trilha de fallback (X-Fallback-Trail)
                  </div>
                  <ol className="list-decimal pl-4 space-y-0.5">
                    {routing.fallbackTrail.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  );
};
