// Bridge to the AllNoted Android app (present only inside the app's WebView).
interface NativeBridge {
  recording(active: boolean): void;
  keepScreenOn(on: boolean): void;
  setTheme(bg: string, light: boolean): void;
  refreshWidget(): void;
  // Native microphone recording (newer app versions only).
  recStart?(id: string): boolean;
  recStop?(): void;
  recPause?(): boolean;
  recResume?(): boolean;
  recLevel?(): number;
  recActive?(): boolean;
}
export const native: NativeBridge | null = (window as any).AllNotedNative || null;
export const isAndroidApp = !!native;
