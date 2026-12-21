using System;
using System.Runtime.InteropServices;
using UnityEngine;
#if UNITY_WEBGL && !UNITY_EDITOR
using TTSDK;
#endif

namespace GameWorkbench
{
    [Serializable] public class PlatformConfig { public string appId,rewardedVideoId,interstitialId,bannerId; }
    [Serializable] class AdEvent { public int request;public string kind,message;public bool ended; }
    // Business adapters use this facade only when replacing an old channel entry.
    // Existing DYADSS projects keep their runtime until an explicit migration patch routes here.
    public sealed class Ads : MonoBehaviour
    {
        static Ads instance;PlatformConfig config;Action reward,failure;
        int generation;bool pending,showing,ready;float deadline,oldScale;bool oldAudio;
        public static bool IsBusy { get {return instance!=null&&instance.pending;} }
#if UNITY_WEBGL && !UNITY_EDITOR
        [DllImport("__Internal")]static extern void GWBAdBegin(string id,int request,int interstitial);
        [DllImport("__Internal")]static extern IntPtr GWBAdPoll();
        [DllImport("__Internal")]static extern void GWBAdEnd(int request);
        [DllImport("__Internal")]static extern void GWBAdFree(IntPtr value);
#endif
        static Ads Get() {
            if(instance==null){var go=new GameObject("GameWorkbenchAds");instance=go.AddComponent<Ads>();DontDestroyOnLoad(go);}return instance;
        }
        void Awake() {
            if(instance!=null&&instance!=this){Destroy(gameObject);return;}instance=this;
            var resource=Resources.Load<TextAsset>("GameWorkbenchConfig");
            config=resource==null?new PlatformConfig():JsonUtility.FromJson<PlatformConfig>(resource.text);
#if UNITY_WEBGL && !UNITY_EDITOR
            // The existing adapter owns SDK initialization, when present.
            var existing=Type.GetType("DYADSS, Assembly-CSharp");
            if(existing!=null){ready=true;return;}
            try {TT.InitSDK((code,env)=>{ready=code==0;if(!ready)Debug.LogWarning("[GameWorkbench] SDK init="+code);});}
            catch(Exception error){Debug.LogException(error);}
#else
            ready=true;
#endif
        }
        public static bool ShowReward(Action onReward,Action onFailure=null) {return Get().Begin(false,onReward,onFailure);}
        public static bool ShowInterstitial(Action onClosed=null) {return Get().Begin(true,onClosed,onClosed);}
        bool Begin(bool interstitial,Action onReward,Action onFailure) {
            if(pending){return false;}
            var id=interstitial?config.interstitialId:config.rewardedVideoId;
            if(string.IsNullOrEmpty(id)||!ready){onFailure?.Invoke();return false;}
            pending=true;showing=false;reward=onReward;failure=onFailure;generation++;deadline=Time.realtimeSinceStartup+30;
#if UNITY_WEBGL && !UNITY_EDITOR
            try {GWBAdBegin(id,generation,interstitial?1:0);}catch(Exception error){Debug.LogException(error);Finish(false);}
#elif !UNITY_EDITOR
            Finish(false);
#endif
            return true;
        }
        void Update() {
#if UNITY_WEBGL && !UNITY_EDITOR
            for(int i=0;i<32;i++){
                var pointer=GWBAdPoll();if(pointer==IntPtr.Zero)break;
                string text=Marshal.PtrToStringAnsi(pointer);GWBAdFree(pointer);
                var message=JsonUtility.FromJson<AdEvent>(text);if(!pending||message.request!=generation)continue;
                if(message.kind=="shown"){
                    if(!showing){showing=true;oldScale=Time.timeScale;oldAudio=AudioListener.pause;Time.timeScale=0;AudioListener.pause=true;}
                    deadline=Time.realtimeSinceStartup+180;
                }else if(message.kind=="closed")Finish(message.ended);
                else if(message.kind=="error"){Debug.LogWarning("[GameWorkbench] "+message.message);Finish(false);}
            }
#endif
            if(pending&&Time.realtimeSinceStartup>deadline){Debug.LogWarning("[GameWorkbench] 广告超时");Finish(false);}
        }
        void Finish(bool ended) {
            if(!pending)return;
            var callback=ended?reward:failure;pending=false;reward=null;failure=null;
            if(showing){Time.timeScale=oldScale;AudioListener.pause=oldAudio;showing=false;}
#if UNITY_WEBGL && !UNITY_EDITOR
            try{GWBAdEnd(generation);}catch(Exception error){Debug.LogWarning(error.Message);}
#endif
            try{callback?.Invoke();}catch(Exception error){Debug.LogException(error);}
        }
#if UNITY_EDITOR
        void OnGUI(){
            if(!pending)return;int previousDepth=GUI.depth;GUI.depth=-10000;
            var rect=new Rect((Screen.width-340)/2,(Screen.height-170)/2,340,170);GUI.Box(rect,"工作台广告模拟 · 仅编辑器");
            if(GUI.Button(new Rect(rect.x+15,rect.y+35,310,35),"完整观看（发放一次奖励）"))Finish(true);
            if(GUI.Button(new Rect(rect.x+15,rect.y+80,310,35),"提前关闭（无奖励）"))Finish(false);
            if(GUI.Button(new Rect(rect.x+15,rect.y+125,310,30),"加载失败（无奖励）"))Finish(false);GUI.depth=previousDepth;
        }
#endif
        void OnDestroy(){if(instance==this){Finish(false);instance=null;}}
    }
}
