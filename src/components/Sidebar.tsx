import React, { useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Brain,
  Check,
  MessageSquarePlus,
  PanelLeftClose,
  Pencil,
  RefreshCw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { SyncState, type AuthSession, type Conversation } from '../types/openchat';

interface SidebarProps {
  conversations: Conversation[];
  activeConversationId: string | null;
  isOpen: boolean;
  memoriesCount: number;
  pendingSuggestionsCount: number;
  syncState: SyncState;
  pendingSyncCount: number;
  authSession: AuthSession | null;
  hasPostgrest: boolean;
  onCloseMobile: () => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, newTitle: string) => void;
  onToggleArchiveConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onOpenMemories: () => void;
  onOpenSettings: () => void;
  onSyncNow: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  conversations,
  activeConversationId,
  isOpen,
  memoriesCount,
  pendingSuggestionsCount,
  syncState,
  pendingSyncCount,
  authSession,
  hasPostgrest,
  onCloseMobile,
  onNewChat,
  onSelectConversation,
  onRenameConversation,
  onToggleArchiveConversation,
  onDeleteConversation,
  onOpenMemories,
  onOpenSettings,
  onSyncNow,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [viewMode, setViewMode] = useState<'active' | 'archived'>('active');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');

  const filtered = conversations.filter((conv) => {
    const isArchived = Boolean(conv.isArchived);
    if (viewMode === 'active' && isArchived) return false;
    if (viewMode === 'archived' && !isArchived) return false;

    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    return (
      conv.title.toLowerCase().includes(q) ||
      conv.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  });

  const startEditing = (conv: Conversation) => {
    setEditingId(conv.id);
    setDraftTitle(conv.title);
  };

  const commitEdit = (id: string) => {
    const trimmed = draftTitle.trim();
    if (trimmed) {
      onRenameConversation(id, trimmed);
    }
    setEditingId(null);
  };

  if (!isOpen) return null;

  const syncLabel = !hasPostgrest
    ? 'Cache IndexedDB local'
    : !authSession
      ? 'PostgREST desconectado'
      : syncState === SyncState.SYNCING
        ? 'Sincronizando...'
        : pendingSyncCount > 0
          ? `Pendente (${pendingSyncCount})`
          : syncState === SyncState.ERROR
            ? 'Falha na sincronização'
            : 'Sincronizado (PostgreSQL)';

  return (
    <>
      <div
        className="fixed inset-0 z-30 bg-slate-950/40 md:hidden"
        onClick={onCloseMobile}
        aria-hidden="true"
      />

      <aside
        aria-label="Histórico de conversas"
        className="fixed inset-y-0 left-0 z-40 w-[278px] shrink-0 flex flex-col border-r border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 md:static"
      >
        <div className="p-3 flex items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              onNewChat();
              onCloseMobile();
            }}
            className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 px-3.5 py-2 text-sm font-medium hover:opacity-90 transition-opacity whitespace-nowrap cursor-pointer"
          >
            <MessageSquarePlus className="h-4 w-4 shrink-0" />
            <span>Nova conversa</span>
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Recolher barra lateral"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800 transition-colors cursor-pointer md:hidden"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>

        <div className="p-3 pb-2 space-y-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar conversas..."
              aria-label="Buscar no histórico de conversas"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
            />
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-200/60 dark:bg-slate-800/80 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('active')}
              className={`py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'active'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Ativas
            </button>
            <button
              type="button"
              onClick={() => setViewMode('archived')}
              className={`py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'archived'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Arquivadas
            </button>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-2 py-1 space-y-1">
          {filtered.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              {viewMode === 'archived'
                ? 'Nenhuma conversa arquivada.'
                : conversations.length === 0
                  ? 'Suas conversas aparecerão aqui.'
                  : 'Nenhuma conversa encontrada.'}
            </div>
          ) : (
            filtered.map((conv) => {
              const isActive = conv.id === activeConversationId;
              const isEditing = editingId === conv.id;

              if (isEditing) {
                return (
                  <div
                    key={conv.id}
                    className="flex items-center gap-1 rounded-lg bg-white dark:bg-slate-800 border border-teal-500/50 p-1.5"
                  >
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitEdit(conv.id);
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      autoFocus
                      aria-label={`Renomear conversa ${conv.title}`}
                      className="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => commitEdit(conv.id)}
                      aria-label="Confirmar novo nome"
                      className="p-1 text-teal-600 dark:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-700 rounded cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      aria-label="Cancelar renomeação"
                      className="p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700 rounded cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              }

              return (
                <div
                  key={conv.id}
                  className={`group flex items-center gap-1 rounded-lg px-2.5 py-2 transition-colors ${
                    isActive
                      ? 'bg-slate-200/80 text-slate-950 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-700 hover:bg-slate-200/50 dark:text-slate-300 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectConversation(conv.id);
                      onCloseMobile();
                    }}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="truncate text-sm font-medium">{conv.title}</div>
                  </button>

                  <div className="flex items-center gap-0.5 shrink-0 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => startEditing(conv)}
                      aria-label={`Renomear conversa ${conv.title}`}
                      className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-300/60 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-700 cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleArchiveConversation(conv.id)}
                      aria-label={
                        conv.isArchived
                          ? `Desarquivar conversa ${conv.title}`
                          : `Arquivar conversa ${conv.title}`
                      }
                      title={conv.isArchived ? 'Desarquivar' : 'Arquivar'}
                      className="p-1 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-300/60 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-700 cursor-pointer"
                    >
                      {conv.isArchived ? (
                        <ArchiveRestore className="h-3.5 w-3.5" />
                      ) : (
                        <Archive className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteConversation(conv.id)}
                      aria-label={`Excluir conversa ${conv.title}`}
                      className="p-1 rounded text-slate-500 hover:text-red-600 hover:bg-red-50 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-950/50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </nav>

        <div className="p-3 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
          {hasPostgrest && (
            <div className="flex items-center justify-between px-2 py-1 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="truncate">{syncLabel}</span>
              {authSession && (
                <button
                  type="button"
                  onClick={onSyncNow}
                  aria-label="Sincronizar com PostgreSQL"
                  title="Sincronizar agora"
                  className="p-1 rounded hover:bg-slate-200/60 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${syncState === SyncState.SYNCING ? 'animate-spin' : ''}`}
                  />
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              onOpenMemories();
              onCloseMobile();
            }}
            className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200/60 dark:text-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-2.5">
              <Brain className="h-4 w-4 shrink-0" />
              <span>Memória global</span>
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {pendingSuggestionsCount > 0
                ? `${memoriesCount} · +${pendingSuggestionsCount}`
                : memoriesCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onOpenSettings();
              onCloseMobile();
            }}
            className="w-full inline-flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200/60 dark:text-slate-200 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span>Configurações</span>
          </button>
        </div>
      </aside>
    </>
  );
};
