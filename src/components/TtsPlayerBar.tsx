import React from 'react';
import { Pause, Play, Square, Volume2 } from 'lucide-react';

interface TtsPlayerBarProps {
  status: 'idle' | 'loading' | 'playing' | 'paused';
  engineLabel: string;
  volume: number;
  speed: number;
  onPauseResume: () => void;
  onStop: () => void;
  onVolumeChange: (volume: number) => void;
}

export const TtsPlayerBar: React.FC<TtsPlayerBarProps> = ({
  status,
  engineLabel,
  volume,
  speed,
  onPauseResume,
  onStop,
  onVolumeChange,
}) => {
  if (status === 'idle') return null;

  const statusText =
    status === 'loading'
      ? 'Sintetizando áudio...'
      : status === 'playing'
        ? 'Reproduzindo resposta'
        : 'Áudio pausado';

  return (
    <div className="w-full max-w-3xl mx-auto px-3 sm:px-4 pb-1">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3.5 py-2 text-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <Volume2 className="h-4 w-4 text-teal-600 dark:text-teal-400 shrink-0" />
          <div className="min-w-0">
            <span className="font-medium text-slate-800 dark:text-slate-100">{statusText}</span>
            <span className="text-slate-500 dark:text-slate-400"> · {engineLabel} · {speed}x</span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <span className="sr-only">Volume</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => onVolumeChange(Number.parseFloat(e.target.value))}
              aria-label="Volume da leitura em voz alta"
              className="w-20 accent-teal-600 cursor-pointer"
            />
          </label>

          <button
            type="button"
            onClick={onPauseResume}
            disabled={status === 'loading'}
            aria-label={status === 'paused' ? 'Retomar leitura' : 'Pausar leitura'}
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            {status === 'paused' ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={onStop}
            aria-label="Parar leitura"
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Square className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
