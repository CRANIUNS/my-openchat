export interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const SANDBOX_OPENAI_TOOLS: OpenAIToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'create_sandbox',
      description:
        'Cria ou ativa um ambiente sandbox isolado associado a esta conversa usando o provedor configurado (Daytona, E2B ou Modal).',
      parameters: {
        type: 'object',
        properties: {
          provider: {
            type: 'string',
            enum: ['daytona', 'e2b', 'modal'],
            description: 'Provedor de sandbox (opcional; usa o padrão configurado se omitido).',
          },
          language: {
            type: 'string',
            enum: ['python', 'javascript', 'typescript'],
            description: 'Runtime inicial recomendado do ambiente.',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'execute_command',
      description:
        'Executa um comando de terminal dentro do sandbox isolado e retorna stdout, stderr e código de saída.',
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Comando shell a executar no diretório de trabalho.',
          },
          cwd: {
            type: 'string',
            description: 'Diretório relativo ou absoluto dentro do workspace do sandbox.',
          },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'execute_code',
      description:
        'Executa código diretamente no sandbox isolado em Python, JavaScript ou TypeScript.',
      parameters: {
        type: 'object',
        properties: {
          language: {
            type: 'string',
            enum: ['python', 'javascript', 'typescript'],
            description: 'Linguagem de programação do código.',
          },
          code: {
            type: 'string',
            description: 'Código-fonte completo a ser executado.',
          },
        },
        required: ['language', 'code'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Lê o conteúdo de um arquivo dentro do workspace do sandbox.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Caminho do arquivo dentro do workspace.',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Cria ou sobrescreve um arquivo dentro do workspace do sandbox com o conteúdo informado.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Caminho do arquivo dentro do workspace.',
          },
          content: {
            type: 'string',
            description: 'Conteúdo completo a ser gravado no arquivo.',
          },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'Lista arquivos e diretórios no workspace do sandbox.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Diretório a listar (padrão: raiz do workspace).',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Exclui um arquivo ou diretório dentro do workspace do sandbox.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Caminho do arquivo ou diretório a remover.',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'install_package',
      description: 'Instala dependências no sandbox usando npm, pnpm, yarn ou pip.',
      parameters: {
        type: 'object',
        properties: {
          manager: {
            type: 'string',
            enum: ['npm', 'pip', 'pnpm', 'yarn'],
            description: 'Gerenciador de pacotes.',
          },
          packages: {
            type: 'array',
            items: { type: 'string' },
            description: 'Lista de pacotes a instalar (ex: ["express", "zod"]).',
          },
          cwd: {
            type: 'string',
            description: 'Diretório do projeto dentro do workspace.',
          },
        },
        required: ['manager', 'packages'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'git_operation',
      description:
        'Executa operações Git seguras no sandbox (clone HTTPS público, status, diff, commit ou checkout).',
      parameters: {
        type: 'object',
        properties: {
          operation: {
            type: 'string',
            enum: ['clone', 'status', 'diff', 'commit', 'checkout'],
          },
          repoUrl: {
            type: 'string',
            description: 'URL HTTPS do repositório para clone.',
          },
          targetPath: {
            type: 'string',
            description: 'Pasta de destino para clone.',
          },
          message: {
            type: 'string',
            description: 'Mensagem de commit.',
          },
          branch: {
            type: 'string',
            description: 'Nome da branch para checkout.',
          },
          cwd: {
            type: 'string',
            description: 'Diretório do repositório no sandbox.',
          },
        },
        required: ['operation'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_preview',
      description:
        'Inicia um servidor web ou aplicação dentro do sandbox e retorna a URL de pré-visualização suportada pelo provedor.',
      parameters: {
        type: 'object',
        properties: {
          port: {
            type: 'number',
            description: 'Porta HTTP escutada pelo servidor (1024-65535).',
          },
          startCommand: {
            type: 'string',
            description: 'Comando opcional para iniciar o servidor em segundo plano.',
          },
          cwd: {
            type: 'string',
            description: 'Diretório do projeto no workspace.',
          },
        },
        required: ['port'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_execution_logs',
      description: 'Obtém os logs recentes de execução registrados para o sandbox atual.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_sandbox',
      description: 'Interrompe ou pausa o ambiente sandbox atual para economizar recursos.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  },
];

export const SANDBOX_TOOL_NAMES = new Set(
  SANDBOX_OPENAI_TOOLS.map((t) => t.function.name)
);

const TOOL_LABELS: Record<string, string> = {
  create_sandbox: 'Criar sandbox',
  execute_command: 'Executar comando',
  execute_code: 'Executar código',
  read_file: 'Ler arquivo',
  write_file: 'Escrever arquivo',
  list_files: 'Listar arquivos',
  delete_file: 'Excluir arquivo',
  install_package: 'Instalar pacotes',
  git_operation: 'Operação Git',
  start_preview: 'Iniciar pré-visualização',
  get_execution_logs: 'Obter logs',
  stop_sandbox: 'Encerrar sandbox',
};

export function getToolDisplayLabel(toolName: string): string {
  return TOOL_LABELS[toolName] || toolName;
}

export function safeParseToolArgs(rawArgs: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(rawArgs || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed json args
  }
  return {};
}

export interface ToolRiskClassification {
  requiresApproval: boolean;
  reason?: string;
}

const DESTRUCTIVE_COMMAND_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /(^|\s)rm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+|\S+)/i, reason: 'Remoção de arquivos via shell (rm).' },
  { pattern: /(^|\s)(rmdir|shred|unlink|mkfs|dd)\b/i, reason: 'Comando potencialmente destrutivo no sistema de arquivos.' },
  { pattern: /(^|\s)(curl|wget|nc|ncat|ssh|scp)\b/i, reason: 'Acesso de rede externo via shell.' },
  { pattern: /\bgit\s+(push|reset\s+--hard|clean\s+-fd)/i, reason: 'Operação Git destrutiva ou remota.' },
  { pattern: /(^|\s)(kill|pkill|killall|shutdown|reboot)\b/i, reason: 'Encerramento de processos no ambiente.' },
];

export function classifyToolRisk(
  toolName: string,
  args: Record<string, unknown>,
  requireApprovalEnabled: boolean,
  restrictNetwork = true
): ToolRiskClassification {
  if (!requireApprovalEnabled) {
    return { requiresApproval: false };
  }

  if (toolName === 'delete_file') {
    return {
      requiresApproval: true,
      reason: `Exclusão permanente do arquivo "${String(args.path || '')}" no sandbox.`,
    };
  }

  if (toolName === 'stop_sandbox') {
    return {
      requiresApproval: true,
      reason: 'Interrupção/pausa do ambiente sandbox ativo.',
    };
  }

  if (toolName === 'git_operation') {
    const op = String(args.operation || '');
    if (op === 'commit' || op === 'clone') {
      return {
        requiresApproval: true,
        reason:
          op === 'clone'
            ? `Clonagem de repositório externo (${String(args.repoUrl || '')}).`
            : `Criação de commit Git ("${String(args.message || '')}").`,
      };
    }
  }

  if (toolName === 'execute_command') {
    const cmd = String(args.command || '');
    for (const rule of DESTRUCTIVE_COMMAND_PATTERNS) {
      if (rule.pattern.test(cmd)) {
        if (!restrictNetwork && rule.reason.includes('rede externo')) {
          continue;
        }
        return {
          requiresApproval: true,
          reason: `${rule.reason} Comando: ${cmd.slice(0, 120)}`,
        };
      }
    }
  }

  return { requiresApproval: false };
}
