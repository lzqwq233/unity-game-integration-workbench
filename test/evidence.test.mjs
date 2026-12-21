import test from 'node:test';
import assert from 'node:assert/strict';
import {separateVerificationNotes} from '../lib/engine.mjs';
test('实际本地验证完成后，将 AI 的未验证说明单独保存',()=>{
  const job={status:'needs_attention',blockers:['按要求未构建、未运行真机；重新编译仍需验证。'],evidence:{structure:{passed:true},smoke:{passed:true},build:{passed:true},package:{passed:true}}};
  assert.equal(separateVerificationNotes(job),true);assert.equal(job.status,'completed');assert.equal(job.blockers.length,0);assert.equal(job.validationNotes.length,1);
});
test('没有构建证据或仍有真实依赖阻塞时不得清除阻塞',()=>{
  const job={status:'needs_attention',blockers:['按要求未构建、未运行真机；仍需验证。'],evidence:{structure:{passed:true},smoke:{passed:true}}};
  assert.equal(separateVerificationNotes(job),false);assert.equal(job.status,'needs_attention');
  const dependency={status:'needs_attention',blockers:['缺少业务服务地址，无法完成登录接入'],evidence:{structure:{passed:true},smoke:{passed:true},build:{passed:true},package:{passed:true}}};
  assert.equal(separateVerificationNotes(dependency),false);assert.equal(dependency.blockers.length,1);
});
