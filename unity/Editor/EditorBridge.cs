using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Collections.Generic;
using UnityEngine;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine.SceneManagement;
using UnityEditor.Build.Reporting;

namespace GameWorkbench
{
    [Serializable] public class Request {
        public string stage, runId, appId, rewardedVideoId, interstitialId, bannerId, displayName, companyName, outputDirectory;
        public bool applyDisplayName;
        public int smokeSeconds = 12;
    }
    [Serializable] public class Result {
        public string stage, runId, message, unityVersion;
        public bool passed;
        public int scenes, missingScripts, runtimeErrors, frames, warnings, errors;
        public string[] details;
    }
    [InitializeOnLoad]
    public static class EditorBridge
    {
        const string DirectoryName = "GameWorkbenchReports";
        static double playStarted;
        static int frameCount;
        static int phase;
        static bool previousAudio,previousRunInBackground;
        static float previousScale;
        static readonly List<string> runtimeErrors = new List<string>();
        static Request Load() { return JsonUtility.FromJson<Request>(File.ReadAllText(Path.Combine(DirectoryName,"request.json"))); }
        static EditorBridge() {
            if(SessionState.GetBool("GWB.Exit",false))EditorApplication.delayCall+=()=>{
                if(!EditorApplication.isPlayingOrWillChangePlaymode){SessionState.SetBool("GWB.Exit",false);EditorApplication.Exit(SessionState.GetBool("GWB.Pass",false)?0:1);}
            };
            if (SessionState.GetBool("GWB.Smoke",false)) {
                EditorApplication.update += Tick;
                Application.logMessageReceived += Capture;
                EditorApplication.playModeStateChanged += OnPlayState;
                playStarted = EditorApplication.timeSinceStartup;
            }
        }
        static void Save(Request request, Result result) {
            result.stage=request.stage; result.runId=request.runId; result.unityVersion=Application.unityVersion;
            System.IO.Directory.CreateDirectory(DirectoryName);
            File.WriteAllText(Path.Combine(DirectoryName,request.stage+".json"),JsonUtility.ToJson(result,true));
            Debug.Log("[GameWorkbench] "+request.stage+": "+result.message);
        }
        public static void Execute() {
            var request=Load();
            try {
                Result result;
                if(request.stage=="configure") result=Configure(request);
                else if(request.stage=="validate") result=Validate();
                else if(request.stage=="build") result=Build(request);
                else throw new Exception("未知阶段："+request.stage);
                Save(request,result);
                if(!result.passed) EditorApplication.Exit(1);
            } catch(Exception error) {
                Save(request,new Result{passed=false,message=error.ToString()});
                Debug.LogException(error); EditorApplication.Exit(1);
            }
        }
        static Type TypeNamed(string name) {
            return AppDomain.CurrentDomain.GetAssemblies().Select(a=>a.GetType(name)).FirstOrDefault(t=>t!=null);
        }
        static object Settings() {
            var type=TypeNamed("TTSDK.Tool.StarkBuilderSettings");
            if(type==null) throw new Exception("未找到官方 TTSDK 构建库");
            var method=type.GetMethods(BindingFlags.Public|BindingFlags.Static).First(m=>m.Name=="LoadSettings");
            return method.Invoke(null,method.GetParameters().Select(p=>p.HasDefaultValue?p.DefaultValue:(p.ParameterType==typeof(bool)?(object)false:null)).ToArray());
        }
        static void Property(object target,string name,object value,bool required=false) {
            var type=target.GetType();var property=type.GetProperty(name,BindingFlags.Public|BindingFlags.Instance);
            if(property!=null&&property.CanWrite) { property.SetValue(target,value);return; }
            var field=type.GetField(name,BindingFlags.Public|BindingFlags.Instance);
            if(field!=null) {field.SetValue(target,value);return;}
            if(required) throw new Exception("SDK 配置字段缺失："+name);
        }
        static Result Configure(Request request) {
            var settings=Settings();
            Property(settings,"appId",request.appId,true);
            Property(settings,"OutputDir",request.outputDirectory,true);
            Property(settings,"webglPackagePath",Path.Combine(request.outputDirectory,"tt-minigame"));
            if(request.applyDisplayName&&!string.IsNullOrEmpty(request.displayName)) PlayerSettings.productName=request.displayName;
            EditorUtility.SetDirty((UnityEngine.Object)settings);
            var save=settings.GetType().GetMethod("Save",Type.EmptyTypes);if(save!=null)save.Invoke(settings,null);
            AssetDatabase.SaveAssets();
            return new Result{passed=true,message="官方 SDK AppID 和导出目录已配置"};
        }
        static Result Validate() {
            var scenes=EditorBuildSettings.scenes.Where(s=>s.enabled).ToArray();
            if(scenes.Length==0)throw new Exception("没有启用的构建场景");
            var previous=EditorSceneManager.GetSceneManagerSetup();int missing=0;
            var details=new List<string>();
            try {
                foreach(var item in scenes) {
                    if(!File.Exists(item.path))throw new Exception("场景不存在："+item.path);
                    var scene=EditorSceneManager.OpenScene(item.path);
                    int count=scene.GetRootGameObjects().SelectMany(g=>g.GetComponentsInChildren<Transform>(true)).Sum(t=>GameObjectUtility.GetMonoBehavioursWithMissingScriptCount(t.gameObject));
                    missing+=count;details.Add(item.path+": missing="+count);
                }
            } finally {if(previous.Any(s=>s.isLoaded))EditorSceneManager.RestoreSceneManagerSetup(previous);}
            return new Result{passed=missing==0,scenes=scenes.Length,missingScripts=missing,message=missing==0?"启用场景脚本引用检查通过":"场景存在丢失脚本",details=details.ToArray()};
        }
        static Result Build(Request request) {
            Configure(request);var settings=Settings();
            var builder=TypeNamed("TTSDK.Tool.DouyinBuilder");if(builder==null)throw new Exception("未找到官方 DouyinBuilder");
            var method=builder.GetMethods(BindingFlags.Static|BindingFlags.Public).Where(m=>m.Name=="BuildWebGL").FirstOrDefault(m=>m.GetParameters().Length>0&&m.GetParameters()[0].ParameterType.IsInstanceOfType(settings)&&m.GetParameters().Skip(1).All(p=>p.HasDefaultValue));
            if(method==null)throw new Exception("当前 SDK 的 BuildWebGL 签名不支持，请添加版本适配器");
            var args=method.GetParameters().Select((p,i)=>i==0?settings:p.DefaultValue).ToArray();
            var value=method.Invoke(null,args);
            var report=value as BuildReport;
            if(report==null&&value!=null)report=value.GetType().GetProperty("BuildReport")?.GetValue(value,null) as BuildReport;
            if(report==null)throw new Exception("官方 SDK 没有返回可确认的 BuildReport");
            bool passed=report.summary.result==BuildResult.Succeeded&&report.summary.totalErrors==0;
            return new Result{passed=passed,errors=(int)report.summary.totalErrors,warnings=(int)report.summary.totalWarnings,message=report.summary.result.ToString()};
        }
        public static void Smoke() {
            var request=Load();var first=EditorBuildSettings.scenes.FirstOrDefault(s=>s.enabled);
            if(first==null)throw new Exception("没有启用场景");
            EditorSceneManager.OpenScene(first.path);runtimeErrors.Clear();frameCount=0;phase=0;
            SessionState.SetBool("GWB.Smoke",true);
            EditorApplication.update-=Tick;EditorApplication.update+=Tick;
            Application.logMessageReceived-=Capture;Application.logMessageReceived+=Capture;
            EditorApplication.playModeStateChanged-=OnPlayState;EditorApplication.playModeStateChanged+=OnPlayState;
            EditorApplication.isPlaying=true;playStarted=EditorApplication.timeSinceStartup;
        }
        static void Capture(string message,string stack,LogType kind) {
            if(kind==LogType.Error||kind==LogType.Exception||kind==LogType.Assert)runtimeErrors.Add(message+"\n"+stack);
        }
        static void Tick() {
            if(!SessionState.GetBool("GWB.Smoke",false))return;
            if(!EditorApplication.isPlaying) {
                if(EditorApplication.timeSinceStartup-playStarted>90)FinishSmoke(false,"无法进入 Play Mode");return;
            }
            if(phase==0){
                previousAudio=AudioListener.pause;previousScale=Time.timeScale;previousRunInBackground=Application.runInBackground;
                Application.runInBackground=true;FrameProbe.Frames=0;
                var probe=new GameObject("GameWorkbenchFrameProbe");probe.AddComponent<FrameProbe>();UnityEngine.Object.DontDestroyOnLoad(probe);
                phase=1;playStarted=EditorApplication.timeSinceStartup;
            }
            frameCount=FrameProbe.Frames;
            var request=Load();
            double elapsed=EditorApplication.timeSinceStartup-playStarted;
            if(phase==1&&elapsed>2){AudioListener.pause=true;phase=2;SessionState.SetInt("GWB.PauseFrames",frameCount);}
            if(phase==2&&elapsed>4){
                if(frameCount<=SessionState.GetInt("GWB.PauseFrames",0)+2)runtimeErrors.Add("声音暂停期间游戏帧未推进");
                AudioListener.pause=previousAudio;phase=3;
            }
            if(EditorApplication.timeSinceStartup-playStarted>=Math.Max(8,request.smokeSeconds)) {
                FinishSmoke(runtimeErrors.Count==0&&frameCount>10,"启动跨帧运行检查；业务操作需由项目适配器补充");
            }
        }
        static void OnPlayState(PlayModeStateChange state) {
            if(state==PlayModeStateChange.EnteredEditMode&&SessionState.GetBool("GWB.Exit",false)) {
                SessionState.SetBool("GWB.Exit",false);EditorApplication.Exit(SessionState.GetBool("GWB.Pass",false)?0:1);
            }
        }
        static void FinishSmoke(bool passed,string message) {
            AudioListener.pause=previousAudio;Time.timeScale=previousScale;Application.runInBackground=previousRunInBackground;
            SessionState.SetBool("GWB.Smoke",false);SessionState.SetBool("GWB.Pass",passed);SessionState.SetBool("GWB.Exit",true);
            Save(Load(),new Result{passed=passed,message=message,frames=frameCount,runtimeErrors=runtimeErrors.Count,details=runtimeErrors.ToArray()});
            if(EditorApplication.isPlaying)EditorApplication.isPlaying=false;else EditorApplication.Exit(passed?0:1);
        }
    }
}
