package app.codex.termux;

import java.util.LinkedHashMap;
import java.util.Map;

/** Xiaomi's documented notification template; contains only a public task-stage label. */
final class NativeTaskSpec {
    static final String PARAM="miui.focus.param", PICS="miui.focus.pics", ICON="miui.focus.pic_task";
    static boolean supportsFocus(int protocol){return protocol>=2;}
    static String platform(int sdk,int protocol){return supportsFocus(protocol)?"xiaomi":sdk>=36?"android":"none";}
    private static Map<String,Object> object(Object... pairs){
        Map<String,Object> result=new LinkedHashMap<>();
        for(int i=0;i<pairs.length;i+=2)result.put((String)pairs[i],pairs[i+1]);
        return result;
    }
    static Map<String,Object> focus(String value){
        String stage=value==null?"正在执行":value.replace('\n',' ').replace('\r',' ').trim();
        if(stage.isEmpty())stage="正在执行";
        if(stage.length()>64)stage=stage.substring(0,64);
        Map<String,Object> icon=object("type",1,"pic",ICON);
        Map<String,Object> text=object("title",stage,"content","Codex-mobile","useHighLight",false);
        Map<String,Object> island=object("islandProperty",1,"islandOrder",false,"islandTimeout",43200,
            "bigIslandArea",object("imageTextInfoLeft",object("type",1,"picInfo",icon,"textInfo",text),"picInfo",icon),
            "smallIslandArea",object("picInfo",icon));
        return object("param_v2",object("protocol",1,"business","task","updatable",true,"reopen","reopen",
            "islandFirstFloat",false,"enableFloat",false,"filterWhenNoPermission",false,"timeout",720,
            "ticker",stage,"tickerPic",ICON,"aodTitle",stage,"aodPic",ICON,
            "baseInfo",object("title","Codex-mobile","content",stage,"type",2),"param_island",island));
    }
}
