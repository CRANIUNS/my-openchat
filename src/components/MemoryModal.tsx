import React, { useMemo, useState } from 'react';
import {
  Brain,
  Check,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  MemoryCategory,
  type MemoryItem,
  type MemorySuggestion,
} from '../types/openchat';
import { parseKeywordsInput } from '../utils/memoryMatcher';

interface MemoryModalProps {
  isOpen: boolean;
  memories: MemoryItem[];
  suggestions: MemorySuggestion[];
  globalMemoryEnabled: boolean;
  autoSuggestMemories: boolean;
  hasActiveConversation: boolean;
  isExtractingSuggestions: boolean;
  onClose: () => void;
  onToggleGlobalMemory: (enabled: boolean) => void;
  onToggleAutoSuggest: (enabled: boolean) => void;
  onSaveMemory: (
    data: {
      id?: string;
      category: MemoryCategory;
      title: string;
      content: string;
      keywords: string[];
      isActive: boolean;
    }
  ) => void;
  onToggleMemoryActive: (memory: MemoryItem) => void;
  onDeleteMemory: (id: string) => void;
  onAcceptSuggestion: (suggestion: MemorySuggestion) => void;
  onDismissSuggestion: (id: string) => void;
  onExtractFromCurrentConversation: () => void;
}

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  [MemoryCategory.PREFERENCE]: 'Preferência',
  [MemoryCategory.PROJECT]: 'Projeto',
  [MemoryCategory.KNOWLEDGE]: 'Conhecimento',
  [MemoryCategory.CONTEXT]: 'Contexto',
};

