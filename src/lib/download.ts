import JSZip from 'jszip';
import { JARVIS_PLUGIN_FILES } from '../data/pluginFiles';

export function downloadSingleFile(filename: string, content: string): void {
  const leafName = filename.split('/').pop() || filename;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = leafName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function downloadPluginZip(): Promise<void> {
  const zip = new JSZip();
  const root = zip.folder('jarvis-ai');
  if (!root) {
    throw new Error('Failed to create archive folder');
  }
  for (const file of JARVIS_PLUGIN_FILES) {
    root.file(file.path, file.content);
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'jarvis-ai-fenn-plugin.zip';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
