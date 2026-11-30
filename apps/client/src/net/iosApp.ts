type ClipboardHandler = {
  postMessage: (text: string) => Promise<boolean>;
};

export function getIosClipboardHandler(): ClipboardHandler | undefined {
  const appWindow = window as Window & {
    webkit?: { messageHandlers?: { fengjingCopy?: ClipboardHandler } };
  };
  return appWindow.webkit?.messageHandlers?.fengjingCopy;
}

export function isIosApp(): boolean {
  return typeof window !== 'undefined' && Boolean(getIosClipboardHandler());
}
