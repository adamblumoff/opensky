const { contextBridge, ipcRenderer: ipc } = require("electron");
contextBridge.exposeInMainWorld("sky", {
  on: (name, fn) => {
    if (["ui", "mark", "clear"].includes(name))
      ipc.on(name, (_, ...args) => fn(...args));
  },
  send: (name, ...args) => {
    if (
      ["resize", "stop", "hide", "result", "audio", "command", "warm"].includes(
        name,
      )
    )
      ipc.send(name, ...args);
  },
  invoke: (name, ...args) => {
    if (
      [
        "voice",
        "save",
        "settings",
        "account",
        "routerModels",
        "gatewayModels",
        "localModels",
        "localGuide",
        "permissions",
        "testScreen",
        "recordFrame",
        "getKey",
      ].includes(name)
    )
      return ipc.invoke(name, ...args);
  },
});
