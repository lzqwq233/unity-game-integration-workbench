const aliases = {
  appId:['appid','app_id','应用id','小游戏id'],
  rewardedVideoId:['激励视频广告位id','激励视频广告位','激励视频广告id','激励视频广告','激励视频id','激励视频','激励广告位id','激励广告位','激励广告','rewardedvideoid','rewardvideoid','rewardedadunitid'],
  interstitialId:['插屏广告位id','插屏广告位','插屏广告id','插屏广告','插屏id','插屏','interstitialid'],
  bannerId:['banner广告位id','banner广告位','bannerid','banner','横幅广告位','横幅'],
  displayName:['游戏名称','游戏名','软著名称','软著名','displayname'],
  companyName:['著作权人','公司名称','companyname'],
  copyrightNumber:['软著号','软著登记号','著作权登记号','copyrightnumber']
};
const normalize=s=>s.toLowerCase().replace(/[\s_\-（）()]/g,'');
export function parseParameters(text) {
  if(typeof text!=='string'||text.length>1000000) throw new Error('参数文本为空或超过 1 MB');
  const values={}, warnings=[];
  if(text.trim().startsWith('{')){
    const json=JSON.parse(text.replace(/^\uFEFF/,''));
    for(const [label,value]of Object.entries(json)){
      const key=Object.keys(aliases).find(k=>k===label||aliases[k].some(a=>normalize(a)===normalize(label)));
      if(key&&typeof value==='string')values[key]=value.trim();
    }
    return {values,warnings};
  }
  for(const line of text.replace(/^\uFEFF/,'').split(/\r?\n/)) {
    const match=line.match(/^\s*([^:：=\t]+?)\s*[:：=\t]\s*(.*?)\s*$/); if(!match) continue;
    const key=Object.keys(aliases).find(k=>aliases[k].some(a=>normalize(a)===normalize(match[1])));
    if(!key) continue;
    const value=match[2].trim().replace(/^["']|["']$/g,'');
    if(values[key]&&values[key]!==value) warnings.push(`${key} 出现不同的值，请核对`);
    values[key]=value;
  }
  if(!values.appId) { const m=text.match(/\btt[a-zA-Z0-9]{10,40}\b/); if(m) values.appId=m[0]; }
  return {values,warnings};
}
export function validateParameters(values, {required=true}={}) {
  const errors=[];
  if(required&&!values.appId) errors.push('缺少 AppID');
  if(values.appId&&!/^tt[a-zA-Z0-9]{10,40}$/.test(values.appId)) errors.push('AppID 格式不正确');
  for(const key of ['rewardedVideoId','interstitialId','bannerId']) {
    if(values[key]&&!/^[a-zA-Z0-9_-]{6,100}$/.test(values[key])) errors.push(`${key} 格式不正确`);
  }
  if(required&&!values.rewardedVideoId) errors.push('缺少激励视频广告位 ID');
  return errors;
}
