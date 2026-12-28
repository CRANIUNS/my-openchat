interface BrowserSpeechRecognitionEvent {
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [index: number]: { transcript: string };
    };
  };
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((ev: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function isBrowserSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

export function startBrowserSpeechRecognition(
  lang: string,
  callbacks: {
    onTranscript: (text: string, isFinal: boolean) => void;
    onError: (message: string) => void;
    onEnd: () => void;
  }
): () => void {
  const win = window as unknown as Record<string, new () => BrowserSpeechRecognition>;
  const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
  if (!Ctor) {
    callbacks.onError('Reconhecimento de voz nativo não é suportado neste navegador.');
    callbacks.onEnd();
    return () => {};
  }

  const recognition = new Ctor();
  recognition.lang = lang || 'pt-BR';
  recognition.interimResults = true;
  recognition.continuous = true;

  recognition.onresult = (event) => {
    let combined = '';
    let hasFinal = false;
    for (let i = 0; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) hasFinal = true;
      combined += result[0]?.transcript || '';
    }
    callbacks.onTranscript(combined.trim(), hasFinal);
  };

  recognition.onerror = (ev) => {
    callbacks.onError(`Erro no reconhecimento de voz do navegador: ${ev.error}`);
  };

  recognition.onend = () => {
    callbacks.onEnd();
  };

  recognition.start();
  return () => {
    try {
      recognition.stop();
    } catch {
      // Ignore already stopped
    }
  };
}

export function isBrowserSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function getBrowserVoices(): SpeechSynthesisVoice[] {
  if (!isBrowserSpeechSynthesisSupported()) return [];
  return window.speechSynthesis.getVoices();
}

export function stripMarkdownForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' bloco de código omitido ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[([^\]]+)\]\(.*?\)/g, '$1')
    .replace(/[#>*_~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
