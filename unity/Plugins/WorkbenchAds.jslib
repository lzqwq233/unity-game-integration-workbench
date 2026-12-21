mergeInto(LibraryManager.library, {
  $GWBAdState: {
    current:null, events:[],
    emit:function(s,kind,ended,error){
      if(GWBAdState.current!==s)return;
      GWBAdState.events.push(JSON.stringify({request:s.request,kind:kind,ended:ended===true,message:String(error&&(error.errMsg||error.message)||'')}));
    },
    dispose:function(){
      var s=GWBAdState.current;GWBAdState.current=null;if(!s)return;s.done=true;
      setTimeout(function(){if(!s.ad)return;[['offLoad',s.onLoad],['offClose',s.onClose],['offError',s.onError]].forEach(function(p){try{if(s.ad[p[0]])s.ad[p[0]](p[1]);}catch(e){}});try{if(s.ad.destroy)s.ad.destroy();}catch(e){}},0);
    }
  },
  GWBAdBegin__deps:['$GWBAdState'],
  GWBAdBegin:function(id,request,interstitial){
    GWBAdState.dispose();
    // Marshal to JS now: a delayed callback must never retain a WASM string pointer.
    var s={id:UTF8ToString(id),request:request,done:false,showRequested:false,interstitial:interstitial===1};GWBAdState.current=s;
    setTimeout(function(){
      if(GWBAdState.current!==s||s.done)return;
      s.onError=function(error){if(s.done)return;s.done=true;GWBAdState.emit(s,'error',false,error);};
      s.onClose=function(result){if(s.done||!s.showRequested)return;s.done=true;GWBAdState.emit(s,'closed',s.interstitial||!!result&&result.isEnded===true);};
      s.onLoad=function(){
        if(s.done||s.showRequested||GWBAdState.current!==s)return;s.showRequested=true;
        try{var p=s.ad.show();if(p&&typeof p.then==='function')p.then(function(){if(!s.done)GWBAdState.emit(s,'shown');}).catch(s.onError);}
        catch(error){s.onError(error);}
      };
      try{
        var api=typeof tt!=='undefined'?tt:null;if(!api)throw new Error('抖音宿主不可用');
        s.ad=s.interstitial?api.createInterstitialAd({adUnitId:s.id}):api.createRewardedVideoAd({adUnitId:s.id});
        s.ad.onLoad(s.onLoad);s.ad.onClose(s.onClose);s.ad.onError(s.onError);
        var load=s.ad.load();if(load&&typeof load.then==='function')load.then(s.onLoad).catch(s.onError);
      }catch(error){s.onError(error);}
    },0);
  },
  GWBAdPoll__deps:['$GWBAdState'],
  GWBAdPoll:function(){
    if(!GWBAdState.events.length)return 0;var text=GWBAdState.events.shift(),size=lengthBytesUTF8(text)+1,pointer=_malloc(size);stringToUTF8(text,pointer,size);return pointer;
  },
  GWBAdEnd__deps:['$GWBAdState'],
  GWBAdEnd:function(request){if(GWBAdState.current&&GWBAdState.current.request===request)GWBAdState.dispose();},
  GWBAdFree:function(pointer){_free(pointer);}
});
