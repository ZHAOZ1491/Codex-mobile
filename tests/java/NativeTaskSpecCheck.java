package app.codex.termux;

import java.util.Map;

/** Exercises the actual native template and platform selection without Android stubs. */
public final class NativeTaskSpecCheck {
    private static int passed;
    private static void check(boolean value,String message){if(!value)throw new AssertionError(message);}
    @SuppressWarnings("unchecked") private static Map<String,Object> map(Map<String,Object> value,String key){Object result=value.get(key);check(result instanceof Map,"Missing object: "+key);return (Map<String,Object>)result;}
    private static void pass(String name){passed++;System.out.println("PASS "+name);}
    public static void main(String[] args){
        check("xiaomi".equals(NativeTaskSpec.platform(35,3)),"HyperOS 3 on Android 15 must use Xiaomi native notifications");
        check("xiaomi".equals(NativeTaskSpec.platform(34,2)),"OS2 focus notifications must not be gated behind Android 16");pass("Xiaomi routing uses the focus protocol rather than Android SDK alone");
        check("android".equals(NativeTaskSpec.platform(36,0)),"Android 16 retains standard Live Updates");
        check("none".equals(NativeTaskSpec.platform(35,0)),"unsupported Android must not claim native capsules");
        check("none".equals(NativeTaskSpec.platform(35,1)),"unimplemented legacy OS1 must not claim support");pass("standard Android and unsupported systems are reported separately");
        Map<String,Object> root=NativeTaskSpec.focus("思考方案"),v2=map(root,"param_v2");
        check(root.size()==1&&Integer.valueOf(1).equals(v2.get("protocol")),"documented param_v2 envelope required");
        check("task".equals(v2.get("business")),"task must use its own service scenario");
        check("思考方案".equals(v2.get("ticker"))&&"思考方案".equals(v2.get("aodTitle")),"OS2 ticker and AOD labels must follow the stage");pass("native focus envelope and stage fields are complete");
        Map<String,Object> island=map(v2,"param_island"),big=map(island,"bigIslandArea"),small=map(island,"smallIslandArea");
        Map<String,Object> imageText=map(big,"imageTextInfoLeft");
        check("思考方案".equals(map(imageText,"textInfo").get("title")),"big island must show the actual stage");
        for(Map<String,Object> pic:java.util.Arrays.asList(map(big,"picInfo"),map(small,"picInfo"),map(imageText,"picInfo")))check(NativeTaskSpec.ICON.equals(pic.get("pic")),"every template icon must refer to the packaged icon bundle");
        check("思考方案".equals(map(v2,"baseInfo").get("content")),"expanded native content must have the current stage");pass("large small and expanded native templates share consistent content and icon keys");
        check(Boolean.TRUE.equals(v2.get("updatable")),"one ongoing task must update its existing notification");
        check(Boolean.FALSE.equals(v2.get("enableFloat"))&&Boolean.FALSE.equals(v2.get("islandFirstFloat")),"polling must not repeatedly expand the native island");
        check(Boolean.FALSE.equals(v2.get("filterWhenNoPermission")),"ordinary notification must remain when permission is unavailable");pass("continuous updates remain quiet and degrade to a standard notification");
        String label=(String)map(NativeTaskSpec.focus("  执行\n命令\r  "),"param_v2").get("ticker");check("执行 命令".equals(label),"stage stays on a single line");
        check("正在执行".equals(map(NativeTaskSpec.focus(null),"param_v2").get("ticker")),"missing stage uses a useful placeholder");
        check(((String)map(NativeTaskSpec.focus(new String(new char[1000]).replace('\0','长')),"param_v2").get("ticker")).length()==64,"bounded stage prevents oversized native payloads");pass("empty multiline and long labels are bounded");
        System.out.println("Native notification checks passed: "+passed);
    }
}
