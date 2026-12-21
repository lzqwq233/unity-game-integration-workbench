import fs from 'node:fs/promises';
import path from 'node:path';
import {Workbench} from '../lib/engine.mjs';
import {projectFingerprint,writeJson,readJson,hash} from '../lib/files.mjs';
import {auditPackage} from '../lib/unity.mjs';
const app=await new Workbench(path.resolve('.workbench')).init();const p=app.state.projects[0],job=app.state.jobs[0];
if(job.status!=='completed')throw new Error('最新任务未完成：'+job.message);
const sourceFingerprint=await projectFingerprint(p.sourcePath);if(sourceFingerprint!==p.sourceFingerprint)throw new Error('原工程内容与任务前不一致，请核查');
const fingerprint=await projectFingerprint(p.managedPath);if(fingerprint!==job.fingerprint)throw new Error('验证副本已变化，必须重新运行');
const audit=await auditPackage(p.managedPath,p.config,job.id);await writeJson(path.resolve('.workbench/final-package-audit.json'),audit);
const pipeline=await readJson(path.resolve('.workbench/pipeline-integration-test.json'));
if(pipeline?.jobId===job.id){
  pipeline.passed=job.status==='completed'&&pipeline.originalRestoredExactly&&job.steps.some(s=>s.name.startsWith('Codex 分析与修复')&&s.status==='passed');
  pipeline.message=job.message;pipeline.validationNotes=job.validationNotes||[];await writeJson(path.resolve('.workbench/pipeline-integration-test.json'),pipeline);
}
const summary={passed:true,sourceUnchanged:true,jobId:job.id,sourceFingerprint,fingerprint,codexAutoRepair:pipeline?.passed||false,scenes:job.evidence.structure.scenes,runtimeErrors:job.evidence.smoke.runtimeErrors,businessPassed:job.evidence.business.passed,buildErrors:job.evidence.build.errors,buildWarnings:job.evidence.build.warnings,javaScriptChecked:audit.javaScriptChecked,wasmChecked:audit.wasmChecked,outputPath:audit.output,reportDir:job.reportDir};
await writeJson(path.resolve('.workbench/最终验证摘要.json'),summary);console.log(JSON.stringify(summary,null,2));
