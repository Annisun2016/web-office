export interface CollaborationPolicy {
  canCopy: boolean;
  canPrint: boolean;
  canExport: boolean;
  watermarkUser?: string;
  expiresAtMs: number;
}

export interface AuthQrSession {
  sessionId: string;
  qrPayload: string;
  createdAtMs: number;
  expiresAtMs: number;
  authorizedUser?: string;
  isAuthorized: boolean;
}

export class WriterCollaborationSecurityEngine {
  private static activeSessions = new Map<string, AuthQrSession>();

  public static createQrAuthSession(ttlMs = 300000): AuthQrSession {
    const sessionId = "qr_auth_" + Math.random().toString(36).substring(2, 10);
    const now = Date.now();
    const session: AuthQrSession = {
      sessionId,
      qrPayload: `wo://auth/scan?session=${sessionId}&t=${now}`,
      createdAtMs: now,
      expiresAtMs: now + ttlMs,
      isAuthorized: false
    };
    WriterCollaborationSecurityEngine.activeSessions.set(sessionId, session);
    return session;
  }

  public static authorizeSession(sessionId: string, username: string): boolean {
    const session = WriterCollaborationSecurityEngine.activeSessions.get(sessionId);
    if (!session) return false;
    if (Date.now() > session.expiresAtMs) return false;
    session.isAuthorized = true;
    session.authorizedUser = username;
    return true;
  }

  public static checkAuthorization(sessionId: string): { authorized: boolean; user?: string } {
    const session = WriterCollaborationSecurityEngine.activeSessions.get(sessionId);
    if (!session || !session.isAuthorized) return { authorized: false };
    if (Date.now() > session.expiresAtMs) return { authorized: false };
    return { authorized: true, user: session.authorizedUser };
  }

  public static applySecurityConstraints(
    element: HTMLElement,
    policy: CollaborationPolicy
  ): () => void {
    const copyHandler = (e: ClipboardEvent) => {
      if (!policy.canCopy) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const contextMenuHandler = (e: MouseEvent) => {
      if (!policy.canCopy) {
        e.preventDefault();
      }
    };

    if (!policy.canCopy) {
      element.style.userSelect = "none";
      element.addEventListener("copy", copyHandler, true);
      element.addEventListener("contextmenu", contextMenuHandler, true);
    }

    return () => {
      element.style.userSelect = "";
      element.removeEventListener("copy", copyHandler, true);
      element.removeEventListener("contextmenu", contextMenuHandler, true);
    };
  }

  public static isPrintAllowed(policy: CollaborationPolicy): boolean {
    return policy.canPrint && Date.now() <= policy.expiresAtMs;
  }
}