export const MemoryModal: React.FC<MemoryModalProps> = ({
  isOpen,
  memories,
  suggestions,
  globalMemoryEnabled,
  autoSuggestMemories,
  hasActiveConversation,
  isExtractingSuggestions,
  onClose,
  onToggleGlobalMemory,
  onToggleAutoSuggest,
  onSaveMemory,
  onToggleMemoryActive,
  onDeleteMemory,
  onAcceptSuggestion,
  onDismissSuggestion,
  onExtractFromCurrentConversation,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<MemoryCategory | 'all'>('all');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<MemoryCategory>(MemoryCategory.PREFERENCE);
  const [content, setContent] = useState('');
  const [keywordsText, setKeywordsText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return memories.filter((m) => {
      if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.content.toLowerCase().includes(q) ||
        m.keywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [memories, search, categoryFilter]);

  if (!isOpen) return null;

  const openNewForm = () => {
    setEditingId(undefined);
    setTitle('');
    setCategory(MemoryCategory.PREFERENCE);
    setContent('');
    setKeywordsText('');
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditForm = (m: MemoryItem) => {
    setEditingId(m.id);
    setTitle(m.title);
    setCategory(m.category);
    setContent(m.content);
    setKeywordsText(m.keywords.join(', '));
    setFormError(null);
    setIsFormOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      setFormError('Informe título e conteúdo para salvar na memória.');
      return;
    }
    const existing = editingId ? memories.find((m) => m.id === editingId) : undefined;
    onSaveMemory({
      id: editingId,
      category,
      title: title.trim(),
      content: content.trim(),
      keywords: parseKeywordsInput(keywordsText),
      isActive: existing ? existing.isActive : true,
    });
    setIsFormOpen(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Gerenciador de memória global"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <Brain className="h-5 w-5 text-teal-600 dark:text-teal-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Memória global compartilhada
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Apenas memórias relevantes ao assunto atual são incluídas nas requisições.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar gerenciador de memória"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Global switches & actions */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={globalMemoryEnabled}
                onChange={(e) => onToggleGlobalMemory(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
              />
              <span className="font-medium">Memória global ativa</span>
            </label>

            <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSuggestMemories}
                onChange={(e) => onToggleAutoSuggest(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700 text-teal-600 focus:ring-teal-500"
              />
              <span>Sugerir memórias automaticamente</span>
            </label>
          </div>

          <div className="flex items-center gap-2">
            {hasActiveConversation && (
              <button
                type="button"
                onClick={onExtractFromCurrentConversation}
                disabled={isExtractingSuggestions}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700/80 disabled:opacity-50 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5 text-teal-600 dark:text-teal-400" />
                <span>
                  {isExtractingSuggestions ? 'Analisando...' : 'Sugerir da conversa atual'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={openNewForm}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 text-white px-3 py-1.5 text-xs font-semibold hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Nova memória</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Pending AI Suggestions (Require explicit user approval) */}
          {suggestions.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold text-teal-800 dark:text-teal-300">
                Sugestões pendentes de aprovação ({suggestions.length})
              </h3>
              <div className="space-y-2">
                {suggestions.map((sug) => (
                  <div
                    key={sug.id}
                    className="rounded-xl border border-teal-200 dark:border-teal-900 bg-teal-50/50 dark:bg-teal-950/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {CATEGORY_LABELS[sug.category]}
                        {sug.keywords.length > 0 && ` · ${sug.keywords.join(', ')}`}
                      </div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">
                        {sug.title}
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                        {sug.content}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onAcceptSuggestion(sug)}
                        className="inline-flex items-center gap-1 rounded-lg bg-teal-700 text-white px-3 py-1.5 text-xs font-medium hover:bg-teal-800 cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Salvar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDismissSuggestion(sug.id)}
                        className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Descartar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Create / Edit form */}
          {isFormOpen && (
            <form
              onSubmit={handleSubmit}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-950/60 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                  {editingId ? 'Editar memória' : 'Registrar nova memória'}
                </h3>
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  aria-label="Cancelar formulário de memória"
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {formError && (
                <p className="text-xs text-red-600 dark:text-red-400">{formError}</p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="memory-title"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Título
                  </label>
                  <input
                    id="memory-title"
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Ex: Stack principal do projeto"
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="memory-category"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Categoria
                  </label>
                  <select
                    id="memory-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as MemoryCategory)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value={MemoryCategory.PREFERENCE}>Preferência</option>
                    <option value={MemoryCategory.PROJECT}>Projeto</option>
                    <option value={MemoryCategory.KNOWLEDGE}>Conhecimento</option>
                    <option value={MemoryCategory.CONTEXT}>Contexto</option>
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="memory-content"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Informação armazenada
                </label>
                <textarea
                  id="memory-content"
                  rows={3}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Ex: Prefiro respostas objetivas em TypeScript utilizando Vite e PostgreSQL com PostgREST."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label
                  htmlFor="memory-keywords"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Palavras-chave para recuperação contextual (separadas por vírgula)
                </label>
                <input
                  id="memory-keywords"
                  type="text"
                  value={keywordsText}
                  onChange={(e) => setKeywordsText(e.target.value)}
                  placeholder="typescript, postgres, northflank, arquitetura"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 cursor-pointer"
                >
                  Salvar memória
                </button>
              </div>
            </form>
          )}

          {/* Filter & Search */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 overflow-x-auto">
              {(
                [
                  { id: 'all', label: 'Todas' },
                  { id: MemoryCategory.PREFERENCE, label: 'Preferências' },
                  { id: MemoryCategory.PROJECT, label: 'Projetos' },
                  { id: MemoryCategory.KNOWLEDGE, label: 'Conhecimento' },
                  { id: MemoryCategory.CONTEXT, label: 'Contexto' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategoryFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer ${
                    categoryFilter === tab.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar memórias..."
                aria-label="Buscar memórias"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          {/* Stored memories list */}
          {filtered.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {memories.length === 0
                ? 'Nenhuma memória global registrada ainda. Adicione preferências, projetos ou conhecimentos recorrentes.'
                : 'Nenhuma memória corresponde ao filtro atual.'}
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
              {filtered.map((mem) => (
                <div
                  key={mem.id}
                  className={`p-3.5 flex items-start justify-between gap-3 ${
                    !mem.isActive ? 'opacity-60' : ''
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                      <span>{CATEGORY_LABELS[mem.category]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{mem.isActive ? 'Ativa' : 'Desativada'}</span>
                      {mem.keywords.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono truncate">{mem.keywords.join(', ')}</span>
                        </>
                      )}
                    </div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {mem.title}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                      {mem.content}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleMemoryActive(mem)}
                      aria-label={mem.isActive ? `Desativar memória ${mem.title}` : `Ativar memória ${mem.title}`}
                      className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {mem.isActive ? 'Desativar' : 'Ativar'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditForm(mem)}
                      aria-label={`Editar memória ${mem.title}`}
                      className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteMemory(mem.id)}
                      aria-label={`Excluir memória ${mem.title}`}
                      className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-950/50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
