import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, Search, Check } from 'lucide-react';
import type { LlmModel } from '../types/openchat';
import { groupModelsByCategory } from '../utils/models';

interface ModelSelectorProps {
  selectedModel: string;
  models: LlmModel[];
  onlyAvailable: boolean;
  isLoading: boolean;
  hasBaseUrl: boolean;
  onSelectModel: (modelId: string) => void;
  onToggleOnlyAvailable: (onlyAvail: boolean) => void;
  onRefreshModels: () => void;
  onOpenSettings: () => void;
}

export const ModelSelector: React.FC<ModelSelectorProps> = ({
  selectedModel,
  models,
  onlyAvailable,
  isLoading,
  hasBaseUrl,
  onSelectModel,
  onToggleOnlyAvailable,
  onRefreshModels,
  onOpenSettings,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.owned_by && m.owned_by.toLowerCase().includes(q)) ||
        (m.description && m.description.toLowerCase().includes(q))
    );
  }, [models, query]);

  const grouped = useMemo(
    () => groupModelsByCategory(filteredModels, onlyAvailable),
    [filteredModels, onlyAvailable]
  );

  const renderModelRow = (m: LlmModel) => {
    const isSelected = m.id === selectedModel;
    const metaParts: string[] = [];
    if (m.owned_by) metaParts.push(m.owned_by);
    if (m.capabilities?.vision) metaParts.push('Visão');
    if (m.capabilities?.imageGen) metaParts.push('Imagem');
    if (m.available === false) metaParts.push('Indisponível');

    return (
      <button
        key={m.id}
        type="button"
        onClick={() => {
          onSelectModel(m.id);
          setOpen(false);
        }}
        className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-left rounded-lg transition-colors cursor-pointer ${
          isSelected
            ? 'bg-teal-50 text-teal-900 dark:bg-teal-950/60 dark:text-teal-200'
            : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800/70'
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{m.id}</div>
          {metaParts.length > 0 && (
            <div className="truncate text-xs text-slate-500 dark:text-slate-400">
              {metaParts.join(' · ')}
            </div>
          )}
        </div>
        {isSelected && <Check className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />}
      </button>
    );
  };

  const trimmedQuery = query.trim();
  const exactMatchExists = models.some((m) => m.id === trimmedQuery);

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="Selecionar modelo ou estratégia de roteamento"
        className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors cursor-pointer max-w-full sm:max-w-[260px]"
      >
        <span className="truncate">{selectedModel || 'Selecionar modelo'}</span>
        <ChevronDown className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0 text-slate-500 dark:text-slate-400" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Lista de modelos disponíveis"
          className="absolute left-0 top-full mt-2 z-40 w-[310px] sm:w-[360px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg overflow-hidden"
        >
          <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 space-y-2">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filtrar ou digitar ID do modelo..."
                  aria-label="Filtrar modelos"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                />
              </div>
              <button
                type="button"
                onClick={onRefreshModels}
                disabled={isLoading || !hasBaseUrl}
                aria-label="Atualizar lista de modelos"
                title="Atualizar lista de modelos"
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="flex items-center justify-between px-0.5 text-xs">
              <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyAvailable}
                  onChange={(e) => onToggleOnlyAvailable(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
                />
                <span>Somente disponíveis</span>
              </label>
              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {grouped.strategies.length + grouped.profiles.length + grouped.individuals.length} itens
              </span>
            </div>
          </div>

          <div className="max-h-80 overflow-y-auto p-1.5 space-y-3">
            {!hasBaseUrl && models.length === 0 && (
              <div className="p-4 text-center space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Configure a conexão da API para carregar dinamicamente os modelos e estratégias disponíveis.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-medium hover:bg-teal-800 transition-colors cursor-pointer"
                >
                  Abrir configurações
                </button>
              </div>
            )}

            {hasBaseUrl && models.length === 0 && !isLoading && (
              <div className="p-4 text-center space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Nenhum modelo carregado ainda.
                </p>
                <button
                  type="button"
                  onClick={onRefreshModels}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Consultar /v1/models
                </button>
              </div>
            )}

            {grouped.strategies.length > 0 && (
              <div>
                <div className="px-3 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Estratégias de roteamento
                </div>
                <div className="space-y-0.5">{grouped.strategies.map(renderModelRow)}</div>
              </div>
            )}

            {grouped.profiles.length > 0 && (
              <div>
                <div className="px-3 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Perfis personalizados
                </div>
                <div className="space-y-0.5">{grouped.profiles.map(renderModelRow)}</div>
              </div>
            )}

            {grouped.individuals.length > 0 && (
              <div>
                <div className="px-3 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Modelos individuais
                </div>
                <div className="space-y-0.5">{grouped.individuals.map(renderModelRow)}</div>
              </div>
            )}

            {trimmedQuery && !exactMatchExists && (
              <div className="pt-1 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    onSelectModel(trimmedQuery);
                    setOpen(false);
                  }}
                  className="w-full px-3 py-2 text-left text-xs rounded-lg text-teal-700 dark:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Usar identificador "{trimmedQuery}"
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
