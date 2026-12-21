// Focusing alone cannot reveal a window hidden by the Windows launcher.
function revealWindow(window){
  if(!window||window.isDestroyed())return false;
  if(window.isMinimized())window.restore();
  window.show();
  window.focus();
  return true;
}
module.exports={revealWindow};
