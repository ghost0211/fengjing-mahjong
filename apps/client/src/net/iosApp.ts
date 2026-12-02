type TextMessageHandler = {
  postMessage: (text: string) => Promise<boolean>;
};

function getIosMessageHandlers() {
  const appWindow = window as Window & {
    webkit?: {
      messageHandlers?: {
        fengjingCopy?: TextMessageHandler;
        fengjingShareSettlement?: TextMessageHandler;
      };
    };
  };
  return appWindow.webkit?.messageHandlers;
}

export function getIosClipboardHandler(): TextMessageHandler | undefined {
  return getIosMessageHandlers()?.fengjingCopy;
}

export function getIosSettlementShareHandler(): TextMessageHandler | undefined {
  return getIosMessageHandlers()?.fengjingShareSettlement;
}

export function isIosApp(): boolean {
  return typeof window !== 'undefined' && Boolean(getIosClipboardHandler());
}
