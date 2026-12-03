import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

export function usesNativeExports() {
  return Capacitor.isNativePlatform();
}

export async function shareExport(blob: Blob, filename: string) {
  const path = `exports/${Date.now()}/${filename.replace(/[\\/:]/g, '_')}`;
  try {
    const chunkSize = 512 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const chunk = blob.slice(offset, offset + chunkSize);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.readAsDataURL(chunk);
      });
      const options = { path, data, directory: Directory.Cache };
      if (offset === 0) await Filesystem.writeFile({ ...options, recursive: true });
      else await Filesystem.appendFile(options);
    }
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
    await Share.share({ title: filename, files: [uri] });
  } catch (error) {
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => {});
    throw error;
  }
}
