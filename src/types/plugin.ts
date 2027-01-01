export type PluginFileCategory = 'manifest' | 'runtime' | 'security' | 'hotkey' | 'test' | 'docs';

export interface PluginFile {
  path: string;
  language: 'toml' | 'python' | 'markdown' | 'text';
  category: PluginFileCategory;
  summary: string;
  content: string;
}

export type ProtocolDirection = 'stdin' | 'stdout' | 'stderr';

export interface ProtocolLogEntry {
  id: string;
  timestamp: string;
  direction: ProtocolDirection;
  messageType: string;
  payload: string;
}

export type ActionRiskLevel = 'safe' | 'gated' | 'blocked';

export type ActionToolName =
  | 'reply_only'
  | 'copy_text'
  | 'open_url'
  | 'save_note'
  | 'launch_app'
  | 'shell_run'
  | 'file_edit';

export interface PlannedAction {
  tool: ActionToolName;
  title: string;
  summary: string;
  risk: ActionRiskLevel;
  requiresConfirmation: boolean;
  dryRunPreview: string;
  target: string;
  timeoutSec?: number;
  denylistReason?: string;
  args: {
    text?: string;
    url?: string;
    noteTitle?: string;
    noteBody?: string;
    app?: string;
    command?: string;
    cwd?: string;
    filePath?: string;
    diffPreview?: string;
  };
}

export interface JarvisPlanResponse {
  reply: string;
  model: string;
  statusNote: string;
  action: PlannedAction;
}

export type AppSection = 'simulator' | 'files' | 'protocol' | 'guide';

export type FennViewMode = 'pill' | 'tile' | 'page';

export interface DroppedFileItem {
  name: string;
  path: string;
}
