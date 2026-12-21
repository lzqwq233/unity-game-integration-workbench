import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {revealWindow}=createRequire(import.meta.url)('../desktop/window-lifecycle.cjs');

test('重复启动会显示隐藏窗口，然后聚焦',()=>{
  const calls=[];
  const window={isDestroyed:()=>false,isMinimized:()=>false,show:()=>calls.push('show'),focus:()=>calls.push('focus')};
  assert.equal(revealWindow(window),true);assert.deepEqual(calls,['show','focus']);
});

test('最小化窗口先恢复，再显示并聚焦；已关闭窗口安全忽略',()=>{
  const calls=[];
  const window={isDestroyed:()=>false,isMinimized:()=>true,restore:()=>calls.push('restore'),show:()=>calls.push('show'),focus:()=>calls.push('focus')};
  assert.equal(revealWindow(window),true);assert.deepEqual(calls,['restore','show','focus']);
  assert.equal(revealWindow(null),false);assert.equal(revealWindow({isDestroyed:()=>true}),false);
});
