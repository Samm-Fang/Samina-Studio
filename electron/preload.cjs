const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  platform: process.platform,
  alignTrafficLights: (centerY, controlsHeight) => ipcRenderer.invoke("align-traffic-lights", centerY, controlsHeight),
  setTitlebarTheme: (theme, scrimmed) => ipcRenderer.send("set-titlebar-theme", theme, scrimmed === true),
  setApplicationMenuState: (state) => ipcRenderer.send("application-menu-state", state),
  onApplicationMenuCommand: (listener) => {
    const forward = (_event, command) => listener(command);
    ipcRenderer.on("application-menu-command", forward);
    return () => ipcRenderer.removeListener("application-menu-command", forward);
  },
  saveGeneratedFile: (payload) => ipcRenderer.invoke("save-generated-file", payload),
  consumePendingProjectFile: () => ipcRenderer.invoke("consume-pending-project-file"),
  onOpenProjectFile: (listener) => {
    const forward = (_event, payload) => listener(payload);
    ipcRenderer.on("open-project-file", forward);
    return () => ipcRenderer.removeListener("open-project-file", forward);
  },
  writeProjectRecovery: (payload) => ipcRenderer.invoke("write-project-recovery", payload),
  readProjectRecovery: () => ipcRenderer.invoke("read-project-recovery"),
  clearProjectRecovery: () => ipcRenderer.invoke("clear-project-recovery"),
  setGeneratedFileDirectory: (directory) =>
    ipcRenderer.invoke("set-generated-file-directory", directory),
  pickGeneratedFileDirectory: () =>
    ipcRenderer.invoke("pick-generated-file-directory"),
  getInterfaceScale: () => ipcRenderer.invoke("get-interface-scale"),
  setInterfaceScale: (preference) =>
    ipcRenderer.invoke("set-interface-scale", preference),
  onInterfaceScaleChanged: (listener) => {
    const forward = (_event, payload) => listener(payload);
    ipcRenderer.on("interface-scale-changed", forward);
    return () => ipcRenderer.removeListener("interface-scale-changed", forward);
  },
  setLanguage: (lang) => ipcRenderer.send("set-language", lang),
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  claimWelcomePoster: () => ipcRenderer.invoke("claim-samina-welcome-poster"),
  getNativeBedModel: (deviceProfileId) =>
    ipcRenderer.invoke("get-native-bed-model", deviceProfileId),
  getWorkshopRuntimeMode: () =>
    ipcRenderer.invoke("get-workshop-runtime-mode"),
  openWiki: (url) => ipcRenderer.invoke("open-wiki", url),
  openGradientModel: (url) => ipcRenderer.invoke("open-gradient-model", url),
  openReleaseUrl: (url) => ipcRenderer.invoke("open-release-url", url),
  pickWorkshopImage: () =>
    ipcRenderer.invoke("pick-workshop-image"),
});
