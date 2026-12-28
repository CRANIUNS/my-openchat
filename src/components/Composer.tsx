import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  FileAudio,
  Image as ImageIcon,
  Link2,
  MessageSquare,
  Mic,
  Paperclip,
  Plus,
  Search,
  Square,
  X,
} from 'lucide-react';
import {
  ComposerMode,
  VoiceEngineMode,
  type AppSettings,
  type LlmModel,
  type ImageAttachment,
} from '../types/openchat';
import { createId, fileToDataUrl, validateImageFile } from '../utils/messages';
import { isSafeImageUrl } from '../utils/url';
import { transcribeAudioApi } from '../services/llmClient';
import { uploadBlobToObjectStorage } from '../services/objectStorageClient';
import {
  isBrowserSpeechRecognitionSupported,
  startBrowserSpeechRecognition,
} from '../services/voiceService';

interface ComposerProps {
  settings: AppSettings;
  models: LlmModel[];
  authToken?: string;
  isGenerating: boolean;
  hasBaseUrl: boolean;
  hasActiveMessages: boolean;
  onSendChat: (text: string, attachments: ImageAttachment[]) => void;
  onGenerateImage: (prompt: string, model: string, size: string) => void;
  onSearch: (query: string, model: string, maxResults: number) => void;
  onStopGeneration: () => void;
  onOpenSettings: () => void;
}

