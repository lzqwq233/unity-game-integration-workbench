const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('desktop',{
  choosePath:type=>ipcRenderer.invoke('choose-path',type),
  openPath:value=>ipcRenderer.invoke('open-path',value)
});
