import { randomUUID } from "node:crypto";
import desktopViewerModule from "./desktop-viewer.cjs";
import { desktopViewerPermissionAllowed } from "./desktop-viewer-permissions.mjs";
import desktopWorkspaceModule from "./desktop-workspace.cjs";
import { desktopViewerErrorPage } from "./error-pages.mjs";
import { windowBackground } from "./window-chrome.mjs";

const { desktopViewerUrl, sameDesktopViewerOrigin } = desktopViewerModule;
const { createDesktopWorkspaceManager } = desktopWorkspaceModule;

export function installDesktopViewer({ ipcMain, localOnly, BrowserWindow, WebContentsView, shell, nativeTheme, icon, mainWindow }) {
  let desktopViewerWindow = null;
  let desktopViewerOwner = null;
  let desktopViewerContextId = null;
  let desktopWorkspaceManager = null;
  let desktopWorkspaceOwner = null;

  function notifyDesktopViewer(open) {
    if (!desktopViewerOwner?.isDestroyed()) {
      desktopViewerOwner.send("desktop-viewer:state", {
        open,
        contextId: desktopViewerContextId,
      });
    }
  }

  function openDesktopViewer(owner, rawUrl, rawTitle, contextId) {
    if (!owner || owner.isDestroyed()) throw new Error("The FluffyBot window is unavailable");
    const url = desktopViewerUrl(rawUrl);
    const titleCandidate = Object.prototype.toString.call(rawTitle) === "[object String]" ? rawTitle.trim() : "";
    const title = titleCandidate ? titleCandidate.slice(0, 80) : "Live desktop";

    const nextContextId =
      Object.prototype.toString.call(contextId) === "[object String]" ? contextId.slice(0, 120) : null;

    // Clear the ref first so the stale window's close handler no-ops; a token-bearing URL is never retained.
    if (desktopViewerWindow && !desktopViewerWindow.isDestroyed()) {
      const previous = desktopViewerWindow;
      const previousOwner = desktopViewerOwner;
      const previousContextId = desktopViewerContextId;
      desktopViewerWindow = null;
      previous.close();
      if (previousContextId !== nextContextId && previousOwner && !previousOwner.isDestroyed()) {
        previousOwner.send("desktop-viewer:state", { open: false, contextId: previousContextId });
      }
    }
    desktopViewerOwner = owner.webContents;
    desktopViewerContextId = nextContextId;

    const viewer = new BrowserWindow({
      width: 1220,
      height: 820,
      minWidth: 760,
      minHeight: 520,
      parent: owner,
      modal: false,
      show: false,
      title,
      icon,
      backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // Non-persistent partition: provider cookies stay out of the app renderer and die on exit.
        partition: "fluffybot-desktop-viewer",
      },
    });
    desktopViewerWindow = viewer;
    const viewerOrigin = url.origin;

    viewer.webContents.session.setPermissionCheckHandler((_webContents, permission, requestingOrigin) =>
      desktopViewerPermissionAllowed(permission, requestingOrigin, viewerOrigin),
    );
    viewer.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) =>
      callback(desktopViewerPermissionAllowed(permission, details?.requestingUrl || webContents.getURL(), viewerOrigin)),
    );

    // A child window gets keystrokes only once focused; unfocused, typing lands in the app's composer.
    viewer.once("ready-to-show", () => {
      if (viewer.isDestroyed()) return;
      viewer.show();
      viewer.focus();
      viewer.webContents.focus();
    });
    viewer.on("closed", () => {
      if (desktopViewerWindow !== viewer) return;
      desktopViewerWindow = null;
      notifyDesktopViewer(false);
      desktopViewerOwner = null;
      desktopViewerContextId = null;
    });
    viewer.on("page-title-updated", (event) => {
      event.preventDefault();
      viewer.setTitle(title);
    });
    viewer.webContents.setWindowOpenHandler(({ url: target }) => {
      try {
        const external = desktopViewerUrl(target);
        void shell.openExternal(external.toString());
      } catch {
      }
      return { action: "deny" };
    });
    viewer.webContents.on("will-navigate", (event, target) => {
      if (sameDesktopViewerOrigin(target, viewerOrigin)) return;
      event.preventDefault();
      try {
        void shell.openExternal(desktopViewerUrl(target).toString());
      } catch {
      }
    });
    viewer.webContents.on("did-fail-load", (_event, code, description, failedUrl, isMainFrame) => {
      if (!isMainFrame || code === -3 || viewer.isDestroyed() || failedUrl.startsWith("data:")) return;
      void viewer.loadURL(desktopViewerErrorPage(description || "The viewer did not respond.", url.toString()));
    });

    notifyDesktopViewer(true);
    void viewer.loadURL(url.toString()).catch((error) => {
      if (viewer.isDestroyed()) return;
      void viewer.loadURL(desktopViewerErrorPage(error?.message ?? "The viewer did not respond.", url.toString()));
    });
    return true;
  }

  function ensureDesktopWorkspace(owner) {
    if (!owner || owner.isDestroyed()) throw new Error("The FluffyBot window is unavailable");
    if (desktopWorkspaceManager) {
      if (desktopWorkspaceOwner !== owner) {
        throw new Error("The two-desktop view belongs to another app window");
      }
      return desktopWorkspaceManager;
    }

    desktopWorkspaceOwner = owner;
    const manager = createDesktopWorkspaceManager({
      owner,
      createView: (options) => new WebContentsView(options),
      partitionPrefix: `fluffybot-desktop-workspace-${randomUUID()}`,
      notify: (state) => {
        if (!owner.isDestroyed() && !owner.webContents.isDestroyed()) {
          owner.webContents.send("desktop-workspace:state", state);
        }
      },
    });
    desktopWorkspaceManager = manager;

    // Native child views outlive the renderer DOM; close both panes so no secret-bearing noVNC URL survives.
    owner.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) manager.closeAll();
    });
    owner.webContents.on("render-process-gone", () => manager.closeAll());
    owner.once("closed", () => {
      manager.closeAll();
      if (desktopWorkspaceManager === manager) {
        desktopWorkspaceManager = null;
        desktopWorkspaceOwner = null;
      }
    });
    return manager;
  }

  function desktopWorkspaceForEvent(event, create = false) {
    const owner = mainWindow();
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents) {
      throw new Error("The two-desktop view is available only to the main app window");
    }
    if (desktopWorkspaceManager && desktopWorkspaceOwner !== owner) {
      throw new Error("The two-desktop view belongs to another app window");
    }
    return create ? ensureDesktopWorkspace(owner) : desktopWorkspaceManager;
  }

  // The Boat VNC viewer must be a top-level page for its token exchange.
  ipcMain.handle("desktop-viewer:open", localOnly("desktop-viewer:open", (event, rawUrl, title, contextId) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    return openDesktopViewer(owner, rawUrl, title, contextId);
  }));

  // URL validation, sandboxing, session isolation and the one-interactive-pane rule stay here, not in the renderer.
  ipcMain.handle("desktop-workspace:open", localOnly("desktop-workspace:open", (event, input) =>
    desktopWorkspaceForEvent(event, true).open(input),
  ));
  ipcMain.handle("desktop-workspace:layout", localOnly("desktop-workspace:layout", (event, items) => {
    const manager = desktopWorkspaceForEvent(event);
    if (!manager) return false;
    return manager.layout(items);
  }));
  ipcMain.handle("desktop-workspace:set-interactive", localOnly("desktop-workspace:set-interactive", (event, contextId) => {
    const manager = desktopWorkspaceForEvent(event);
    if (!manager) return contextId == null;
    return manager.setInteractive(contextId);
  }));
  ipcMain.handle("desktop-workspace:close", localOnly("desktop-workspace:close", (event, contextId) => {
    const manager = desktopWorkspaceForEvent(event);
    if (!manager) return true;
    return manager.close(contextId);
  }));

  // Only the owner of the current viewer may close it.
  ipcMain.handle("desktop-viewer:close", localOnly("desktop-viewer:close", (_event, contextId) => {
    const scoped = Object.prototype.toString.call(contextId) === "[object String]" ? contextId : null;
    if (scoped !== desktopViewerContextId) return false;
    if (desktopViewerWindow && !desktopViewerWindow.isDestroyed()) desktopViewerWindow.close();
    return true;
  }));

  ipcMain.handle("desktop-viewer:state-now", localOnly("desktop-viewer:state-now", () => ({
    open: Boolean(desktopViewerWindow && !desktopViewerWindow.isDestroyed()),
    contextId: desktopViewerContextId,
  })));
}
