// Microsoft sends you back here after sign-in; this hands the result to the app and returns to it.
msalRedirectBridge.broadcastResponseToMainFrame().catch(() => { location.replace("./"); });