export const Composer: React.FC<ComposerProps> = ({
  settings,
  models,
  authToken,
  isGenerating,
  hasBaseUrl,
  hasActiveMessages,
  onSendChat,
  onGenerateImage,
  onSearch,
  onStopGeneration,
  onOpenSettings,
}) => {
  const [mode, setMode] = useState<ComposerMode>(ComposerMode.CHAT);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [showUrlInput, setShowUrlInput] = useState(false);
  const [imageUrlDraft, setImageUrlDraft] = useState('');
  const [composerError, setComposerError] = useState<string | null>(null);

  // Image generation options
  const [imageGenModel, setImageGenModel] = useState(settings.imageModel || '');
  const [imageGenSize, setImageGenSize] = useState<string>(settings.imageSize || '1024x1024');

  // Web search options (/v1/search)
  const [searchModel, setSearchModel] = useState(settings.searchModel || '');
  const [searchMaxResults, setSearchMaxResults] = useState<number>(settings.searchMaxResults || 5);

  // Voice STT state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [sttStatusNote, setSttStatusNote] = useState<string | null>(null);
  const [isToolsDrawerOpen, setIsToolsDrawerOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const toolsDrawerRef = useRef<HTMLDivElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const stopBrowserSttRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setImageGenModel(settings.imageModel || '');
    setImageGenSize(settings.imageSize || '1024x1024');
  }, [settings.imageModel, settings.imageSize]);

  useEffect(() => {
    setSearchModel(settings.searchModel || '');
    setSearchMaxResults(settings.searchMaxResults || 5);
  }, [settings.searchModel, settings.searchMaxResults]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
      if (stopBrowserSttRef.current) stopBrowserSttRef.current();
    };
  }, []);

  useEffect(() => {
    if (!isToolsDrawerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (toolsDrawerRef.current && !toolsDrawerRef.current.contains(e.target as Node)) {
        setIsToolsDrawerOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsToolsDrawerOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isToolsDrawerOpen]);

  const addImageFiles = async (files: FileList | File[]) => {
    setComposerError(null);
    const list = Array.from(files);
    const next: ImageAttachment[] = [];

    for (const file of list) {
      const err = validateImageFile(file);
      if (err) {
        setComposerError(err);
        continue;
      }
      try {
        let uploaded: Awaited<ReturnType<typeof uploadBlobToObjectStorage>> = null;
        if (settings.objectStorageUploadEndpoint.trim()) {
          try {
            uploaded = await uploadBlobToObjectStorage(
              file,
              file.name || 'imagem.png',
              file.type,
              settings,
              authToken
            );
          } catch {
            // Fallback to inline Base64 data URL if Object Storage endpoint fails
            uploaded = null;
          }
        }

        const url = uploaded ? uploaded.url : await fileToDataUrl(file);
        next.push({
          id: createId('img'),
          url,
          name: file.name || 'imagem',
          mimeType: file.type,
          source: uploaded ? 'url' : 'upload',
          storageProvider: uploaded ? uploaded.storageProvider : 'inline_data_url',
          objectKey: uploaded?.objectKey,
          sizeBytes: file.size,
        });
      } catch (e) {
        setComposerError(e instanceof Error ? e.message : 'Erro ao processar imagem.');
      }
    }

    if (next.length > 0) {
      setAttachments((prev) => [...prev, ...next]);
      setMode(ComposerMode.CHAT);
    }
  };

  const handleAddImageUrl = () => {
    const trimmed = imageUrlDraft.trim();
    if (!trimmed) return;
    if (!isSafeImageUrl(trimmed)) {
      setComposerError('Informe uma URL HTTPS válida para a imagem.');
      return;
    }
    setComposerError(null);
    setAttachments((prev) => [
      ...prev,
      {
        id: createId('img'),
        url: trimmed,
        name: trimmed.split('/').pop() || 'imagem-url',
        mimeType: 'image/unknown',
        source: 'url',
      },
    ]);
    setImageUrlDraft('');
    setShowUrlInput(false);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void addImageFiles(files);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void addImageFiles(e.dataTransfer.files);
    }
  };

  const transcribeBlobViaApiOrFallback = async (blob: Blob, filename: string) => {
    if (!hasBaseUrl) {
      setComposerError('Configure a Base URL da API antes de enviar áudio para transcrição.');
      return;
    }
    setIsTranscribing(true);
    setComposerError(null);
    try {
      const { text: transcribed } = await transcribeAudioApi(settings, blob, filename);
      if (transcribed.trim()) {
        setText((prev) => (prev.trim() ? `${prev.trim()} ${transcribed.trim()}` : transcribed.trim()));
        setSttStatusNote('Transcrição inserida para revisão.');
      } else {
        setComposerError('A API retornou uma transcrição vazia.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao transcrever áudio.';
      setComposerError(`${msg} Você também pode alternar para o modo de voz do navegador nas Configurações.`);
    } finally {
      setIsTranscribing(false);
    }
  };

  const handleToggleRecording = async () => {
    if (isRecording) {
      // Stop recording
      if (recordingTimerRef.current) {
        window.clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      setIsRecording(false);
      setRecordingSeconds(0);

      if (stopBrowserSttRef.current) {
        stopBrowserSttRef.current();
        stopBrowserSttRef.current = null;
        return;
      }

      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      return;
    }

    setComposerError(null);
    setSttStatusNote(null);

    const useBrowserStt =
      settings.sttMode === VoiceEngineMode.BROWSER ||
      (!hasBaseUrl && isBrowserSpeechRecognitionSupported());

    if (useBrowserStt) {
      if (!isBrowserSpeechRecognitionSupported()) {
        setComposerError('Reconhecimento de voz nativo não disponível neste navegador.');
        return;
      }
      const existingText = text.trim();
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);

      stopBrowserSttRef.current = startBrowserSpeechRecognition(
        settings.sttLanguage === 'pt' ? 'pt-BR' : settings.sttLanguage || 'pt-BR',
        {
          onTranscript: (transcript) => {
            setText(existingText ? `${existingText} ${transcript}` : transcript);
          },
          onError: (errMsg) => {
            setComposerError(errMsg);
          },
          onEnd: () => {
            if (recordingTimerRef.current) {
              window.clearInterval(recordingTimerRef.current);
              recordingTimerRef.current = null;
            }
            setIsRecording(false);
            setRecordingSeconds(0);
            stopBrowserSttRef.current = null;
            setSttStatusNote('Transcrição concluída. Revise antes de enviar.');
          },
        }
      );
      return;
    }

    // API mode via MediaRecorder -> /v1/audio/transcriptions
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setComposerError('Gravação de microfone indisponível neste navegador.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
        void transcribeBlobViaApiOrFallback(blob, `gravacao.${ext}`);
      };

      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);
    } catch (err) {
      setComposerError(
        err instanceof Error
          ? `Permissão de microfone negada ou indisponível: ${err.message}`
          : 'Não foi possível acessar o microfone.'
      );
    }
  };

  const handleAudioFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await transcribeBlobViaApiOrFallback(file, file.name);
  };

  const handleSubmit = () => {
    if (isGenerating) {
      onStopGeneration();
      return;
    }

    const trimmed = text.trim();
    if (mode === ComposerMode.IMAGE) {
      if (!trimmed) return;
      onGenerateImage(trimmed, imageGenModel, imageGenSize);
      setText('');
      setSttStatusNote(null);
      return;
    }

    if (mode === ComposerMode.SEARCH) {
      if (!trimmed) return;
      onSearch(trimmed, searchModel, searchMaxResults);
      setText('');
      setSttStatusNote(null);
      return;
    }

    if (!trimmed && attachments.length === 0) return;
    onSendChat(trimmed, attachments);
    setText('');
    setAttachments([]);
    setSttStatusNote(null);
  };

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const imageModels = models.filter((m) => m.capabilities?.imageGen);
  const selectableImageModels = imageModels.length > 0 ? imageModels : models;
  const searchModels = models.filter((m) => m.capabilities?.search);
  const selectableSearchModels = searchModels.length > 0 ? searchModels : models;

  return (
    <div className="w-full max-w-3xl mx-auto px-3 sm:px-4 pb-4 pt-2">
      {!hasBaseUrl && hasActiveMessages && (
        <div className="mb-2.5 flex items-center justify-between gap-3 rounded-xl border border-amber-300/70 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2 text-xs text-amber-900 dark:text-amber-200">
          <span>Conecte sua API compatível com OpenAI para iniciar conversas e carregar modelos.</span>
          <button
            type="button"
            onClick={onOpenSettings}
            className="font-semibold underline underline-offset-2 shrink-0 cursor-pointer"
          >
            Configurar agora
          </button>
        </div>
      )}

      {composerError && (
        <div
          role="alert"
          className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-800 dark:text-red-200"
        >
          <span>{composerError}</span>
          <button
            type="button"
            onClick={() => setComposerError(null)}
            aria-label="Fechar aviso"
            className="p-0.5 rounded hover:bg-red-100 dark:hover:bg-red-900/60 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {(isRecording || isTranscribing || sttStatusNote) && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300">
          <div className="flex items-center gap-2">
            {isRecording && (
              <>
                <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
                <span className="font-mono tabular-nums">
                  Gravando áudio · {formatTimer(recordingSeconds)}
                </span>
              </>
            )}
            {isTranscribing && <span>Processando transcrição de áudio...</span>}
            {!isRecording && !isTranscribing && sttStatusNote && <span>{sttStatusNote}</span>}
          </div>
          {isRecording && (
            <button
              type="button"
              onClick={handleToggleRecording}
              aria-label="Parar gravação de voz"
              className="inline-flex items-center gap-1 rounded-lg bg-red-600 text-white px-2.5 py-1 text-[11px] font-medium hover:bg-red-700 cursor-pointer"
            >
              <Square className="h-3 w-3" />
              <span>Parar</span>
            </button>
          )}
          {!isRecording && !isTranscribing && sttStatusNote && (
            <button
              type="button"
              onClick={() => setSttStatusNote(null)}
              aria-label="Fechar nota de transcrição"
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`rounded-2xl border transition-colors bg-white dark:bg-slate-900 ${
          isDragging
            ? 'border-teal-500 ring-2 ring-teal-500/20'
            : 'border-slate-200 dark:border-slate-800 focus-within:border-slate-300 dark:focus-within:border-slate-700'
        }`}
      >
        {/* Top utility row: Mode switch + Image Gen options */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2.5 pb-1 border-b border-slate-100 dark:border-slate-800/80">
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 p-0.5">
            <button
              type="button"
              onClick={() => setMode(ComposerMode.CHAT)}
              aria-label="Conversa"
              title="Conversa"
              aria-pressed={mode === ComposerMode.CHAT}
              className={`inline-flex items-center justify-center p-1.5 rounded-md transition-colors cursor-pointer ${
                mode === ComposerMode.CHAT
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setMode(ComposerMode.IMAGE)}
              aria-label="Gerar imagem"
              title="Gerar imagem"
              aria-pressed={mode === ComposerMode.IMAGE}
              className={`inline-flex items-center justify-center p-1.5 rounded-md transition-colors cursor-pointer ${
                mode === ComposerMode.IMAGE
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <ImageIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setMode(ComposerMode.SEARCH)}
              aria-label="Pesquisar"
              title="Pesquisar na web (/v1/search)"
              aria-pressed={mode === ComposerMode.SEARCH}
              className={`inline-flex items-center justify-center p-1.5 rounded-md transition-colors cursor-pointer ${
                mode === ComposerMode.SEARCH
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </div>

          {mode === ComposerMode.IMAGE && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={imageGenModel}
                onChange={(e) => setImageGenModel(e.target.value)}
                aria-label="Modelo para geração de imagem"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs text-slate-700 dark:text-slate-200 max-w-[200px]"
              >
                <option value="">Modelo padrão da API</option>
                {selectableImageModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </select>
              <select
                value={imageGenSize}
                onChange={(e) => setImageGenSize(e.target.value)}
                aria-label="Tamanho da imagem gerada"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs font-mono text-slate-700 dark:text-slate-200"
              >
                <option value="1024x1024">1024x1024</option>
                <option value="1792x1024">1792x1024</option>
                <option value="1024x1792">1024x1792</option>
                <option value="512x512">512x512</option>
              </select>
            </div>
          )}

          {mode === ComposerMode.SEARCH && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={searchModel}
                onChange={(e) => setSearchModel(e.target.value)}
                aria-label="Modelo para pesquisa na web"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs text-slate-700 dark:text-slate-200 max-w-[200px]"
              >
                <option value="">Padrão de /v1/search</option>
                {selectableSearchModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </select>
              <select
                value={String(searchMaxResults)}
                onChange={(e) => setSearchMaxResults(Number(e.target.value) || 5)}
                aria-label="Quantidade máxima de resultados"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs font-mono text-slate-700 dark:text-slate-200"
              >
                <option value="3">3 fontes</option>
                <option value="5">5 fontes</option>
                <option value="10">10 fontes</option>
              </select>
            </div>
          )}
        </div>

        {/* Attached image previews */}
        {mode === ComposerMode.CHAT && attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-2.5">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="relative group h-16 w-16 rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-100 dark:bg-slate-800"
              >
                <img
                  src={att.url}
                  alt={att.name}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                  aria-label={`Remover imagem ${att.name}`}
                  className="absolute top-1 right-1 p-0.5 rounded-full bg-slate-900/80 text-white hover:bg-slate-900 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Optional HTTPS image URL input */}
        {mode === ComposerMode.CHAT && showUrlInput && (
          <div className="flex items-center gap-2 px-3 pt-2.5">
            <input
              type="url"
              value={imageUrlDraft}
              onChange={(e) => setImageUrlDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddImageUrl();
                }
              }}
              placeholder="Cole a URL HTTPS da imagem (PNG, JPEG, WebP)..."
              aria-label="URL da imagem"
              className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
            />
            <button
              type="button"
              onClick={handleAddImageUrl}
              className="px-3 py-1.5 rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 text-xs font-medium cursor-pointer"
            >
              Anexar
            </button>
            <button
              type="button"
              onClick={() => setShowUrlInput(false)}
              aria-label="Cancelar URL da imagem"
              className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Textarea */}
        <div className="px-3 pt-2.5 pb-1">
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!isGenerating) handleSubmit();
              }
            }}
            placeholder={
              mode === ComposerMode.IMAGE
                ? 'Descreva a imagem que deseja gerar...'
                : mode === ComposerMode.SEARCH
                  ? 'Digite sua consulta para pesquisar na web (/v1/search)...'
                  : 'Envie uma mensagem (cole ou arraste imagens PNG, JPEG ou WebP)...'
            }
            aria-label={
              mode === ComposerMode.IMAGE
                ? 'Prompt para gerar imagem'
                : mode === ComposerMode.SEARCH
                  ? 'Consulta para pesquisa na web'
                  : 'Mensagem para enviar'
            }
            className="w-full resize-none bg-transparent text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none max-h-[200px] leading-relaxed"
          />
        </div>

        {/* Bottom action row */}
        <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
          <div ref={toolsDrawerRef} className="relative flex items-center gap-1">
            <input
              ref={imageInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void addImageFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={audioInputRef}
              type="file"
              accept="audio/*"
              className="hidden"
              onChange={handleAudioFileSelected}
            />

            <button
              type="button"
              onClick={() => setIsToolsDrawerOpen((prev) => !prev)}
              aria-expanded={isToolsDrawerOpen}
              aria-haspopup="menu"
              aria-label="Abrir gaveta de anexos e áudio"
              title="Anexos e áudio"
              className={`p-2 rounded-lg transition-colors cursor-pointer ${
                isRecording
                  ? 'bg-red-50 text-red-600 dark:bg-red-950/60 dark:text-red-400'
                  : isToolsDrawerOpen
                    ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Plus
                className={`h-4 w-4 transition-transform duration-150 ${
                  isToolsDrawerOpen ? 'rotate-45' : ''
                }`}
              />
            </button>

            {isToolsDrawerOpen && (
              <div
                role="menu"
                aria-label="Opções de anexo e áudio"
                className="absolute bottom-full left-0 mb-2 z-30 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg p-1.5 space-y-0.5"
              >
                {mode === ComposerMode.CHAT && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsToolsDrawerOpen(false);
                        imageInputRef.current?.click();
                      }}
                      className="w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <Paperclip className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span>Anexar imagem</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsToolsDrawerOpen(false);
                        setShowUrlInput((prev) => !prev);
                      }}
                      className="w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <Link2 className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span>Anexar imagem por URL</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsToolsDrawerOpen(false);
                    void handleToggleRecording();
                  }}
                  disabled={isTranscribing}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                    isRecording
                      ? 'text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {isRecording ? (
                    <>
                      <Square className="h-4 w-4 shrink-0" />
                      <span>Parar gravação de voz</span>
                    </>
                  ) : (
                    <>
                      <Mic className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span>Gravar mensagem por voz</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsToolsDrawerOpen(false);
                    audioInputRef.current?.click();
                  }}
                  disabled={isTranscribing || isRecording}
                  className="w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-40"
                >
                  <FileAudio className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
                  <span>Transcrever arquivo de áudio</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={!isGenerating && !text.trim() && attachments.length === 0}
            aria-label={
              isGenerating
                ? 'Interromper geração'
                : mode === ComposerMode.IMAGE
                  ? 'Gerar imagem'
                  : mode === ComposerMode.SEARCH
                    ? 'Pesquisar na web'
                    : 'Enviar mensagem'
            }
            className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
              isGenerating
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 hover:opacity-90'
                : 'bg-teal-700 text-white hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500'
            }`}
          >
            {isGenerating ? (
              <>
                <Square className="h-3.5 w-3.5" />
                <span>Parar</span>
              </>
            ) : (
              <>
                {mode === ComposerMode.SEARCH ? (
                  <Search className="h-3.5 w-3.5" />
                ) : (
                  <ArrowUp className="h-4 w-4" />
                )}
                <span>
                  {mode === ComposerMode.IMAGE
                    ? 'Gerar'
                    : mode === ComposerMode.SEARCH
                      ? 'Pesquisar'
                      : 'Enviar'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
