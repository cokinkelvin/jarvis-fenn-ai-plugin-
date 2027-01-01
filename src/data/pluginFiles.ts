import type { PluginFile } from '../types/plugin';
import { PLUGIN_CORE_FILES } from './pluginCoreFiles';
import { PLUGIN_SUPPORT_FILES } from './pluginSupportFiles';

export const JARVIS_PLUGIN_FILES: PluginFile[] = [
  ...PLUGIN_CORE_FILES,
  ...PLUGIN_SUPPORT_FILES,
];

export const PLUGIN_TARGET_PATH = '%APPDATA%\\Fenn\\plugins\\jarvis-ai\\';
