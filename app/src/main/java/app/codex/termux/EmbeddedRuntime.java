package app.codex.termux;

import android.content.Context;
import android.system.Os;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Iterator;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/** Installs only bundled runtime data. Accounts and projects live outside it. */
public final class EmbeddedRuntime {
    public final File prefix, home;
    public final JSONObject manifest;
    private final Context context;
    private EmbeddedRuntime(Context context, File prefix, File home, JSONObject manifest) {
        this.context = context; this.prefix = prefix; this.home = home; this.manifest = manifest;
    }
    public static synchronized EmbeddedRuntime prepare(Context context) throws Exception {
        byte[] source;
        try (InputStream in = context.getAssets().open("runtime-manifest.json")) { source = read(in, 1024 * 1024); }
        JSONObject manifest = new JSONObject(new String(source, StandardCharsets.UTF_8));
        StringBuilder hash = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(source)) hash.append(String.format("%02x", b & 255));
        File prefix = new File(context.getFilesDir(), "runtime-" + manifest.getString("version") + "-" + hash.substring(0, 12));
        File marker = new File(prefix, ".ready");
        if (!marker.isFile()) {
            remove(prefix); mkdir(prefix);
            try {
                String root = prefix.getCanonicalPath() + "/";
                try (ZipInputStream zip = new ZipInputStream(context.getAssets().open("runtime-data.zip"))) {
                    ZipEntry entry; byte[] buffer = new byte[65536]; long total = 0;
                    while ((entry = zip.getNextEntry()) != null) {
                        File target = new File(prefix, entry.getName());
                        if (!target.getCanonicalPath().startsWith(root)) throw new IOException("Invalid runtime archive path");
                        if (entry.isDirectory()) mkdir(target);
                        else {
                            mkdir(target.getParentFile());
                            try (OutputStream out = new FileOutputStream(target)) {
                                int n; while ((n = zip.read(buffer)) != -1) { total += n; if (total > 1536L * 1024 * 1024) throw new IOException("Runtime archive too large"); out.write(buffer, 0, n); }
                            }
                            if (entry.getName().startsWith("libexec/")) target.setExecutable(true, true);
                        }
                        zip.closeEntry();
                    }
                }
            } catch (Exception e) { remove(prefix); throw e; }
        }
        File home = new File(context.getFilesDir(), "home"); mkdir(home);
        for (String name : new String[]{"bin", "lib", "tmp", "etc", "libexec/git-core"}) mkdir(new File(prefix, name));
        mkdir(new File(home, "projects")); mkdir(new File(home, ".codex"));
        File nativeDir = new File(context.getApplicationInfo().nativeLibraryDir);
        JSONObject executables = manifest.getJSONObject("executables"), libraries = manifest.getJSONObject("libraries");
        for (Iterator<String> keys = libraries.keys(); keys.hasNext();) {
            String name = keys.next(); link(new File(nativeDir, libraries.getString(name)), new File(prefix, "lib/" + name));
        }
        for (Iterator<String> keys = executables.keys(); keys.hasNext();) {
            String name = keys.next(); File target = new File(nativeDir, executables.getString(name));
            link(target, new File(prefix, "bin/" + name));
            if (name.startsWith("git-")) link(target, new File(prefix, "libexec/git-core/" + name));
        }
        JSONArray coreutils = manifest.getJSONArray("coreutils");
        for (int i = 0; i < coreutils.length(); i++) link(new File(prefix, "bin/coreutils"), new File(prefix, "bin/" + coreutils.getString(i)));
        for (String name : new String[]{"sh"}) link(new File(prefix, "bin/bash"), new File(prefix, "bin/" + name));
        link(new File(prefix, "bin/gawk"), new File(prefix, "bin/awk"));
        link(new File(prefix, "bin/python3.14"), new File(prefix, "bin/python"));
        link(new File(prefix, "bin/python3.14"), new File(prefix, "bin/python3"));
        write(new File(prefix, "bin/npm"), "#!" + prefix + "/bin/node\nrequire('../lib/node_modules/npm/bin/npm-cli.js');\n", true);
        write(new File(prefix, "bin/npx"), "#!" + prefix + "/bin/node\nrequire('../lib/node_modules/npm/bin/npx-cli.js');\n", true);
        for (String name : new String[]{"pip", "pip3"}) write(new File(prefix, "bin/" + name), "#!" + prefix + "/bin/python3\nfrom pip._internal.cli.main import main\nraise SystemExit(main())\n", true);
        File profile = new File(home, ".bash_profile");
        if (!profile.exists()) write(profile, "export PATH=\"$PREFIX/bin:/system/bin\"\n[ -f ~/.bashrc ] && . ~/.bashrc\n", false);
        File bashrc = new File(home, ".bashrc");
        if (!bashrc.exists()) write(bashrc, "export PS1='codex:\\w \\$ '\nalias ll='ls -la'\n", false);
        try (InputStream in = context.getAssets().open("bridge.cjs")) { writeBytes(new File(prefix, "bridge.cjs"), read(in, 1024 * 1024)); }
        try (InputStream in = context.getAssets().open("package-runtime.cjs")) { writeBytes(new File(prefix, "package-runtime.cjs"), read(in, 1024 * 1024)); }
        for(String name:new String[]{"repository.cjs","task-progress.cjs"})try(InputStream in=context.getAssets().open(name)){writeBytes(new File(prefix,name),read(in,1024*1024));}
        writeBytes(new File(prefix, "runtime-manifest.json"), source);
        write(new File(prefix, "boot.cjs"), "const packages=require('./package-runtime.cjs');packages.prepareEnvironment().then(()=>require('./bridge.cjs').createBridge({port:Number(process.env.CODEX_MOBILE_PORT),token:process.env.CODEX_MOBILE_TOKEN,workspace:process.env.HOME+'/projects'})).then(b=>{console.log('Codex-mobile bridge ready; persistent pkg/apt environment ready');const refresh=()=>packages.refreshRepository().catch(e=>console.warn(e.message));setTimeout(refresh,3000).unref();setInterval(refresh,3600000).unref();let stop=false;for(const s of ['SIGTERM','SIGINT'])process.on(s,()=>{if(!stop){stop=true;b.close().finally(()=>process.exit(0));}});}).catch(e=>{console.error(e.stack||e.message);process.exit(1);});\n", false);
        write(marker, hash.toString(), false);
        return new EmbeddedRuntime(context, prefix, home, manifest);
    }
    public ProcessBuilder bridge(String token, int port) throws Exception {
        ProcessBuilder builder = new ProcessBuilder(new File(context.getApplicationInfo().nativeLibraryDir, manifest.getJSONObject("executables").getString("node")).toString(), new File(prefix, "boot.cjs").toString());
        builder.directory(home); builder.redirectErrorStream(true);
        Map<String, String> env = builder.environment();
        String p = prefix.toString(), h = home.toString();
        env.put("HOME", h); env.put("PREFIX", p); env.put("TMPDIR", p + "/tmp"); env.put("TMP", p + "/tmp"); env.put("TEMP", p + "/tmp");
        env.put("PATH", p + "/bin:/system/bin"); env.put("SHELL", p + "/bin/bash");
        env.put("LD_LIBRARY_PATH", p + "/lib:" + context.getApplicationInfo().nativeLibraryDir);
        env.put("LD_PRELOAD", context.getApplicationInfo().nativeLibraryDir + "/libcodex_compat.so");
        env.put("TERM", "xterm-256color"); env.put("COLORTERM", "truecolor"); env.put("LANG", "C.UTF-8");
        env.put("TERMINFO", p + "/share/terminfo"); env.put("TERMINFO_DIRS", p + "/share/terminfo");
        env.put("SSL_CERT_FILE", p + "/etc/tls/cert.pem"); env.put("CURL_CA_BUNDLE", p + "/etc/tls/cert.pem");
        env.put("NODE_EXTRA_CA_CERTS", p + "/etc/tls/cert.pem"); env.put("OPENSSL_CONF", p + "/etc/tls/openssl.cnf");
        env.put("PYTHONHOME", p); env.put("PYTHONUSERBASE", h + "/.local");
        env.put("GIT_EXEC_PATH", p + "/libexec/git-core"); env.put("GIT_TEMPLATE_DIR", p + "/share/git-core/templates");
        env.put("GIT_CONFIG_NOSYSTEM", "1"); env.put("npm_config_prefix", p); env.put("npm_config_cache", h + "/.npm");
        env.put("CODEX_MOBILE_STANDALONE", "1"); env.put("CODEX_MOBILE_CORE_VERSION", manifest.getString("coreVersion"));
        env.put("CODEX_MOBILE_BINARY", p + "/bin/codex"); env.put("CODEX_MOBILE_PORT", Integer.toString(port)); env.put("CODEX_MOBILE_TOKEN", token);
        env.put("CODEX_NATIVE_DIR", context.getApplicationInfo().nativeLibraryDir);
        env.put("CODEX_PACKAGE_ROOT", new File(context.getFilesDir(), "packages").toString());
        env.remove("NODE_OPTIONS"); env.remove("NODE_PATH");
        return builder;
    }
    private static void mkdir(File file) throws IOException { if (!file.isDirectory() && !file.mkdirs()) throw new IOException("Cannot create " + file); }
    private static void link(File target, File link) throws Exception {
        if (!target.exists()) throw new IOException("Missing bundled native file: " + target.getName());
        java.nio.file.Files.deleteIfExists(link.toPath());
        Os.symlink(target.toString(), link.toString());
    }
    private static byte[] read(InputStream in, int max) throws IOException { ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] b = new byte[16384]; int n; while ((n = in.read(b)) != -1) { if (out.size() + n > max) throw new IOException("Asset too large"); out.write(b,0,n); } return out.toByteArray(); }
    private static void write(File file, String text, boolean executable) throws IOException { writeBytes(file, text.getBytes(StandardCharsets.UTF_8)); if (executable && !file.setExecutable(true, true)) throw new IOException("Cannot make executable: " + file); }
    private static void writeBytes(File file, byte[] data) throws IOException { try (FileOutputStream out = new FileOutputStream(file)) { out.write(data); out.getFD().sync(); } }
    private static void remove(File file) throws IOException { boolean symbolic = java.nio.file.Files.isSymbolicLink(file.toPath()); if (!file.exists() && !symbolic) return; if (!symbolic && file.isDirectory()) { File[] children = file.listFiles(); if (children == null) throw new IOException("Cannot inspect " + file); for (File child : children) remove(child); } if (!file.delete()) throw new IOException("Cannot clean incomplete runtime"); }
}
